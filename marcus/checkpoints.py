"""Bounded per-watchlist snapshots stored separately from replaceable market cache."""

import json
import math
import re
from datetime import date, time
from uuid import uuid4

from .net import Invalid, stamp
from .service import codes_from
from .store import encode

TEXT = {"code", "name", "day", "time", "currency", "source", "period", "filed", "updated"}
NUMBERS = {"price", "revenue", "profit", "revenueYoY", "profitYoY", "roe"}
FLAGS = {"quoteStale", "financeStale"}


def group_id(value):
    if not isinstance(value, str) or not re.fullmatch("[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}", value):
        raise Invalid("分组编号有误")
    return value


def checked(values):
    if not isinstance(values, list) or len(values) > 120:
        raise Invalid("请检查快照数据")
    codes = set()
    for row in values:
        if not isinstance(row, dict) or row.keys() != TEXT | NUMBERS | FLAGS:
            raise Invalid("快照格式不正确")
        for key in TEXT:
            s = row[key]
            if not isinstance(s, str) or len(s) > 480:
                raise Invalid("无效的快照字段 " + key)
        for key in NUMBERS:
            v = row[key]
            if v is not None and (type(v) not in (int, float) or abs(v) > 1e40 or not math.isfinite(v)):
                raise Invalid("快照数值无效 " + key)
        for key in FLAGS:
            if type(row[key]) is not bool:
                raise Invalid("快照状态有误")
        code = row["code"]
        if code in codes or codes_from(code) != [code]:
            raise Invalid("股票代码重复或有误")
        codes.add(code)
        if row["currency"] and not re.fullmatch("[A-Z]{3}", row["currency"]):
            raise Invalid("币种格式错误")
        if row["price"] is not None and (row["price"] <= 0 or not row["currency"] or not row["day"]):
            raise Invalid("请核对价格和币种")
        try:
            for key in ("period", "filed", "updated", "day"):
                if row[key] and date.fromisoformat(row[key]).isoformat() != row[key]:
                    raise ValueError
            if row["time"] and time.fromisoformat(row["time"]).isoformat() != row["time"]:
                raise ValueError
        except ValueError as exc:
            raise Invalid("快照日期或时间无效") from exc
    return values


class Checkpoints:
    def __init__(self, store):
        self.store = store
        with store.db() as db:
            db.execute(
                "CREATE TABLE IF NOT EXISTS snapshots(id TEXT PRIMARY KEY, grp TEXT, "
                "created TEXT, items BLOB)"
            )
            db.execute("CREATE INDEX IF NOT EXISTS by_group ON snapshots(grp, created)")
            db.execute(
                "CREATE TABLE IF NOT EXISTS daily (grp TEXT NOT NULL, day TEXT NOT NULL,"
                " created TEXT NOT NULL, items BLOB NOT NULL, PRIMARY KEY (grp, day))"
            )

    def observe(self, data):
        """Keep a group's first usable observation each Beijing day, apart from manual records."""
        group = group_id(data.get("group"))
        items = checked(data.get("items"))
        now = stamp()
        day = now[:10]
        # Never let a fallback or an outage establish an authoritative reference.
        valid = any(r["price"] is not None and r["time"] and not r["quoteStale"] for r in items)
        with self.store.db() as db:
            db.execute("BEGIN IMMEDIATE")
            if valid:
                db.execute(
                    "INSERT OR IGNORE INTO daily VALUES(?,?,?,?)",
                    (group, day, now, encode(items)),
                )
                db.execute(
                    "DELETE FROM daily WHERE rowid IN (SELECT rowid FROM daily WHERE grp=? "
                    "ORDER BY day DESC LIMIT -1 OFFSET 14)",
                    (group,),
                )
            current = db.execute(
                "SELECT created FROM daily WHERE grp=? AND day=?", (group, day)
            ).fetchone()
            previous = db.execute(
                "SELECT created,items FROM daily WHERE grp=? AND day<? ORDER BY day DESC LIMIT 1",
                (group, day),
            ).fetchone()
        return {
            "current": current[0] if current else None,
            "previous": dict(created=previous[0], items=json.loads(previous[1])) if previous else None,
        }

    def get(self, group):
        group = group_id(group)
        with self.store.db() as db:
            rows = db.execute(
                "SELECT id,created,items FROM snapshots WHERE grp=? ORDER BY rowid DESC LIMIT 25",
                (group,),
            ).fetchall()
        return {
            "rows": [
                dict(id=sid, group=group, created=created, items=json.loads(items))
                for sid, created, items in rows
            ]
        }

    def add(self, data):
        group = group_id(data.get("group"))
        items = encode(checked(data.get("items")))
        sid = uuid4().hex
        with self.store.db() as db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("INSERT INTO snapshots VALUES(?,?,?,?)", (sid, group, stamp(), items))
            db.execute(
                "DELETE FROM snapshots WHERE rowid IN (SELECT rowid FROM snapshots "
                "WHERE grp=? ORDER BY rowid DESC LIMIT -1 OFFSET 25)",
                (group,),
            )
        return {"id": sid}
