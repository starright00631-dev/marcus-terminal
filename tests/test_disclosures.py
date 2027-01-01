"""Offline fixtures cover report identity, time boundaries and PDF extraction."""

import json
import subprocess
import unittest
from datetime import datetime
from unittest.mock import patch

from marcus import disclosures as ds
from marcus import pdf_worker
from marcus.net import CN, Invalid, Unavailable

CODE = "600519"
ORG = "gssh0600519"
PATH = "finalpage/2026-04-17/1234567890.PDF"


def record(rid, broker, day, eps, year=2025):
    return {"id": rid, "org": broker, "broker": broker, "date": day, "eps": {str(year): eps}}


def minimal_pdf():
    """Two pages of original ASCII text. No fixtures downloaded from the network."""
    content = []
    for label in ("Revenue 120", "Income 24"):
        text = f"BT /F 14 Tf 36 150 Td ({label}) Tj ET"
        content.append(f"<< /Length {len(text)} >>\nstream\n{text}\nendstream")
    objs = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>",
        *[
            f"<< /Type /Page /MediaBox [0 0 300 300] /Parent 2 0 R /Contents {n} 0 R "
            "/Resources << /Font << /F 5 0 R >> >> >>"
            for n in (6, 7)
        ],
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        *content,
    ]
    pdf = "%PDF-1.4\n"
    xref = "xref\n0 8\n0000000000 65535 f \n"
    for n, obj in enumerate(objs, 1):
        xref += f"{len(pdf):010} 00000 n \n"
        pdf += f"{n} 0 obj\n{obj}\nendobj\n"
    return (pdf + xref + f"trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n{len(pdf)}\n%%EOF").encode()


class TestFilings(unittest.TestCase):
    def test_search_results_use_cn_calendar_and_issuer(self):
        row = dict(
            announcementTitle="贵州茅台<em>年度报告</em> &amp; 摘要",
            secCode=CODE,
            announcementTime=int(datetime(2026, 4, 17, tzinfo=CN).timestamp() * 1000),
            announcementId="1234567890",
            adjunctUrl=PATH,
        )
        payload = dict(announcements=[row, dict(row, secCode="600000")], totalAnnouncement=62)
        with patch.object(ds, "fetch", return_value=payload) as fetch:
            result = ds.filings(CODE, ORG, 2, " 年度报告 ")
        self.assertEqual(fetch.call_args.kwargs["post"]["column"], "")
        self.assertEqual(fetch.call_args.kwargs["post"]["searchkey"], "年度报告")
        self.assertEqual(fetch.call_args.kwargs["post"]["stock"], CODE + "," + ORG)
        self.assertTrue(result["more"])
        self.assertEqual(
            result["rows"],
            [
                dict(
                    id="1234567890",
                    title="贵州茅台年度报告 & 摘要",
                    date="2026-04-17",
                    kind="定期报告",
                    path=PATH,
                    url="https://static.cninfo.com.cn/" + PATH,
                )
            ],
        )

    def test_missing_primary_source_returns_explicit_backup(self):
        fallback = dict(
            data=dict(
                total_hits=1,
                list=[
                    dict(
                        art_code="AN123456789",
                        title="<font>回购</font>变动",
                        notice_date="2026-10-10 00:00:00",
                        codes=[{"stock_code": CODE}],
                    ),
                    dict(
                        art_code="AN123456790",
                        title="其它公司",
                        notice_date="2026-10-10",
                        codes=[{"stock_code": "000001"}],
                    ),
                ],
            )
        )
        with patch.object(ds, "fetch", side_effect=[Unavailable(), fallback]) as fetch:
            result = ds.filings(CODE, ORG, query="回购")
        self.assertEqual(fetch.call_args.kwargs["params"]["title"], "回购")
        self.assertEqual(result["source"], "东方财富")
        self.assertEqual(result["rows"][0]["title"], "回购变动")
        self.assertIsNone(result["rows"][0]["path"])
        self.assertEqual(len(result["rows"]), 1)

    def test_empty_search_does_not_replace_with_unfiltered_latest(self):
        with patch.object(
            ds, "fetch", return_value=dict(totalAnnouncement=0, announcements=None)
        ) as fetch:
            result = ds.filings(CODE, ORG, query="未命中")
        self.assertEqual(result["rows"], [])
        self.assertEqual(fetch.call_count, 1)

    def test_bad_inputs_do_not_fetch(self):
        with patch.object(ds, "request") as read, patch.object(ds, "fetch") as fetch:
            for path in (
                None,
                "https://static.cninfo.com.cn/" + PATH,
                PATH + "?page=1",
                "finalpage/2026-02-29/1234567890.PDF",
                "wrong.pdf",
                PATH + ".txt",
            ):
                with self.assertRaises(Invalid):
                    ds.pdf(path)
            for kwargs in ({"page": 0}, {"page": 501}, {"query": "x" * 61}, {"query": "x\ny"}):
                with self.assertRaises(Invalid):
                    ds.filings(CODE, ORG, **kwargs)
            with self.assertRaises(Invalid):
                ds.reports("hk00700")
            read.assert_not_called()
            fetch.assert_not_called()


