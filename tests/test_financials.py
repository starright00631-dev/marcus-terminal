"""Deterministic accounting fixtures. No network or vendor snapshots needed."""

import json
import math
import shutil
import subprocess
import unittest
from itertools import product
from pathlib import Path
from unittest.mock import patch

from marcus import financials as fin
from marcus.net import Invalid, Unavailable

CODE = "600519"
ROOT = Path(__file__).resolve().parents[1]


def fixture(period="2024-09-30", **overrides):
    return {
        "SECURITY_CODE": CODE,
        "SECURITY_NAME_ABBR": "示例股份",
        "ORG_TYPE": "通用",
        "REPORT_DATE": period + " 00:00:00",
        "NOTICE_DATE": "2024-10-29 00:00:00",
        "UPDATE_DATE": "2025-10-21 00:00:00",
        "CURRENCY": "CNY",
        "TOTALOPERATEREVE": 500,
        "PARENTNETPROFIT": 42,
        "KCFJCXSYJLR": 37,
        "ROEJQ": 8,
        "BPS": 3.45,
        "TOTAL_SHARE": 100,
        **overrides,
    }


def statements(rows):
    fields = fin._fields("通用")
    records = {}
    for period, revenue, profit, adjusted, cfo in rows:
        docs = {
            "main": {"ROEJQ": 5.4, "BPS": 18, "TOTAL_SHARE": 1000},
            "income": {
                "TOTAL_OPERATE_INCOME": revenue,
                "OPERATE_INCOME": revenue * 0.8,
                "OPERATE_COST": revenue * 0.6,
                "PARENT_NETPROFIT": profit,
                "DEDUCT_PARENT_NETPROFIT": adjusted,
                "BASIC_EPS": 3.2,
            },
            "balance": {"TOTAL_ASSETS": revenue * 10, "TOTAL_LIABILITIES": revenue * 6},
            "cash": {"NETCASH_OPERATE": cfo, "CONSTRUCT_LONG_ASSET": 1, "END_CCE": 43},
        }
        records[period] = fin._values(period, fields, docs)
    fin._calculate(fields, records, True)
    return records


