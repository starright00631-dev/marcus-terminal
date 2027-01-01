"""Synthetic feed records. No credentials, network requests or live prices."""

import json
import unittest
from datetime import UTC, date, datetime, timedelta
from unittest.mock import patch

from marcus import market
from marcus.net import Invalid, Unavailable, secid, symbol


def qq(token="sz000001", **fields):
    # The field containing the exact amount has a separate rounded alternative.
    values = {
        1: "平　安 银行",
        2: token[2:],
        3: "12.75",
        4: "12.5",
        5: "12.25",
        6: "123",
        30: "20250812150203",
        31: "0.25",
        32: "2.0",
        33: "13.20",
        34: "12.15",
        35: "12.75/123/155183.47",
        37: "16",
        38: "1.23",
        39: "8.05",
        44: "2.34",
        45: "3.12",
        46: "0.95",
    }
    values.update({int(k[1:]): v for k, v in fields.items()})
    return f'v_{token}="' + "~".join(values.get(i, "") for i in range(47)) + '";'


def eastmoney(**changes):
    return (
        dict(
            f2=12.75,
            f3=2,
            f4=0.25,
            f5=123,
            f6=155183.47,
            f8=1.23,
            f12="000001",
            f13=0,
            f14="平安银行",
            f15=13.2,
            f16=12.15,
            f17=12.25,
            f18=12.50,
            f20=312_000_000,
            f21=234_000_000,
            f23=0.95,
            f115=8.05,
            f124=int(datetime(2025, 8, 12, 7, 2, 3, tzinfo=UTC).timestamp()),
        )
        | changes
    )


def factor(code="000001", period="2025-06-30", **changes):
    return (
        dict(
            SECURITY_CODE=code,
            SECURITY_NAME_ABBR="样　 本",
            REPORTDATE=period + " 00:00:00",
            NOTICE_DATE="2025-08-20 00:00:00",
            UPDATE_DATE="2025-08-25 00:00:00",
            BOARD_NAME="银行",
            TRADE_MARKET="深交所",
            WEIGHTAVG_ROE=6.75,
            TOTAL_OPERATE_INCOME=2_880_000_000,
            PARENT_NETPROFIT=-135_000_000,
            YSTZ=5.4,
            SJLTZ=-100.4,
            BASIC_EPS=-0.55,
            BPS=6.43,
            MGJYXJJE=0,
            XSMLL="-",
        )
        | changes
    )


def daily(day="2025-08-12", close="12.75"):
    return [day, "12.25", close, "13.20", "12.15", "123.45", "155183.47"]


class FeedCase(unittest.TestCase):
    """Fail immediately if a test accidentally reaches a real transport."""

    def setUp(self):
        for attr in ("fetch", "request", "em"):
            item = self.enterContext(
                patch.object(market, attr, side_effect=AssertionError(f"Unplanned {attr}"))
            )
            setattr(self, attr, item)


