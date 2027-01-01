"""Local observations for saved screens. No edits to desk or data provider calls.

The browser evaluates the actual screener and submits only the fields required
to compare a known pass with a known failure. Separate per-visit and per-session
slots let refreshing a page and reading yesterday's results coexist.
"""

import hashlib
import json
import math
import re
import zlib
from datetime import datetime

from .checkpoints import group_id
from .net import CN, Invalid, stamp, symbol
from .store import encode
from .validation import _day, _screens, _text

_MAX_BYTES = 32 * 1024 * 1024
_MAX_RECORDS = 128
_DAYS = 7
_VISITS = 2
_FINANCIAL = {
    "revenueYoY",
    "profitYoY",
    "roe",
    "gross",
    "revenue",
    "profit",
    "margin",
    "eps",
    "bps",
    "cashPS",
}
_KEYS = {"screen", "group", "codes", "day", "quoted", "financial", "visit", "rows"}
_QUARTER = re.compile(r"20[0-9]{2}-(03-31|06-30|09-30|12-31)")
_COLUMNS = "day,created,quoted,financial,known,matched"


def _timestamp(value, now):
    if not isinstance(value, str):
        raise Invalid("选股记录获取时间有误")
    try:
        ts = datetime.fromisoformat(value)
        if ts.tzinfo is None or ts.astimezone(CN).isoformat(timespec="seconds") != value or value > now:
            raise ValueError
    except (ValueError, OverflowError) as exc:
        raise Invalid("选股记录获取时间有误") from exc
    return value


def _validate(data, now):
    if not isinstance(data, dict) or data.keys() != _KEYS:
        raise Invalid("选股观察字段不完整")
    screen = data["screen"]
    _screens([screen])
    spec = screen["criteria"]
    if len(spec["filters"]) > 128 or len(encode(screen)) > 32_768:
        raise Invalid("选股条件过多，无法跟踪")
    fields = {bound["field"] for bound in spec["filters"]} or {"price"}
    need_report = bool(spec["sector"] or fields & _FINANCIAL)
    visit = group_id(data["visit"])
    group = data["group"]
    codes = data["codes"]
    if not isinstance(codes, list) or len(codes) > 120:
        raise Invalid("自选范围有误")
    for code in codes:
        symbol(code)
    watched = set(codes)
    if len(codes) != len(watched):
        raise Invalid("自选代码重复")
    if spec["watch"]:
        group_id(group)
    elif group != "" or codes:
        raise Invalid("全市场条件不应包含自选范围")
    _day(data["day"], "选股行情日")
    quoted = _timestamp(data["quoted"], now)
    financial = _timestamp(data["financial"], now) if need_report else ""
    if data["day"] > quoted[:10] or financial != data["financial"]:
        raise Invalid("选股行情日或财务日期有误")
    rows = data["rows"]
    if not isinstance(rows, list) or not 1 <= len(rows) <= 10_000:
        raise Invalid("没有可跟踪的完整选股样本")
    seen = set()
    matched = 0
    for row in rows:
        if not isinstance(row, list) or len(row) != 5 + len(fields):
            raise Invalid("选股观察列数有误")
        code, period, name, sector, member, *values = row
        symbol(code)
        if code in seen or (spec["watch"] and code not in watched):
            raise Invalid("重复或超出范围的选股代码")
        seen.add(code)
        _text(name, "证券简称", maximum=96)
        _text(sector, "行业", empty=True, maximum=96)
        if bool(spec["sector"]) != bool(sector) or sector == "未分类" or type(member) is not bool:
            raise Invalid("选股范围或入选标记有误")
        if need_report:
            if (
                not isinstance(period, str)
                or not _QUARTER.fullmatch(period)
                or period > financial[:10]
                or spec["period"] not in ("latest", period)
            ):
                raise Invalid("选股财报期间不匹配")
        elif period != "":
            raise Invalid("行情条件不使用财报期间")
        if any(type(n) not in (float, int) or abs(n) > 1e40 or not math.isfinite(n) for n in values):
            raise Invalid("选股观察值不完整")
        matched += member
    # The exact criteria, name and watched A-share set are part of the identity.
    identity = json.dumps([screen, group, sorted(codes)], sort_keys=True, ensure_ascii=False)
    scope = hashlib.sha256(identity.encode()).hexdigest()
    return scope, visit, quoted, financial, matched


