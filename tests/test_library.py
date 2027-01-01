"""Offline acceptance tests for the private research library."""

import base64
import hashlib
import io
import json
import shutil
import sqlite3
import subprocess
import sys
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from marcus import library
from marcus.library import Library
from marcus.net import Invalid, Unavailable


def report(**overrides):
    return {
        "code": "600519",
        "title": "渠道走访记录",
        "date": "2026-05-15",
        "source": "研究组",
        "url": "https://example.org/report.pdf",
        "text": "首页\n跟踪批发价。\f渠道库\n 存同比降低 11%。\f库存降低后，观察收入。 EPS 24.7",
        **overrides,
    }


def as_pdf(raw):
    data = report()
    del data["text"]
    return {**data, "b64": base64.b64encode(raw).decode()}


def pdf_bytes(blank=False):
    """A real blank first page, then a page with text for both supported parsers."""
    pdf = PdfWriter()
    pdf.add_metadata({"/Title": "private-metadata-never-indexed"})
    pdf.add_blank_page(width=480, height=700)
    if not blank:
        page = pdf.add_blank_page(width=480, height=700)
        font = DictionaryObject(
            {
                NameObject(key): NameObject(value)
                for key, value in (
                    ("/Type", "/Font"),
                    ("/Subtype", "/Type1"),
                    ("/BaseFont", "/Helvetica"),
                )
            }
        )
        page[NameObject("/Resources")] = DictionaryObject(
            {NameObject("/Font"): DictionaryObject({NameObject("/F1"): font})}
        )
        stream = DecodedStreamObject()
        stream.set_data(b"BT /F1 16 Tf 50 640 Td (EPS target 2027) Tj ET")
        page[NameObject("/Contents")] = stream
    out = io.BytesIO()
    pdf.write(out)
    return out.getvalue()


