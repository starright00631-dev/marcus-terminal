"""Small read-only CSV client. No packages or remote account required."""

import argparse
import csv
import io
import json
import sys
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import ProxyHandler, build_opener

MACRO = ("rates", "indicators", "indicator")
TABLES = (
    "quotes",
    "bars",
    "minutes",
    "financials",
    "global",
    "factors",
    "snapshot",
    "filings",
    "reports",
    "calendar",
    *MACRO,
)


def table(dataset, *, port=8765, reject_stale=False, **params):
    """Return CSV rows as strings. Empty fields are '' and security codes retain leading zeros."""
    if dataset not in TABLES or type(port) is not int or not 1 <= port <= 65535:
        raise ValueError("无效表名或端口")
    url = f"http://127.0.0.1:{port}/api/csv/{dataset}?{urlencode(params)}"
    try:
        with build_opener(ProxyHandler({})).open(url, timeout=120) as response:
            text = response.read().decode("utf-8-sig")
    except HTTPError as exc:
        try:
            message = json.loads(exc.read()).get("error")
        except ValueError:
            message = None
        raise ValueError(message or f"HTTP {exc.code}") from exc
    except (URLError, TimeoutError) as exc:
        raise ConnectionError(f"请确认 Marcus 正在本机端口 {port} 运行") from exc
    rows = list(csv.DictReader(io.StringIO(text, newline="")))
    required = {"date" if dataset in MACRO else "code", "retrieved", "source", "stale", "warning"}
    if dataset == "global":
        # Keep the source periods for reconstructed quarterly flows as text.
        required.update({"period", "derived"})
    if dataset == "calendar":
        required.update({"period", "kind", "status"})
    if not rows or not required.issubset(rows[0]):
        raise ValueError("没有可用记录或表结构有变化")
    if reject_stale and any(row["stale"] == "1" for row in rows):
        raise ValueError("上游暂不可用，本次只能提供历史缓存")
    return rows


def main():
    parser = argparse.ArgumentParser(description="读取本机 Marcus 终端的 CSV 数据")
    parser.add_argument("dataset", choices=TABLES, nargs="?", default="quotes")
    parser.add_argument("params", nargs="*", metavar="字段=值")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--limit", type=int, default=5, help="输出前几条，0 表示全部")
    parser.add_argument("--reject-stale", action="store_true", help="数据源故障时拒绝使用历史缓存")
    opts = parser.parse_args()
    if opts.limit < 0 or any("=" not in arg for arg in opts.params):
        parser.error("请输入非负行数和 字段=值 形式的参数")
    params = dict(arg.split("=", 1) for arg in opts.params)
    if not params and opts.dataset == "quotes":
        params = {"codes": "000001,600519"}
    try:
        rows = table(opts.dataset, port=opts.port, reject_stale=opts.reject_stale, **params)
    except (ValueError, TypeError, ConnectionError) as exc:
        parser.error(str(exc))
    for warning in sorted({r["warning"] for r in rows if r["warning"]}):
        print(warning, file=sys.stderr)
    print(json.dumps(rows[: opts.limit] if opts.limit else rows, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
