"""Hong Kong and US adapters. All dates are exchange or issuer local.

Keep symbol, exchange, reporting currency and price adjustment separate.
These functions have no persistent state; the main service owns caching.
"""

import html
import json
import re
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from urllib.parse import parse_qs, urlsplit

from .net import CN, Invalid, Unavailable, em, fetch, number, positive, request

INTER_INDEX = {
    "hkHSI": "恒生指数",
    "hkHSTECH": "恒生科技指数",
    "hkHSCEI": "恒生中国企业指数",
    "us.INX": "标普500",
    "us.IXIC": "纳斯达克综合",
    "us.DJI": "道琼斯工业",
}

_HKEX = "https://www1.hkexnews.hk"
_QT = "https://web.ifzq.gtimg.cn/appstock/app/"
_NASDAQ = "https://api.nasdaq.com/api/company/"
_US_EXCHANGES = {"OQ": "105", "N": "106", "AM": "107", "PS": "153"}


def valid(code: str) -> bool:
    return isinstance(code, str) and (
        code in INTER_INDEX or bool(re.fullmatch(r"hk[0-9]{5}|us[A-Z]{1,6}(?:\.[A-Z]{1,2})?", code))
    )


def _require(code):
    if not valid(code):
        raise Invalid("请输入港股五位代码或美股代码")


def _directory_us():
    content = request("https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqtraded.txt")
    rows = []
    for line in content.decode("utf-8-sig").splitlines():
        field = line.split("|")
        if len(field) < 8 or field[7] != "N":
            continue
        code = "us" + field[1]
        if valid(code) and field[2].strip():
            rows.append(dict(code=code, name=field[2].strip()))
    if not rows:
        raise Unavailable("Nasdaq 证券目录未返回记录")
    return rows


def _directory_hk():
    # Skip the warrant, CBBC and bond ranges. Chinese names are the exchange's
    # traditional characters; the remote search handles Simplified and pinyin.
    data = json.loads(request(_HKEX + "/ncms/script/eds/activestock_sehk_c.json"))
    rows = [
        dict(code="hk" + x["c"], name=x["n"])
        for x in data
        if re.fullmatch(r"(?:0[0-9]{4}|8[0-9]{4})", x["c"]) and x["n"]
    ]
    if not rows:
        raise Unavailable("港交所证券目录未返回记录")
    return rows


def directory() -> list[dict]:
    """Two authoritative search lists (listing does not imply data coverage)."""
    with ThreadPoolExecutor(max_workers=2) as pool:
        us = pool.submit(_directory_us)
        hk = pool.submit(_directory_hk)
        return hk.result() + us.result()


def _query(text):
    text = unicodedata.normalize("NFKC", text).strip()
    if not 1 <= len(text) <= 50 or not re.fullmatch(r"[\w. &/-]+", text):
        raise Invalid("请输入证券代码、公司简称或拼音")
    m = re.fullmatch(r"(?:hk)?([0-9]{1,5})(?:\.hk)?", text, flags=re.I)
    if m:
        return m.group(1).zfill(5)
    # Canonical symbols use usAAPL. Keep tickers like USO, USB and US intact.
    if re.fullmatch(r"us[A-Z]{1,6}(?:[.-][A-Z]{1,2})?", text):
        text = text[2:]
    return re.sub(r"(?i)\.us$", "", text).replace(".", "_").replace("-", "_").replace("/", "_")


def _search_em(term: str):
    d = fetch(
        "https://searchapi.eastmoney.com/api/suggest/get",
        params=dict(input=term, type=14, count=35),
        attempts=1,
        timeout=4,
    )
    results = []
    for row in d["QuotationCodeTable"]["Data"] or []:
        kind = row.get("Classify")
        if kind not in {"HK", "UsStock", "OTCBB"}:
            continue
        code = ("hk" if kind == "HK" else "us") + row["Code"].replace("_", ".").upper()
        if valid(code) and row.get("Name"):
            results.append(dict(code=code, name=row["Name"], py=(row.get("PinYin") or "").lower()))
    return results