class Quotes(FeedCase):
    def test_mainland_venues_and_index_ambiguity(self):
        for code, ticker, key in (
            ("000001", "sz000001", "0.000001"),
            ("sh000001", "sh000001", "1.000001"),
            ("300750", "sz300750", "0.300750"),
            ("920001", "bj920001", "0.920001"),
            ("688001", "sh688001", "1.688001"),
        ):
            with self.subTest(code=code):
                self.assertEqual(symbol(code, index=True), ticker)
                self.assertEqual(secid(code), key)
        for invalid in ("sh000001", "1", " 600519", "000001.SZ", "hk00700", "１０００００", "0０0001"):
            with self.subTest(invalid=invalid), self.assertRaises(Invalid):
                symbol(invalid)

    def test_quote_field_order_and_native_units(self):
        expected = dict(
            code="000001",
            name="平安银行",
            currency="CNY",
            day="2025-08-12",
            time="15:02:03",
            price=12.75,
            change=0.25,
            pct=2,
            prev=12.5,
            open=12.25,
            high=13.2,
            low=12.15,
            volume=12_300,
            amount=155183.47,
            turnover=1.23,
            pe=8.05,
            pb=0.95,
            cap=312_000_000,
            floatCap=234_000_000,
        )
        self.request.side_effect = [qq().encode("gb18030"), Unavailable("offline")]
        self.fetch.side_effect = [
            {"data": {"diff": [eastmoney(), eastmoney(f13=1), eastmoney(f124=0)]}}
        ]
        self.assertEqual(market.quotes(["000001"]), [expected | {"source": "腾讯证券"}])
        self.fetch.assert_not_called()
        self.assertEqual(market.quotes(["000001"]), [expected | {"source": "东方财富"}])
        self.assertEqual(self.fetch.call_args.kwargs["params"]["secids"], "0.000001")

    def test_tencent_rejects_wrong_exchange_payload_and_timestamp(self):
        raw = qq("sh000001", f1="上证指数", f3="3300") + qq("sz000001")
        rows = market.parse_qq(raw, ["000001", "sh000001"])
        self.assertEqual({r["code"]: r["price"] for r in rows}, {"sh000001": 3300, "000001": 12.75})
        bad = qq(f2="600519") + qq(f30="20250230093000") + qq(f1="") + 'v_sz000001="partial";'
        self.assertEqual(market.parse_qq(bad, ["000001"]), [])
        self.request.side_effect = [bad.encode("gb18030")]
        self.fetch.side_effect = [{"data": None}]
        with self.assertRaises(Unavailable):
            market.quotes(["000001"])

    def test_missing_amount_and_suspended_price(self):
        for f35 in ("", "12.75/123/"):
            with self.subTest(f35=f35):
                row = market.parse_qq(qq(f35=f35, f3="0", f6="0", f39="NaN", f46="-"), ["000001"])[0]
                self.assertEqual(row["amount"], 160_000)
                self.assertEqual(row["volume"], 0)
                for k in ("price", "change", "pct", "pe", "pb"):
                    self.assertIsNone(row[k])

    def test_duplicate_quotes_preserve_latest_timestamp(self):
        raw = qq() + qq(f3="99", f30="20250812094500")
        self.assertEqual([r["price"] for r in market.parse_qq(raw, ["000001"])], [12.75])
        current = eastmoney()
        self.fetch.side_effect = [
            {
                "data": {
                    "diff": [
                        current,
                        eastmoney(f124=str(current["f124"] - 3600), f2=99),
                        eastmoney(f12="000333", f2=0),
                    ]
                }
            }
        ]
        rows = market.em_quotes(["000001", "000333"])
        self.assertEqual(len(rows), 2)
        by_code = {row["code"]: row for row in rows}
        self.assertEqual(by_code["000001"]["price"], 12.75)
        for field in ("price", "change", "pct"):
            self.assertIsNone(by_code["000333"][field])


