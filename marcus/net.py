"""Small, bounded transports to the public data providers. No proxy overrides."""

import json
import math
import re
import threading
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from http.client import HTTPException
from urllib.error import HTTPError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

CN = timezone(timedelta(hours=8))
INDEX = {
    "sh000001": "上证指数",
    "sz399001": "深证成指",
    "sz399006": "创业板指",
    "sh000300": "沪深300",
    "sh000688": "科创50",
    "sz899050": "北证50",
    "sh000905": "中证500",
}
HOSTS = {
    "fred.stlouisfed.org": "https://fred.stlouisfed.org/",
    "home.treasury.gov": "https://home.treasury.gov/",
    "www.bankofcanada.ca": "https://www.bankofcanada.ca/",
    "datacenter.eastmoney.com": "https://emweb.securities.eastmoney.com/",
    "www.nasdaqtrader.com": "https://www.nasdaqtrader.com/",
    "api.nasdaq.com": "https://www.nasdaq.com/",
    "quotes.sina.cn": "https://finance.sina.com.cn/",
    "www1.hkexnews.hk": "https://www1.hkexnews.hk/search/titlesearch.xhtml?lang=zh",
    "smartbox.gtimg.cn": "https://gu.qq.com/",
    "searchapi.eastmoney.com": "https://quote.eastmoney.com/",
    "qt.gtimg.cn": "https://gu.qq.com/",
    "web.ifzq.gtimg.cn": "https://gu.qq.com/",
    "push2.eastmoney.com": "https://quote.eastmoney.com/",
    "push2his.eastmoney.com": "https://quote.eastmoney.com/",
    "datacenter-web.eastmoney.com": "https://data.eastmoney.com/",
    "reportapi.eastmoney.com": "https://data.eastmoney.com/",
    "np-anotice-stock.eastmoney.com": "https://data.eastmoney.com/",
    "www.cninfo.com.cn": "https://www.cninfo.com.cn/",
    "static.cninfo.com.cn": "https://www.cninfo.com.cn/",
}
_slots = threading.BoundedSemaphore(6)
# One runtime setting for the desktop process, including all provider workers.
# Constructing another Store (for example to export an archive) must not reset it.
_offline = threading.Event()


class Unavailable(Exception):
    """The remote service did not deliver a usable result."""


class Invalid(ValueError):
    """A request failed local validation."""


def is_offline():
    return _offline.is_set()


def set_offline(value):
    if type(value) is not bool:
        raise Invalid("离线模式必须为布尔值")
    if value:
        _offline.set()
    else:
        _offline.clear()


def _require_online():
    if is_offline():
        raise Unavailable("离线模式已开启，未访问外部数据源")


@contextmanager
def _network_slot():
    # A queued job might predate the switch. Check both while waiting and at
    # the transport boundary. Requests already sent cannot be taken back.
    _require_online()
    while not _slots.acquire(timeout=0.1):
        _require_online()
    try:
        _require_online()
        yield
    finally:
        _slots.release()


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def request(url, *, params=None, post=None, limit=6_000_000, timeout=7, attempts=2):
    parts = urlsplit(url)
    if parts.scheme != "https" or parts.netloc not in HOSTS:
        raise Invalid("数据源地址无效")
    _require_online()
    if params:
        url += "?" + urlencode(params, safe=",")
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) MarcusTerminal/1.0",
        "Referer": HOSTS[parts.netloc],
        "Accept": "*/*",
    }
    if post is not None:
        headers["X-Requested-With"] = "XMLHttpRequest"
    req = Request(url, data=urlencode(post).encode() if post is not None else None, headers=headers)
    for i in range(attempts):
        try:
            with _network_slot():
                opener = build_opener(NoRedirect)
                _require_online()
                with opener.open(req, timeout=timeout) as res:
                    data = res.read(limit + 1)
                    if len(data) > limit:
                        raise Unavailable("来源文件过大，请查看原文")
                    if not data:
                        raise Unavailable("数据源未返回内容")
                    return data
        except (OSError, HTTPException) as exc:
            status = exc.code if isinstance(exc, HTTPError) else None
            if i + 1 == attempts or (status and status < 500):
                raise Unavailable(
                    f"{parts.hostname} 暂时无法访问" + (f" ({status})" if status else "")
                ) from exc
            if _offline.wait(0.45):
                raise Unavailable("离线模式已开启，已停止重试") from exc


def fetch(url, **kwargs):
    try:
        data = json.loads(request(url, **kwargs))
        if not isinstance(data, dict):
            raise Unavailable("数据结构已变化")
        return data
    except (ValueError, UnicodeError) as exc:
        raise Unavailable("数据源返回了无效内容") from exc


def em(report, condition, *, fields="ALL", n=40, page=1, sort=None, asc=False):
    params = dict(
        reportName=report,
        columns=fields,
        pageSize=n,
        pageNumber=page,
        filter=condition,
        source="WEB",
        client="WEB",
    )
    if sort:
        params.update(sortColumns=sort, sortTypes="1" if asc else "-1")
    obj = fetch("https://datacenter-web.eastmoney.com/api/data/v1/get", params=params)
    if obj.get("result") is None and obj.get("code") == 9201:
        return [], 0
    result = obj.get("result") or {}
    if not isinstance(result.get("data"), list):
        raise Unavailable(f"东方财富 {report} 暂无可用数据")
    return result["data"], result.get("count", len(result["data"]))


def number(value):
    if isinstance(value, bool):
        return None
    try:
        x = float(value)
        return x if math.isfinite(x) else None
    except (ValueError, TypeError, OverflowError):
        return None


def positive(value):
    x = number(value)
    return x if x is not None and x > 0 else None


def symbol(code, *, index=False):
    if index and code in INDEX:
        return code
    if not isinstance(code, str) or not re.fullmatch(r"(?:[036][0-9]{5}|92[0-9]{4})", code):
        raise Invalid("请输入沪深北 A 股六位代码")
    return ("sh" if code.startswith("6") else "bj" if code.startswith("92") else "sz") + code


def secid(code):
    s = symbol(code, index=True)
    return ("1." if s.startswith("sh") else "0.") + s[2:]


def stamp(t=None):
    return (datetime.now(CN) if t is None else datetime.fromtimestamp(t, CN)).isoformat(
        timespec="seconds"
    )