class StatementMath(unittest.TestCase):
    def setUp(self):
        # Deliberately shuffled. Currency amounts are in yuan.
        self.all = statements(
            [
                ("2024-09-30", 350, 45, 29, 48),
                ("2023-12-31", 400, 40, 38, 41),
                ("2024-03-31", 110, 18, 12, 10),
                ("2023-09-30", 300, 30, 28, 32),
                ("2023-06-30", 200, 21, 20, 27),
                ("2024-06-30", 230, 26, 20, 29),
            ]
        )
        self.item = self.all["2024-09-30"]

    def test_single_quarter_flows(self):
        q = self.item["quarter"]
        self.assertEqual(q["revenue"], 120)
        self.assertEqual(q["profit"], 19)
        self.assertEqual(q["adjusted"], 9)
        self.assertEqual(q["cfo"], 19)
        self.assertAlmostEqual(q["profitYoY"], (19 / 9 - 1) * 100)
        self.assertEqual(self.all["2023-12-31"]["quarter"]["profit"], 10)
        self.assertEqual(self.all["2024-03-31"]["quarter"]["cfo"], 10)

    def test_trailing_flows_preserve_balance_values(self):
        t = self.item["ttm"]
        self.assertEqual((t["profit"], t["revenue"], t["adjusted"], t["cfo"]), (55, 450, 39, 57))
        self.assertEqual(self.all["2023-12-31"]["ttm"]["profit"], 40)
        for mode in ("ytd", "quarter", "ttm"):
            q = self.item[mode]
            self.assertEqual(q["assets"], 3500)
            self.assertEqual(q["debtRatio"], 60)
            self.assertEqual(q["endingCash"], 43)
            self.assertEqual(q["bps"], 18)
            self.assertEqual(q["shares"], 1000)

    def test_eps_and_reported_roe_are_not_additive(self):
        self.assertEqual(self.item["ytd"]["eps"], 3.2)
        for mode in ("quarter", "ttm"):
            self.assertIsNone(self.item[mode]["eps"])
            self.assertIsNone(self.item[mode]["roe"])

    def test_total_revenue_and_operating_revenue_are_distinct(self):
        t = self.item["ttm"]
        self.assertEqual(t["operatingRevenue"], 360)
        self.assertAlmostEqual(t["grossMargin"], 25)
        self.assertAlmostEqual(t["netMargin"], 55 / 450 * 100)
        self.assertAlmostEqual(t["fcf"], 56)
        self.assertIsNone(t["cashConversion"])

    def test_independent_reconciliations(self):
        b = self.item["bridge"]["quarter"]
        self.assertEqual(b["delta"], 10)
        self.assertAlmostEqual(b["scale"], 1.8)
        self.assertAlmostEqual(b["margin"], 8.2)
        self.assertEqual(b["recurring"], 1)
        self.assertEqual(b["other"], 9)
        self.assertAlmostEqual(b["scale"] + b["margin"], b["delta"])
        self.assertAlmostEqual(b["recurring"] + b["other"], b["delta"])
        self.assertIsNone(self.item["bridge"]["ttm"])

    def test_missing_period_does_not_shift_baseline(self):
        rows = statements(
            [
                ("2024-09-30", 100, 15, 9, 8),
                ("2024-03-31", 58, 8, 6, 2),
                ("2023-12-31", 90, 19, 10, 6),
                ("2023-06-30", 50, 10, 4, 2),
            ]
        )
        latest = rows["2024-09-30"]
        self.assertIsNone(latest["quarter"]["revenue"])
        self.assertIsNone(latest["ttm"]["revenue"])
        self.assertIsNone(latest["ytd"]["revenueYoY"])
        self.assertIsNone(latest["bridge"]["ytd"])
        self.assertEqual(latest["quarter"]["assets"], 1000)

    def test_loss_and_missing_keep_amounts_without_percentages(self):
        rows = statements(
            [
                ("2023-03-31", 0, -10, None, 0),
                ("2024-03-31", 80, 0, 2, 3),
            ]
        )
        row = rows["2024-03-31"]
        self.assertIsNone(row["ytd"]["profitYoY"])
        self.assertIsNone(row["ytd"]["cfoYoY"])
        self.assertIsNone(row["ytd"]["revenueYoY"])
        self.assertEqual(row["bridge"]["ytd"], {"delta": 10})
        self.assertEqual(row["quarter"]["netMargin"], 0)
        self.assertIsNone(rows["2023-03-31"]["ytd"]["nonRecurring"])