class History(FeedCase):
    def test_klines_are_ordered_with_lots_converted_to_shares(self):
        fixture = {"data": dict(market=0, code="000001", klines=[",".join(daily())])}
        self.fetch.side_effect = [fixture]
        data = market.bars("000001", "qfq")
        self.assertEqual((data["source"], data["adjustment"]), ("东方财富", "qfq"))
        self.assertEqual(self.fetch.call_args.kwargs["params"]["fqt"], 1)
        self.assertEqual(
            data["rows"],
            [
                dict(
                    date="2025-08-12",
                    open=12.25,
                    close=12.75,
                    high=13.2,
                    low=12.15,
                    volume=12_345,
                    amount=155183.47,
                )
            ],
        )

    def test_reject_invalid_candles_and_repeated_dates(self):
        for i, bad in ((1, "14"), (2, "11"), (3, "12"), (4, "13"), (5, "-1"), (5, "NaN"), (2, "")):
            cells = daily()
            cells[i] = bad
            with self.subTest(field=i, value=bad), self.assertRaises(Unavailable):
                market.bar_row(cells)
        self.fetch.side_effect = [
            {"data": dict(market=0, code="000001", klines=[",".join(daily())] * 2)}
        ]
        with self.assertRaises(Unavailable):
            market.bars("000001", "raw")
        with self.assertRaises(Invalid):
            market.bars("000001", "rejected")

    def test_index_is_unadjusted_and_mismatched_source_cannot_leak(self):
        # Same numeric suffix as the bank, different market.
        self.fetch.side_effect = [
            {"data": dict(market=0, code="000001", klines=[",".join(daily())])},
            {"data": {"sh000001": dict(day=[daily(close="13")])}},
        ]
        data = market.bars("sh000001", "qfq")
        self.assertEqual(self.fetch.call_args_list[0].kwargs["params"]["fqt"], 0)
        self.assertEqual((data["source"], data["adjustment"]), ("腾讯证券", "raw"))
        self.assertEqual(data["rows"][0]["close"], 13)
        self.assertIsNone(data["rows"][0]["amount"])

    def test_fallbacks_label_prices_and_preserve_sina_volume(self):
        self.fetch.side_effect = [
            Unavailable("empty"),
            {"data": {"sz000001": dict(day=[daily()])}},
            Unavailable("empty"),
        ]
        data = market.bars("000001", "qfq")
        self.assertEqual((data["source"], data["adjustment"]), ("腾讯证券", "raw"))
        self.request.side_effect = [
            json.dumps(
                [dict(day="2025-08-12", open=13, close=14, high=15, low=12, volume=14567)]
            ).encode()
        ]
        result = market.bars("920001", "qfq")
        self.assertEqual((result["source"], result["adjustment"]), ("新浪财经", "raw"))
        self.assertEqual(result["rows"][0]["volume"], 14567)
        self.assertEqual(self.request.call_args.kwargs["params"]["symbol"], "bj920001")

    def test_tencent_paging_only_stitches_overlapping_ohlc(self):
        start = date(2022, 1, 1)
        current = [daily((start + timedelta(days=i)).isoformat()) for i in range(640)]
        previous = daily((start - timedelta(days=1)).isoformat())

        def packet(page):
            return {"data": {"sz000001": {"qfqday": page}}}

        for seam, expected in (
            (current[0], 641),
            (daily(start.isoformat(), close="13.00"), 640),
            (previous, 640),
        ):
            with self.subTest(seam=seam):
                self.fetch.side_effect = [packet(current), packet([previous, seam])]
                rows, kind = market.qq_bars("sz000001", "qfq")
                self.assertEqual((kind, len(rows)), ("qfq", expected))
                self.assertEqual(len({r["date"] for r in rows}), expected)
                self.assertIn("2022-01-01", self.fetch.call_args.kwargs["params"]["param"])

    def test_minutes_increment_cumulative_volume(self):
        self.fetch.side_effect = [
            {
                "data": {
                    "sz000001": {
                        "data": dict(
                            date="20250812",
                            data=[
                                "0930 12.5 3 100",
                                "0931 12.4 8 500",
                                "0932 12.6 8 500",
                                "0933 12.6 9.25 600",
                            ],
                        )
                    }
                }
            }
        ]
        result = market.minutes("000001")
        self.assertEqual(result["day"], "2025-08-12")
        self.assertEqual([r["volume"] for r in result["rows"]], [300, 500, 0, 125])
        self.assertEqual([r["time"] for r in result["rows"]], ["09:30", "09:31", "09:32", "09:33"])

    def test_minutes_flag_bad_rows_without_distorting_later_deltas(self):
        def packet(lines, day="20250812"):
            return {"data": {"sz000001": {"data": {"date": day, "data": lines}}}}

        malformed = [
            "",
            None,
            "0931 12",
            "0931 0 11",
            "0931 12 NaN",
            "2561 12 12",
            "0930 12 12",
            "0929 12 12",
            "0932 12 -1",
            "0932 12 5",
        ]
        self.fetch.side_effect = [
            packet(["0930 11 10", *malformed, "0933 13 14.75"]),
            packet(["0930 11 10"], "20250230"),
            packet(["0930 12 -1", ""]),
        ]
        day = market.minutes("000001")
        self.assertEqual(
            day["rows"],
            [
                {"time": "09:30", "price": 11, "volume": 1000},
                {"time": "09:33", "price": 13, "volume": 475},
            ],
        )
        self.assertTrue(day.get("warnings"))
        for _ in range(2):
            with self.assertRaises(Unavailable):
                market.minutes("000001")


