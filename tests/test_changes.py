"""Checkpoint persistence and the client-side watchlist comparison contract."""

import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from marcus.checkpoints import Checkpoints
from marcus.net import Invalid
from marcus.store import Store

ROOT = Path(__file__).resolve().parents[1]


def item(**changes):
    return {
        "code": "600519",
        "name": "样本公司",
        "price": 100,
        "day": "2026-10-20",
        "time": "10:30:00",
        "source": "测试",
        "currency": "CNY",
        "quoteStale": False,
        "period": "2026-06-30",
        "filed": "2026-08-15",
        "updated": "2026-08-16",
        "financeStale": False,
        "revenue": 2000,
        "profit": -100,
        "revenueYoY": 10,
        "profitYoY": None,
        "roe": -2,
        **changes,
    }


class CheckpointTests(unittest.TestCase):
    def setUp(self):
        self.folder = self.enterContext(tempfile.TemporaryDirectory())
        self.records = Checkpoints(Store(self.folder))

    def test_reopen_group_and_retain_last_25(self):
        first = self.records.add({"group": "other", "items": [item()]})
        for i in range(26):
            self.records.add({"group": "home", "items": [item(price=100 + i)]})
        self.records.add({"group": "home", "items": []})
        saved = Checkpoints(Store(self.folder))
        rows = saved.get("home")["rows"]
        self.assertEqual(len(rows), 25)
        self.assertEqual(len({r["id"] for r in rows}), 25)
        self.assertEqual(rows[0]["items"], [])
        self.assertEqual(rows[1]["items"][0]["price"], 125)
        self.assertEqual(rows[-1]["items"][0]["price"], 102)
        self.assertEqual(saved.get("other")["rows"][0]["id"], first["id"])
        self.assertEqual(saved.get("new")["rows"], [])

    def test_missing_values_and_full_group_roundtrip(self):
        items = [item(code=f"60{i:04}", price=None, day="", time="", currency="") for i in range(120)]
        self.records.add({"group": "home", "items": items})
        self.assertEqual(self.records.get("home")["rows"][0]["items"], items)
        with self.assertRaises(Invalid):
            self.records.add({"group": "home", "items": [*items, item()]})

    def test_reject_inconsistent_partial_payload_without_replacing_history(self):
        self.records.add({"group": "home", "items": [item()]})
        before = self.records.get("home")
        for bad in (
            [item(), item()],
            [item(currency="")],
            [item(currency="cny")],
            [item(quoteStale=1)],
            [item(price=0)],
            [item(price=True)],
            [item(price=float("inf"))],
            [item(time="24:00:00")],
            [item(day="2026-02-29")],
            [item(code="600519,hk00700")],
            [item(extra="field")],
            [{"code": "600519"}],
        ):
            with self.subTest(bad=bad), self.assertRaises(Invalid):
                self.records.add({"group": "home", "items": bad})
        self.assertEqual(self.records.get("home"), before)

    @unittest.skipUnless(
        shutil.which("node") and (ROOT / "node_modules/vite").is_dir(), "needs UI deps"
    )
    def test_client_review(self):
        # Load the component's actual TS function through the installed Vite compiler.
        # No browser, exchange API or persistent project cache is needed here.
        run = subprocess.run(
            ["node", "--input-type=module"],
            cwd=ROOT,
            input="const row = "
            + json.dumps(item())
            + "\nconst cacheDir = "
            + json.dumps(self.folder)
            + "\n"
            + REVIEW_TEST,
            text=True,
            encoding="utf-8",
            capture_output=True,
            timeout=45,
            check=False,
        )
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)


REVIEW_TEST = """
import {createServer} from 'vite'
import assert from 'node:assert/strict'
const server = await createServer({
  configFile:false,cacheDir,server:{middlewareMode:true,watch:null,hmr:false},
  optimizeDeps:{noDiscovery:true}
})
try {
  const {compareChanges} = await server.ssrLoadModule('/ui/Changes.tsx')
  const now = {...row, price:97, time:'10:31:00'}
  const review = extra => compareChanges([row],[{...now,...extra}],3)[0]
  const changed = review({revenue:2500,profit:0,updated:'2026-10-19'})
  assert.ok(Math.abs(changed.move + 3)<1e-8)
  assert.equal(changed.notable,true)
  assert.equal(changed.revisions.length,3)
  assert.equal(review({period:'2026-09-30',revenue:3100}).report,'新报告期')
  assert.equal(review({period:'2026-09-30',revenue:3100}).revisions.length,0)
  assert.equal(review({filed:'2026-08-16'}).report,'同期日期变化')
  assert.equal(review({financeStale:true,period:'2026-09-30'}).report,'')
  assert.equal(review({period:'2026-03-31'}).report,'')
  assert.equal(review({profitYoY:12}).revisions.length,0)
  assert.equal(review({price:98}).notable,false)
  for (const extra of [{price:null},{currency:'USD'},{quoteStale:true},{time:'09:01:02'},{time:row.time}]){
    const r = review(extra)
    assert.equal(r.move,null)
    assert.equal(r.member,'')
    assert.equal(r.notable,false)
    assert.ok(r.warnings.length>0)
  }
  assert.equal(compareChanges(undefined,[now],1)[0].member,'')
  assert.equal(compareChanges([],[now],1)[0].member,'新加入')
  assert.equal(compareChanges([row],[],1)[0].member,'已移出')
  const hk = {...row,code:'hk00700',currency:'HKD'}
  assert.equal(compareChanges([hk],[{...hk,period:'2026-09-30'}],3)[0].report,'')
} finally {
  await server.close()
}
"""