def _search_qt(term: str):
    content = request(
        "https://smartbox.gtimg.cn/s3/",
        params=dict(q=term.replace("_", "."), t="all"),
        attempts=1,
        timeout=4,
    )
    match = re.fullmatch(r'\s*v_hint=("(?:[^"\\]|\\.)*");?\s*', content.decode("gb18030"))
    if not match:
        raise Unavailable("海外证券检索暂不可用")
    out = []
    for result in json.loads(match[1]).split("^"):
        fields = result.split("~")
        if len(fields) < 5 or fields[0] not in {"hk", "us"} or not fields[4].startswith("GP"):
            continue
        ticker = fields[1].rsplit(".", 1)[0] if fields[0] == "us" else fields[1]
        code = fields[0] + ticker.upper()
        if valid(code):
            out.append(dict(code=code, name=fields[2], py=fields[3]))
    return out


def search(query: str) -> list[dict]:
    term = _query(query)
    matches = [
        dict(code=k, name=v)
        for k, v in INTER_INDEX.items()
        if term.upper().lstrip("_") in (k[2:].lstrip("."), v) or term in v
    ]
    for source in (_search_em, _search_qt):
        try:
            rows = source(term)
            if rows:
                matches.extend(rows)
                break
        except (Unavailable, KeyError, TypeError, ValueError):
            if source == _search_qt and not matches:
                raise Unavailable("港美股搜索暂不可用，可按完整代码查询") from None
    return list({x["code"]: x for x in matches}.values())[:35]


def _market_quote(line, allowed):
    parts = re.fullmatch(r'v_([A-Za-z0-9.]+)="([^"]*)";?', line.strip())
    if not parts or parts[1] not in allowed:
        return None
    code = parts[1]
    f = parts[2].split("~")
    hk, index = code.startswith("hk"), code in INTER_INDEX
    if len(f) < (76 if hk else 46) or not f[1] or not positive(f[3]):
        return None
    if f[2] != code[2:] and not (not hk and f[2].rsplit(".", 1)[0] == code[2:]):
        return None
    try:
        asof = datetime.strptime(f[30].replace("/", "-"), "%Y-%m-%d %H:%M:%S")
    except ValueError:
        return None
    cur = f[75] if hk else f[35]
    if not re.fullmatch("[A-Z]{3}", cur):
        return None

    def cap(i):
        value = positive(f[i])
        return round(value * 1e8) if value and not index else None

    # HK PE at 39 is static. Field 57 is TTM, and 58 is P/B. US field 46 is
    # a company name, not P/B. Do not transpose Mainland column definitions.
    pe = number(f[57 if hk else 39])
    return dict(
        code=code,
        name=INTER_INDEX.get(code, f[1]),
        price=positive(f[3]),
        prev=positive(f[4]),
        open=positive(f[5]),
        high=positive(f[33]),
        low=positive(f[34]),
        change=number(f[31]),
        pct=number(f[32]),
        cap=cap(45),
        floatCap=cap(44),
        pe=pe if pe and not index else None,
        pb=positive(f[58]) if hk and not index else None,
        turnover=None if index else number(f[59 if hk else 38]),
        volume=None if index else number(f[36]),
        amount=None if index else number(f[37]),
        day=asof.date().isoformat(),
        time=asof.time().isoformat(),
        currency=cur,
        source="腾讯财经",
    ), f[2]


def _snapshot(codes):
    result = {}
    for start in range(0, len(codes), 100):
        group = codes[start : start + 100]
        data = request("https://qt.gtimg.cn/q=" + ",".join(group)).decode("gb18030")
        for line in data.splitlines():
            item = _market_quote(line, group)
            if item:
                result[item[0]["code"]] = item
    if codes and not result:
        raise Unavailable("暂无港美股报价，请检查代码或稍后刷新")
    return result


def quotes(codes: list[str]) -> list[dict]:
    for code in codes:
        _require(code)
    unique = list(dict.fromkeys(codes))
    result = _snapshot(unique)
    return [result[code][0] for code in unique if code in result]


def international_indices() -> list[dict]:
    return quotes(list(INTER_INDEX))


def _bar(day, opened, close, high, low, volume, amount):
    opened, close, high, low = map(number, (opened, close, high, low))
    if None in (opened, close, high, low) or min(opened, close) < low or max(opened, close) > high:
        return None
    date.fromisoformat(day)
    return dict(
        date=day,
        open=opened,
        close=close,
        high=high,
        low=low,
        volume=number(volume),
        amount=number(amount),
    )