class CrossSection(FeedCase):
    def test_snapshot_filters_on_session_and_activity(self):
        stocks = [dict(code=f"{i:06d}") for i in range(100)]
        rows = [dict(**s, price=12, day="2025-08-12", volume=100) for s in stocks]
        for r in rows[:9]:
            r["day"] = "2025-08-11"
        rows[9]["price"] = None
        rows[10]["volume"] = None
        rows[11]["volume"] = 0
        with patch.object(market, "quotes", return_value=rows[:90]):
            snapshot = market.snapshot(stocks)
        self.assertEqual(snapshot["day"], "2025-08-12")
        self.assertEqual(
            (snapshot["total"], snapshot["received"], len(snapshot["rows"])), (100, 90, 78)
        )
        self.assertEqual(snapshot["rows"], rows[12:90])
        for bad in (rows[:89], rows[12:94], [r | dict(price=None) for r in rows]):
            with (
                self.subTest(n=len(bad)),
                patch.object(market, "quotes", return_value=bad),
                self.assertRaises(Unavailable),
            ):
                market.snapshot(stocks)

    def test_snapshot_does_not_drop_successful_batches_silently(self):
        stocks = [dict(code=f"{i:06d}") for i in range(501)]

        def batch(block):
            if "000500" in block:
                raise Unavailable("One batch missing")
            return [dict(code=c, day="2025-08-12", price=10, volume=100) for c in block]

        with patch.object(market, "quotes", side_effect=batch):
            snap = market.snapshot(stocks)
        self.assertEqual((snap["total"], snap["received"], len(snap["rows"])), (501, 500, 500))
        self.assertEqual(len({r["code"] for r in snap["rows"]}), 500)

    def test_factors_preserve_amounts_dates_and_missing_ratios(self):
        self.em.side_effect = [([factor()], 1)]
        facts = market.factors("2025-06-30")
        self.assertEqual(facts["period"], "2025-06-30")
        self.assertEqual(
            facts["rows"],
            [
                dict(
                    code="000001",
                    name="样本",
                    period="2025-06-30",
                    filed="2025-08-20",
                    updated="2025-08-25",
                    sector="银行",
                    board="深交所",
                    roe=6.75,
                    revenue=2_880_000_000,
                    profit=-135_000_000,
                    revenueYoY=5.4,
                    profitYoY=-100.4,
                    eps=-0.55,
                    bps=6.43,
                    cashPS=0,
                    gross=None,
                )
            ],
        )
        self.assertIn("REPORTDATE='2025-06-30'", self.em.call_args.args[1])

    def test_latest_uses_last_period_and_dedupes_pages(self):
        rows = [factor(f"{i:06d}") for i in range(1, 101)]
        rows.append(factor("000001", "2025-09-30", PARENT_NETPROFIT=111, BOARD_NAME=None))
        rows.append(factor("000001", "2025-03-31", PARENT_NETPROFIT=222))

        def page(*_args, **kwargs):
            first = (kwargs["page"] - 1) * 34
            return rows[first : first + 34], len(rows)

        self.em.side_effect = page
        result = market.factors()
        self.assertEqual(self.em.call_count, 3)
        self.assertEqual(len(result["rows"]), 100)
        row = next(r for r in result["rows"] if r["code"] == "000001")
        self.assertEqual((row["period"], row["profit"], row["sector"]), ("2025-09-30", 111, "未分类"))

    def test_incomplete_or_wrong_quarter_factors_raise(self):
        with self.assertRaises(Invalid):
            market.factors("2025-07-31")
        self.em.assert_not_called()
        self.em.side_effect = [([factor()], 1), ([factor()], 2), ([], 2), ([], 0), ([factor()], 15001)]
        with self.assertRaises(Unavailable):
            market.factors("2025-09-30")
        for _ in range(3):
            with self.assertRaises(Unavailable):
                market.factors()


if __name__ == "__main__":
    unittest.main()
