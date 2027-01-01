"""A-share filings, report-level estimates and reproducible EPS revisions."""

import hashlib
import html
import json
import re
import subprocess
import sys
import threading
from collections import defaultdict
from datetime import date, datetime, timedelta
from pathlib import Path
from statistics import median
from urllib.parse import urlencode

from .net import CN, Invalid, Unavailable, em, fetch, number, request, symbol

_PDF_PATH = re.compile(r"finalpage/((?:19|20)[0-9]{2}-[0-9]{2}-[0-9]{2})/[0-9]{4,22}\.(?:pdf|PDF)")
_PDF_ORIGIN = "https://static.cninfo.com.cn/"
_PDF_SLOT = threading.BoundedSemaphore(2)
_PAGE_SIZE = 30
_REPORT_LIMIT = 500
_EPS = {
    -1: "predictLastYearEps",
    0: "predictThisYearEps",
    1: "predictNextYearEps",
    2: "predictNextTwoYearEps",
}


def _date(value):
    try:
        return date.fromisoformat(str(value)[:10]).isoformat()
    except ValueError:
        return None


def _plain(value):
    return " ".join(html.unescape(re.sub(r"<[^>]*>", "", str(value or ""))).split())


def _kind(title):
    for label, pattern in (
        ("业绩", r"业绩预告|业绩快报|业绩说明会|经营数据"),
        ("定期报告", r"(?:年度|季度|半年)报告|半年报|季报|年报"),
        ("分红", r"分红|利润分配|权益分派|派息"),
        ("回购", r"回购"),
        ("股权", r"减持|增持|持股|质押|解禁|股权激励|限制性股票"),
        ("交易", r"交易|并购|收购|出售|重大合同"),
        ("治理", r"董事|监事|股东会|股东大会|章程|高管"),
        ("调研", r"投资者(?:活动)?关系|调研"),
    ):
        if re.search(pattern, title):
            return label
    return "公告"


def _valid_path(path):
    match = _PDF_PATH.fullmatch(path) if isinstance(path, str) else None
    return bool(match and _date(match[1]))


def _cninfo(code, org, page, query):
    # A blank column lets the site resolve the issuer on all three exchanges.
    result = fetch(
        "https://www.cninfo.com.cn/new/hisAnnouncement/query",
        post={
            "stock": f"{code},{org}",
            "tabName": "full",
            "pageNum": page,
            "pageSize": _PAGE_SIZE,
            "category": "",
            "column": "",
            "plate": "",
            "searchkey": query,
            "secid": "",
            "trade": "",
            "seDate": "",
            "sortName": "",
            "sortType": "",
            "isHLtitle": "true",
        },
    )
    total = result.get("totalAnnouncement")
    items = result.get("announcements") or []
    if not isinstance(total, int) or not isinstance(items, list):
        raise Unavailable("巨潮公告列表格式已变化")
    rows = []
    for i in items:
        aid = str(i.get("announcementId", ""))
        if i.get("secCode") != code or not re.fullmatch(r"[0-9]{4,22}", aid):
            continue
        path = i.get("adjunctUrl")
        if not _valid_path(path) or path.split("/")[-1].split(".")[0] != aid:
            path = None
        epoch = number(i.get("announcementTime"))
        if not epoch or not 0 < epoch < 4102444800000:
            continue
        filed = datetime.fromtimestamp(epoch / 1000, CN).date().isoformat()
        title = _plain(i.get("announcementTitle"))
        detail = "https://www.cninfo.com.cn/new/disclosure/detail?" + urlencode(
            dict(stockCode=code, orgId=org, announcementId=aid, announcementTime=filed)
        )
        if title:
            rows.append(
                dict(
                    id=aid,
                    title=title,
                    date=filed,
                    path=path,
                    kind=_kind(title),
                    url=_PDF_ORIGIN + path if path else detail,
                )
            )
    if not rows and ((page == 1 and not query) or total > (page - 1) * _PAGE_SIZE):
        raise Unavailable("巨潮没有返回匹配此证券的公告")
    url = "https://www.cninfo.com.cn/new/disclosure/stock?" + urlencode(dict(stockCode=code, orgId=org))
    return dict(
        source="巨潮资讯",
        url=url,
        rows=rows,
        total=total,
        page=page,
        more=bool(result.get("hasMore")) or page * _PAGE_SIZE < total,
    )