def _qt_bars(code, symbol, adj):
    # The generic fqkline endpoint ignores qfq for non-mainland issues.
    fq = adj == "qfq" or code in INTER_INDEX
    endpoint = code[:2] + "fqkline/get" if fq else "kline/kline"
    param = f"{symbol},day,,,1300," + ("qfq" if fq else "")
    d = fetch(_QT + endpoint, params=dict(param=param))
    data = (d.get("data") or {}).get(symbol, {})
    rows = data.get("qfqday" if adj == "qfq" else "day") or []
    out = []
    for item in rows:
        # HK index volume is a turnover amount; never present it as shares.
        volume = item[5] if code not in INTER_INDEX else None
        amount = number(item[8]) if code.startswith("hk") and len(item) > 8 else None
        bar = _bar(*item[:5], volume, round(amount * 1e4, 2) if amount is not None else None)
        if bar:
            out.append(bar)
    return out


def _em_bars(code, symbol, adj):
    if code in INTER_INDEX:
        return []
    if code.startswith("hk"):
        secid = "116." + code[2:]
    else:
        exchange = _US_EXCHANGES.get(symbol.rsplit(".", 1)[-1])
        if exchange is None:
            return []
        secid = exchange + "." + code[2:].replace(".", "_")
    obj = fetch(
        "https://push2his.eastmoney.com/api/qt/stock/kline/get",
        params=dict(
            secid=secid,
            klt=101,
            fqt=int(adj == "qfq"),
            end=20500101,
            lmt=1300,
            fields1="f1,f2,f3,f4,f5,f6",
            fields2="f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61",
        ),
    )
    data = obj.get("data") or {}
    if data.get("code") != secid.partition(".")[2]:
        return []
    return [bar for item in data.get("klines") or [] if (bar := _bar(*item.split(",")[:7]))]


def bars(code: str, adjustment: str) -> dict:
    _require(code)
    if adjustment not in {"qfq", "raw"}:
        raise Invalid("价格口径仅支持前复权、不复权")
    if code in INTER_INDEX:
        adjustment = "raw"
    symbol = code
    if code.startswith("us") and code not in INTER_INDEX:
        # Bare usAAPL can yield just one current and one orphaned 2011 bar.
        # Resolve the exchange suffix from the current quote before requesting.
        suffix = _snapshot([code])[code][1]
        if not re.fullmatch(re.escape(code[2:]) + r"\.[A-Z]{1,4}", suffix):
            raise Unavailable("未能匹配交易所代码")
        symbol = "us" + suffix
    for source, handler in (("腾讯财经", _qt_bars), ("东方财富", _em_bars)):
        try:
            data = handler(code, symbol, adjustment)
            if data and all(a["date"] < b["date"] for a, b in zip(data, data[1:], strict=False)):
                return dict(source=source, adjustment=adjustment, rows=data)
        except (Unavailable, KeyError, TypeError, IndexError, ValueError):
            continue
    raise Unavailable("暂时无法取得该口径的日线，可切换复权方式或稍后重试")


# Announcement URLs are link targets only. Never fetch documents automatically.
def _clean(value):
    return html.unescape(re.sub(r"<[^>]*>", " ", value or "")).strip()


def _hk_filings(ticker):
    params = dict(callback="callback", lang="ZH", type="A", name=ticker, market="SEHK")
    content = request(_HKEX + "/search/prefix.do", params=params, timeout=5, attempts=1).decode()
    match = re.fullmatch(r"\s*callback\((\{.*\})\);\s*", content, flags=re.S)
    if not match:
        raise Unavailable("港交所公司检索服务暂不可用")
    candidates = json.loads(match[1]).get("stockInfo", [])
    key = next((x["stockId"] for x in candidates if x["code"] == ticker), None)
    if not key:
        return []
    today = datetime.now(CN).date()
    d = fetch(
        _HKEX + "/search/titleSearchServlet.do",
        params=dict(
            sortDir=0,
            sortByOptions="DateTime",
            category=0,
            market="SEHK",
            stockId=key,
            documentType=-1,
            fromDate=(today - timedelta(days=395)).strftime("%Y%m%d"),
            toDate=today.strftime("%Y%m%d"),
            title="",
            searchType=1,
            t1code=-2,
            t2Gcode=-2,
            t2code=-2,
            lang="zh",
            rowRange=100,
        ),
        timeout=6,
        attempts=1,
    )
    out = []
    for row in json.loads(d["result"]):
        path = row.get("FILE_LINK", "")
        if ".." in path or not re.fullmatch(
            r"/listedco/listconews/[A-Za-z0-9_/.-]+\.pdf", path, flags=re.I
        ):
            continue
        if ticker not in re.findall(r"\b[0-9]{5}\b", _clean(row["STOCK_CODE"])):
            continue
        dt = datetime.strptime(row["DATE_TIME"], "%d/%m/%Y %H:%M")
        title = _clean(row["TITLE"])
        topic = _clean(row.get("LONG_TEXT"))
        important = bool(
            re.search("業績|報告書|年報|中期報告|盈利|內幕消息|交易|股息|通函", title + " " + topic)
        )
        out.append(
            dict(
                day=dt.date().isoformat(),
                type=topic[:100],
                title=title,
                url=_HKEX + path,
                important=important,
            )
        )
    return out


