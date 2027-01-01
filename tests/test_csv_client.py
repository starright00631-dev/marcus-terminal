"""Exercise the distributable client against an ephemeral server and synthetic CSV data."""

import json
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path

from marcus.net import Invalid
from marcus.server import Server
from marcus.service import Service
from marcus.store import Store
from scripts.read_marcus import TABLES, table

ROOT = Path(__file__).resolve().parents[1]


class Example(Service):
    def get(self, route, params):
        if params.get("error"):
            raise Invalid("不支持的参数")
        code = "000001"
        rows = [dict(code=code, price=4.75, name="示例,股份", source="测试")]
        if route == "quotes":
            data = rows
        elif route == "calendar":
            data = dict(
                source="测试",
                rows=[
                    dict(
                        code=code,
                        period="2025-12-31",
                        kind="earnings",
                        status="已披露",
                        actual="2026-04-01",
                        published=True,
                    ),
                    dict(
                        code=code,
                        period="2025-12-31",
                        kind="distribution",
                        status="实施方案",
                        cash10=1.8,
                        board="2026-04-01",
                        implemented=True,
                    ),
                ],
            )
        elif route in {"rates", "indicators", "indicator"}:
            date = "2026-01" if route == "indicators" else "2026-01-01"
            data = dict(source="测试", rows=[dict(date=date, value=-1.5)])
        elif route == "global":
            data = dict(
                source="测试",
                rows=[dict(period="2025/Q2", derived=["2025/Q6", "2025/Q1"], values={"profit": 0})],
            )
        elif route == "financials":
            data = dict(
                source="测试",
                rows=[
                    dict(
                        period="2026-03-31",
                        filed="2026-04-21",
                        quarter=dict(profit=-1.7, revenue=None),
                        flags=["核对原表"],
                    )
                ],
            )
        elif route == "reports":
            data = dict(source="测试", rows=[dict(id="012", eps={"2026": 1.2})])
        elif route == "filings":
            data = dict(source="测试", rows=[dict(id="00013", title=params["q"])])
        else:
            data = dict(day="2026-01-01", source="测试", adjustment="raw", rows=rows)
        return dict(data=data, stale=params.get("stale") == "1", fetched="2026-04-23T00:00:00+08:00")


class Client(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        server = Server(0, Example(Store(tmp.name)), Path(tmp.name))
        cls.addClassCleanup(server.server_close)
        cls.port = server.server_port
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        cls.addClassCleanup(thread.join, 5)
        cls.addClassCleanup(server.shutdown)

    def test_all_datasets_keep_original_units_and_codes(self):
        params = {
            "quotes": dict(codes="000001"),
            "calendar": dict(codes="000001"),
            "financials": dict(code="000001", mode="quarter"),
            "global": dict(code="usAAPL"),
            "filings": dict(code="000001", q="回购 & 进展"),
            "reports": dict(code="000001"),
            "minutes": dict(code="000001"),
            "bars": dict(code="000001"),
            "indicator": dict(key="fx"),
        }
        data = {name: table(name, port=self.port, **params.get(name, {})) for name in TABLES}
        quote = data["quotes"][0]
        self.assertEqual(
            (quote["code"], quote["name"], quote["price"]), ("000001", "示例,股份", "4.75")
        )
        self.assertEqual(data["calendar"][0]["published"], "True")
        self.assertEqual(data["calendar"][1]["cash10"], "1.8")
        self.assertEqual(data["calendar"][0]["cash10"], "")
        self.assertEqual(data["indicators"][0]["date"], "2026-01")
        self.assertEqual(data["rates"][0]["date"], "2026-01-01")
        self.assertEqual(data["indicator"][0]["value"], "-1.5")
        self.assertEqual(data["financials"][0]["revenue"], "")
        self.assertEqual(data["financials"][0]["warning"], "核对原表")
        self.assertEqual(data["global"][0]["derived"], "2025/Q6 − 2025/Q1")
        self.assertEqual(data["global"][0]["profit"], "0")
        self.assertEqual(data["filings"][0]["title"], "回购 & 进展")
        self.assertEqual(data["reports"][0]["EPS_2026"], "1.2")

    def test_stale_opt_out_and_error_messages(self):
        self.assertEqual(table("rates", port=self.port, stale=1)[0]["stale"], "1")
        with self.assertRaisesRegex(ValueError, "历史缓存"):
            table("rates", port=self.port, stale=1, reject_stale=True)
        with self.assertRaisesRegex(ValueError, "不支持的参数"):
            table("rates", port=self.port, error="1")
        with self.assertRaises(ValueError):
            table("../workspace", port=self.port)
        with self.assertRaises(ValueError):
            table("rates", port=False)

    def test_cli_from_a_different_directory(self):
        with tempfile.TemporaryDirectory() as tmp:
            result = subprocess.check_output(
                [
                    sys.executable,
                    "-X",
                    "utf8",
                    str(ROOT / "scripts/read_marcus.py"),
                    "calendar",
                    "codes=000001,600519",
                    "--limit",
                    "1",
                    "--port",
                    str(self.port),
                ],
                cwd=tmp,
                timeout=10,
            )
        rows = json.loads(result)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["code"], "000001")
