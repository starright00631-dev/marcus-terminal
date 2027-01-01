"""Daily sovereign curves, indicative exchange rates and Chinese monthly series.

Returns flat, chronological rows suitable for both the chart and the CSV interface.
Never carry a missing leg across dates or silently replace the FX methodology.
"""

import csv
import io
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime

from .net import CN, Invalid, Unavailable, em, fetch, number, positive, request

_EM = "https://data.eastmoney.com/cjsj/"
_TENORS = {
    "cn2": "EMM00588704",
    "cn5": "EMM00166462",
    "cn10": "EMM00166466",
    "cn30": "EMM00166469",
    "us2": "EMG00001306",
    "us5": "EMG00001308",
    "us10": "EMG00001310",
    "us30": "EMG00001312",
}
_MONTHLY = {
    "CPI": ("居民消费价格", "cpi", {"cpi": "NATIONAL_SAME", "cpiMoM": "NATIONAL_SEQUENTIAL"}),
    "PPI": ("工业生产者出厂价格", "ppi", {"ppi": "BASE_SAME"}),
    "PMI": ("采购经理指数", "pmi", {"pmi": "MAKE_INDEX", "nonManufacturing": "NMAKE_INDEX"}),
    "CURRENCY_SUPPLY": ("货币供应量", "hbgyl", {"m2": "BASIC_CURRENCY_SAME"}),
}
_FX_LEGS = {"usdCad": "FXUSDCAD", "cnyCad": "FXCNYCAD", "hkdCad": "FXHKDCAD"}
_FX_PAIRS = {
    "usdCny": ("usdCad", "cnyCad"),
    "usdHkd": ("usdCad", "hkdCad"),
    "hkdCny": ("hkdCad", "cnyCad"),
}
_ERRORS = (Unavailable, KeyError, TypeError, ValueError, AttributeError, IndexError)


def _day(value):
    try:
        raw = value[:10]
        out = date.fromisoformat(raw)
        if raw == out.isoformat() and out <= datetime.now(CN).date():
            return raw
    except (TypeError, ValueError):
        pass
    return None


def _start():
    return f"{datetime.now(CN).year - 6}-01-01"


def _ordered(data):
    if not data:
        raise Unavailable("数据源本次未提供有效观测值")
    return [dict(date=d, **data[d]) for d in sorted(data)]


def _add(data, day, row):
    if day in data and data[day] != row:
        raise Unavailable("同一日期出现互相冲突的数据")
    data[day] = row


def _bp(longer, shorter):
    if longer is None or shorter is None:
        return None
    return round((longer - shorter) * 100, 6)


def _yield_row(raw):
    row = {k: number(raw.get(src)) for k, src in _TENORS.items()}
    if all(v is None for v in row.values()):
        return None
    # Recompute from like-dated component yields, retaining 4 decimals in CN.
    row["cnSlope"] = _bp(row["cn10"], row["cn2"])
    row["usSlope"] = _bp(row["us10"], row["us2"])
    row["gap10"] = _bp(row["cn10"], row["us10"])
    row["gap2"] = _bp(row["cn2"], row["us2"])
    return row


def rates() -> dict:
    """Up to 1,500 dated rows. Yield levels in percent, differences in bp."""
    data = {}
    warnings = []
    fields = "SOLAR_DATE," + ",".join(_TENORS.values())
    oldest = ""
    for _ in range(3):
        # Date cursor avoids shifting page boundaries as a new observation arrives.
        condition = f"(SOLAR_DATE<'{oldest}')" if oldest else ""
        try:
            rows, count = em(
                "RPTA_WEB_TREASURYYIELD", condition, fields=fields, n=500, sort="SOLAR_DATE"
            )
        except _ERRORS as exc:
            if not data:
                raise Unavailable("中美国债收益率暂不可用") from exc
            warnings.append("早期收益率历史暂不可用，已显示可取得的日期")
            break
        batch = {}
        for raw in rows:
            day = _day(raw.get("SOLAR_DATE"))
            if day and (not oldest or day < oldest) and (row := _yield_row(raw)):
                _add(batch, day, row)
        if not batch:
            if count:
                warnings.append("收益率来源缺少有效日期或期限字段")
            break
        data.update(batch)
        oldest = min(batch)
        if len(rows) >= count or len(rows) < 500:
            break
    return dict(
        source="东方财富 · 中国债券信息网 / 美联储",
        links={
            "中美国债收益率": _EM + "zmgzsyl.html",
            "美国财政部": "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=yield",
        },
        rows=_ordered(data),
        warnings=warnings,
    )


