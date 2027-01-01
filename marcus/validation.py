"""Validate the v1 local desk and imported backups without changing their contents.

The only open-ended maps are keyed by canonical security codes. All other
objects have the fields written by the UI. The store separately caps the
serialized desk size and checks the revision number before replacing it.
"""

import math
import re
from datetime import date, datetime

from .global_markets import INTER_INDEX
from .global_markets import valid as global_code
from .net import INDEX, Invalid, symbol

_DAY = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
_WHEN = re.compile(
    r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}"
    r"(?:\.[0-9]{1,6})?(?:Z|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])"
)
_QUARTER = re.compile(r"20[0-9]{2}-(?:03-31|06-30|09-30|12-31)")
_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,127}")
_DECIMAL = re.compile(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?")
_RULE_FIELDS = {"price", "pct", "profitYoY", "revenueYoY", "roe"}
_COLUMNS = _RULE_FIELDS | {
    "amount",
    "turnover",
    "cap",
    "pe",
    "pb",
    "gross",
    "revenue",
    "profit",
    "margin",
    "eps",
    "bps",
    "cashPS",
    "floatCap",
}
_BOARDS = {"", "沪市主板", "深市主板", "创业板", "科创板", "北交所"}


def _require(ok, field):
    if not ok:
        raise Invalid(f"工作区数据无效，请检查{field}")


def _shape(obj, fields, label, *, optional=()):
    needed = set(fields.split())
    _require(type(obj) is dict and needed <= obj.keys() <= needed.union(optional), label)


def _list(values, label, maximum=None):
    _require(type(values) is list and (maximum is None or len(values) <= maximum), label)
    return values


def _text(value, label, *, empty=False, maximum=None):
    _require(isinstance(value, str) and (empty or value.strip()), label)
    try:
        # maxLength on the browser forms is measured in UTF-16 code units.
        size = len(value.encode("utf-16-le")) // 2
    except UnicodeEncodeError as exc:
        raise Invalid(f"工作区{label}包含无效字符") from exc
    _require(maximum is None or size <= maximum, label)
    return value


def _day(value, label, *, optional=False, timestamp=False):
    if optional and value == "":
        return
    _require(isinstance(value, str), label)
    try:
        if timestamp and _WHEN.fullmatch(value):
            datetime.fromisoformat(value)
        else:
            _require(_DAY.fullmatch(value), label)
            date.fromisoformat(value)
    except ValueError as exc:
        raise Invalid(f"工作区{label}日期无效") from exc


def _number(value, label, *, allow_text=False):
    if allow_text and isinstance(value, str):
        _require(_DECIMAL.fullmatch(value), label)
    else:
        # bool is a Python int subclass; it is not a JSON number.
        _require(type(value) in (int, float), label)
    try:
        number = float(value)
    except (ValueError, OverflowError) as exc:
        raise Invalid(f"工作区{label}超出数值范围") from exc
    _require(math.isfinite(number), label)
    return number


def _code(code, *, stock_only=False):
    _require(isinstance(code, str), "证券代码")
    if stock_only:
        _require(code not in INDEX and code not in INTER_INDEX, "持仓证券代码，指数不能作为持仓")
    if not global_code(code):
        symbol(code, index=True)


def _codes(codes, label, maximum):
    for code in _list(codes, label, maximum):
        _code(code)
    _require(len(set(codes)) == len(codes), f"{label}的重复代码")


def _unique(key, seen, label, *, identifier=False):
    _text(key, label)
    if identifier:
        _require(_ID.fullmatch(key) and key not in ("constructor", "prototype"), label)
    key = key.strip()
    _require(key not in seen, f"{label}重复")
    seen.add(key)


def _groups(data):
    ids, names = set(), set()
    for group in _list(data["groups"], "自选组数量（最多 25 组）", 25):
        _shape(group, "id name codes", "自选组")
        _unique(group["id"], ids, "自选组编号", identifier=True)
        _text(group["name"], "自选组名称", maximum=14)
        _unique(group["name"], names, "自选组名称")
        _codes(group["codes"], "自选组（每组最多 120 只）", 120)
    _require(isinstance(data["active"], str) and data["active"] in ids, "当前自选组")
    _codes(data["peer"], "对比列表（最多 8 只）", 8)


def _positions(positions):
    _require(type(positions) is dict and len(positions) <= 100, "持仓（最多 100 项）")
    for code, row in positions.items():
        _code(code, stock_only=True)
        _shape(row, "shares cost currency", "持仓")
        shares = _number(row["shares"], "持有股数")
        cost = _number(row["cost"], "每股成本")
        _require(shares > 0 and cost >= 0 and math.isfinite(shares * cost), "持仓数量与成本")
        # Users can import mismatched currencies. The portfolio excludes
        # mismatched quotes instead of doing an implicit conversion.
        _require(row["currency"] in ("CNY", "HKD", "USD"), "持仓币种")


def _notes(notes):
    ids = set()
    for note in _list(notes, "笔记"):
        _shape(note, "id code text at due done", "笔记", optional=("price", "day"))
        _unique(note["id"], ids, "笔记编号", identifier=True)
        _code(note["code"])
        _text(note["text"], "笔记正文", maximum=20_000)
        _day(note["at"], "笔记创建时间", timestamp=True)
        _day(note["due"], "复核日期", optional=True)
        if "day" in note:
            _day(note["day"], "笔记报价日", optional=True)
        if note.get("price") is not None:
            _require(_number(note["price"], "笔记记录价格") >= 0, "笔记记录价格")
        _require(type(note["done"]) is bool, "笔记完成标记")


def _rules(rules):
    ids = set()
    for row in _list(rules, "跟踪条件（最多 100 个）", 100):
        _shape(row, "id code field op value created", "跟踪条件")
        _unique(row["id"], ids, "跟踪条件编号", identifier=True)
        _code(row["code"])
        field = _text(row["field"], "跟踪指标")
        _require(
            field in _RULE_FIELDS and (row["code"].isdigit() or field in ("price", "pct")), "跟踪指标"
        )
        _require(row["op"] in ("gte", "lte"), "跟踪方向")
        _number(row["value"], "跟踪阈值")
        _day(row["created"], "跟踪创建日")


def _screens(screens):
    names = set()
    for record in _list(screens, "选股方案"):
        _shape(record, "name criteria", "选股方案")
        _text(record["name"], "选股方案名称", maximum=32)
        _unique(record["name"], names, "选股方案名称")
        spec = record["criteria"]
        _shape(spec, "sector board noST watch filters sort desc period", "选股条件")
        _text(spec["sector"], "行业", empty=True)
        _require(_text(spec["board"], "板块", empty=True) in _BOARDS, "板块")
        period = _text(spec["period"], "财务期间")
        _require(period == "latest" or _QUARTER.fullmatch(period), "财务期间")
        _require(_text(spec["sort"], "排序字段") in _COLUMNS, "排序字段")
        _require(all(type(spec[k]) is bool for k in ("noST", "watch", "desc")), "选股开关")
        for condition in _list(spec["filters"], "指标筛选"):
            _shape(condition, "field min max", "指标筛选")
            _require(_text(condition["field"], "筛选指标") in _COLUMNS, "筛选指标")
            low, high = (_text(condition[k], "筛选范围", empty=True) for k in ("min", "max"))
            a = _number(low, "筛选下限", allow_text=True) if low else None
            b = _number(high, "筛选上限", allow_text=True) if high else None
            _require(a is None or b is None or a <= b, "筛选下限不能超过上限")


def _valuations(models):
    _require(type(models) is dict, "估值假设")
    for code, model in models.items():
        symbol(code)
        _require(type(model) is dict and model.get("method") in ("pe", "pb"), "估值方法")
        pe = model["method"] == "pe"
        keys = "growth margin shares pe" if pe else "roe payout pb"
        _shape(model, "method period " + keys, "估值参数")
        _require(_QUARTER.fullmatch(_text(model["period"], "估值基期")), "估值基期")
        v = {k: _number(model[k], "估值参数", allow_text=True) for k in keys.split()}
        _require(all(abs(x) < 1e10 for x in v.values()), "估值参数范围")
        _require(v[model["method"]] > 0, "估值倍数")
        if pe:
            _require(v["growth"] > -100 and v["margin"] > 0 and v["shares"] > 0, "市盈率假设")
        else:
            _require(0 <= v["payout"] <= 100 and (v["roe"] >= 0 or v["payout"] == 0), "分配率")
            _require(v["roe"] > -100, "期末每股净资产须为正")


def validate(data: dict) -> None:
    """Raise Invalid on any malformed part; never repair a backup silently."""
    _shape(
        data,
        "schema groups active peer positions notes rules valuations screens names",
        "字段",
        optional=("scenarios",),
    )
    _require(type(data["schema"]) is int and data["schema"] == 1, "格式版本")
    _groups(data)
    _positions(data["positions"])
    _notes(data["notes"])
    _rules(data["rules"])
    _screens(data["screens"])
    _valuations(data["valuations"])
    if "scenarios" in data:
        _require(type(data["scenarios"]) is dict, "估值情景")
        for code, slots in data["scenarios"].items():
            symbol(code)
            _shape(slots, "", "估值情景", optional=("low", "base", "high"))
            for model in slots.values():
                _valuations({code: model})
    _require(type(data["names"]) is dict, "证券名称")
    for code, name in data["names"].items():
        _code(code)
        _text(name, "证券名称")