class TestPDF(unittest.TestCase):
    def test_worker_preserves_physical_pages_with_pure_python(self):
        with patch.object(pdf_worker.shutil, "which", return_value=None):
            data = pdf_worker.extract(minimal_pdf())
        self.assertEqual(data["engine"], "pypdf")
        self.assertFalse(data["limited"])
        self.assertEqual(data["pages"], ["Revenue 120", "Income 24"])

    def test_worker_dispatch_and_provenance(self):
        with patch.object(ds, "request", return_value=minimal_pdf()) as load:
            data = ds.pdf(PATH)
        self.assertEqual(load.call_args.args[0], "https://static.cninfo.com.cn/" + PATH)
        self.assertEqual(data["pages"], ["Revenue 120", "Income 24"])
        self.assertEqual(len(data["sha256"]), 64)

    def test_clip_limits_preserve_page_numbers(self):
        with patch.object(pdf_worker, "MAX_PAGE", 3), patch.object(pdf_worker, "MAX_CHARS", 5):
            data = pdf_worker._bounded(["", "abcdef", "12345", "xx"], 4, "test")
        self.assertEqual(data["pages"], ["", "abc", "12"])
        self.assertTrue(data["limited"])

    def test_no_text_and_timeout(self):
        with patch.object(ds, "request", return_value=b"empty"), self.assertRaises(Unavailable):
            ds.pdf(PATH)
        with (
            patch.object(ds, "request", return_value=b"%PDF-1.4"),
            patch.object(ds.subprocess, "run") as run,
        ):
            run.return_value.stdout = json.dumps({"pages": [" ", ""]}).encode()
            with self.assertRaises(Unavailable):
                ds.pdf(PATH)
            run.side_effect = subprocess.TimeoutExpired("worker", 35)
            with self.assertRaises(Unavailable):
                ds.pdf(PATH)


