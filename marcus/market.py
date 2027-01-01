"""Mainland instrument directory, price feeds and cross-sectional fundamentals."""

import json
import re
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from math import ceil

from .net import CN, INDEX, Invalid, Unavailable, em, fetch, number, positive, request, secid, symbol

EM_QUOTE = "https://push2.eastmoney.com/api/qt/ulist.np/get"
EM_HISTORY = "https://push2his.eastmoney.com/api/qt/stock/kline/get"
EM_FIELDS = "f2,f3,f4,f5,f6,f8,f12,f13,f14,f15,f16,f17,f18,f20,f21,f23,f115,f124,f297"
FACTOR_FIELDS = (
    "SECURITY_CODE,SECUCODE,REPORTDATE,BOARD_NAME,NOTICE_DATE,WEIGHTAVG_ROE,"
    "TOTAL_OPERATE_INCOME,PARENT_NETPROFIT,YSTZ,SJLTZ,BASIC_EPS,BPS,MGJYXJJE,"
    "XSMLL,SECURITY_NAME_ABBR,TRADE_MARKET,UPDATE_DATE"
)


def normalize(text):
    return "".join(unicodedata.normalize("NFKC", str(text or "")).split())


def directory():
    stocks = fetch("https://www.cninfo.com.cn/new/data/szse_stock.json")["stockList"]
    result = {}
    for row in stocks:
        code = row["code"]
        if row.get("category") not in ("A股", "CDR") or not re.fullmatch(
            r"(?:[036]\d{5}|92\d{4})", code
        ):
            continue
        result[code] = dict(
            code=code,
            name=normalize(row["zwjc"]),
            py=normalize(row["pinyin"]).lower(),
            org=row["orgId"],
        )
    if len(result) < 4500:
        raise Unavailable("巨潮证券名录不完整")
    return list(result.values())


def _record(rows, row):
    """Prefer valid prices, then the newest provider timestamp for a ticker."""

    def rank(item):
        return item["price"] is not None, item["day"], item["time"]

    existing = rows.get(row["code"])
    if not existing or rank(row) > rank(existing):
        rows[row["code"]] = row


def parse_qq(raw, codes):
    lookup = {symbol(c, index=True): c for c in codes}
    result = {}
    for token, payload in re.findall(r'v_([a-z0-9]+)="([^"]*)"', raw):
        if token not in lookup:
            continue
        f = payload.split("~")
        if len(f) < 47 or not f[1] or f[2] != token[2:]:
            continue
        try:
            stamp = datetime.strptime(f[30], "%Y%m%d%H%M%S")
        except ValueError:
            continue
        code = lookup[token]

        def value(i, mult=1, fields=f):
            x = number(fields[i])
            return None if x is None else round(x * mult, 5)

        price = positive(f[3])
        volume = value(6, 100)
        # The value after the second slash is yuan; f[37] is rounded in ten-thousands.
        amount = number(f[35].split("/")[2]) if f[35].count("/") == 2 else None
        if amount is None:
            amount = value(37, 10000)
        row = dict(
            code=code,
            name=normalize(f[1]),
            source="腾讯证券",
            currency="CNY",
            day=stamp.date().isoformat(),
            time=stamp.strftime("%H:%M:%S"),
            price=price,
            change=value(31) if price else None,
            pct=value(32) if price else None,
            prev=positive(f[4]),
            open=positive(f[5]),
            high=positive(f[33]),
            low=positive(f[34]),
            volume=volume,
            amount=amount,
            turnover=value(38),
            pe=value(39),
            pb=value(46),
            cap=value(45, 1e8),
            floatCap=value(44, 1e8),
        )
        _record(result, row)
    return list(result.values())


def em_quotes(codes):
    keys = {secid(c): c for c in codes}
    response = fetch(EM_QUOTE, params=dict(secids=",".join(keys), fltt=2, invt=2, fields=EM_FIELDS))
    rows = {}
    for r in (response.get("data") or {}).get("diff") or []:
        if not isinstance(r, dict):
            continue
        code = keys.get(f"{r.get('f13')}.{r.get('f12')}")
        ts = positive(r.get("f124"))
        if not code or not ts or not normalize(r.get("f14")):
            continue
        try:
            dt = datetime.fromtimestamp(ts, CN)
        except (ValueError, OverflowError, OSError):
            continue
        price = positive(r.get("f2"))
        volume = number(r.get("f5"))
        _record(
            rows,
            dict(
                code=code,
                name=normalize(r["f14"]),
                source="东方财富",
                currency="CNY",
                day=dt.date().isoformat(),
                time=dt.strftime("%H:%M:%S"),
                price=price,
                volume=None if volume is None else volume * 100,
                change=number(r.get("f4")) if price else None,
                pct=number(r.get("f3")) if price else None,
                prev=positive(r.get("f18")),
                open=positive(r.get("f17")),
                high=positive(r.get("f15")),
                low=positive(r.get("f16")),
                **{
                    k: number(r.get(f))
                    for k, f in dict(
                        amount="f6",
                        turnover="f8",
                        pe="f115",
                        pb="f23",
                        cap="f20",
                        floatCap="f21",
                    ).items()
                },
            ),
        )
    return list(rows.values())


