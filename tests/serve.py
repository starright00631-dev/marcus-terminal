"""Serve the compiled application on a temporary workspace, with deterministic data."""

import sys
import tempfile
from datetime import date, timedelta
from pathlib import Path

from marcus.net import Unavailable, stamp
from marcus.server import Server
from marcus.service import Service
from marcus.store import Store

DAY = "2026-06-30"
NAMES = {
    "000001": "平安银行",
    "sh000001": "上证指数",
    "000333": "美的集团",
    "600519": "贵州茅台",
    "000858": "五粮液",
    "000568": "泸州老窖",
    "300750": "宁德时代",
    "hk00700": "腾讯控股",
    "usAAPL": "苹果",
}
MARKET = [code for code in NAMES if code.isdigit()]


def quote(code):
    currency = "HKD" if code.startswith("hk") else "USD" if code.startswith("us") else "CNY"
    price = {"usAAPL": 150, "hk00700": 250, "600519": 1000}.get(code, 100)
    return dict(
        code=code,
        name=NAMES.get(code, code),
        currency=currency,
        price=price,
        day=DAY,
        prev=price - 1,
        change=1,
        pct=100 / (price - 1),
        time="15:00:00",
        open=price - 2,
        high=price + 3,
        low=price - 3,
        pe=12 if price < 200 else 25,
        pb=2,
        amount=price * 10**6,
        volume=10**6,
        source="测试行情",
        cap=price * 10**8,
        turnover=1.5,
    )


def factor(code):
    return dict(
        name=NAMES[code],
        code=code,
        period="2026-03-31",
        filed="2026-04-28",
        sector="测试行业",
        revenue=8e9,
        profit=2e9,
        profitYoY=-20 if code == "000333" else 20,
        revenueYoY=17,
        updated="2026-04-28",
        cashPS=-0.25 if code == "600519" else 1.5,
        roe=6,
        gross=50,
        bps=10,
        eps=2,
    )


class Offline(Service):
    def get(self, route, params):
        data = self.fixture(route, params)
        return dict(data=data, cached=True, stale=False, fetched=stamp())

    def fixture(self, route, params):
        if route in ("directory", "global-directory"):
            return [
                dict(name=n, code=c) for c, n in NAMES.items() if c.isdigit() == (route == "directory")
            ]
        if route == "search":
            return []
        if route == "quotes":
            return [quote(c) for c in params["codes"].split(",")]
        if route == "snapshot":
            return dict(day=DAY, total=len(MARKET), received=len(MARKET), rows=list(map(quote, MARKET)))
        if route == "factors":
            return dict(
                rows=list(map(factor, MARKET)), total=len(MARKET), period="latest", source="测试"
            )
        if route == "bars":
            price = quote(params["code"])["price"]
            return dict(
                adjustment=params.get("adjustment", "qfq"),
                source="测试日线",
                rows=[
                    dict(
                        date=(date.fromisoformat(DAY) - timedelta(days=n)).isoformat(),
                        open=price - n / 10 - 1,
                        close=price - n / 10,
                        low=price - n / 10 - 2,
                        high=price - n / 10 + 1,
                        volume=100,
                    )
                    for n in range(89, -1, -1)
                ],
            )
        if route == "indicator" and params["key"] == "fx":
            return dict(
                source="测试日均汇率",
                warnings=[],
                links={},
                rows=[
                    dict(date=DAY, usdCny=7, hkdCny=0.9, usdHkd=7 / 0.9),
                    dict(date="2026-07-01", usdCny=None, hkdCny=1, usdHkd=None),
                ],
            )
        if route == "filings":
            return dict(
                source="测试公告",
                total=1,
                url="https://www.cninfo.com.cn/",
                page=1,
                more=False,
                rows=[
                    dict(
                        date=DAY,
                        title="模拟公告",
                        path=None,
                        id="1",
                        url="https://www.cninfo.com.cn/",
                        kind="测试",
                    )
                ],
            )
        raise Unavailable("测试中此数据源离线")


if __name__ == "__main__":
    assets = Path(__file__).resolve().parents[1] / "dist"
    if not (assets / "index.html").is_file():
        raise SystemExit("Please run npm run build first.")
    with tempfile.TemporaryDirectory(prefix="marcus-e2e-") as home:
        with Server(int(sys.argv[1]), Offline(Store(Path(home))), assets) as server:
            server.serve_forever()