_FORMS = {
    "10-K": "年度报告",
    "10-Q": "季度报告",
    "8-K": "重大事项报告",
    "20-F": "境外发行人年度报告",
    "40-F": "加拿大公司年度报告",
    "6-K": "境外发行人公告",
    "DEF 14A": "股东大会委托书",
    "SCHEDULE 13D": "大额持股披露",
    "SCHEDULE 13G": "机构持股披露",
    "13F-HR": "机构持仓报告",
    "3": "首次持股披露",
    "4": "持股变动",
    "144": "拟出售证券",
    "S-8": "股权激励证券注册",
}
_MAJOR = {"10-K", "10-Q", "8-K", "20-F", "40-F", "6-K", "DEF 14A", "NT 10-Q", "NT 10-K"}


def _us_filings(ticker):
    data = (
        fetch(
            _NASDAQ + ticker + "/sec-filings",
            params=dict(limit=100, offset=0, sortColumn="filed", sortOrder="desc"),
            attempts=1,
            timeout=6,
        ).get("data")
        or {}
    )
    if data.get("symbol", "").replace("/", ".").replace("-", ".") != ticker:
        return []
    out = []
    for row in data.get("rows") or []:
        url = (row.get("view") or {}).get("htmlLink") or ""
        parts = urlsplit(url)
        if (parts.scheme, parts.netloc, parts.path) != (
            "https",
            "app.quotemedia.com",
            "/data/downloadFiling",
        ):
            continue
        form = row["formType"]
        base = form.removesuffix("/A")
        fields = parse_qs(parts.query)
        if fields.get("symbol", [ticker])[0].replace("/", ".").replace("-", ".") != ticker:
            continue
        title = _FORMS.get(base) or fields.get("formDescription", [form])[0]
        if form.endswith("/A"):
            title += "（修订）"
        period = row.get("period") or ""
        if period and period != "N/A":
            title += " · " + period
        if row.get("reportingOwner") and base in {"3", "4", "144"}:
            title += " · " + row["reportingOwner"]
        dt = datetime.strptime(row["filed"], "%m/%d/%Y")
        out.append(
            dict(day=dt.date().isoformat(), type=form, title=title, url=url, important=base in _MAJOR)
        )
    return out


def _profile(ticker, market):
    rows, _ = em("RPT_" + market + "F10_INFO_ORGPROFILE", f'(SECURITY_CODE="{ticker}")', n=1)
    profile = next((row for row in rows if row["SECURITY_CODE"] == ticker), {})
    return dict(
        name=profile.get("ORG_NAME"),
        english=profile.get("ORG_EN_ABBR"),
        industry=profile.get("BELONG_INDUSTRY"),
        isin=profile.get("ISIN_CODE"),
    )