def quotes(codes):
    ids = ",".join(symbol(c, index=True) for c in codes)
    try:
        raw = request("https://qt.gtimg.cn/q=" + ids, timeout=5).decode("gb18030", "replace")
        rows = parse_qq(raw, codes)
    except Unavailable:
        rows = []
    if not rows:
        rows = em_quotes(codes)
    elif len(rows) < len(codes) and len(codes) <= 80:
        # Fill only the missing symbols. Directory batches also contain delisted firms.
        found = {r["code"] for r in rows}
        try:
            rows.extend(em_quotes([c for c in codes if c not in found]))
        except (Unavailable, KeyError, TypeError, ValueError):
            pass
    if not rows:
        raise Unavailable("未收到有效报价")
    return rows


def snapshot(stocks):
    codes = [s["code"] for s in stocks]
    batches = [codes[i : i + 250] for i in range(0, len(codes), 250)]

    def read(block):
        try:
            return quotes(block)
        except Unavailable:
            return []

    with ThreadPoolExecutor(3) as pool:
        rows = [row for group in pool.map(read, batches) for row in group]
    if len(rows) < len(codes) * 0.83:
        raise Unavailable("本次行情返回不足，请稍后重试")
    # CNINFO also contains historic and suspended listings. Keep only the modal
    # exchange session's valid prices in breadth, sector ranks & market filters.
    from collections import Counter

    counts = Counter(r["day"] for r in rows if r["price"])
    if not counts:
        raise Unavailable("暂无有效成交价")
    day = counts.most_common(1)[0][0]
    valid = [r for r in rows if r["day"] == day and r["price"] and r["volume"] and r["volume"] > 0]
    if len(valid) < len(codes) * 0.78:
        raise Unavailable("当前交易日的成交覆盖不足，稍后再试")
    return dict(day=day, total=len(stocks), received=len(rows), rows=valid)


def factors(period="latest"):
    if period != "latest" and not re.fullmatch(r"20\d\d-(03-31|06-30|09-30|12-31)", period):
        raise Invalid("报告期无效")
    date_filter = '(ISNEW="1")' if period == "latest" else f"(REPORTDATE='{period}')"
    condition = date_filter + '(SECURITY_TYPE_CODE in ("058001001","058001008"))'

    def load(page):
        return em(
            "RPT_LICO_FN_CPD",
            condition,
            n=500,
            fields=FACTOR_FIELDS,
            page=page,
            sort="SECURITY_CODE",
            asc=True,
        )

    data, count = load(1)
    if count > 15000 or not data:
        raise Unavailable("暂无该报告期财务数据")
    if len(data) < count:
        with ThreadPoolExecutor(3) as pool:
            for group, _ in pool.map(load, range(2, ceil(count / len(data)) + 1)):
                data.extend(group)
    result = {}
    for r in data:
        code = r["SECURITY_CODE"]
        if not re.fullmatch(r"(?:[036]\d{5}|92\d{4})", code):
            continue
        date = r["REPORTDATE"][:10]
        if period != "latest" and date != period:
            raise Unavailable("报告期与请求不符")
        if code in result and date <= result[code]["period"]:
            continue
        result[code] = dict(
            code=code,
            name=normalize(r["SECURITY_NAME_ABBR"]),
            period=date,
            filed=(r.get("NOTICE_DATE") or "")[:10],
            updated=(r.get("UPDATE_DATE") or "")[:10],
            sector=r.get("BOARD_NAME") or "未分类",
            board=r.get("TRADE_MARKET") or "",
            **{
                key: number(r.get(source))
                for key, source in dict(
                    roe="WEIGHTAVG_ROE",
                    revenue="TOTAL_OPERATE_INCOME",
                    profit="PARENT_NETPROFIT",
                    revenueYoY="YSTZ",
                    profitYoY="SJLTZ",
                    eps="BASIC_EPS",
                    bps="BPS",
                    cashPS="MGJYXJJE",
                    gross="XSMLL",
                ).items()
            },
        )
    if len(data) < count * 0.99 or len(result) < count * 0.97:
        raise Unavailable("财务列表不完整，暂不覆盖上一次结果")
    return {
        "rows": list(result.values()),
        "total": count,
        "period": period,
        "source": "东方财富 · 业绩报表",
    }


def profile(code):
    rows, _ = em("RPT_F10_BASIC_ORGINFO", f'(SECURITY_CODE="{code}")', n=1)
    if not rows or rows[0].get("SECURITY_CODE") != code:
        raise Unavailable("公司资料暂缺")
    r = rows[0]
    return dict(
        name=r.get("ORG_NAME"),
        business=r.get("MAIN_BUSINESS"),
        sector=r.get("EM2016"),
        province=r.get("PROVINCE"),
        listed=(r.get("LISTING_DATE") or "")[:10],
        owner=r.get("ACTUAL_HOLDER"),
        staff=r.get("EMP_NUM"),
        source="东方财富",
    )


