"""Offline tests of the public macro schemas, calendar alignment and reference FX."""

import csv
import io
import unittest
from datetime import date, timedelta
from tempfile import TemporaryDirectory
from unittest.mock import patch

from marcus import macro
from marcus.export import csv_bytes
from marcus.net import Invalid, Unavailable
from marcus.service import Service
from marcus.store import Store


def _curve(day, **edits):
    return {
        "SOLAR_DATE": day + " 00:00:00",
        "EMM00588704": 1.1021,
        "EMM00166462": 1.2637,
        "EMM00166466": 1.5641,
        "EMM00166469": 1.9093,
        "EMG00001306": 4.98,
        "EMG00001308": 5.04,
        "EMG00001310": 5.21,
        "EMG00001312": 5.59,
        # Inconsistent vendor slopes must never override the calculated values.
        "EMM01276014": 15,
        "EMG01339436": -3,
        **edits,
    }


def _fx(*observations):
    return {
        "seriesDetail": {
            "FXUSDCAD": {"label": "USD/CAD"},
            "FXCNYCAD": {"label": "CNY/CAD"},
            "FXHKDCAD": {"label": "HKD/CAD"},
        },
        "observations": list(observations),
    }


def _point(day, usd, cny, hkd):
    return {"d": day, "FXUSDCAD": {"v": usd}, "FXCNYCAD": {"v": cny}, "FXHKDCAD": {"v": hkd}}


class YieldTests(unittest.TestCase):
    def test_percent_levels_bp_spreads_and_missing_market(self):
        raw = [
            _curve("2025-05-06"),
            _curve("2025-05-05", EMM00166466=None),
            _curve("2025-05-04", EMG00001310=None),
            _curve("2025-05-03", EMM00166466=-0.45, EMM00588704=0),
            _curve("2025-02-29"),
            _curve("9999-01-01"),
        ]
        with patch.object(macro, "em", return_value=(raw, len(raw))):
            rows = macro.rates()["rows"]
        self.assertEqual([x["date"] for x in rows], [f"2025-05-0{n}" for n in range(3, 7)])
        last = rows[-1]
        self.assertEqual(
            [last["cn2"], last["cn5"], last["cn10"], last["cn30"]], [1.1021, 1.2637, 1.5641, 1.9093]
        )
        self.assertEqual(
            [last["us2"], last["us5"], last["us10"], last["us30"]], [4.98, 5.04, 5.21, 5.59]
        )
        self.assertEqual(last["gap10"], -364.59)
        self.assertEqual(last["gap2"], -387.79)
        self.assertEqual(last["cnSlope"], 46.2)
        self.assertEqual(last["usSlope"], 23)
        self.assertIsNone(rows[2]["gap10"])
        self.assertIsNone(rows[2]["cnSlope"])
        self.assertEqual(rows[2]["usSlope"], 23)
        self.assertIsNone(rows[1]["usSlope"])
        self.assertIsNone(rows[1]["gap10"])
        self.assertEqual(rows[0]["cnSlope"], -45)

    def test_cursor_prevents_shifting_rows_on_updates(self):
        end = date(2025, 6, 30)
        first = [_curve((end - timedelta(days=i)).isoformat()) for i in range(500)]
        earlier = _curve((end - timedelta(days=500)).isoformat())
        with patch.object(
            macro, "em", side_effect=[(first, 501), ([first[-1], earlier], 2)]
        ) as provider:
            result = macro.rates()
        self.assertEqual(provider.call_count, 2)
        self.assertIn(first[-1]["SOLAR_DATE"][:10], provider.call_args_list[-1].args[1])
        self.assertEqual(len(result["rows"]), 501)
        self.assertFalse(result["warnings"])
        with patch.object(macro, "em", side_effect=[(first, 501), Unavailable()]):
            result = macro.rates()
            self.assertEqual(len(result["rows"]), 500)
            self.assertTrue(result["warnings"])

    def test_bad_or_conflicting_source_declined(self):
        raw = [_curve("2025-06-30"), _curve("2025-06-30", EMM00166466=3)]
        for batch in ([], raw, [{"SOLAR_DATE": "2025-06-30"}]):
            with (
                patch.object(macro, "em", return_value=(batch, len(batch))),
                self.assertRaises(Unavailable),
            ):
                macro.rates()