# Use statement-level denominations. The aggregate HK indicator feed can
# report HKD for a CNY or USD statement. Prefer the total revenue line in
# each report. Tencent's 营业额 excludes "Others", part of reported revenue.
_INCOME = {
    "revenue": ("营运收入", "营业收入", "收入总额", "经营收入总额", "营业额"),
    "interest": ("净利息收入",),
    "gross": ("毛利",),
    "research": ("研发费用",),
    "operating": ("营业利润", "经营溢利"),
    "pretax": ("持续经营税前利润", "除税前溢利"),
    "profit": ("归属于母公司股东净利润", "股东应占溢利"),
    "eps": ("摊薄每股收益-普通股", "每股摊薄盈利"),
}
_BALANCE = {
    "assets": ("总资产",),
    "liabilities": ("总负债",),
    "equity": ("归属于母公司股东权益", "股东权益"),
    "inventory": ("存货",),
    "receivables": ("应收账款", "应收帐款", "应收账款净额", "应收贸易账款"),
    "cash": ("现金及现金等价物", "现金及等价物", "现金及现金等价物余额"),
}
_CASH = {
    "cfo": ("经营活动产生的现金流量净额", "经营业务现金净额"),
    "cfi": ("投资活动产生的现金流量净额", "投资业务现金净额"),
    "cff": ("筹资活动产生的现金流量净额", "融资业务现金净额"),
    "fixed": ("购买固定资产", "购建固定资产"),
    "buyback": ("回购股份",),
    "dividend": ("股息支付", "已付股息(融资)"),
}
_STATEMENTS = {
    "income": ("F10_FN_INCOME", _INCOME),
    "balance": ("F10_FN_BALANCE", _BALANCE),
    "cashflow": ("SK_FN_CASHFLOW", _CASH),
}
_YTD = ("Q1", "Q6", "Q9", "FY")
_QUARTER = ("Q1", "Q2", "Q3", "Q4")
_PERIOD = r"([0-9]{4})/(Q[123469]|FY)"
_SERVICE_ERRORS = (Unavailable, ValueError, KeyError, IndexError, TypeError, AttributeError)


def _statement(ticker, market, kind):
    suffix, aliases = _STATEMENTS[kind]
    items = ",".join(f'"{name}"' for values in aliases.values() for name in values)
    report = "RPT_" + market + suffix
    condition = f'(SECURITY_CODE="{ticker}")(ITEM_NAME in ({items}))'
    data, count = em(report, condition, n=500, sort="REPORT_DATE")
    # The last period on a full page may be truncated in the middle of a statement.
    if data and count > len(data):
        cutoff = data[-1]["REPORT_DATE"]
        data = [x for x in data if x["REPORT_DATE"] != cutoff]
    return data


def _iso(value):
    try:
        return date.fromisoformat((value or "")[:10]).isoformat()
    except ValueError:
        return None


def _periods(ticker, statements):
    """Join by exchange ticker, legal period end, fiscal slot and currency.

    Flow periods are keyed by the actual start date too. Never join a US
    fourth quarter with the full year, even when their end dates coincide.
    """
    groups = {}
    for kind, rows in statements.items():
        for row in rows:
            p = row.get("REPORT") or ""
            if row.get("SECURITY_CODE") != ticker or not re.fullmatch(_PERIOD, p):
                continue
            day = _iso(row.get("REPORT_DATE"))
            start = _iso(row.get("START_DATE"))
            currency = row.get("CURRENCY_ABBR") or row.get("CURRENCY_CODE")
            if not day or not re.fullmatch("[A-Z]{3}", currency or ""):
                continue
            if kind != "balance" and (not start or start > day):
                continue
            item = row["ITEM_NAME"]
            value = number(row.get("AMOUNT"))
            if value is None:
                continue
            # Preserve same-date conflicts as missing facts, not "latest" values.
            key = (day, p if kind != "balance" else "", currency, start if kind != "balance" else None)
            group = groups.setdefault(key, dict(standards=set(), values={}))
            group["standards"].add(row.get("ACCOUNT_STANDARD"))
            group["values"].setdefault(item, set()).add(value)
    periods = []
    for (day, p, currency, start), group in groups.items():
        if not p or len(group["standards"]) != 1:
            continue
        standard = next(iter(group["standards"]))
        values = dict(group["values"])
        balance = groups.get((day, "", currency, None))
        if balance and balance["standards"] == group["standards"]:
            values.update(balance["values"])
        data = {}
        labels = {}
        for key, aliases in (_INCOME | _BALANCE | _CASH).items():
            if key == "eps" and "_" in ticker:
                # Some class B pages carry per-share values on a class A basis.
                continue
            for item in aliases:
                raw = values.get(item)
                if raw:
                    if len(raw) == 1:
                        data[key] = next(iter(raw))
                        labels[key] = item
                    break
        if not (_INCOME.keys() | _CASH.keys()) & data.keys():
            continue
        periods.append(
            dict(
                period=p,
                start=start,
                end=day,
                currency=currency,
                standard=standard,
                values=data,
                labels=labels,
                derived=None,
            )
        )
    return periods