class StatementSources(unittest.TestCase):
    def test_invalid_code_never_contacts_provider(self):
        with patch.object(fin, "em") as em, self.assertRaises(Invalid):
            fin.financials("600519.SH")
        em.assert_not_called()

    def test_reject_wrong_ticker_future_ambiguous_and_non_rmb_reports(self):
        records = [
            fixture(SECURITY_CODE="000001"),
            fixture(CURRENCY="USD"),
            fixture(NOTICE_DATE="2999-11-01"),
            fixture(NOTICE_DATE="2024-09-28"),
            fixture(NOTICE_DATE="invalid"),
            fixture("2024-09-28"),
            fixture(),
            fixture(PARENTNETPROFIT=600),
        ]
        issues = []
        self.assertEqual(fin._index(CODE, records, "main", issues), {})
        self.assertEqual(len(issues), 2)
        self.assertEqual(len(fin._index(CODE, [fixture(), fixture()], "main", [])), 1)

    def test_no_matched_report_raises_for_stale_cache(self):
        with patch.object(fin, "em", return_value=([], 0)), self.assertRaises(Unavailable):
            fin.financials(CODE)

    def test_statement_routing_by_industry(self):
        for org, prefix in (("通用", "G"), ("银行", "B"), ("保险", "I"), ("证券", "S")):
            with self.subTest(org=org):

                def load(source, condition, *, n, sort, org=org):
                    self.assertEqual(condition, '(SECURITY_CODE="600519")')
                    self.assertEqual(n, 48)
                    self.assertEqual(sort, "REPORT_DATE")
                    row = fixture(ORG_TYPE=org, NONPERLOAN=1.1, NET_INTEREST_MARGIN=1.7)
                    if source.endswith("INCOME"):
                        row.update(OPERATE_INCOME=432, TOTAL_OPERATE_INCOME=500)
                    return [row], 1

                with patch.object(fin, "em", side_effect=load) as get:
                    data = fin.financials(CODE)
                self.assertCountEqual(
                    [call.args[0] for call in get.call_args_list],
                    [
                        "RPT_F10_FINANCE_MAINFINADATA",
                        *[
                            "RPT_F10_FINANCE_" + prefix + suffix
                            for suffix in ("INCOME", "BALANCE", "CASHFLOW")
                        ],
                    ],
                )
                y = data["rows"][0]["ytd"]
                self.assertEqual(y["revenue"], 500 if org == "通用" else 432)
                self.assertEqual("fcf" in y, org == "通用")
                if org == "银行":
                    self.assertEqual(y["npl"], 1.1)
                    self.assertEqual(y["nim"], 1.7)
                json.dumps(data, allow_nan=False)

    def test_partial_provider_and_substitutions(self):
        def load(src, *args, **kwargs):
            if src.endswith("CASHFLOW"):
                raise Unavailable("cash flow down")
            if src.endswith("INCOME"):
                return [fixture(PARENT_NETPROFIT=41, NOTICE_DATE="2024-10-30")], 1
            if src.endswith("BALANCE"):
                return [fixture(TOTAL_ASSETS=420, TOTAL_EQUITY=50, TOTAL_LIABILITIES=20)], 1
            return [fixture(NETCASH_OPERATE_PK=7, NETCASH_INVEST_PK="nan")], 1

        with patch.object(fin, "em", side_effect=load):
            data = fin.financials(CODE)
        row = data["rows"][0]
        self.assertTrue(any("现金流量表" in i for i in data["issues"]))
        self.assertTrue(any("资产负债" in i for i in row["flags"]))
        self.assertTrue(any("归母净利润" in i for i in row["flags"]))
        self.assertEqual(row["ytd"]["cfo"], 7)
        self.assertIsNone(row["ytd"]["cfi"])
        self.assertIsNone(row["ytd"]["fcf"])
        self.assertEqual(row["substitutions"]["cfo"], "NETCASH_OPERATE_PK")
        self.assertEqual(row["ytd"]["profit"], 41)
        self.assertEqual(row["filed"], "2024-10-30")
        self.assertEqual(row["dates"]["main"]["filed"], "2024-10-29")
        self.assertEqual(row["dates"]["income"]["filed"], "2024-10-30")
        self.assertEqual(row["updated"], "2025-10-21")