def _em_filings(code, page, query):
    result = (
        fetch(
            "https://np-anotice-stock.eastmoney.com/api/security/ann",
            params=dict(
                sr=-1, page_size=_PAGE_SIZE, page_index=page, ann_type="A", stock_list=code, title=query
            ),
        ).get("data")
        or {}
    )
    if not isinstance(result.get("list"), list) or not isinstance(result.get("total_hits"), int):
        raise Unavailable("备用公告源暂无数据")
    rows = []
    for i in result["list"]:
        aid = str(i.get("art_code", ""))
        if not re.fullmatch(r"AN[0-9]{8,32}", aid):
            continue
        if not any(c.get("stock_code") == code for c in i.get("codes") or []):
            continue
        filed, title = _date(i.get("notice_date")), _plain(i.get("title"))
        if filed and title:
            rows.append(
                dict(
                    id=aid,
                    title=title,
                    date=filed,
                    path=None,
                    kind=_kind(title),
                    url=f"https://data.eastmoney.com/notices/detail/{code}/{aid}.html",
                )
            )
    total = result["total_hits"]
    if not rows and ((page == 1 and not query) or total > (page - 1) * _PAGE_SIZE):
        raise Unavailable("暂无可用的证券公告")
    return dict(
        source="东方财富",
        url=f"https://data.eastmoney.com/notices/stock/{code}.html",
        rows=rows,
        total=total,
        page=page,
        more=page * _PAGE_SIZE < total,
    )


def filings(code: str, org: str, page: int = 1, query: str = "") -> dict:
    symbol(code)
    if type(page) is not int or not 1 <= page <= 500:
        raise Invalid("公告页码应为 1 至 500")
    if not isinstance(query, str) or len(query) > 60 or re.search(r"[\x00-\x1f]", query):
        raise Invalid("请输入 60 字以内的标题关键词")
    query = query.strip()
    if org and re.fullmatch(r"[A-Za-z0-9_-]{1,48}", org):
        try:
            return _cninfo(code, org, page, query)
        except Unavailable:
            pass
    return _em_filings(code, page, query)