def _one(rows, period, currency):
    matches = [r for r in rows if r["period"] == period and r["currency"] == currency]
    return matches[0] if len(matches) == 1 else None


def _days(start, end):
    return (date.fromisoformat(end) - date.fromisoformat(start)).days


def _quarters(periods):
    """Prefer reported standalone periods. Only derive from adjacent cumulatives."""
    result = []
    for current in periods:
        year, suffix = current["period"].split("/")
        if suffix not in _YTD[1:] or not current["standard"]:
            continue
        if _one(periods, current["period"], current["currency"]) is None:
            continue
        ordinal = _YTD.index(suffix)
        current_q = year + "/" + _QUARTER[ordinal]
        if any(row["period"] == current_q for row in periods):
            continue
        prior = _one(periods, year + "/" + _YTD[ordinal - 1], current["currency"])
        if (
            not prior
            or prior["start"] != current["start"]
            or prior["standard"] != current["standard"]
            or not 70 <= _days(prior["end"], current["end"]) <= 110
        ):
            continue
        data = {}
        labels = {}
        for key, value in current["values"].items():
            label = current["labels"][key]
            if key in _BALANCE:
                data[key] = value
            elif key != "eps" and prior["labels"].get(key) == label:
                data[key] = value - prior["values"][key]
            else:
                continue
            labels[key] = label
        if data.keys() & (_INCOME.keys() | _CASH.keys()):
            start = (date.fromisoformat(prior["end"]) + timedelta(days=1)).isoformat()
            result.append(
                {
                    **current,
                    "period": current_q,
                    "start": start,
                    "labels": labels,
                    "values": data,
                    "derived": [current["period"], prior["period"]],
                }
            )
    return result


def _ratios(rows):
    for row in rows:
        values = row["values"]
        labels = row["labels"]
        year, period = row["period"].split("/")
        prev = _one(rows, f"{int(year) - 1}/{period}", row["currency"])
        if (
            prev
            and row["standard"]
            and prev["standard"] == row["standard"]
            and 350 <= _days(prev["end"], row["end"]) <= 380
            and 350 <= _days(prev["start"], row["start"]) <= 380
        ):
            for key in ("revenue", "profit", "cfo"):
                base = prev["values"].get(key)
                if base and base > 0 and key in values and labels[key] == prev["labels"].get(key):
                    values[key + "YoY"] = 100 * (values[key] / base - 1)
                    labels[key + "YoY"] = labels[key] + " ÷ " + prev["period"] + " 同科目 − 1"
        for key, numer, denom in (
            ("grossMargin", "gross", "revenue"),
            ("netMargin", "profit", "revenue"),
            ("leverage", "liabilities", "assets"),
        ):
            if numer in values and (values.get(denom) or 0) > 0:
                values[key] = values[numer] / values[denom] * 100
                labels[key] = labels[numer] + " ÷ " + labels[denom]
        if (
            "cfo" in values
            and "fixed" in values
            and values["fixed"] <= 0
            and labels.get("revenue") not in {"收入总额", "经营收入总额"}
        ):
            values["cashAfterFixed"] = values["cfo"] + values["fixed"]
            labels["cashAfterFixed"] = labels["cfo"] + " + " + labels["fixed"] + "（负数）"


