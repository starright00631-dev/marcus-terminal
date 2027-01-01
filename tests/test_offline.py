"""Flight-mode checks. Public providers are replaced, loopback and SQLite are real."""

import csv
import io
import json
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

import start
from marcus import net
from marcus.server import Server
from marcus.service import Service
from marcus.store import Store
from tests.test_service import empty_desk


class OfflineTest(unittest.TestCase):
    def setUp(self):
        self.addCleanup(net.set_offline, net.is_offline())
        net.set_offline(False)
        self.home = Path(self.enterContext(TemporaryDirectory()))
        self.store = Store(self.home / "data")
        self.service = Service(self.store)
        self.opener = self.enterContext(patch("marcus.net.build_opener"))

    def test_network_boundary_including_retries_and_resume(self):
        url = "https://www.cninfo.com.cn/new/data/szse_stock.json"
        net.set_offline(True)
        with self.assertRaisesRegex(net.Unavailable, "离线模式"):
            net.request(url, post={"query": "test"})
        self.opener.assert_not_called()
        with self.assertRaises(net.Invalid):
            net.request("https://unknown.example/")

        def offline_then_timeout(*args, **kwargs):
            net.set_offline(True)
            raise TimeoutError()

        net.set_offline(False)
        send = self.opener.return_value.open
        send.side_effect = offline_then_timeout
        with self.assertRaisesRegex(net.Unavailable, "离线模式"):
            net.request(url, attempts=5)
        self.assertEqual(send.call_count, 1)
        net.set_offline(False)
        send.side_effect = None
        send.return_value = io.BytesIO(b'{"stockList":[]}')
        self.assertEqual(net.fetch(url), {"stockList": []})
        self.assertEqual(send.call_count, 2)

    def test_fresh_and_expired_cache_both_marked_offline_without_refresh(self):
        loader = Mock(return_value={"rows": [5]})
        first = self.store.cached("report", 1200, loader)
        net.set_offline(True)
        for force in (False, True):
            packet = self.store.cached("report", 1200, loader, refresh=force)
            self.assertEqual(packet["fetched"], first["fetched"])
            self.assertTrue(packet["stale"] and packet["cached"])
            self.assertIn("离线模式", packet["warning"])
        old = time.time() - 3 * 86400
        with self.store.db() as db:
            db.execute("UPDATE cache SET ts=?", (old,))
        packet = self.store.cached("report", 0, loader, refresh=True)
        self.assertGreaterEqual(packet["ageSeconds"], 3 * 86400)
        self.assertEqual(packet["fetched"], net.stamp(old))
        self.assertIn("3 天", packet["warning"])
        with self.assertRaisesRegex(net.Unavailable, "离线模式"):
            self.store.cached("missing", 0, loader)
        loader.assert_called_once_with()
        net.set_offline(False)
        loader.return_value = {"rows": [6]}
        updated = self.store.cached("report", 0, loader)
        self.assertFalse(updated["stale"] or updated["cached"])
        self.assertEqual(updated["data"], {"rows": [6]})

    def test_offline_reads_do_not_wait_for_an_online_loader_or_accept_its_partial_result(self):
        self.store.cached("key", 0, lambda: ["saved"])
        started, finish = threading.Event(), threading.Event()

        def blocked():
            started.set()
            finish.wait(6)
            return ["partial"]

        with ThreadPoolExecutor(2) as pool:
            online = pool.submit(self.store.cached, "key", 0, blocked)
            try:
                self.assertTrue(started.wait(2))
                net.set_offline(True)
                read = pool.submit(self.store.cached, "key", 0, self.fail)
                self.assertEqual(read.result(timeout=2)["data"], ["saved"])
                self.assertFalse(online.done())
            finally:
                finish.set()
            self.assertTrue(online.result(timeout=2)["stale"])
        self.assertEqual(self.store.read("key")[1], ["saved"])

    def test_quotes_compare_actual_exchange_times_and_retain_whole_rows(self):
        now = int(time.time())
        a, b, c = "000001", "600519", "usMSFT"
        latest_a = dict(code=a, day="2026-09-30", time="15:00", source="A", price=14, pe=None)
        older_a = dict(code=a, day="2026-09-30", time="14:59:55", source="B", price=12, pe=11)
        latest_b = dict(code=b, day="2026-09-30", time="00:00:00", source="A", price=1399)
        older_b = dict(code=b, day="2026-09-29", time="15:00:00", source="B", price=1400, volume=11)
        latest_c = dict(code=c, day="2026-09-30", time="16:00:02", source="C", price=110)
        self.store.remember_quotes([latest_a, older_b, latest_c], now - 90)
        self.store.remember_quotes([older_a, {**latest_c, "price": 0}], now - 60)
        # The exact cache was retrieved more recently but is older for A.
        self.store.cached("quotes:000001,600519", 0, lambda: [older_a, latest_b])
        self.store.cached("quotes:usMSFT", 0, lambda: [{**latest_c, "time": "16:00", "price": 90}])
        net.set_offline(True)
        packet = self.service.get("quotes", {"codes": f"{b},{c},{a}", "refresh": "1"})
        self.assertTrue(packet["stale"] and packet["cached"])
        self.assertEqual(packet["data"], [latest_b, latest_c, latest_a])
        self.assertEqual(packet["fetched"], net.stamp(now - 90))
        self.assertIn("离线模式", packet["warning"])
        partial = self.service.grouped_quotes([a, "000333"], False)
        self.assertEqual(partial["data"], [latest_a])
        self.assertIn("000333", partial["warning"])
        with self.assertRaisesRegex(net.Unavailable, "离线模式"):
            self.service.grouped_quotes(["000333"], False)
        self.opener.assert_not_called()

    def test_cli_mode_does_not_open_an_existing_online_instance(self):
        assets = self.home / "dist"
        assets.mkdir()
        (assets / "index.html").write_text("qa")
        self.enterContext(patch.object(start, "__file__", str(self.home / "start.py")))
        self.enterContext(patch("logging.handlers.RotatingFileHandler"))
        self.enterContext(patch("logging.basicConfig"))
        self.enterContext(patch("sys.argv", ["start.py", "--offline", "--data", str(self.store.root)]))
        self.enterContext(patch("sys.stderr", new=io.StringIO()))
        browser = self.enterContext(patch("webbrowser.open"))
        probe = self.enterContext(patch("urllib.request.build_opener"))
        with patch("marcus.server.Server", side_effect=OSError("busy")), self.assertRaises(SystemExit):
            start.main()
        self.assertTrue(net.is_offline())
        browser.assert_not_called()
        probe.assert_not_called()

    def test_http_runtime_toggle_and_private_data_survive(self):
        self.store.remember_quotes([dict(code="600519", price=1999)], time.time() - 100)
        server = Server(0, self.service, self.home)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join, 3)
        self.addCleanup(server.shutdown)

        def call(name, obj=None, status=200, **headers):
            conn = HTTPConnection("127.0.0.1", server.server_port, timeout=4)
            try:
                conn.request(
                    "GET" if obj is None else "POST",
                    "/api/" + name,
                    body=json.dumps(obj) if obj is not None else None,
                    headers={"Content-Type": "application/json", **headers},
                )
                response = conn.getresponse()
                body = response.read()
                self.assertEqual(response.status, status, body[:300])
                return (
                    json.loads(body)
                    if response.headers.get_content_type() == "application/json"
                    else body
                )
            finally:
                conn.close()

        self.assertEqual(call("network"), {"offline": False})
        for body in (
            {},
            {"offline": 1},
            {"offline": None},
            {"offline": "false"},
            {"offline": True, "x": 1},
        ):
            call("network", body, 400)
        call("network", {"offline": True}, 403, Origin="https://unrelated.example")
        self.assertFalse(net.is_offline())
        self.assertEqual(call("network", {"offline": True}), {"offline": True})
        self.assertEqual(call("network"), {"offline": True})
        for url in ("snapshot", "reports?code=600519", "financials?code=600519", "global?code=usMSFT"):
            self.assertIn("离线模式", call(url, status=503)["error"])
        csv_data = call("csv/quotes?codes=600519")
        row = next(csv.DictReader(io.StringIO(csv_data.decode("utf-8-sig"))))
        self.assertEqual(row["stale"], "1")
        self.assertIn("离线模式", row["warning"])
        desk = empty_desk()
        desk["positions"] = {"600519": {"shares": 10, "cost": 900, "currency": "CNY"}}
        call("workspace", {"version": 0, "data": desk})
        self.assertEqual(call("workspace")["data"], desk)
        doc = dict(code="600519", title="出差记录", date="2026-09-30", text="本机整理的季度报告")
        call("library", doc)
        self.assertEqual(call("library")["total"], 1)
        self.assertTrue(call("archive", {"action": "export-private"}).startswith(b"PK"))
        self.assertTrue(call("network")["offline"])
        self.opener.assert_not_called()
        self.assertFalse(call("network", {"offline": False})["offline"])
        with patch("marcus.market.directory", return_value=[dict(code="600519")]) as loader:
            self.assertFalse(call("directory")["stale"])
            loader.assert_called_once_with()
