"""Offline fixtures, including the fiscal-slot and currency cases seen in the live sources."""

import json
import unittest
from tempfile import TemporaryDirectory
from unittest.mock import patch

from marcus import global_markets as gm
from marcus.net import Invalid, Unavailable
from marcus.service import Service
from marcus.store import Store


def _quote(code="hk00700", ticker="00700", currency="HKD"):
    f = [""] * 80
    sample = {
        1: "中文名",
        2: ticker,
        3: "12.30",
        4: "12",
        5: "12.1",
        6: "300",
        30: "2026/12/31 11:59:59",
        31: "0.30",
        32: "2.50",
        33: "12.4",
        34: "11.9",
        35: currency,
        36: "300",
        37: "3645.20",
        38: "0.50",
        39: "13.2",
        44: "1.1",
        45: "2.2",
        46: "English name",
        57: "15.3",
        58: "3.1",
        59: "0.25",
        75: currency,
    }
    for i, v in sample.items():
        f[i] = v
    return f'v_{code}="' + "~".join(f) + '";'


def _fact(
    name,
    value,
    *,
    ticker="00700",
    period="2026/Q9",
    currency="CNY",
    start="2026-01-01",
    end="2026-09-30",
    standard="IFRS",
):
    return dict(
        SECURITY_CODE=ticker,
        REPORT=period,
        CURRENCY_CODE=currency,
        START_DATE=start,
        REPORT_DATE=end,
        ACCOUNT_STANDARD=standard,
        ITEM_NAME=name,
        AMOUNT=value,
    )


def _row(period, values, *, currency="CNY", start="2026-01-01", end="2026-09-30", standard="IFRS"):
    return dict(
        period=period,
        start=start,
        end=end,
        currency=currency,
        standard=standard,
        values=values,
        labels={k: k for k in values},
        derived=None,
    )