def overview(code: str) -> dict:
    _require(code)
    if code in INTER_INDEX:
        raise Invalid("指数无公司财务报表")
    ticker = code[2:].replace(".", "_")
    market = code[:2].upper()
    hk = market == "HK"
    warnings = []
    profile = {}
    filings = []
    statement_data = {}
    names = {"income": "利润表", "balance": "资产负债表", "cashflow": "现金流量表"}
    with ThreadPoolExecutor(max_workers=4) as pool:
        filing = pool.submit(_hk_filings if hk else _us_filings, code[2:])
        statements = {k: pool.submit(_statement, ticker, market, k) for k in _STATEMENTS}
        info = pool.submit(_profile, ticker, market)
        for kind, future in statements.items():
            try:
                statement_data[kind] = future.result()
            except _SERVICE_ERRORS:
                warnings.append(names[kind] + "暂不可用")
        try:
            filings = filing.result()
        except _SERVICE_ERRORS:
            warnings.append("公告服务暂不可用")
        try:
            profile = info.result()
        except _SERVICE_ERRORS:
            warnings.append("公司资料暂不可用")
    periods = _periods(ticker, statement_data)
    periods.extend(_quarters(periods))
    _ratios(periods)
    periods.sort(key=lambda x: (x["end"], x["period"].split("/")[1] in _YTD), reverse=True)
    if warnings and not (periods or filings):
        raise Unavailable("暂时无法取得境外报表及公告，请稍后刷新")
    profile["url"] = f"https://quote.eastmoney.com/{code[:2]}/{ticker}.html"
    filing_link = (
        _HKEX + "/search/titlesearch.xhtml?lang=zh"
        if hk
        else "https://www.sec.gov/edgar/browse/?CIK=" + code[2:].replace(".", "-")
    )
    return dict(
        code=code,
        profile=profile,
        rows=periods[:55],
        filings=filings,
        warnings=warnings,
        source="东方财富",
        filingSource="港交所披露易" if hk else "Nasdaq · QuoteMedia",
        filingLink=filing_link,
        reports={k: "RPT_" + market + v[0] for k, v in _STATEMENTS.items()},
    )


def _hk_minutes(code):
    # Unlike generic minute lists, the exchange-specific day schedule does
    # not invent a flat 13:00–16:00 session on HK half trading days.
    secid = {"hkHSI": "100.HSI", "hkHSCEI": "100.HSCEI"}.get(code)
    if secid is None:
        if code in INTER_INDEX:
            return None
        secid = "116." + code[2:]
    d = fetch(
        "https://push2his.eastmoney.com/api/qt/stock/trends2/get",
        params=dict(
            secid=secid,
            ndays=1,
            fields1="f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13,f14,f17",
            fields2="f51,f52,f53,f54,f55,f56,f57,f58",
        ),
        timeout=4,
        attempts=1,
    )
    data = d.get("data") or {}
    if str(data.get("code", "")) != secid.split(".", 1)[1]:
        return None
    points = {}
    day = None
    for line in data.get("trends", []):
        parts = line.split(",")
        dt = datetime.strptime(parts[0], "%Y-%m-%d %H:%M")
        t = dt.strftime("%H:%M")
        price = positive(parts[2])
        if not price or t < "09:30" or t > "16:10":
            continue
        if day is not None and day != dt.date().isoformat():
            return None
        day = dt.date().isoformat()
        volume = number(parts[5]) if code not in INTER_INDEX else None
        points[t] = dict(time=t, price=price, volume=volume)
    if points:
        return dict(day=day, source="东方财富", rows=[points[k] for k in sorted(points)])
    return None


def minutes(code: str) -> dict:
    """Regular session in exchange wall time; volumes in shares per minute."""
    _require(code)
    hk = code.startswith("hk")
    if hk:
        try:
            direct = _hk_minutes(code)
            if direct:
                return direct
        except _SERVICE_ERRORS:
            pass
    url = _QT + ("minute/query" if hk else "usMinute/query")
    data = fetch(url, params={"code": code})
    raw = ((data.get("data") or {}).get(code) or {}).get("data") or {}
    today = _iso(raw.get("date"))
    if not today:
        raise Unavailable("该证券暂无有效分时行情")
    points = {}
    for line in raw.get("data") or []:
        cells = line.split()
        if len(cells) < 3:
            continue
        t = cells[0]
        price = positive(cells[1])
        volume = number(cells[2])
        if not re.fullmatch(r"[0-9]{2}[0-5][0-9]", t) or t < "0930" or t > "1610" or not price:
            continue
        points[t] = (price, volume)
    if not points:
        raise Unavailable("该证券暂无有效分时行情")
    # On a half day, Tencent can pad all afternoon timestamps with the
    # identical 12:00 price *and* turnover. Suppress this non-trading tail.
    if hk and "1200" in points and all(points[k] == points["1200"] for k in points if k > "1200"):
        points = {k: v for k, v in points.items() if k <= "1200"}
    rows = []
    previous = 0
    for t, (price, volume) in sorted(points.items()):
        step = None
        if code not in INTER_INDEX and volume is not None and volume >= previous:
            step = volume - previous
            previous = volume
        rows.append(dict(time=t[:2] + ":" + t[2:], price=price, volume=step))
    return dict(day=today, source="腾讯财经", rows=rows)
