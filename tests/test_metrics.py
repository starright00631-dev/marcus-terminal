"""Offline checks of the TypeScript calculations used by four terminal views.

Run after npm ci. Vite compiles the real modules in middleware mode with no
listening port. All prices, portfolio records and statements here are synthetic.
"""

import json
import math
import random
import shutil
import statistics
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# Keep the JS boundary small. Calculations use UI functions, while independent
# expected values are checked in Python. A nonfinite result must not be silently
# converted to JSON null and pass a test expecting an unavailable observation.
RUN = r"""
import {createServer} from "vite"
import {readFileSync} from "node:fs"
const server=await createServer({
  configFile:false, logLevel:"silent",
  server:{middlewareMode:true,ws:false,watch:null}, optimizeDeps:{noDiscovery:true}
})
try {
  const [model,compare,portfolio,screen]=await Promise.all(
    ["model.ts","Compare.tsx","Portfolio.tsx","Screen.tsx"].map(f=>server.ssrLoadModule("/ui/"+f))
  )
  const jobs=JSON.parse(readFileSync(0,"utf8"))
  const actions={
    ...model,...compare,...portfolio,...screen,
    filtered:(rows,criteria,codes=[])=>screen.filter(rows,{...screen.emptyScreen,...criteria},codes).map(x=>x.code),
    rankedCodes:(...args)=>model.ranked(...args).map(x=>x.code),
    peers:(...args)=>compare.sectorPeers(...args).map(x=>x.code),
    columnsFor:(rows)=>rows.map(r=>Object.fromEntries(screen.columns.map(c=>[c.id,c.v(r)??null]))),
    book:(currency,positions)=>portfolio.currencyBook(currency,positions.map(r=>({...r,...model.position(r.h,r.q)}))),
    parsed:(text)=>{try{return portfolio.parsePositions(text)}catch(e){return {error:e.message}}},
    invalidSeries:()=>[NaN,Infinity,-Infinity].map(x=>compare.stats([120,100,x,111])),
    labelRoundTrip:(codes)=>[...Object.keys(model.indices),...codes].map(code=>[code,model.directSymbol(model.label(code))]),
    medianFinite:()=>model.median([null,3,5,NaN,Infinity,undefined,-Infinity,0,13]),
  }
  const results=jobs.map(([method,...args])=>actions[method](...args))
  const safe=(key,v)=>typeof v==="number" && !Number.isFinite(v)?"!Nonfinite":v
  process.stdout.write(JSON.stringify(results,safe))
} finally {await server.close()}
"""


def series(code, dates, prices):
    return {
        "code": code,
        "bars": [{"date": day, "close": close} for day, close in zip(dates, prices, strict=True)],
    }


def security(code, name, sector, pct, amount, revenue, profit, pe, growth, period="2025-09-30"):
    unit = 100_000_000
    quote = dict(
        code=code,
        name=name,
        pct=pct,
        amount=amount * unit if amount is not None else None,
        pe=pe,
        day="2026-01-05",
        time="15:00:00",
        source="test",
    )
    facts = dict(
        code=code,
        name=name,
        sector=sector,
        period=period,
        filed="2025-10-30",
        revenue=None if revenue is None else revenue * unit,
        profit=None if profit is None else profit * unit,
        profitYoY=growth,
    )
    return dict(code=code, name=name, q=quote, f=facts)


def holding(code, shares, cost, price, change, currency="CNY", day="2025-06-30"):
    record = dict(code=code, h=dict(shares=shares, cost=cost, currency="CNY"))
    if price is not None:
        record["q"] = dict(code=code, currency=currency, day=day, price=price, change=change)
    return record


def bounds(field, low="", high=""):
    return {"field": field, "min": str(low), "max": str(high)}


def returns(prices):
    return [(b - a) / a for a, b in zip(prices, prices[1:], strict=False)]