class MarketTests(unittest.TestCase):
    def test_symbol_isolation(self):
        for code in ("hk00700", "usAAPL", "usBRK.B", "usF", *gm.INTER_INDEX):
            self.assertTrue(gm.valid(code))
        for code in (
            "600519",
            "HK700",
            "hk００７００",
            "usAAPL.N?",
            "USGOOG",
            "usBRK/B",
            "usF\n",
            "hk700",
            "usABC,usTSM",
            None,
            {},
        ):
            self.assertFalse(gm.valid(code))
        with self.assertRaises(Invalid):
            gm.quotes(["usAAPL", "usAAPL&debug"])
        with self.assertRaises(Invalid):
            gm.overview("hkHSI")
        with self.assertRaises(Invalid):
            gm.bars("usAAPL", "hfq")

    def test_directory_and_search(self):
        def getter(url, *args, **kwargs):
            if "nasdaq" in url:
                return b"Y|AA|Example|Q|G|N|100|N|\nY|ZZZ|Test|Q|G|N|100|Y|\n"
            return b'[{"c":"00700","n":"Tencent"},{"c":"60000","n":"Bull"}]'

        with patch.object(gm, "request", side_effect=getter):
            self.assertEqual([r["code"] for r in gm.directory()], ["hk00700", "usAA"])
        self.assertEqual(gm._query("BRK.B"), "BRK_B")
        self.assertEqual(gm._query("0700.HK"), "00700")
        self.assertEqual(gm._query("usAAPL"), "AAPL")
        self.assertEqual(gm._query("USO"), "USO")
        raw = {
            "QuotationCodeTable": {
                "Data": [
                    {"Classify": "UsStock", "Code": "BRK_B", "Name": "Target"},
                    {"Classify": "XETR", "Code": "BRK_B", "Name": "Wrong exchange"},
                ]
            }
        }
        with patch.object(gm, "fetch", return_value=raw):
            self.assertEqual(gm.search("BRK-B"), [dict(code="usBRK.B", name="Target", py="")])

    def test_search_fallback_handles_escaped_unicode(self):
        msg = 'v_hint="hk~00700~\\u817e\\u8baf~txkg~GP^us~brk.b.n~BRK~bk~GP^sh~000001~index~zs~ZS"'
        with (
            patch.object(gm, "fetch", side_effect=Unavailable()),
            patch.object(gm, "request", return_value=msg.encode()),
        ):
            data = gm.search("腾讯")
        self.assertEqual([x["code"] for x in data], ["hk00700", "usBRK.B"])
        self.assertEqual(data[0]["name"], "腾讯")

    def test_quote_order_missing_names_and_units(self):
        data = "\n".join(
            [_quote(), _quote("usAAPL", "AAPL.OQ", "USD"), _quote("hk80700", "80700", "CNY")]
        )
        with patch.object(gm, "request", return_value=data.encode("gb18030")):
            us, hk, cny = gm.quotes(["usAAPL", "hk00700", "usMISS", "hk80700", "usAAPL"])
        self.assertEqual(us["code"], "usAAPL")
        self.assertEqual((us["turnover"], us["pe"], us["pb"]), (0.5, 13.2, None))
        self.assertEqual((hk["day"], hk["time"]), ("2026-12-31", "11:59:59"))
        self.assertEqual((hk["turnover"], hk["pe"], hk["pb"]), (0.25, 15.3, 3.1))
        self.assertEqual(
            (hk["volume"], hk["amount"], hk["floatCap"], hk["cap"]), (300, 3645.2, 110000000, 220000000)
        )
        self.assertEqual(cny["currency"], "CNY")
        self.assertIsNone(gm._market_quote(_quote(ticker="02318"), ["hk00700"]))
        self.assertIsNone(gm._market_quote(_quote().replace("11:59:59", "bad time"), ["hk00700"]))

    def test_bar_adjustments_and_suffix(self):
        sample = ["2026-12-31", "11.2", "12.3", "12.4", "11.2", "300", {}, "0.5", "0.3645"]

        def getter(url, params):
            code = params["param"].split(",")[0]
            if "usfqkline" in url:
                self.assertEqual(code, "usBRK.B.N")
            if "kline/kline" in url:
                return {"data": {code: {"day": [sample]}}}
            return {"data": {code: {"qfqday": [sample]}}}

        with (
            patch.object(gm, "fetch", side_effect=getter),
            patch.object(gm, "_snapshot", return_value={"usBRK.B": ({}, "BRK.B.N")}),
        ):
            self.assertEqual(gm.bars("usBRK.B", "qfq")["rows"][0]["close"], 12.3)
            self.assertEqual(gm.bars("hk00700", "raw")["rows"][0]["amount"], 3645)
            self.assertEqual(gm.bars("hk00700", "qfq")["rows"][0]["volume"], 300)
        with patch.object(gm, "fetch", return_value={"data": {"hk00700": {"day": [sample]}}}):
            with self.assertRaises(Unavailable):
                gm.bars("hk00700", "qfq")
        self.assertIsNone(gm._bar("2026-01-01", 4, 6, 5, 4, 10, 20))

    def test_minutes_are_deltas_and_remove_only_flat_hk_tail(self):
        def loader(url, params, **kwargs):
            code = params["code"]
            rows = ["0930 10 120", "0931 11 160", "1200 12 200", "1301 12 200", "1600 12 200"]
            return {"data": {code: {"data": {"date": "20261231", "data": rows}}}}

        with (
            patch.object(gm, "fetch", side_effect=loader),
            patch.object(gm, "_hk_minutes", return_value=None),
        ):
            hk = gm.minutes("hk00700")
            us = gm.minutes("usAAPL")
            index = gm.minutes("us.DJI")
        self.assertEqual(hk["day"], "2026-12-31")
        self.assertEqual([x["volume"] for x in hk["rows"]], [120, 40, 40])
        self.assertEqual(hk["rows"][-1]["time"], "12:00")
        self.assertEqual(us["rows"][-1]["time"], "16:00")
        self.assertTrue(all(x["volume"] is None for x in index["rows"]))

    def test_hk_direct_minutes_keep_per_minute_volume(self):
        data = {
            "data": {
                "code": "00700",
                "trends": [
                    "2026-12-31 09:05,1,2,3,1,100",
                    "2026-12-31 09:30,10,11,11,10,1000",
                    "2026-12-31 09:31,11,12,13,10,200",
                ],
            }
        }
        with patch.object(gm, "fetch", return_value=data):
            got = gm.minutes("hk00700")
        self.assertEqual([r["volume"] for r in got["rows"]], [1000, 200])
        self.assertEqual(got["rows"][1]["price"], 12)


