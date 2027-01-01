"""A-share distribution plans and earnings disclosure appointments.

Keep the issuer's actual disclosure separate from the latest appointment.
All board and shareholder fields refer to notice dates, never inferred meetings.
The caller owns caching. No portfolio quantities are sent to the providers.
"""

import re
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime

from .net import CN, Invalid, Unavailable, fetch, positive, symbol

_F10 = "https://datacenter.eastmoney.com/securities/api/data/v1/get"
_DATA = "https://datacenter-web.eastmoney.com/api/data/v1/get"
_URL = "https://data.eastmoney.com/"
_DIVIDENDS = "RPT_F10_DIVIDEND_MAIN"
_EARNINGS = "RPT_PUBLIC_BS_APPOIN"
_COMMON = "SECUCODE,SECURITY_CODE,SECURITY_NAME_ABBR,INFO_CODE,"
_CASH_FIELDS = (
    "ASSIGN_PROGRESS,ASSIGN_OBJECT,REPORT_TIME,REPORT_DATE,IS_UNASSIGN,DAT_YAGGR,"
    "GMDECISION_NOTICE_DATE,NOTICE_DATE,EQUITY_RECORD_DATE,EX_DIVIDEND_DATE,PAY_CASH_DATE,NEW_PROFILE"
)
_REPORT_FIELDS = (
    "REPORT_DATE,REPORT_TYPE_NAME,FIRST_APPOINT_DATE,FIRST_CHANGE_DATE,SECOND_CHANGE_DATE,"
    "THIRD_CHANGE_DATE,APPOINT_PUBLISH_DATE,ACTUAL_PUBLISH_DATE,IS_PUBLISH"
)
# Only parse an unambiguous per-ten-share summary with explicit tax basis.
# Retain the raw summary even when it cannot be parsed or is limited in scope.
_VALUE = r"([0-9]{1,7}(?:\.[0-9]{1,12})?)"
_PLAN = re.compile(rf"10(?:送{_VALUE}股?)?(?:转{_VALUE}股?)?(?:派{_VALUE}元\(含税\))?")
_SCOPES = {"A股股东", "全体股东"}
_ERRORS = (Unavailable, ValueError, IndexError, KeyError, TypeError, AttributeError)


def _text(value, fallback=""):
    return value.strip() if isinstance(value, str) and value.strip() else fallback


def _date(value):
    if not isinstance(value, str):
        return None
    try:
        result = date.fromisoformat(value[:10]).isoformat()
    except ValueError:
        return None
    return result if result == value[:10] else None


def _terms(profile):
    compact = re.sub(r"\s+", "", profile).replace("（", "(").replace("）", ")")
    match = _PLAN.fullmatch(compact)
    if not match:
        return None, None, None
    stock, transfer, cash = match.groups()
    return positive(cash), positive(stock), positive(transfer)


def _origin(raw, code):
    info = raw.get("INFO_CODE")
    if isinstance(info, str) and re.fullmatch(r"AN[0-9]{12,24}", info):
        return f"{_URL}notices/detail/{code}/{info}.html"
    return None


def _base(raw, codes, payout):
    code = raw.get("SECURITY_CODE")
    if code not in codes:
        return None
    exchange = symbol(code)[:2].upper()
    if raw.get("SECUCODE") != code + "." + exchange:
        return None
    period = _date(raw.get("REPORT_TIME" if payout else "REPORT_DATE"))
    if not period:
        return None
    source = (
        f"https://emweb.securities.eastmoney.com/PC_HSF10/BonusFinancing/Index?type=web&code={exchange}{code}"
        if payout
        else f"{_URL}bbsj/{period[:4]}{period[5:7]}/yysj.html"
    )
    return dict(
        code=code,
        name=_text(raw.get("SECURITY_NAME_ABBR"), code),
        period=period,
        url=_origin(raw, code),
        reference=source,
    )


def _distribution(raw, codes):
    base = _base(raw, codes, True)
    if not base:
        return None
    scope = _text(raw.get("ASSIGN_OBJECT"))
    if scope in {"B股股东", "H股股东"}:
        return None
    note = _text(raw.get("NEW_PROFILE"))
    stage = _text(raw.get("ASSIGN_PROGRESS"))
    no_payment = str(raw.get("IS_UNASSIGN")) == "1" or stage == "不分配" or note.startswith("不分配")
    cash, stock, transfer = _terms(note) if not no_payment else (None, None, None)
    implemented = stage == "实施方案" and not no_payment
    record = _date(raw.get("EQUITY_RECORD_DATE"))
    ex = _date(raw.get("EX_DIVIDEND_DATE"))
    pay = _date(raw.get("PAY_CASH_DATE"))
    notice = _date(raw.get("NOTICE_DATE"))
    issues = []
    if scope not in _SCOPES and not no_payment:
        issues.append("请核对分配对象")
    if not no_payment and not any((cash, stock, transfer)):
        issues.append("未识别标准每十股方案")
    if implemented:
        if not notice:
            issues.append("实施公告日期缺失")
        if not record or not ex or (cash and not pay):
            issues.append("实施日期不全")
        if record and any(d and d < record for d in (ex, pay)):
            issues.append("实施日期顺序异常")
        if notice and record and notice > record:
            issues.append("登记日后有更新，需核对原文")
    return dict(
        **base,
        kind="distribution",
        title=_text(raw.get("REPORT_DATE"), base["period"]),
        status=stage or "进度待核对",
        summary=note,
        scope=scope,
        implemented=implemented,
        noPayment=no_payment,
        board=_date(raw.get("DAT_YAGGR")),
        shareholder=_date(raw.get("GMDECISION_NOTICE_DATE")),
        notice=notice,
        record=record,
        ex=ex,
        pay=pay,
        cash10=cash,
        stock10=stock,
        transfer10=transfer,
        eligibleEstimate=bool(implemented and cash and not issues),
        warning="。".join(issues),
    )