def pdf(path: str) -> dict:
    """Download one validated CNinfo document. Only extracted text is cached."""
    if not _valid_path(path):
        raise Invalid("仅支持巨潮公告 PDF 文件路径")
    with _PDF_SLOT:
        raw = request(_PDF_ORIGIN + path, limit=32 * 1024 * 1024, timeout=18, attempts=1)
        if b"%PDF-" not in raw[:1024]:
            raise Unavailable("巨潮未返回 PDF，请在原文中查看")
        args = (
            ["--marcus-pdf-worker"]
            if getattr(sys, "frozen", False)
            else [str(Path(__file__).resolve().with_name("pdf_worker.py"))]
        )
        try:
            proc = subprocess.run(
                [sys.executable, *args],
                input=raw,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                timeout=35,
                check=True,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            result = json.loads(proc.stdout)
        except subprocess.TimeoutExpired as exc:
            raise Unavailable("提取超过 35 秒，请在原文中检索") from exc
        except (subprocess.CalledProcessError, OSError, ValueError) as exc:
            raise Unavailable("未能提取文字，请在原文中查看") from exc
    if not result.get("pages") or not any(p.strip() for p in result["pages"]):
        raise Unavailable("未找到可搜索的文字，可能是扫描件，请打开原文")
    return {**result, "sha256": hashlib.sha256(raw).hexdigest(), "url": _PDF_ORIGIN + path}


def _sample(rows, year, end, days, actual):
    """One institution, one vote. End is inclusive; previous can predate the window."""
    start = (date.fromisoformat(end) - timedelta(days=days - 1)).isoformat()
    groups = defaultdict(lambda: defaultdict(list))
    for row in rows:
        if row["org"] and row["date"] <= end and year in row["eps"]:
            groups[row["org"]][row["date"]].append(row)
    current, conflicts = [], []
    for history in groups.values():
        dates = sorted(history, reverse=True)
        if dates[0] < start:
            continue
        latest = history[dates[0]]
        if len({r["eps"][year] for r in latest}) > 1:
            conflicts.append(latest[0]["broker"])
            continue
        row = latest[0]
        prev_rows = history[dates[1]] if len(dates) > 1 else []
        prev = prev_rows[0] if len({r["eps"][year] for r in prev_rows}) == 1 else None
        a = row["eps"][year]
        b = prev["eps"][year] if prev else None
        current.append(
            dict(
                id=row["id"],
                eps=a,
                prevId=prev["id"] if prev else None,
                prev=b,
                prevConflict=bool(prev_rows and not prev),
                delta=a - b if b is not None else None,
                revision=100 * (a - b) / b if b is not None and b > 0 else None,
            )
        )
    values = [r["eps"] for r in current]
    midpoint = median(values) if values else None
    return dict(
        start=start,
        end=end,
        rows=current,
        conflicts=conflicts,
        count=len(current),
        low=min(values, default=None),
        high=max(values, default=None),
        median=midpoint,
        up=sum((r["delta"] or 0) > 0 for r in current),
        down=sum((r["delta"] or 0) < 0 for r in current),
        gap=100 * (actual - midpoint) / midpoint
        if actual is not None and midpoint and midpoint > 0
        else None,
    )


def report_view(data: dict, asof: str) -> dict:
    """Re-evaluate an already cached report list without changing its snapshot."""
    if not isinstance(asof, str) or _date(asof) != asof or not data["fromDate"] <= asof <= data["asOf"]:
        raise Invalid(f"请选择 {data['fromDate']} 至 {data['asOf']} 的日期")
    rows = [r for r in data["rows"] if r["date"] <= asof]
    years = []
    for item in data["years"]:
        year = str(item["year"])
        released = item["released"] if item["released"] and item["released"] <= asof else None
        # A later update must not backfill an EPS figure into an earlier replay.
        updated = item["updated"] if released and item["updated"] and item["updated"] <= asof else None
        actual = item["actual"] if updated else None
        end = (date.fromisoformat(released) - timedelta(days=1)).isoformat() if released else asof
        windows = {}
        pending = data["annualChecked"] and int(year) == int(asof[:4]) - 1
        if released or year >= asof[:4] or pending:
            windows = {str(d): _sample(rows, year, end, d, actual) for d in (90, 180, 365)}
        years.append(
            dict(year=item["year"], released=released, updated=updated, actual=actual, windows=windows)
        )
    view = {**data, "rows": rows, "years": years, "asOf": asof}
    if asof < data["asOf"]:
        view["total"] = len(rows)
    return view


def _annual(code):
    data, _ = em(
        "RPT_F10_FINANCE_MAINFINADATA",
        f'(SECURITY_CODE="{code}")(REPORT_TYPE="年报")',
        fields="SECURITY_CODE,REPORT_DATE,NOTICE_DATE,UPDATE_DATE,EPSJB,CURRENCY",
        n=5,
        sort="REPORT_DATE",
    )
    out = {}
    for i in data:
        period = _date(i.get("REPORT_DATE"))
        filed, updated = _date(i.get("NOTICE_DATE")), _date(i.get("UPDATE_DATE"))
        if (
            i.get("SECURITY_CODE") != code
            or not period
            or not period.endswith("-12-31")
            or not filed
            or filed <= period
        ):
            continue
        year = int(period[:4])
        if year in out and out[year]["released"] <= filed:
            continue
        out[year] = dict(
            released=filed,
            updated=max(filed, updated or filed),
            actual=number(i.get("EPSJB")) if i.get("CURRENCY") == "CNY" else None,
        )
    return out


def _broker_row(item, code, anchor, start, end):
    rid = str(item.get("infoCode", ""))
    day = _date(item.get("publishDate"))
    if (
        item.get("stockCode") != code
        or not re.fullmatch(r"AP[0-9]{8,32}", rid)
        or not day
        or not start <= day <= end
    ):
        return None
    broker = _plain(item.get("orgSName") or item.get("orgName"))
    org = _plain(item.get("orgCode") or item.get("orgName") or broker)
    if org in ("-", "--", "未知", "未知机构", "未知券商"):
        org = ""
    eps = (
        {
            str(anchor + offset): x
            for offset, field in _EPS.items()
            if (x := number(item.get(field))) is not None
        }
        if anchor
        else {}
    )
    return dict(
        id=rid,
        title=_plain(item.get("title")),
        date=day,
        broker=broker,
        org=org,
        eps=eps,
        rating=_plain(item.get("sRatingName") or item.get("emRatingName")),
        url=f"https://data.eastmoney.com/report/info/{rid}.html",
    )


def reports(code: str) -> dict:
    symbol(code)
    today = datetime.now(CN).date()
    start, end = (today - timedelta(days=729)).isoformat(), today.isoformat()
    records, years, warnings = {}, [], []
    conflicts = set()
    anchor = None
    for page in range(1, _REPORT_LIMIT // 100 + 1):
        obj = fetch(
            "https://reportapi.eastmoney.com/report/list",
            params={
                "industryCode": "*",
                "pageSize": 100,
                "industry": "*",
                "rating": "*",
                "ratingChange": "*",
                "beginTime": start,
                "endTime": end,
                "pageNo": page,
                "fields": "",
                "qType": 0,
                "orgCode": "",
                "code": code,
            },
        )
        if not isinstance(obj.get("data"), list) or type(obj.get("hits")) is not int:
            raise Unavailable("东方财富研报列表格式已变化")
        base = str(obj.get("currentYear", ""))
        base = int(base) if re.fullmatch(r"20[0-9]{2}", base) else None
        if page == 1:
            total = obj["hits"]
            anchor = base
        elif anchor != base:
            raise Unavailable("研报基准年发生变化，请刷新重试")
        for item in obj["data"]:
            row = _broker_row(item, code, anchor, start, end)
            if row and row["id"] not in conflicts:
                rid = row["id"]
                if rid in records and records[rid] != row:
                    conflicts.add(rid)
                    del records[rid]
                else:
                    records[rid] = row
        if page * 100 >= total or len(obj["data"]) < 100:
            break
    if total > 0 and not records:
        raise Unavailable("研报与证券代码或日期不匹配")
    if len(records) < total:
        warnings.append("来源记录未全部纳入，仅显示最近 500 篇中匹配的研报，已去重")
    if conflicts:
        warnings.append("同一报告编号返回不同记录，已排除")
    annual = {}
    if not anchor:
        warnings.append("未获得预测基准年，仅提供研报索引")
    elif records:
        try:
            annual = _annual(code)
        except Unavailable:
            pass
        if not annual:
            warnings.append("未能核对年报日期，已停用过往财年的统计")
        for offset in _EPS:
            year = anchor + offset
            values = annual.get(year, dict(released=None, updated=None, actual=None))
            years.append(dict(year=year, **values))
    return report_view(
        dict(
            source="东方财富",
            url=f"https://data.eastmoney.com/report/{code}.html",
            asOf=end,
            fromDate=start,
            total=total,
            baseYear=anchor,
            years=years,
            rows=sorted(records.values(), key=lambda r: r["date"], reverse=True),
            annualChecked=bool(annual),
            note="。".join(warnings),
        ),
        end,
    )