@unittest.skipUnless(
    shutil.which("node") and (ROOT / "node_modules/vite").is_dir(), "run npm ci for UI metrics"
)
class Metrics(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        jobs = {}

        def add(name, method, *args):
            jobs[name] = [method, *args]

        dates = ["2024-02-28", "2024-02-29", "2024-03-01", "2024-03-04", "2024-03-31"]
        a = series("A", dates, [80, 100, 110, 125, 120])
        b = series("B", dates + ["2024-04-01"], [42, 40, None, 45, 44, 60])
        add("month", "align", [a, b], 1)
        add("same_days", "align", [a, b], 0)
        add("empty", "align", [], 12)
        add("gap", "align", [a, series("B", ["2024-04-01"], [99])], 0)
        add("single", "align", [a, series("B", ["2024-02-28"], [3])], 0)
        add("zero_base", "align", [series("Z", dates, [0, 10, 9, 12, 14])], 0)
        add("neg_inside", "align", [series("Z", dates, [5, 10, -2, 12, 14])], 0)
        add("leap", "align", [series("A", ["2023-02-27", "2023-02-28", "2024-02-29"], [1, 2, 3])], 12)
        c = series("C", [dates[i] for i in (0, 1, 2, 4)], [10, 9, 8, 7])
        add("three_way", "align", [a, b, c], 0)
        add("move", "priceMove", a["bars"], 3)
        add("short", "priceMove", a["bars"], 5)
        add("zero_then", "priceMove", [dict(close=0), dict(close=100)], 1)
        add("zero_last", "priceMove", [dict(close=12), dict(close=0)], 1)
        add("negative_last", "priceMove", [dict(close=12), dict(close=-3)], 1)

        add("bad_between", "priceMove", [dict(close=15), dict(close=-2), dict(close=30)], 2)
        add("bad_before", "priceMove", [dict(close=0), dict(close=15), dict(close=30)], 1)

        for i, x in enumerate(([], [100], [100, 0], [100, -3], [20, 30, 0, 40])):
            add(f"bad_{i}", "stats", x)
        add("nonfinite", "invalidSeries")
        add("two", "stats", [100, 80], [100, 120])
        add("three", "stats", [100, 80, 100], [20, 21, 22])
        add("flat", "stats", [20, 20, 20, 20], [3, 4, 3, 4])
        add("constant_return", "stats", [110, 130, 104, 117], [100, 110, 121, 133.1])
        add("mismatch", "stats", [100, 97, 100, 125], [3, 4])
        add("negative_bench", "stats", [100, 97, 100, 125], [3, 4, -2, 9])
        add("known_drawdown", "stats", [100, 120, 90, 110, 150, 120, 170])
        add("opposite", "stats", [100, 110, 99, 108.9, 98.01], [100, 90, 99, 89.1, 98.01])
        rng = random.Random(20270101)
        cls.paths = []
        for i in range(64):
            prices = [rng.uniform(5, 95)]
            market = [rng.uniform(1000, 5000)]
            for _ in range(rng.randint(3, 270)):
                move = rng.uniform(-0.08, 0.08)
                market.append(market[-1] * (1 + move))
                prices.append(prices[-1] * (1 + 0.55 * move + rng.uniform(-0.12, 0.12)))
            cls.paths.append((prices, market))
            add(f"path_{i}", "stats", prices, market)

        add("median", "medianFinite")
        add("no_median", "median", [None, None])
        add("odd_median", "median", [10, -5, 2])
        add(
            "rank",
            "rankedCodes",
            "000001",
            [{"code": "sh000001", "name": "上证指数"}, {"code": "000001", "name": "平安银行"}],
            [],
        )
        add(
            "pinyin",
            "rankedCodes",
            "gzmt",
            [
                dict(code="600519", name="贵州茅台", py="gzmt"),
                dict(code="600519", name="贵州茅台", py="gzmt"),
            ],
            [],
        )
        add("dedup", "quotesPath", ["000001", "hk00700", "000001", "usAAPL"])
        for i, (field, op, value) in enumerate(
            [
                ("profitYoY", "gte", 0),
                ("roe", "lte", 0),
                ("price", "lte", 1),
                ("pct", "gte", -5),
                ("revenueYoY", "gte", 0),
            ]
        ):
            add(
                f"rule_{i}",
                "hitRule",
                dict(field=field, op=op, value=value),
                dict(q=dict(pct=-5, price=None), f=dict(profitYoY=0, roe=0, revenueYoY=-1)),
            )

        main = holding("000001", 100, 12.5, 14, -0.1)
        small = holding("002594", 10.5, 25, 20, 0)
        unknown = holding("600519", 50, 100, None, None)
        foreign = holding("usAAPL", 4, 200, 180, 3, "USD")
        zero = holding("000333", 200, 0, 80, 1.5)
        for i, row in enumerate(
            [
                main,
                small,
                unknown,
                foreign,
                zero,
                holding("600519", 1, 99, 0, 0),
                holding("600519", 1, 99, -2, 0),
            ]
        ):
            add(f"holding_{i}", "position", row["h"], row.get("q"))
        us = holding("usAAPL", 0.75, 200, 180, 3, "USD")
        us["h"]["currency"] = "USD"
        add("usd_book", "book", "USD", [us])
        add("book", "book", "CNY", [small, unknown, main, foreign])
        add("no_prices", "book", "CNY", [unknown, foreign])
        add("split_days", "book", "CNY", [small, holding("000333", 100, 10, 12, 0.5, day="2025-06-27")])
        add("no_change", "book", "CNY", [main, holding("600519", 4, 120, 130, None)])

        add(
            "positions",
            "parsed",
            "代码\t股数\t成本\t币种\r\n000001.SZ\t100\t12.55\tCNY\r\n"
            "00700.HK,20,320.5,HKD\nBRK-B 0.25 350 USD\n600519.SH，100，0，CNY\n",
        )
        add(
            "pad",
            "parsed",
            "333 100 80 CNY\n700 20 332 HKD\n1 3 10 CNY\n858 4 140 CNY\n80700 4 200 CNY",
        )
        add("ticker_named_code", "parsed", "CODE 3 12 USD")
        cls.invalid = [
            "",
            "代码 股数 成本 币种",
            "000333 0 90 CNY",
            "000333 -1 3 CNY",
            "000333 3 -4 CNY",
            "600519 1 3 EUR",
            "600519 1 NaN CNY",
            "600519 1,000 900 CNY",
            "600519 4 20",
            "600519 1 2 CNY\n600519.SH 1 2 CNY",
            "AAPL 1 120 USD\nusAAPL 2 130 USD",
            "000001.SH 20 300 CNY",
            "sh000300 100 30 CNY",
            "hkHSI 1 400 HKD",
            "HSI.HK 1 400 USD",
            "AAPL.HK 5 20 USD",
            "us.INX 5 20 USD",
            "600519.SZ 1 23 CNY",
            "sz600519.SH 1 23 CNY",
            "AAPL 10 99 CNY",
            "600519 0x100 200 CNY",
            "600519 1e307 1e300 CNY",
            "600519 " + "9" * 200 + " " + "9" * 200 + " CNY",
        ]
        for i, line in enumerate(cls.invalid):
            add(f"reject_{i}", "parsed", line)
        cls.symbols = {
            "000001": "000001",
            "000001.SZ": "000001",
            "000001.SH": "sh000001",
            "sh600519": "600519",
            "920001.BJ": "920001",
            "700": "hk00700",
            "00700.HK": "hk00700",
            "hk00700": "hk00700",
            "hsi.hk": "hkHSI",
            "hkHSTECH": "hkHSTECH",
            "AAPL.HK": None,
            "AAPL.SH": None,
            "600519.BJ": None,
            "00700.SZ": None,
            "600519.HK": None,
            "BRK-B": "usBRK.B",
            "brk.b.us": "usBRK.B",
            "NVDA": "usNVDA",
            "usAAPL": "usAAPL",
            "AAPL.US": "usAAPL",
            "aapl.us": "usAAPL",
            "USO.US": "usUSO",
            "sz600519.SH": None,
            "sh600519.SH": "600519",
            "S&P": None,
        }
        add(
            "labels",
            "labelRoundTrip",
            ["000001", "600519", "920001", "hk00700", "hk80700", "usUSO", "usUS", "usBRK.B"],
        )
        for text in cls.symbols:
            add("symbol_" + text, "directSymbol", text)

        rows = [
            security("600519", "甲", "食品", 2, 5, 200, 45, 20, 15),
            security("000333", "乙", "食品", -2, 5, 100, 15, 10, 10),
            security("688001", "*ST丙", "食品", None, None, 0, 50, -2, -10),
            security("300750", "丁", "食品", 1, 1, 30, 0, 15, 0, "2025-06-30"),
            security("920000", "戊", "电池", 3, 9, 3, -1, None, None),
            security("601398", "ST己", "银行", None, 0, None, None, None, -1),
        ]
        for row, cap in zip(rows, [100, 500, 300, 800, 600, 400], strict=True):
            row["q"]["cap"] = cap * 1e8
        add("bounds", "filtered", rows, dict(filters=[bounds("amount", 5, 5), bounds("pe", 10, 20)]))
        add("ascending", "filtered", rows, dict(desc=False, sort="amount"))
        add("positive_growth", "filtered", rows, dict(filters=[bounds("profitYoY", 0)]))
        add("exact_zero", "filtered", rows, dict(filters=[bounds("profitYoY", 0, 0)]))
        add("missing", "filtered", rows, dict(filters=[bounds("pe")]))
        add("invalid", "filtered", rows, dict(filters=[bounds("amount", 10, 0)]))
        add("unknown", "filtered", rows, dict(filters=[bounds("bad_metric", 1)]))
        add(
            "active", "filtered", rows, dict(sector="食品", noST=True, watch=True), ["688001", "000333"]
        )
        add("board", "filtered", rows, dict(board="北交所", filters=[bounds("profit", -1, -1)]))
        add("columns", "columnsFor", rows)
        add(
            "unusable_base",
            "columnsFor",
            [
                security("000001", "样本", "金融", None, 1, -4, 2, 1, 2),
                security("000002", "样本", "金融", None, 1, 4, None, 1, 2),
            ],
        )
        add("sector", "sectorList", rows)
        add("peers", "peers", "600519", rows)
        add(
            "unknown_sector",
            "peers",
            "600519",
            [dict(code="600519", f=dict(sector="未分类")), *rows[1:]],
        )
        add("sheet", "snapshotSheet", rows)
        add("only_factors", "combine", None, [r["f"] for r in rows])
        add("left_join", "combine", [r["q"] for r in rows[:2]], [r["f"] for r in rows[1:]])

        out = subprocess.check_output(
            ["node", "--input-type=module", "-e", RUN],
            cwd=ROOT,
            timeout=60,
            input=json.dumps(list(jobs.values())).encode(),
        )
        cls.got = dict(zip(jobs, json.loads(out), strict=True))

    def test_overlap_and_calendar_ends(self):
        month = self.got["month"]
        # March 31 minus one month clamps to February 29. The later
        # closing date of just one security must not shift the cutoff.
        self.assertEqual(month["dates"], ["2024-02-29", "2024-03-04", "2024-03-31"])
        self.assertEqual(month["matrix"], [[100, 125, 120], [40, 45, 44]])
        for actual, expected in zip(month["paths"], [[0, 25, 20], [0, 12.5, 10]], strict=True):
            for x, y in zip(actual, expected, strict=True):
                self.assertAlmostEqual(x, y)
        self.assertEqual(self.got["same_days"]["dates"], ["2024-02-28", *month["dates"]])
        cross = self.got["three_way"]
        self.assertEqual(cross["dates"], ["2024-02-28", "2024-02-29", "2024-03-31"])
        self.assertEqual(cross["matrix"], [[80, 100, 120], [42, 40, 44], [10, 9, 7]])
        self.assertEqual(self.got["leap"]["dates"], ["2023-02-28", "2024-02-29"])

    def test_sparse_and_invalid_alignment(self):
        self.assertEqual(self.got["empty"], dict(dates=[], matrix=[], paths=[]))
        self.assertEqual(self.got["gap"], dict(dates=[], matrix=[[], []], paths=[[], []]))
        self.assertEqual(
            self.got["single"], dict(dates=["2024-02-28"], matrix=[[80], [3]], paths=[[0], [0]])
        )
        for case in ("zero_base", "neg_inside"):
            with self.subTest(case=case):
                self.assertEqual(self.got[case]["paths"], [[]])

    def test_moves_count_intervals_and_validate_entire_window(self):
        self.assertAlmostEqual(self.got["move"], 20)
        self.assertAlmostEqual(self.got["bad_before"], 100)
        for case in ("short", "zero_then", "zero_last", "negative_last", "bad_between"):
            with self.subTest(case=case):
                self.assertIsNone(self.got[case])

    def test_insufficient_or_nonpositive_prices(self):
        missing = dict(gain=None, dd=None, vol=None, corr=None)
        for i in range(5):
            self.assertEqual(self.got[f"bad_{i}"], missing)
        self.assertEqual(self.got["nonfinite"], [missing] * 3)
        pair = self.got["two"]
        self.assertAlmostEqual(pair["gain"], -20)
        self.assertAlmostEqual(pair["dd"], -20)
        self.assertIsNone(pair["vol"])
        self.assertIsNone(pair["corr"])
        triple = self.got["three"]
        self.assertAlmostEqual(triple["gain"], 0)
        self.assertAlmostEqual(triple["dd"], -20)
        self.assertAlmostEqual(triple["vol"], statistics.stdev([-0.2, 0.25]) * 100 * math.sqrt(252))
        self.assertIsNone(triple["corr"])

    def test_drawdown_and_unusable_benchmarks(self):
        # Both losses are 30. The earlier drop from 120 to 90 has the
        # larger percentage loss, and the series recovers before the end.
        self.assertAlmostEqual(self.got["known_drawdown"]["dd"], -25)
        self.assertAlmostEqual(self.got["known_drawdown"]["gain"], 70)
        self.assertAlmostEqual(self.got["opposite"]["corr"], -1)
        self.assertEqual(self.got["flat"], dict(gain=0, dd=0, vol=0, corr=None))
        self.assertIsNone(self.got["constant_return"]["corr"])
        for case in ("mismatch", "negative_bench"):
            with self.subTest(case=case):
                stats = self.got[case]
                self.assertAlmostEqual(stats["gain"], 25)
                self.assertAlmostEqual(stats["dd"], -3)
                self.assertIsNone(stats["corr"])
                self.assertGreater(stats["vol"], 0)

    def test_against_independent_python_statistics(self):
        for i, (prices, market) in enumerate(self.paths):
            with self.subTest(path=i, n=len(prices)):
                xs, ys = returns(prices), returns(market)
                stats = self.got[f"path_{i}"]
                dd = min(100 * (p / max(prices[: j + 1]) - 1) for j, p in enumerate(prices))
                self.assertAlmostEqual(
                    stats["gain"], 100 * (prices[-1] - prices[0]) / prices[0], places=9
                )
                self.assertAlmostEqual(stats["dd"], dd, places=9)
                self.assertAlmostEqual(
                    stats["vol"], 100 * statistics.stdev(xs) * math.sqrt(252), places=9
                )
                self.assertAlmostEqual(stats["corr"], statistics.correlation(xs, ys), places=9)
                self.assertLessEqual(abs(stats["corr"]), 1)

    def test_median_and_rules_distinguish_missing_from_zero(self):
        self.assertEqual(self.got["median"], 4)
        self.assertEqual(self.got["odd_median"], 2)
        self.assertIsNone(self.got["no_median"])
        for i, expected in enumerate([True, True, None, True, False]):
            with self.subTest(i=i):
                self.assertIs(self.got[f"rule_{i}"]["hit"], expected)

    def test_market_identifiers_and_duplicate_quotes(self):
        for raw, canonical in self.symbols.items():
            with self.subTest(raw=raw):
                self.assertEqual(self.got["symbol_" + raw], canonical)
        self.assertEqual(self.got["rank"], ["000001", "sh000001"])
        self.assertEqual(self.got["pinyin"], ["600519"])
        self.assertEqual(self.got["dedup"], "/api/quotes?codes=000001,hk00700,usAAPL")

    def test_every_index_and_sample_stock_label_round_trips(self):
        for canonical, parsed in self.got["labels"]:
            with self.subTest(code=canonical):
                self.assertEqual(parsed, canonical)

    def test_pasted_positions(self):
        self.assertEqual(
            self.got["positions"],
            {
                "000001": dict(shares=100, cost=12.55, currency="CNY"),
                "hk00700": dict(shares=20, cost=320.5, currency="HKD"),
                "usBRK.B": dict(shares=0.25, cost=350, currency="USD"),
                "600519": dict(shares=100, cost=0, currency="CNY"),
            },
        )
        self.assertEqual(
            self.got["ticker_named_code"], {"usCODE": dict(shares=3, cost=12, currency="USD")}
        )
        self.assertEqual(set(self.got["pad"]), {"000333", "hk00700", "000001", "000858", "hk80700"})

    def test_rejected_positions(self):
        for i, bad_input in enumerate(self.invalid):
            with self.subTest(bad_input=bad_input):
                self.assertTrue(self.got[f"reject_{i}"].get("error"))

    def test_share_values_and_currency_mismatches(self):
        self.assertEqual(self.got["holding_0"], dict(value=1400, cost=1250, pnl=150, ret=12, today=-10))
        self.assertEqual(
            self.got["holding_1"], dict(value=210, cost=262.5, pnl=-52.5, ret=-20, today=0)
        )
        self.assertEqual(
            self.got["holding_4"], dict(value=16000, cost=0, pnl=16000, ret=None, today=300)
        )
        for i, cost in [(2, 5000), (3, 800), (5, 99), (6, 99)]:
            with self.subTest(i=i):
                self.assertEqual(
                    self.got[f"holding_{i}"],
                    dict(value=None, cost=cost, pnl=None, ret=None, today=None),
                )

    def test_book_only_aggregates_priced_positions(self):
        book = self.got["book"]
        self.assertEqual(len(book["rows"]), 4)
        self.assertEqual([r["code"] for r in book["priced"]], ["000001", "002594"])
        self.assertEqual(book["currency"], "CNY")
        self.assertEqual(book["date"], "2025-06-30")
        self.assertEqual(book["value"], 1610)
        self.assertEqual(book["cost"], 1512.5)
        self.assertEqual(book["pnl"], 97.5)
        self.assertAlmostEqual(book["ret"], 100 * 97.5 / 1512.5)
        self.assertEqual(book["today"], -10)
        usd = self.got["usd_book"]
        self.assertEqual(
            [usd[k] for k in ("currency", "value", "cost", "pnl", "ret", "today")],
            ["USD", 135, 150, -15, -10, 2.25],
        )
        self.assertEqual(self.got["split_days"]["date"], "报价日期不一")
        self.assertEqual(self.got["no_prices"]["priced"], [])
        self.assertIsNone(self.got["no_prices"]["ret"])
        for case in ("no_prices", "split_days", "no_change"):
            with self.subTest(case=case):
                self.assertIsNone(self.got[case]["today"])

    def test_filter_inclusive_bounds_missing_values_and_ties(self):
        self.assertEqual(self.got["bounds"], ["000333", "600519"])
        self.assertEqual(
            self.got["ascending"], ["601398", "300750", "000333", "600519", "920000", "688001"]
        )
        self.assertEqual(self.got["positive_growth"], ["000333", "600519", "300750"])
        self.assertEqual(self.got["exact_zero"], ["300750"])
        self.assertEqual(self.got["missing"], ["000333", "600519", "300750", "688001"])
        self.assertEqual(self.got["invalid"], [])
        self.assertEqual(self.got["unknown"], [])
        self.assertEqual(self.got["active"], ["000333"])
        self.assertEqual(self.got["board"], ["920000"])

    def test_screen_amounts_and_positive_revenue_requirement(self):
        columns = self.got["columns"]
        self.assertEqual(columns[0]["amount"], 5)
        self.assertEqual(columns[0]["cap"], 100)
        self.assertEqual(columns[0]["revenue"], 200)
        self.assertEqual(columns[0]["profit"], 45)
        self.assertEqual([x["margin"] for x in columns[:4]], [22.5, 15, None, 0])
        self.assertAlmostEqual(columns[4]["margin"], -100 / 3)
        self.assertIsNone(columns[5]["margin"])
        self.assertEqual([x["margin"] for x in self.got["unusable_base"]], [None, None])

    def test_same_period_peers_and_sector_averages(self):
        self.assertEqual(self.got["peers"], ["000333", "688001"])
        self.assertEqual(self.got["unknown_sector"], [])
        self.assertEqual(
            self.got["sector"],
            [
                dict(name="电池", n=1, avg=3),
                dict(name="食品", n=3, avg=1 / 3),
                dict(name="银行", n=0, avg=None),
            ],
        )

    def test_market_join_and_export_audit_fields(self):
        facts = self.got["only_factors"]
        self.assertEqual(len(facts), 6)
        self.assertTrue(all(r.get("f") and not r.get("q") for r in facts))
        quotes = self.got["left_join"]
        self.assertEqual([r["code"] for r in quotes], ["600519", "000333"])
        self.assertIsNone(quotes[0].get("f"))
        self.assertEqual(quotes[1]["f"]["code"], "000333")
        headers, *rows = self.got["sheet"]["rows"]
        self.assertEqual(len(rows), 6)
        data = {row[0]: dict(zip(headers, row, strict=True)) for row in rows}
        self.assertEqual(data["000333"]["行情源"], "test")
        self.assertEqual(data["000333"]["行情日期"], "2026-01-05")
        self.assertEqual(data["000333"]["报告期"], "2025-09-30")
        self.assertEqual(data["000333"]["公告日期"], "2025-10-30")
        self.assertEqual(data["000333"]["营业总收入 (亿)"], 100)
        self.assertEqual(data["300750"]["归母净利 (亿)"], 0)
        self.assertIsNone(data["601398"]["归母净利 (亿)"])


if __name__ == "__main__":
    unittest.main()
