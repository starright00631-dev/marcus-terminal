"""Boundaries of the desktop server. No network beyond a temporary loopback listener."""

import concurrent.futures
import csv
import io
import json
import tempfile
import threading
import time
import unittest
from http.client import HTTPConnection
from pathlib import Path
from unittest.mock import patch

from openpyxl import load_workbook

from marcus.export import csv_bytes, make_book
from marcus.net import Invalid, Unavailable
from marcus.server import Server
from marcus.service import Service
from marcus.store import Conflict, Store


def empty_desk():
    return dict(
        schema=1,
        groups=[dict(id="home", name="测试", codes=["600519"])],
        active="home",
        peer=[],
        notes=[],
        rules=[],
        positions={},
        valuations={},
        screens=[],
        names={},
    )


class ServiceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.store = Store(self.temp.name)
        self.service = Service(self.store)

    def test_concurrent_writes_do_not_overwrite(self):
        def save(i):
            try:
                self.store.save(0, {**empty_desk(), "names": {"600519": str(i)}})
                return i
            except Conflict:
                return None

        with concurrent.futures.ThreadPoolExecutor(8) as pool:
            succeeded = [i for i in pool.map(save, range(8)) if i is not None]
        self.assertEqual(len(succeeded), 1)
        saved = self.store.workspace()
        self.assertEqual(saved["version"], 1)
        self.assertEqual(saved["data"]["names"]["600519"], str(succeeded[0]))
        for i in range(1, 23):
            self.store.save(i, empty_desk())
        with self.store.db() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM desk").fetchone()[0], 20)
        self.assertEqual(Store(self.temp.name).workspace()["version"], 23)

    def test_concurrent_load_once_and_stale_failure(self):
        calls = []

        def loader():
            calls.append(1)
            time.sleep(0.06)
            return [5]

        with concurrent.futures.ThreadPoolExecutor(6) as pool:
            packets = list(pool.map(lambda _: self.store.cached("demo", 300, loader), range(6)))
        self.assertEqual(len(calls), 1)
        self.assertTrue(all(p["data"] == [5] for p in packets))

        def fail():
            raise Unavailable("service busy")

        packet = self.store.cached("demo", 0, fail)
        self.assertEqual(packet["data"], [5])
        self.assertTrue(packet["stale"])
        self.assertEqual(packet["warning"], "service busy")
        self.assertEqual(packet["fetched"], packets[0]["fetched"])
        with self.assertRaises(Unavailable):
            self.store.cached("new", 0, fail)

    def test_symbol_cache_survives_reordered_lists_and_an_outage(self):
        a, b, c = "000001", "600519", "000333"
        with patch(
            "marcus.market.quotes", return_value=[dict(code=a, price=12), dict(code=b, price=1800)]
        ) as remote:
            self.service.grouped_quotes([a, b], False)
            items = self.service.grouped_quotes([b, a], False)
            self.assertEqual(remote.call_count, 1)
            self.assertEqual([q["code"] for q in items["data"]], [b, a])
        with patch("marcus.market.quotes", side_effect=Unavailable("offline")):
            items = Service(Store(self.temp.name)).grouped_quotes([b, c], False)
            self.assertEqual(items["data"], [dict(code=b, price=1800)])
            self.assertTrue(items["stale"])
            self.assertIn(c, items["warning"])

    def test_csv_safety_and_text_types(self):
        payload = csv_bytes([{"code": "000001", "text": " =SUM(1,2)", "x": -1, "none": None}])
        table = list(csv.DictReader(io.StringIO(payload.decode("utf-8-sig"))))
        self.assertEqual(table, [dict(code="000001", text="' =SUM(1,2)", x="-1", none="")])

    def test_quotes_do_not_mix_symbols_and_unknown_routes(self):
        for code in ["123", "600519#", "000001?", "sh600519", "us??", "/etc", "hk0700", "usAAPL,X"]:
            with self.subTest(code=code), self.assertRaises(Invalid):
                self.service.get("quotes", {"codes": code})
        for path, params in [
            ("bars", dict(code="600519", adjustment="missing")),
            ("financials", dict(code="hk00700")),
            ("filings", dict(code="000333", page="-2")),
            ("pdf", dict(path="https://example.org/data.pdf")),
        ]:
            with self.subTest(path=path), self.assertRaises(Invalid):
                self.service.get(path, params)

    def test_workbook_numeric_types_and_untrusted_text(self):
        rows = [["代码", "价格", "题目", "来源"], ["000001", 12.38, "=2+3", "https://example.org/"]]
        result = make_book([{"name": "a/b", "rows": rows}, {"name": "a:b", "rows": rows}])
        book = load_workbook(io.BytesIO(result))
        self.assertEqual(book.sheetnames, ["a b", "a b 2"])
        tab = book.active
        self.assertEqual(tab["A2"].value, "000001")
        self.assertEqual(tab["B2"].value, 12.38)
        self.assertEqual(tab["C2"].data_type, "s")
        self.assertIsNone(tab["D2"].hyperlink)
        self.assertEqual(tab.freeze_panes, "B2")
        self.assertEqual(tab.auto_filter.ref, "A1:D2")
        for bad in [[], [{"rows": [[True]]}], [{"rows": [["1" * 33000]]}], [{"rows": [[1] * 257]}]]:
            with self.assertRaises(Invalid):
                make_book(bad)

    def test_http(self):
        assets = Path(self.temp.name) / "web"
        assets.mkdir()
        (assets / "index.html").write_text("<p>terminal</p>", encoding="utf8")
        server = Server(0, self.service, assets)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join, 5)
        self.addCleanup(server.shutdown)

        def call(path="/", obj=None, headers=None, expected=200):
            conn = HTTPConnection("127.0.0.1", server.server_port, timeout=10)
            try:
                payload = json.dumps(obj).encode() if obj is not None else None
                conn.request(
                    "POST" if obj is not None else "GET",
                    path,
                    body=payload,
                    headers={"Content-Type": "application/json", **(headers or {})},
                )
                r = conn.getresponse()
                body = r.read()
                self.assertEqual(r.status, expected, body[:400])
                self.assertIsNone(r.getheader("Access-Control-Allow-Origin"))
                self.assertIn("frame-ancestors 'none'", r.getheader("Content-Security-Policy"))
                return json.loads(body) if "application/json" in r.getheader("Content-Type") else body
            finally:
                conn.close()

        self.assertEqual(call(), b"<p>terminal</p>")
        self.assertEqual(call("/api/health")["app"], "marcus-terminal")
        self.assertEqual(call("/api/workspace")["version"], 0)
        call("/../marcus.sqlite", expected=404)
        call("/api/workspace", headers={"Host": "unrelated.example"}, expected=403)
        call("/api/workspace", headers={"Origin": "https://unrelated.example"}, expected=403)
        call("/api/workspace", headers={"Sec-Fetch-Site": "cross-site"}, expected=403)
        call("/api/validate", {}, expected=400)
        call("/api/validate", empty_desk())
        self.assertEqual(call("/api/workspace")["version"], 0)
        call("/api/workspace", {"version": 0, "data": empty_desk()})
        call("/api/workspace", {"version": 0, "data": empty_desk()}, expected=409)
        call(
            "/api/workspace", {"version": 1, "data": {**empty_desk(), "active": "other"}}, expected=400
        )
        self.assertEqual(call("/api/workspace")["version"], 1)
        call("/api/archive", {}, expected=400)
        action = {"action": "export-private"}
        call("/api/archive", action, {"Origin": "https://unrelated.example"}, expected=403)
        self.assertTrue(call("/api/archive", action).startswith(b"PK"))
        call("/api/checkpoints", {"group": "home", "items": []})
        self.assertEqual(len(call("/api/checkpoints?group=home")["rows"]), 1)
        self.assertEqual(call("/api/library")["total"], 0)
        doc = call(
            "/api/library",
            {
                "code": "600519",
                "date": "2025-10-30",
                "title": "Company review",
                "text": "归母增速 watch one two",
                "source": "test",
            },
        )
        self.assertEqual(call("/api/library?q=watch")["total"], 1)
        self.assertIn("watch", call("/api/library?id=" + doc["id"])["pages"][0])
        call("/api/library/delete", {"id": doc["id"]})
        self.assertEqual(call("/api/library")["total"], 0)
        with patch(
            "marcus.market.quotes", return_value=[dict(code="000001", price=10.5, source="demo")]
        ):
            self.assertIn(b"000001,10.5", call("/api/csv/quotes?codes=000001"))
        call("/api/quotes?codes=broken", expected=400)
        call("/api/quit", {"action": "ignore"}, expected=400)


if __name__ == "__main__":
    unittest.main()