def _month_table(key):
    title, _, fields = _MONTHLY[key]
    rows, _ = em(
        "RPT_ECONOMY_" + key,
        "",
        fields="REPORT_DATE," + ",".join(fields.values()),
        n=180,
        sort="REPORT_DATE",
    )
    data = {}
    for raw in rows:
        day = _day(raw.get("REPORT_DATE"))
        if not day:
            continue
        row = {k: number(raw.get(src)) for k, src in fields.items()}
        if any(v is not None for v in row.values()):
            _add(data, day[:7], row)
    if not data:
        raise Unavailable(title + "暂无可用数据")
    return data


def indicators() -> dict:
    """Month is the economic reference month, not a release date."""
    data = {}
    warnings = []
    empty = {k: None for _, _, fields in _MONTHLY.values() for k in fields}
    with ThreadPoolExecutor(max_workers=2) as pool:
        jobs = {k: pool.submit(_month_table, k) for k in _MONTHLY}
        for key, job in jobs.items():
            try:
                table = job.result()
            except _ERRORS:
                warnings.append(_MONTHLY[key][0] + "暂不可用")
                continue
            for month, row in table.items():
                data.setdefault(month, empty.copy()).update(row)
    return dict(
        source="东方财富 · 中国宏观经济数据",
        links={title: _EM + page + ".html" for title, page, _ in _MONTHLY.values()},
        rows=_ordered(data),
        warnings=warnings,
    )


def _fx():
    """Indicative crosses of daily Bank of Canada averages, quoted as CAD per unit.

    Dividing two published averages is subject to rounding and time aggregation.
    Retain the three original legs for checking the calculation.
    """
    data = {}
    path = "https://www.bankofcanada.ca/valet/observations/" + ",".join(_FX_LEGS.values()) + "/json"
    obj = fetch(path, params={"start_date": _start()}, timeout=8, limit=1_500_000)
    series = obj.get("seriesDetail") or {}
    for code in _FX_LEGS.values():
        if (series.get(code) or {}).get("label") != code[2:5] + "/CAD":
            raise Unavailable("加拿大央行汇率币种无法核实")
    for raw in obj.get("observations") or []:
        day = _day(raw.get("d"))
        if not day:
            continue
        row = {k: positive((raw.get(src) or {}).get("v")) for k, src in _FX_LEGS.items()}
        for k, (left, right) in _FX_PAIRS.items():
            a, b = row[left], row[right]
            row[k] = number(a / b) if a and b else None
        if any(row[k] is not None for k in _FX_PAIRS):
            _add(data, day, row)
    return dict(
        source="加拿大央行 · 日均汇率交叉计算",
        links={
            "汇率原表": "https://www.bankofcanada.ca/rates/exchange/daily-exchange-rates/",
            "计算口径": "https://www.bankofcanada.ca/rates/exchange/background-information-on-foreign-exchange-rates/",
        },
        rows=_ordered(data),
        warnings=[],
    )


def _dexchus():
    """NY noon reference rate, with separate dates and a different release lag."""
    payload = request(
        "https://fred.stlouisfed.org/graph/fredgraph.csv",
        params={"id": "DEXCHUS", "cosd": _start()},
        timeout=8,
        limit=200_000,
    )
    reader = csv.DictReader(io.StringIO(payload.decode("utf-8-sig")))
    if reader.fieldnames != ["observation_date", "DEXCHUS"]:
        raise Unavailable("美联储汇率表结构无法核实")
    data = {}
    for raw in reader:
        day = _day(raw["observation_date"])
        usd_cny = positive(raw["DEXCHUS"])
        if day and usd_cny is not None:
            _add(data, day, {"usdCny": usd_cny})
    return dict(
        source="美联储 H.10 · FRED DEXCHUS",
        links={"纽约午间汇率": "https://fred.stlouisfed.org/series/DEXCHUS"},
        rows=_ordered(data),
        warnings=[],
    )


def indicator(key: str) -> dict:
    """Load the selected reference FX series. Quotes are not trading prices."""
    if key not in ("fx", "dexchus"):
        raise Invalid("暂不支持该汇率序列")
    try:
        return _fx() if key == "fx" else _dexchus()
    except (KeyError, TypeError, ValueError, AttributeError, csv.Error) as exc:
        raise Unavailable("汇率来源返回了无效数据") from exc