class FxTests(unittest.TestCase):
    def test_indicative_cross_rates_and_raw_values_for_export(self):
        payload = _fx(
            _point("2025-08-05", "1.4434", "0.2165", "0.1840"),
            _point("2025-08-04", None, "0.2", "0.16"),
            _point("2025-08-01", "1.5", 0, "0.2"),
        )
        with patch.object(macro, "fetch", return_value=payload):
            rows = macro.indicator("fx")["rows"]
        self.assertEqual(len(rows), 3)
        self.assertIsNone(rows[0]["usdCny"])
        self.assertEqual(rows[0]["usdHkd"], 7.5)
        self.assertIsNone(rows[1]["usdCny"])
        self.assertAlmostEqual(rows[1]["hkdCny"], 0.8)
        last = rows[-1]
        self.assertAlmostEqual(last["usdCny"], 1.4434 / 0.2165)
        self.assertAlmostEqual(last["usdHkd"] * last["hkdCny"], last["usdCny"])
        self.assertEqual(last["cnyCad"], 0.2165)

    def test_mislabeled_legs_missing_dates_and_invalid_keys(self):
        wrong = _fx(_point("2025-08-01", "1.5", "0.2", "0.16"))
        wrong["seriesDetail"]["FXCNYCAD"]["label"] = "CAD/CNY"
        for payload in (wrong, _fx(), _fx(_point("2025-08-01", "1.5", "0", "-0.2"))):
            with patch.object(macro, "fetch", return_value=payload), self.assertRaises(Unavailable):
                macro.indicator("fx")
        with patch.object(macro, "fetch") as api, patch.object(macro, "request") as source:
            for key in ("", "USD", "fx&extra=1", "../", None):
                with self.assertRaises(Invalid):
                    macro.indicator(key)
            api.assert_not_called()
            source.assert_not_called()

    def test_noon_reference_is_independent_and_skips_holidays(self):
        rates = b"observation_date,DEXCHUS\r\n2025-12-24,6.82\r\n2025-12-25,\r\n2025-12-26,.\r\n"
        with patch.object(macro, "request", return_value=rates):
            self.assertEqual(
                macro.indicator("dexchus")["rows"], [{"date": "2025-12-24", "usdCny": 6.82}]
            )
        with (
            patch.object(macro, "request", return_value=rates.replace(b"DEXCHUS", b"DEXJPUS")),
            self.assertRaises(Unavailable),
        ):
            macro.indicator("dexchus")


class EconomicDataTests(unittest.TestCase):
    def test_month_alignment_and_partial_availability(self):
        def provider(report, *args, **kwargs):
            if report == "RPT_ECONOMY_PMI":
                return [{"REPORT_DATE": "2025-06-01", "MAKE_INDEX": 49.5, "NMAKE_INDEX": 50}], 1
            if report == "RPT_ECONOMY_CPI":
                return [
                    {"REPORT_DATE": "2025-05-01", "NATIONAL_SAME": 0, "NATIONAL_SEQUENTIAL": -0.2}
                ], 1
            if report == "RPT_ECONOMY_CURRENCY_SUPPLY":
                return [{"REPORT_DATE": "2025-05-01", "BASIC_CURRENCY_SAME": 7.1}], 1
            raise Unavailable()

        with patch.object(macro, "em", side_effect=provider):
            result = macro.indicators()
        self.assertEqual(len(result["warnings"]), 1)
        may, june = result["rows"]
        self.assertEqual(may["date"], "2025-05")
        self.assertEqual(may["cpi"], 0)
        self.assertEqual(may["cpiMoM"], -0.2)
        self.assertEqual(may["m2"], 7.1)
        self.assertEqual(june["pmi"], 49.5)
        self.assertEqual(june["nonManufacturing"], 50)
        self.assertIsNone(june["ppi"])
        self.assertIsNone(june["cpi"])
        self.assertIsNone(june["m2"])
        with patch.object(macro, "em", side_effect=Unavailable()), self.assertRaises(Unavailable):
            macro.indicators()

    def test_rates_cache_and_csv_preserve_holiday_gaps(self):
        with TemporaryDirectory() as folder:
            service = Service(Store(folder))
            with patch.object(
                macro, "em", return_value=([_curve("2025-12-25", EMG00001310=None)], 1)
            ) as provider:
                table = service.table("rates", {})
                self.assertTrue(service.get("rates", {})["cached"])
                self.assertEqual(provider.call_count, 1)
            self.assertIsNone(table[0]["gap10"])
            self.assertTrue(table[0]["source"])
            self.assertEqual(table[0]["stale"], 0)
            first = next(csv.DictReader(io.StringIO(csv_bytes(table).decode("utf-8-sig"))))
            self.assertEqual(first["gap10"], "")
            self.assertEqual(first["cnSlope"], "46.2")