def _unpack(row):
    if not row:
        return None
    result = dict(zip(_COLUMNS.split(","), row[:6], strict=True))
    if len(row) == 7:
        try:
            result["rows"] = json.loads(zlib.decompress(row[6]))
        except (ValueError, zlib.error):
            return None
    return result


class ScreenHistory:
    def __init__(self, store):
        self.store = store
        with store.db() as db:
            db.execute(
                "CREATE TABLE IF NOT EXISTS screen_history ("
                "scope TEXT NOT NULL,slot TEXT NOT NULL,day TEXT NOT NULL,visit TEXT NOT NULL,"
                "created TEXT NOT NULL,quoted TEXT NOT NULL,financial TEXT NOT NULL,"
                "known INTEGER NOT NULL,matched INTEGER NOT NULL,payload BLOB NOT NULL,"
                "PRIMARY KEY(scope,slot))"
            )

    @staticmethod
    def _trim(db, scope):
        for kind, keep in (("daily:%", _DAYS), ("visit:%", _VISITS)):
            db.execute(
                "DELETE FROM screen_history WHERE rowid IN (SELECT rowid FROM screen_history "
                "WHERE scope=? AND slot LIKE ? ORDER BY rowid DESC LIMIT -1 OFFSET ?)",
                (scope, kind, keep),
            )
        db.execute(
            "DELETE FROM screen_history WHERE rowid IN (SELECT rowid FROM ("
            "SELECT rowid, ROW_NUMBER() OVER (ORDER BY rowid DESC) AS rec, "
            "SUM(length(payload)) OVER (ORDER BY rowid DESC) AS size FROM screen_history"
            ") WHERE rec>? OR size>?)",
            (_MAX_RECORDS, _MAX_BYTES),
        )

    def observe(self, data):
        now = stamp()
        scope, visit, quoted, financial, matched = _validate(data, now)
        day = data["day"]
        known = len(data["rows"])
        raw = encode(data["rows"])
        if len(raw) > 4_000_000:
            raise Invalid("选股观察数据过大")
        payload = zlib.compress(raw, 3)
        with self.store.db() as db:
            db.execute("BEGIN IMMEDIATE")
            latest = db.execute(
                "SELECT day,quoted,financial,known,visit FROM screen_history "
                "WHERE scope=? AND slot LIKE 'visit:%' ORDER BY rowid DESC LIMIT 1",
                (scope,),
            ).fetchone()
            if latest:
                if day < latest[0] or quoted < latest[1] or financial < latest[2]:
                    return {"warning": "行情或财务快照早于最近一次记录，请刷新数据。"}
                if latest[3] >= 20 and known < latest[3] * 0.8:
                    return {"warning": "完整样本较上次减少超过两成，已暂停比较并保留上次记录。"}
            values = (day, visit, now, quoted, financial, known, matched, payload)
            db.execute(
                "INSERT OR IGNORE INTO screen_history VALUES(?,?,?,?,?,?,?,?,?,?)",
                (scope, "daily:" + day, *values),
            )
            if not latest or latest != (day, quoted, financial, known, visit):
                db.execute(
                    "INSERT OR REPLACE INTO screen_history VALUES(?,?,?,?,?,?,?,?,?,?)",
                    (scope, "visit:" + visit, *values),
                )
            self._trim(db, scope)
            previous = db.execute(
                f"SELECT {_COLUMNS},payload FROM screen_history "
                "WHERE scope=? AND slot LIKE 'visit:%' AND visit<>? ORDER BY rowid DESC LIMIT 1",
                (scope, visit),
            ).fetchone()
            prior_day = db.execute(
                f"SELECT {_COLUMNS},payload FROM screen_history "
                "WHERE scope=? AND slot LIKE 'daily:%' AND day<? ORDER BY day DESC LIMIT 1",
                (scope, day),
            ).fetchone()
            days = db.execute(
                f"SELECT {_COLUMNS} FROM screen_history "
                "WHERE scope=? AND slot LIKE 'daily:%' ORDER BY day DESC",
                (scope,),
            ).fetchall()
        return {
            "previous": _unpack(previous),
            "priorDay": _unpack(prior_day),
            "history": [_unpack(r) for r in days],
        }