def bar_row(cells):
    date = datetime.strptime(cells[0], "%Y-%m-%d").date().isoformat()
    values = [number(v) for v in cells[1:6]]
    if len(values) != 5 or None in values:
        raise Unavailable("K 线数值缺失")
    o, c, h, low, v = values
    if h < max(o, c, low) or low > min(o, c) or v < 0:
        raise Unavailable("K 线价格关系异常")
    return dict(
        date=date,
        open=o,
        close=c,
        high=h,
        low=low,
        volume=round(v * 100),
        amount=number(cells[6]) if len(cells) > 6 else None,
    )


def sina_bars(s):
    raw = request(
        "https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData",
        params={"symbol": s, "scale": 240, "ma": "no", "datalen": 1500},
    )
    cells = json.loads(raw)
    if not isinstance(cells, list) or not cells:
        raise Unavailable("新浪暂无历史价格")
    return [
        bar_row([c["day"], c["open"], c["close"], c["high"], c["low"], float(c["volume"]) / 100])
        for c in cells
    ]


def qq_bars(s, adjustment):
    kind = "qfq" if adjustment == "qfq" else ""
    rows = []
    for _ in range(4):
        end = rows[0]["date"] if rows else ""
        try:
            d = fetch(
                "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get",
                params={"param": f"{s},day,,{end},640,{kind}"},
            )
            info = (d.get("data") or {}).get(s) or {}
            cells = info.get(kind + "day")
            if not rows and not cells and kind and info.get("day"):
                cells = info["day"]
                kind = ""
            if not cells:
                break
            page = [bar_row(row[:6]) for row in cells]
            if rows:
                # Only extend a series when we can verify the adjustment at the seam.
                if page[-1]["date"] != end or any(
                    page[-1][k] != rows[0][k] for k in ("open", "high", "low", "close")
                ):
                    break
                page = page[:-1]
            rows = page + rows
            if len(cells) < 640:
                break
        except (Unavailable, IndexError, ValueError, AttributeError):
            if not rows:
                raise Unavailable("腾讯暂无历史价格") from None
            break
    if not rows:
        raise Unavailable("暂无历史价格")
    return rows[-2500:], kind or "raw"


def bars(code, adjustment):
    if adjustment not in ("qfq", "raw"):
        raise Invalid("复权参数无效")
    s = symbol(code, index=True)
    if code in INDEX:
        adjustment = "raw"
    try:
        obj = fetch(
            EM_HISTORY,
            params=dict(
                secid=secid(code),
                klt=101,
                fqt=int(adjustment == "qfq"),
                end=20500101,
                lmt=2500,
                fields1="f1,f2,f3,f4,f5,f6",
                fields2="f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61",
            ),
            timeout=5,
            attempts=1,
        )
        data = obj.get("data") or {}
        if (
            data.get("code") != s[2:]
            or str(data.get("market")) != secid(code)[0]
            or not data.get("klines")
        ):
            raise Unavailable("无历史价格")
        rows = [bar_row(line.split(",")) for line in data["klines"]]
        source = "东方财富"
    except (Unavailable, ValueError, TypeError, IndexError):
        try:
            if s.startswith("bj"):
                raise Unavailable("北交所切换数据源")
            rows, adjustment = qq_bars(s, adjustment)
            source = "腾讯证券"
        except Unavailable:
            rows = sina_bars(s)
            source = "新浪财经"
            adjustment = "raw"
    if not rows or any(x["date"] >= y["date"] for x, y in zip(rows, rows[1:], strict=False)):
        raise Unavailable("行情序列日期异常")
    return dict(source=source, rows=rows, adjustment=adjustment)


def minutes(code):
    s = symbol(code, index=True)
    d = fetch("https://web.ifzq.gtimg.cn/appstock/app/minute/query", params={"code": s})
    info = ((d.get("data") or {}).get(s) or {}).get("data") or {}
    if not info.get("data"):
        raise Unavailable("暂无分时行情")
    try:
        date = datetime.strptime(info["date"], "%Y%m%d").date().isoformat()
    except (TypeError, ValueError, KeyError) as exc:
        raise Unavailable("分时行情日期异常") from exc
    rows = []
    last = 0
    previous = ""
    for line in info["data"]:
        cells = line.split() if isinstance(line, str) else []
        if len(cells) < 3:
            continue
        t, c, v = cells[0], positive(cells[1]), number(cells[2])
        if not re.fullmatch(r"(?:[01][0-9]|2[0-3])[0-5][0-9]", t) or t <= previous:
            continue
        if c is None or v is None or v < 0 or v > 1e15:
            continue
        v = round(v * 100)
        if v < last:
            continue
        rows.append(dict(time=t[:2] + ":" + t[2:], price=c, volume=v - last))
        previous, last = t, v
    if not rows:
        raise Unavailable("未收到有效分时行情")
    result = dict(day=date, source="腾讯证券", rows=rows)
    if len(rows) != len(info["data"]):
        result["warnings"] = ["已略过异常分时点，之后的成交量可能跨越多个时点"]
    return result