class TestEPS(unittest.TestCase):
    def test_one_vote_even_with_repeated_reports_and_previous_before_window(self):
        rows = [
            record("a", "甲", "2026-04-07", 12),
            record("b", "甲", "2026-04-07", 12),
            record("c", "甲", "2026-01-07", 10),
            record("d", "乙", "2026-04-16", 8),
            record("e", "丙", "2026-04-17", 100),
            record("f", "丁", "2026-04-06", 7),
            record("g", "", "2026-04-10", 5),
            record("h", "戊", "2026-04-10", 11, year=2026),
        ]
        s = ds._sample(rows, "2025", "2026-04-16", 10, 11)
        self.assertEqual((s["count"], s["median"], s["up"], s["down"]), (2, 10, 1, 0))
        self.assertEqual(s["start"], "2026-04-07")
        self.assertAlmostEqual(s["gap"], 10)
        self.assertEqual(s["rows"][0]["prevId"], "c")
        self.assertAlmostEqual(s["rows"][0]["revision"], 20)

    def test_latest_conflict_excludes_house_and_prior_conflict_only_hides_revision(self):
        rows = [
            record("a", "甲", "2026-04-07", 11),
            record("b", "甲", "2026-04-07", 12),
            record("c", "甲", "2026-04-06", 10),
            record("d", "乙", "2026-04-16", 8),
            record("e", "乙", "2026-04-10", 6),
            record("f", "乙", "2026-04-10", 7),
        ]
        s = ds._sample(rows, "2025", "2026-04-16", 180, None)
        self.assertEqual(s["conflicts"], ["甲"])
        self.assertEqual(s["count"], 1)
        self.assertTrue(s["rows"][0]["prevConflict"])
        self.assertIsNone(s["rows"][0]["prevId"])
        self.assertIsNone(s["rows"][0]["revision"])
        self.assertIsNone(s["gap"])

    def test_nonpositive_bases_suppress_percentage_only(self):
        rows = [record("a", "甲", "2026-04-16", -1), record("b", "甲", "2026-04-15", 0)]
        s = ds._sample(rows, "2025", "2026-04-16", 90, 4)
        self.assertEqual(s["median"], -1)
        self.assertEqual(s["rows"][0]["delta"], -1)
        self.assertEqual(s["down"], 1)
        self.assertIsNone(s["rows"][0]["revision"])
        self.assertIsNone(s["gap"])

    def test_annual_freeze_replay_and_later_restatement(self):
        d = dict(
            asOf="2026-07-01",
            fromDate="2025-01-01",
            annualChecked=True,
            rows=[record("a", "甲", "2026-04-16", 6), record("b", "甲", "2026-04-17", 8)],
            years=[dict(year=2025, released="2026-04-17", updated="2026-05-11", actual=9)],
        )
        before = ds.report_view(d, "2026-04-16")
        self.assertEqual(len(before["rows"]), 1)
        self.assertEqual(before["total"], 1)
        self.assertIsNone(before["years"][0]["released"])
        self.assertIsNone(before["years"][0]["actual"])
        at = ds.report_view(d, "2026-04-17")["years"][0]
        self.assertEqual(at["released"], "2026-04-17")
        self.assertIsNone(at["actual"])
        later = ds.report_view(d, "2026-05-11")["years"][0]
        self.assertEqual(later["actual"], 9)
        self.assertEqual(later["windows"]["90"]["median"], 6)
        self.assertEqual(later["windows"]["90"]["gap"], 50)
        self.assertEqual(len(d["rows"]), 2)
        for bad in ("2024-12-31", "2026-07-02", "2026-04-31", "2026-05-11 10:00", ""):
            with self.assertRaises(Invalid):
                ds.report_view(d, bad)

    def test_missing_release_check_does_not_compute_historical_consensus(self):
        d = dict(
            asOf="2026-07-01",
            fromDate="2025-01-01",
            annualChecked=False,
            rows=[record("a", "甲", "2026-04-16", 6)],
            years=[dict(year=2025, released=None, updated=None, actual=None)],
        )
        self.assertFalse(ds.report_view(d, d["asOf"])["years"][0]["windows"])

    def test_api_anchor_not_publication_or_local_year(self):
        row = dict(
            infoCode="AP12345678",
            stockCode=CODE,
            publishDate="2025-05-01 00:00:00",
            orgCode="H001",
            orgSName="甲",
            predictThisYearEps="64.62",
            predictNextYearEps="70.01",
            predictNextTwoYearEps="73.98",
            predictLastYearEps="",
            actualLastYearEps="50",
        )

        def parse(r, anchor=2026):
            return ds._broker_row(r, CODE, anchor, "2025-01-01", "2027-01-01")

        self.assertEqual(parse(row)["eps"], {"2026": 64.62, "2027": 70.01, "2028": 73.98})
        self.assertEqual(parse(row, None)["eps"], {})
        self.assertIsNone(parse(dict(row, stockCode="300750")))
        self.assertIsNone(parse(dict(row, publishDate="2028-01-01")))

    def test_prior_years_without_release_dates_are_not_treated_as_open_forecasts(self):
        snapshot = dict(
            asOf="2027-01-01",
            fromDate="2025-01-02",
            annualChecked=True,
            rows=[],
            years=[
                dict(year=2025, released=None, updated=None, actual=None),
                dict(year=2026, released=None, updated=None, actual=None),
            ],
        )
        old, current = ds.report_view(snapshot, snapshot["asOf"])["years"]
        self.assertFalse(old["windows"])
        self.assertIn("90", current["windows"])

    def test_conflicting_record_ids_are_removed_not_overwritten(self):
        day = datetime.now(CN).date()
        x = dict(
            infoCode="AP123456789",
            stockCode=CODE,
            publishDate=day.isoformat(),
            orgSName="甲",
            predictThisYearEps="8",
        )
        items = [
            x,
            dict(x, predictThisYearEps="9"),
            dict(x, infoCode="AP123456788", orgSName="乙", predictThisYearEps="7"),
        ]
        packet = dict(hits=len(items), currentYear=day.year, data=items)
        with (
            patch.object(ds, "fetch", return_value=packet),
            patch.object(ds, "em", side_effect=Unavailable()),
        ):
            result = ds.reports(CODE)
        self.assertEqual(len(result["rows"]), 1)
        self.assertEqual(result["years"][1]["windows"]["90"]["median"], 7)
        self.assertIn("排除", result["note"])

    def test_annual_records_require_an_issuer_and_release_date_and_preserve_currency(self):
        row = dict(
            SECURITY_CODE=CODE,
            REPORT_DATE="2025-12-31",
            NOTICE_DATE="2026-04-17",
            UPDATE_DATE="2026-04-19",
            EPSJB=5,
            CURRENCY="CNY",
        )
        source = [
            dict(row, EPSJB=80, NOTICE_DATE="2026-05-21"),
            row,
            dict(row, SECURITY_CODE="300750", EPSJB=99),
            dict(row, REPORT_DATE="2024-12-31", NOTICE_DATE="2024-12-01"),
            dict(row, REPORT_DATE="2023-12-31", CURRENCY="USD"),
        ]
        with patch.object(ds, "em", return_value=(source, len(source))):
            result = ds._annual(CODE)
        self.assertEqual(result[2025], dict(released="2026-04-17", updated="2026-04-19", actual=5))
        self.assertNotIn(2024, result)
        self.assertIsNone(result[2023]["actual"])

    def test_report_pagination_dedup_and_missing_annual(self):
        day = datetime.now(CN).date()
        row = dict(stockCode=CODE, publishDate=day.isoformat(), orgSName="甲", predictThisYearEps="1.2")
        batch = [dict(row, infoCode=f"AP{10000000 + i}") for i in range(101)]
        replies = [
            dict(currentYear=day.year, hits=102, data=items) for items in (batch[:100], batch[99:])
        ]
        with (
            patch.object(ds, "fetch", side_effect=replies) as fetch,
            patch.object(ds, "em", side_effect=Unavailable()),
        ):
            result = ds.reports(CODE)
        self.assertEqual(fetch.call_args.kwargs["params"]["pageNo"], 2)
        self.assertEqual(len(result["rows"]), 101)
        self.assertFalse(result["annualChecked"])
        self.assertEqual(result["years"][1]["windows"]["180"]["count"], 1)
        self.assertTrue(result["note"])


if __name__ == "__main__":
    unittest.main()