class PrivateLibrary(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.lib = Library(self.root)

    def test_find_prior_work_by_security_date_source_text_or_fingerprint(self):
        original = report()
        saved = self.lib.ingest(original)
        other = self.lib.ingest(report(code="usAAPL", title="iPhone", date="2026-05-16"))
        self.lib.ingest(report(code="hk00700", title="手游业务", date="2025-11-11", text="流水"))
        lib = Library(self.root)
        self.assertEqual([r["code"] for r in lib.list()["rows"]], ["usAAPL", "600519", "hk00700"])
        self.assertEqual(lib.list(q="2025-11-11")["rows"][0]["code"], "hk00700")
        self.assertEqual(lib.list(q="aapl")["rows"][0]["id"], other["id"])
        for ticker, code in (("AAPL.US", "usAAPL"), ("600519.sh", "600519"), ("00700.HK", "hk00700")):
            self.assertEqual([r["code"] for r in lib.list(q=ticker)["rows"]], [code])
        self.assertEqual(lib.list(code="600519", q="渠道走访")["rows"][0]["hitPages"], 0)
        self.assertEqual(len(lib.list(q="研究组")["rows"]), 3)
        self.assertEqual(len(lib.list(q=saved["sha256"][:12])["rows"]), 2)
        found = lib.list(code="600519", q="库 存")
        self.assertEqual(found["total"], 1)
        hit = found["rows"][0]
        self.assertEqual((hit["page"], hit["hitPages"]), (2, 2))
        self.assertIn("11%", hit["snippet"])
        self.assertNotIn("pages", hit)
        self.assertEqual(lib.list(q="eps24.7")["rows"][0]["page"], 3)
        self.assertEqual(lib.list(code="hk00700", q="EPS")["rows"], [])
        self.assertEqual(lib.get(saved["id"])["pages"], original["text"].split("\f"))

    def test_migrate_closed_library_without_original_files_or_cache(self):
        a = self.lib.ingest(as_pdf(pdf_bytes()))
        b = self.lib.ingest(report(code="usAAPL"))
        path = self.root / "new-home"
        path.mkdir()
        shutil.copy2(self.root / "library.sqlite", path / "library.sqlite")
        copy = Library(path)
        self.assertEqual(copy.list(), self.lib.list())
        self.assertEqual(copy.get(a["id"]), self.lib.get(a["id"]))
        self.assertEqual(copy.get(b["id"]), self.lib.get(b["id"]))
        self.assertEqual(copy.list(q="EPS target")["rows"][0]["page"], 2)
        copy.remove(a["id"])
        self.assertEqual(self.lib.list()["total"], 2)

    def test_search_symbols_are_plain_text_and_excerpt_preserves_evidence(self):
        self.lib.ingest(report(text="某公司" * 100 + "风险_%' 降价 7.5% \n下半年"))
        for q in ("风险_%'", "7.5%", "价7.5"):
            excerpt = self.lib.list(q=q)["rows"][0]["snippet"]
            self.assertIn("降价 7.5%", excerpt)
            self.assertLess(len(excerpt), 160)
        self.assertEqual(self.lib.list(q="%' OR 1=1 --")["rows"], [])
        self.assertEqual(self.lib.list(q="风.*价")["rows"], [])

    def test_real_pdf_worker_preserves_page_numbers_does_not_save_file_or_pdf_metadata(self):
        raw = pdf_bytes()
        with patch("marcus.net.request", side_effect=AssertionError("network access")):
            saved = self.lib.ingest(as_pdf(raw))
        self.assertEqual(saved["sha256"], hashlib.sha256(raw).hexdigest())
        self.assertEqual(saved["pageCount"], 2)
        self.assertIn(saved["engine"], ("pypdf", "pdftotext"))
        self.assertFalse(saved["limited"])
        doc = self.lib.get(saved["id"])
        self.assertEqual(doc["pages"][0], "")
        self.assertIn("EPS target 2027", doc["pages"][1])
        self.assertEqual(self.lib.list(q="EPS")["rows"][0]["page"], 2)
        self.assertEqual(self.lib.list()["rows"][0]["page"], 2)
        self.assertNotIn("b64", doc)
        self.assertNotIn(str(self.root), json.dumps(doc))
        files = list(self.root.iterdir())
        self.assertEqual([file.name for file in files], ["library.sqlite"])
        content = files[0].read_bytes()
        self.assertNotIn(b"private-metadata-never-indexed", content)
        self.assertNotIn(b"%PDF-", content)

    def test_pdf_blank_invalid_timeout_and_malformed_worker_results_are_atomic(self):
        with self.assertRaisesRegex(Invalid, "扫描件"):
            self.lib.ingest(as_pdf(pdf_bytes(blank=True)))
        with self.assertRaises(Unavailable):
            self.lib.ingest(as_pdf(b"%PDF-invalid"))
        for exc in (subprocess.TimeoutExpired("worker", 35), OSError("worker offline")):
            with (
                patch("marcus.library.subprocess.run", side_effect=exc),
                self.assertRaises(Unavailable),
            ):
                self.lib.ingest(as_pdf(b"%PDF-test"))
        for value in (b"[]", b"not-json", b'{"pages":[123]}', b'{"pages":"bad"}'):
            with patch("marcus.library.subprocess.run") as run, self.assertRaises(Unavailable):
                run.return_value.stdout = value
                self.lib.ingest(as_pdf(b"%PDF-test"))
        self.assertEqual(self.lib.list(), {"rows": [], "total": 0})

    def test_frozen_process_dispatch_uses_stdin_and_reports_truncation(self):
        raw = pdf_bytes()
        value = {"pages": ["text"], "limited": True, "engine": "pypdf"}
        with (
            patch.object(sys, "frozen", True, create=True),
            patch("marcus.library.subprocess.run") as run,
        ):
            run.return_value.stdout = json.dumps(value).encode()
            saved = self.lib.ingest(as_pdf(raw))
            self.assertEqual(run.call_args.args[0], [sys.executable, "--marcus-pdf-worker"])
            self.assertEqual(run.call_args.kwargs["input"], raw)
            self.assertNotIn("shell", run.call_args.kwargs)
            self.assertTrue(saved["limited"])
            self.assertTrue(self.lib.list()["rows"][0]["limited"])
            self.assertTrue(self.lib.get(saved["id"])["limited"])
            self.assertTrue(self.lib.ingest(as_pdf(raw))["duplicate"])
            self.assertEqual(run.call_count, 1)

    def test_same_content_is_idempotent_per_security_even_with_parallel_imports(self):
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(self.lib.ingest, [report() for _ in range(7)]))
        self.assertEqual(len({r["id"] for r in results}), 1)
        self.assertEqual(sum(not r["duplicate"] for r in results), 1)
        duplicate = self.lib.ingest(
            report(title="不覆盖已有登记", text=report()["text"].replace("\n", "\r\n"))
        )
        self.assertTrue(duplicate["duplicate"])
        self.assertEqual(duplicate["title"], report()["title"])
        other = self.lib.ingest(report(code="usBRK.B"))
        self.assertNotEqual(other["id"], duplicate["id"])
        self.assertEqual(self.lib.list()["total"], 2)

    def test_long_text_and_section_labels(self):
        content = "首段\n" * 11000 + "末" * 20000
        saved = self.lib.ingest(report(text=content))
        pages = self.lib.get(saved["id"])["pages"]
        self.assertEqual(saved["pageCount"], 2)
        self.assertEqual("".join(pages), content)
        self.assertEqual(self.lib.list(q="末末")["rows"][0]["page"], 2)
        self.assertEqual(saved["kind"], "text")
        self.assertFalse(saved["limited"])

    def test_rejected_inputs_never_create_records(self):
        for body in (
            None,
            [],
            {},
            report(path=r"C:\private.txt"),
            report(b64="x"),
            report(code="hk700"),
            report(code=123),
            report(code=["600519"]),
            report(date="2026-02-29"),
            report(date="20260515"),
            report(date=1),
            report(title="   "),
            report(title="a" * 161),
            report(title="\udfff"),
            report(source=5),
            report(source="A\nB"),
            report(text=None),
            report(text=""),
            report(text=" \f\n"),
            report(text="a\x00b"),
            report(text="A" * (library.MAX_CHARS + 1)),
            report(text="\f" * library.MAX_PAGES + "B"),
            as_pdf(b"not PDF"),
            {**as_pdf(b""), "b64": "#!!"},
            {**as_pdf(b""), "b64": []},
        ):
            with self.subTest(kind=type(body)), self.assertRaises(Invalid):
                self.lib.ingest(body)
        with patch.object(library, "MAX_PDF", 7), self.assertRaises(Invalid):
            self.lib.ingest(as_pdf(b"%PDF-123"))
        self.assertEqual(self.lib.list()["total"], 0)

    def test_reject_active_content_and_account_information_in_external_links(self):
        for url in (
            "javascript:alert(1)",
            "https://u:p@example.org/",
            "http://a.com/",
            r"file:///C:\private.pdf",
            "https://",
            "https://x.org\\@a.com/",
            "https://a.com:invalid",
            "https://[abc",
            "https://a.com/a\nb",
            [],
            None,
        ):
            with self.subTest(url=url), self.assertRaises(Invalid):
                self.lib.ingest(report(url=url))
        saved = self.lib.ingest(report(url=""))
        self.assertEqual(saved["url"], "")

    def test_delete_cascades_to_search_text_and_leaves_unrelated_docs(self):
        a = self.lib.ingest(report())
        b = self.lib.ingest(report(text="other"))
        for invalid in ("", "../x", "x" * 32, 1, None, []):
            with self.assertRaises(Invalid):
                self.lib.get(invalid)
            with self.assertRaises(Invalid):
                self.lib.remove(invalid)
        with self.assertRaises(Invalid):
            self.lib.list(code="bad")
        for query in ("x" * 97, "\udfff", [], None):
            with self.assertRaises(Invalid):
                self.lib.list(q=query)
        self.assertEqual(self.lib.remove(a["id"]), {"removed": True, "id": a["id"]})
        with self.assertRaises(Invalid):
            self.lib.get(a["id"])
        with self.assertRaises(Invalid):
            self.lib.remove(a["id"])
        self.assertEqual(self.lib.list(q="库存")["rows"], [])
        self.assertEqual(self.lib.get(b["id"])["pages"], ["other"])
        db = sqlite3.connect(self.root / "library.sqlite")
        try:
            self.assertEqual(db.execute("SELECT count(*) FROM pages").fetchone()[0], 1)
        finally:
            db.close()

    def test_caps_do_not_evict_older_documents(self):
        a = self.lib.ingest(report())
        with patch.object(library, "MAX_BOOKS", 1):
            self.assertTrue(self.lib.ingest(report())["duplicate"])
            with self.assertRaises(Invalid):
                self.lib.ingest(report(text="Other"))
        with patch.object(library, "MAX_TOTAL", a["chars"] + 1), self.assertRaises(Invalid):
            self.lib.ingest(report(text="More"))
        self.assertEqual(self.lib.list()["total"], 1)
        self.assertEqual(self.lib.get(a["id"])["pageCount"], 3)


if __name__ == "__main__":
    unittest.main()