@unittest.skipUnless(
    shutil.which("node") and (ROOT / "node_modules/vite").is_dir(), "run npm ci for UI math"
)
class ValuationMath(unittest.TestCase):
    def test_slot_models_price_differences_hurdles_and_export(self):
        script = """
        import {createServer} from 'vite'
        import {json} from 'node:stream/consumers'
        const server=await createServer({
          configFile:false,logLevel:'silent',server:{middlewareMode:true,ws:false,watch:null},
          optimizeDeps:{noDiscovery:true}
        })
        try {
          const {scenarioResults,comparisonSheet}=await server.ssrLoadModule('/ui/Finance.tsx')
          const jobs=await json(process.stdin)
          const results=jobs.map(([m,b])=>[scenarioResults(m,b),comparisonSheet(m,b).rows])
          process.stdout.write(JSON.stringify(results,(_,v)=>typeof v==='number'&&!Number.isFinite(v)?'Invalid':v))
        } finally {await server.close()}
        """
        basis = dict(period="2026-06-30", price=10, bps=10, revenue=10_000_000_000, financial=False)
        pe = dict(method="pe", period="2026-06-30", growth="0", shares="10", margin="10", pe="10")
        pb = dict(method="pb", period="2026-06-30", roe=10, payout=25, pb=1)
        by_income = dict(
            low=pe | dict(period="2026-03-31", growth="-20", pe="8"),
            base=pe,
            high=pe | dict(growth=20, margin=15, shares=9, pe=12),
        )
        by_equity = dict(
            low=pb | dict(roe=-10, payout=0, pb=0.9), base=pb, high=pb | dict(pb=1.2, payout=100)
        )
        mixed = dict(base=pe, high=pb)
        jobs = [
            (by_income, basis),
            (by_equity, basis | dict(financial=True)),
            (mixed, basis),
            (mixed, basis | dict(financial=True)),
            (mixed, basis | dict(revenue=None, bps=None)),
            (dict(low=pe), basis | dict(price=None)),
            (dict(high=pe), basis | dict(price=12, revenue=15_000_000_000, period="2026-09-30")),
            (
                dict(
                    low=pe | dict(shares=0),
                    base=pb | dict(payout=101),
                    high=pb | dict(roe=-5, payout=2),
                ),
                basis,
            ),
        ]
        results = json.loads(
            subprocess.check_output(
                ["node", "--input-type=module", "-e", script],
                input=json.dumps(jobs).encode(),
                cwd=ROOT,
                timeout=45,
            )
        )
        income, book, mix, bank, no_basis, no_quote, revised, invalid = [entry[0] for entry in results]
        for values, prices in ((income, [6.4, 10, 24]), (book, [8.1, 10.75, 12])):
            for case, expected in zip(values, prices, strict=True):
                self.assertAlmostEqual(case["price"], expected)
                self.assertAlmostEqual(case["gap"], 100 * (expected / 10 - 1))
                self.assertAlmostEqual(case["delta"], expected - prices[1])
                self.assertAlmostEqual(case["operations"] + case["repricing"], case["delta"])
                self.assertAlmostEqual(case["required"] * case["perShare"], 10)
                self.assertAlmostEqual(case["hurdle"] * case["inputs"]["multiple"], 10)
        self.assertTrue(income[0]["old"])
        self.assertFalse(income[1]["old"])
        self.assertAlmostEqual(income[2]["operations"], 10)
        self.assertAlmostEqual(income[2]["repricing"], 4)
        self.assertAlmostEqual(income[2]["sensitivity"], 1.6)
        self.assertAlmostEqual(income[2]["implied"], 6.25)
        self.assertAlmostEqual(income[2]["headroom"], 8.75)
        self.assertAlmostEqual(book[1]["sensitivity"], 0.075)
        self.assertAlmostEqual(book[1]["implied"], 0)
        self.assertAlmostEqual(book[2]["sensitivity"], 0)
        self.assertIsNone(book[2]["implied"])
        self.assertIsNone(book[2]["headroom"])
        self.assertIsNone(mix[0])
        self.assertAlmostEqual(mix[2]["delta"], 0.75)
        self.assertIsNone(mix[2]["operations"])
        self.assertIsNone(mix[2]["repricing"])
        self.assertTrue(bank[1]["blocked"])
        self.assertIsNone(bank[1]["price"])
        self.assertIsNone(bank[2]["delta"])
        for entry in [*no_basis[1:], *invalid]:
            self.assertIsNone(entry["price"])
        self.assertEqual(no_quote[0]["price"], 10)
        for key in ("gap", "implied", "required", "hurdle", "delta", "headroom"):
            self.assertIsNone(no_quote[0][key])
        self.assertEqual(revised[2]["price"], 15)
        self.assertAlmostEqual(revised[2]["gap"], 25)
        self.assertTrue(revised[2]["old"])
        worksheet = {key: cells for key, *cells in results[0][1]}
        self.assertEqual(worksheet["指标"], ["保守", "基准", "乐观"])
        self.assertEqual(worksheet["保存时财期"], ["2026-03-31", "2026-06-30", "2026-06-30"])
        self.assertEqual(worksheet["状态"], ["新财期重算，请复核", "同财期", "同财期"])
        self.assertEqual(worksheet["情景期末"], ["2027-06-30"])
        self.assertEqual(worksheet["假设股数（亿股）"], [10, 10, 9])
        self.assertEqual(worksheet["每股情景价（元）"], [r["price"] for r in income])

    def test_prices_and_inverses_in_actual_ui(self):
        # Call the same TypeScript implementation as the screen, without DOM, network or a server port.
        script = """
        import {createServer} from 'vite'
        import {json} from 'node:stream/consumers'
        const server=await createServer({
          configFile:false,logLevel:'silent',server:{middlewareMode:true,ws:false,watch:null},
          optimizeDeps:{noDiscovery:true}
        })
        try {
          const {project}=await server.ssrLoadModule('/ui/Finance.tsx')
          const inputs=await json(process.stdin)
          process.stdout.write(JSON.stringify(inputs.map(project)))
        } finally {await server.close()}
        """
        cases = []
        for growth, margin, multiple in product(
            [-110, -100, -99, -10, 0, 4, 10, 30], [None, -1, 0, 5, 10, 20], [None, 0, 2, 10, 20]
        ):
            cases.append(
                dict(
                    method="pe",
                    base=200,
                    price=22,
                    shares=20,
                    growth=growth,
                    margin=margin,
                    multiple=multiple,
                )
            )
        for roe, payout, multiple in product(
            [None, -110, -5, 0, 5, 10, 20], [None, -1, 0, 20, 30, 100, 101], [None, 0, 0.7, 1, 1.2, 3]
        ):
            cases.append(
                dict(method="pb", base=30, price=40, roe=roe, payout=payout, multiple=multiple)
            )
        cases.extend(
            [
                dict(method="pb", base=20, price=10, payout=40, roe=10, multiple=1),
                dict(method="pb", base=20, price=10, payout=0, roe=10, multiple=1),
                dict(method="pe", base=20, price=10, growth=10, margin=5, multiple=None, shares=10),
                dict(method="pe", base=20, price=10, growth=10, margin=5, multiple=10, shares=1e-320),
            ]
        )
        outputs = json.loads(
            subprocess.check_output(
                ["node", "--input-type=module", "-e", script],
                input=json.dumps(cases).encode(),
                cwd=ROOT,
                timeout=45,
            )
        )
        for item, result in zip(cases, outputs, strict=True):
            with self.subTest(case=item):
                multiple = item["multiple"] or 0
                price = item["price"]
                if item["method"] == "pe":
                    sales_per_share = item["base"] / item["shares"] * (1 + item["growth"] / 100)
                    if (
                        item["growth"] <= -100
                        or (item["margin"] or 0) <= 0
                        or multiple <= 0
                        or not math.isfinite(sales_per_share)
                    ):
                        self.assertIsNone(result["priceCase"])
                        continue
                    self.assertAlmostEqual(
                        result["priceCase"], sales_per_share * multiple * item["margin"] / 100
                    )
                    self.assertAlmostEqual(
                        price, sales_per_share * multiple * result["impliedMargin"] / 100
                    )
                else:
                    roe, payout = item["roe"], item["payout"]
                    if (
                        roe is None
                        or roe <= -100
                        or payout is None
                        or not 0 <= payout <= 100
                        or (roe < 0 and payout > 0)
                        or multiple <= 0
                    ):
                        self.assertIsNone(result["priceCase"])
                        continue
                    principal = item["base"] * multiple
                    retained = (100 - payout) / 10000
                    self.assertAlmostEqual(result["priceCase"], principal * (1 + roe * retained))
                    if payout == 100 or (price < principal and payout > 0):
                        self.assertIsNone(result["impliedRoe"])
                    else:
                        self.assertAlmostEqual(price, principal * (1 + result["impliedRoe"] * retained))


if __name__ == "__main__":
    unittest.main()