class ResearchTests(unittest.TestCase):
    def test_public_tables_keep_original_currency_source_and_session_day(self):
        def simulated_statement(ticker, market, kind):
            if kind != "income":
                return []
            return [_fact("营业额", 601461000000), _fact("营运收入", 608579000000)]

        def simulated_minutes(url, params):
            code = params["code"]
            ticks = dict(date="20261231", data=["0930 100 38", "0931 101 57"])
            return {"data": {code: {"data": ticks}}}

        with TemporaryDirectory() as folder:
            service = Service(Store(folder))
            with (
                patch.object(gm, "_profile", return_value={}),
                patch.object(gm, "_statement", side_effect=simulated_statement),
                patch.object(gm, "_hk_filings", side_effect=Unavailable()),
                patch.object(gm, "fetch", side_effect=simulated_minutes),
            ):
                reports = service.table("global", {"code": "hk00700"})
                minutes = service.table("minutes", {"code": "usAAPL"})
            self.assertEqual(len(reports), 1)
            report = reports[0]
            self.assertEqual(report["currency"], "CNY")
            self.assertEqual(report["source"], "东方财富")
            self.assertEqual(report["revenue"], 608579000000)
            self.assertEqual(report["period"], "2026/Q9")
            self.assertIn("公告", report["warning"])
            self.assertEqual([x["volume"] for x in minutes], [38, 19])
            self.assertEqual(minutes[0]["day"], "2026-12-31")
            self.assertEqual(minutes[1]["time"], "09:31")
            self.assertEqual(minutes[0]["source"], "腾讯财经")
            self.assertTrue(service.get("global", {"code": "hk00700"})["cached"])
            self.assertTrue(service.get("minutes", {"code": "usAAPL"})["cached"])

    def test_tencent_original_currency_and_total_revenue(self):
        # HKEX 2026-11-18 release 2026111800448.pdf pp. 2, 18, 20, 24.
        rows = gm._periods(
            "00700",
            dict(
                income=[
                    _fact("营业额", 601461000000),
                    _fact("营运收入", 608579000000),
                    _fact("毛利", 345609000000),
                    _fact("股东应占溢利", 177727000000),
                ],
                balance=[
                    _fact("总资产", 2346717000000),
                    _fact("现金及等价物", 231717000000),
                    _fact("总负债", 999, currency="HKD"),
                    _fact("存货", 1, ticker="09988"),
                ],
                cashflow=[_fact("经营业务现金净额", 156713000000)],
            ),
        )
        gm._ratios(rows)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["currency"], "CNY")
        values = rows[0]["values"]
        self.assertEqual(values["revenue"], 608579000000)
        self.assertAlmostEqual(values["grossMargin"], 56.789504731514)
        self.assertEqual(values["profit"], 177727000000)
        self.assertEqual(values["cash"], 231717000000)
        self.assertNotIn("inventory", values)
        self.assertNotIn("liabilities", values)

    def test_annual_and_same_day_q4_never_merge(self):
        rows = gm._periods(
            "AAPL",
            dict(
                income=[
                    _fact(
                        "营业收入",
                        478834000000,
                        ticker="AAPL",
                        period="2026/FY",
                        currency="USD",
                        start="2025-09-28",
                        end="2026-09-26",
                    ),
                    _fact(
                        "营业收入",
                        114477000000,
                        ticker="AAPL",
                        period="2026/Q4",
                        currency="USD",
                        start="2026-06-28",
                        end="2026-09-26",
                    ),
                ]
            ),
        )
        self.assertEqual(
            {r["period"]: r["values"]["revenue"] for r in rows},
            {"2026/FY": 478834000000, "2026/Q4": 114477000000},
        )
        self.assertFalse(gm._quarters(rows))

    def test_quarter_requires_aligned_bases(self):
        current = _row("2026/Q9", dict(revenue=300, assets=410, eps=3, profit=70))
        prev = _row("2026/Q6", dict(revenue=170, assets=380, eps=2), end="2026-06-30")
        quarter = gm._quarters([current, prev])[0]
        self.assertEqual(quarter["values"], dict(revenue=130, assets=410))
        self.assertEqual(quarter["start"], "2026-07-01")
        self.assertEqual(quarter["derived"], ["2026/Q9", "2026/Q6"])
        for update in [
            dict(currency="HKD"),
            dict(standard="US GAAP"),
            dict(start="2026-02-01"),
            dict(end="2026-03-31"),
        ]:
            self.assertFalse(gm._quarters([current, {**prev, **update}]))

    def test_zero_negative_bases_missing_unsupported_eps_conflicts(self):
        current = _row("2026/Q9", dict(profit=2, cfo=5, fixed=-4, revenue=120))
        prev = _row(
            "2025/Q9", dict(profit=-2, cfo=0, revenue=100), start="2025-01-01", end="2025-09-30"
        )
        gm._ratios([current, prev])
        self.assertNotIn("profitYoY", current["values"])
        self.assertNotIn("cfoYoY", current["values"])
        self.assertEqual(current["values"]["cashAfterFixed"], 1)
        self.assertAlmostEqual(current["values"]["revenueYoY"], 20)
        rows = gm._periods(
            "BRK_B",
            dict(
                income=[
                    _fact("收入总额", 110, ticker="BRK_B"),
                    _fact("摊薄每股收益-普通股", 0.1, ticker="BRK_B"),
                    _fact("营业利润", 10, ticker="BRK_B"),
                    _fact("营业利润", 20, ticker="BRK_B"),
                ]
            ),
        )
        self.assertEqual(rows[0]["values"], {"revenue": 110})

    def test_unknown_or_inconsistent_accounting_basis(self):
        now = _row("2026/Q9", dict(revenue=85), standard=None)
        last = _row("2025/Q9", dict(revenue=75), start="2025-01-01", end="2025-09-30", standard=None)
        half = _row("2026/Q6", dict(revenue=53), end="2026-06-30", standard=None)
        self.assertFalse(gm._quarters([now, half]))
        gm._ratios([now, last])
        self.assertNotIn("revenueYoY", now["values"])
        rows = gm._periods(
            "00700",
            dict(
                income=[_fact("营运收入", 85)],
                balance=[_fact("总资产", 300, standard="US GAAP")],
            ),
        )
        self.assertEqual(rows[0]["values"], {"revenue": 85})
        self.assertFalse(
            gm._periods(
                "00700",
                dict(
                    income=[_fact("营运收入", 85)],
                    cashflow=[_fact("经营业务现金净额", 20, standard="US GAAP")],
                ),
            )
        )

    def test_partial_source_failure_and_full_failure(self):
        with (
            patch.object(gm, "_profile", return_value={}),
            patch.object(gm, "_hk_filings", side_effect=Unavailable()),
        ):
            with patch.object(
                gm,
                "_statement",
                side_effect=lambda a, b, k: [_fact("营业额", 42)] if k == "income" else [],
            ):
                d = gm.overview("hk00700")
                self.assertTrue(d["warnings"])
                self.assertEqual(d["rows"][0]["values"]["revenue"], 42)
            with (
                patch.object(gm, "_statement", side_effect=Unavailable()),
                self.assertRaises(Unavailable),
            ):
                gm.overview("hk00700")

    def test_hk_filing_checks_exact_stock_and_document_host(self):
        prefix = b'callback({"stockInfo":[{"code":"00700","stockId":123}]});'
        row = dict(
            FILE_LINK="/listedco/listconews/sehk/2026/1231/example.pdf",
            STOCK_CODE="00700<br/>80700",
            DATE_TIME="31/12/2026 16:05",
            TITLE="季度業績",
            LONG_TEXT="業績",
        )
        data = dict(
            result=json.dumps(
                [row, {**row, "STOCK_CODE": "00883"}, {**row, "FILE_LINK": "https://example.com/x.pdf"}]
            )
        )
        with (
            patch.object(gm, "request", return_value=prefix),
            patch.object(gm, "fetch", return_value=data),
        ):
            d = gm._hk_filings("00700")
        self.assertEqual(len(d), 1)
        self.assertEqual(d[0]["day"], "2026-12-31")
        self.assertTrue(d[0]["important"])
        self.assertTrue(d[0]["url"].startswith("https://www1.hkexnews.hk/"))

    def test_us_filing_checks_ticker_and_link(self):
        prefix = "https://app.quotemedia.com/data/downloadFiling?symbol="
        row = dict(
            formType="10-Q",
            filed="10/31/2026",
            period="09/30/2026",
            view={"htmlLink": prefix + "BRK.B"},
        )
        data = dict(
            data=dict(
                symbol="BRK/B",
                rows=[
                    row,
                    {**row, "view": {"htmlLink": prefix + "AAPL"}},
                    {**row, "view": {"htmlLink": "https://other.invalid/file"}},
                ],
            )
        )
        with patch.object(gm, "fetch", return_value=data):
            d = gm._us_filings("BRK.B")
        self.assertEqual(len(d), 1)
        self.assertTrue(d[0]["important"])
        self.assertEqual(d[0]["day"], "2026-10-31")