def _earnings(raw, codes):
    base = _base(raw, codes, False)
    if not base:
        return None
    actual = _date(raw.get("ACTUAL_PUBLISH_DATE"))
    appointment = _date(raw.get("APPOINT_PUBLISH_DATE"))
    published = str(raw.get("IS_PUBLISH")) == "1" or bool(actual)
    initial = _date(raw.get("FIRST_APPOINT_DATE"))
    revisions = [_date(raw.get(s + "_CHANGE_DATE")) for s in ("FIRST", "SECOND", "THIRD")]
    if published:
        warning = "" if actual else "已披露，实际日期缺失"
    else:
        warning = "" if appointment else "尚无有效预约日"
    return dict(
        **base,
        kind="earnings",
        title=_text(raw.get("REPORT_TYPE_NAME"), base["period"]).replace(" ", ""),
        status="已披露" if published else "已预约" if appointment else "待定",
        published=published,
        first=initial,
        change1=revisions[0],
        change2=revisions[1],
        change3=revisions[2],
        scheduled=appointment,
        actual=actual,
        warning=warning,
    )


def _part(codes, since, payout):
    date_key = "REPORT_TIME" if payout else "REPORT_DATE"
    quoted = ",".join(f'"{code}"' for code in codes)
    condition = f"(SECURITY_CODE in ({quoted}))({date_key}>='{since}')"
    params = dict(
        reportName=_DIVIDENDS if payout else _EARNINGS,
        columns=_COMMON + (_CASH_FIELDS if payout else _REPORT_FIELDS),
        filter=condition,
        sortColumns=date_key + ",SECURITY_CODE",
        sortTypes="-1,1",
        pageSize=500,
        pageNumber=1,
        source="HSF10" if payout else "WEB",
        client="PC" if payout else "WEB",
    )
    response = fetch(_F10 if payout else _DATA, params=params, timeout=7, attempts=1)
    if response.get("code") == 9201:
        return []
    result = response.get("result") or {}
    records = result.get("data")
    if (
        not isinstance(records, list)
        or result.get("count", len(records)) > len(records)
        or (len(records) >= 500 and result.get("count") is None)
    ):
        raise Unavailable("来源结果不完整")
    parse = _distribution if payout else _earnings
    return [row for raw in records if (row := parse(raw, codes)) and row["period"] >= since]


def calendar(codes: list[str]) -> dict:
    if not isinstance(codes, list) or not 1 <= len(codes) <= 120:
        raise Invalid("请选 1 至 120 只 A 股")
    for code in codes:
        symbol(code)
    codes = sorted(set(codes))
    today = datetime.now(CN).date()
    # 40 issuers x ~9 fiscal periods stays below the provider's 500-row limit.
    since = date(today.year - (10 if len(codes) == 1 else 2), today.month, 1).isoformat()
    warnings = []
    data = []
    with ThreadPoolExecutor(max_workers=2) as pool:
        jobs = {
            pool.submit(_part, codes[i : i + 40], since, payout): (i, payout)
            for i in range(0, len(codes), 40)
            for payout in (True, False)
        }
        failures = 0
        for job, (i, payout) in jobs.items():
            try:
                data.extend(job.result())
            except _ERRORS:
                failures += 1
                failed = codes[i : i + 40]
                names = "、".join(failed[:3]) + (f" 等 {len(failed)} 只" if len(failed) > 3 else "")
                warnings.append(names + (" 的分红数据" if payout else " 的财报预约") + "暂不可用")
        if failures == len(jobs):
            raise Unavailable("分红和财报日历暂不可用，请稍后刷新")
    # Repeated or conflicting distributions could overstate cash for the same
    # holder. Drop exact repeats and suppress forecasts for a shared record date.
    unique = []
    buckets = {}
    for row in data:
        bucket = buckets.setdefault((row["kind"], row["code"], row.get("record") or row["period"]), [])
        if row not in bucket:
            unique.append(row)
            bucket.append(row)
    for (kind, *_), bucket in buckets.items():
        if kind == "distribution" and len([r for r in bucket if r["implemented"]]) > 1:
            for row in bucket:
                row["warning"] = "同一登记日有多项方案，请核对公告"
                row["eligibleEstimate"] = False
        elif kind == "earnings" and len(bucket) > 1:
            for row in bucket:
                row["warning"] = "同一报告期有多条预约，请核对原文"
    unique.sort(key=lambda r: (r["period"], r["code"], r["kind"]), reverse=True)
    return dict(
        codes=codes,
        since=since,
        rows=unique,
        warnings=warnings,
        source="东方财富 · 分红融资 / 财报预约",
    )
