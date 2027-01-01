"""Saved screen history, coverage guards and the actual TypeScript comparison."""

import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from marcus import screen_history as sh
from marcus.net import Invalid
from marcus.store import Store

ROOT = Path(__file__).resolve().parents[1]


def observation(visit="v1", day="2026-12-01", price=9, hour="10", n=1, **criteria):
    spec = (
        dict(
            board="",
            sector="",
            noST=False,
            watch=False,
            filters=[dict(field="price", min="10", max="")],
            period="latest",
            sort="amount",
            desc=True,
        )
        | criteria
    )
    rows = [[str(600001 + i), "", "示例公司", "", price >= 10, price] for i in range(n)]
    return dict(
        screen={"name": "示例条件", "criteria": spec},
        group="",
        codes=[],
        visit=visit,
        day=day,
        quoted=day + "T" + hour + ":00:00+08:00",
        financial="",
        rows=rows,
    )


class ScreenHistoryTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.store = Store(folder.name)
        self.history = sh.ScreenHistory(self.store)
        clock = patch.object(sh, "stamp", return_value="2027-01-01T10:35:00+08:00")
        clock.start()
        self.addCleanup(clock.stop)

    def observe(self, *args, **kwargs):
        return self.history.observe(observation(*args, **kwargs))

    def test_visit_and_trading_day_have_distinct_baselines(self):
        initial = self.observe()
        self.assertIsNone(initial["previous"])
        self.assertIsNone(initial["priorDay"])
        self.assertEqual(initial["history"][0]["matched"], 0)
        refreshed = self.observe(price=11, hour="11")
        self.assertIsNone(refreshed["previous"])
        self.assertEqual(refreshed["history"][0]["matched"], 0)
        reopened = self.observe("v2", price=12, hour="12")
        self.assertIsNone(reopened["priorDay"])
        self.assertEqual(reopened["previous"]["rows"][0][-1], 11)
        day2 = self.observe("v2", day="2026-12-02", price=13)
        self.assertEqual(day2["previous"]["rows"][0][-1], 11)
        self.assertEqual(day2["priorDay"]["rows"][0][-1], 9)
        self.assertEqual([r["matched"] for r in day2["history"]], [1, 0])
        reopened = self.observe("v3", day="2026-12-02", price=14)
        self.assertEqual(reopened["previous"]["rows"][0][-1], 13)
        self.assertEqual(reopened["priorDay"]["rows"][0][-1], 9)
        self.assertEqual(self.store.workspace(), {"version": 0, "data": None})

    def test_scope_changes_do_not_create_membership_alerts(self):
        self.observe()
        self.assertIsNone(self.observe("v2", board="沪市主板")["previous"])
        self.assertIsNone(self.observe("v2", noST=True)["previous"])
        edited = observation("v2")
        edited["screen"]["criteria"]["filters"][0]["min"] = "12"
        self.assertIsNone(self.history.observe(edited)["previous"])
        renamed = observation("v2")
        renamed["screen"]["name"] = "其他条件"
        self.assertIsNone(self.history.observe(renamed)["previous"])
        watch = observation(watch=True) | dict(group="g1", codes=["600001", "600002"])
        self.assertIsNone(self.history.observe(watch)["previous"])
        reopened = watch | dict(visit="v2")
        self.assertIsNotNone(
            self.history.observe(reopened | dict(codes=["600002", "600001"]))["previous"]
        )
        self.assertIsNone(self.history.observe(reopened | dict(group="g2"))["previous"])
        self.assertIsNone(self.history.observe(reopened | dict(codes=["600001"]))["previous"])

    def test_thin_or_older_frames_cannot_overwrite(self):
        self.observe(n=25)
        for kwargs in (dict(n=19), dict(n=25, hour="09"), dict(n=25, day="2026-11-30")):
            with self.subTest(kwargs=kwargs):
                self.assertIn("warning", self.observe("v2", **kwargs))
        self.assertEqual(self.observe("v3", n=21)["previous"]["known"], 25)

    def test_limits_bound_decompressed_rows_records_and_compressed_bytes(self):
        for i in range(1, 12):
            result = self.observe(visit=f"v{i}", day=f"2026-12-{i:02}")
        self.assertEqual(len(result["history"]), 7)
        with self.store.db() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM screen_history").fetchone()[0], 9)
        with patch.object(sh, "_MAX_RECORDS", 4):
            self.observe("v12", day="2026-12-12")
        with self.store.db() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM screen_history").fetchone()[0], 4)
        with patch.object(sh, "_MAX_BYTES", 170):
            self.observe("v13", day="2026-12-13")
        with self.store.db() as db:
            size = db.execute("SELECT SUM(length(payload)) FROM screen_history").fetchone()[0]
            self.assertLessEqual(size, 170)
        with self.assertRaises(Invalid):
            self.observe(n=10001)

    def test_financial_period_and_timestamp(self):
        sample = observation(filters=[dict(field="roe", min="10", max="")], period="2026-09-30")
        sample["financial"] = sample["quoted"]
        sample["rows"][0][1] = "2026-09-30"
        self.history.observe(sample)
        self.assertIn(
            "warning", self.history.observe(sample | dict(financial="2026-11-29T10:00:00+08:00"))
        )
        for period in ("", "2026-06-30", "2026-09-31"):
            sample["rows"][0][1] = period
            with self.subTest(period=period), self.assertRaises(Invalid):
                self.history.observe(sample)

    def test_reject_invalid_payload_without_clobbering_old_data(self):
        self.observe()
        origin = observation("v2")
        row = origin["rows"][0]
        for item in (
            None,
            {},
            origin | dict(rows=[]),
            origin | dict(codes=["600001"]),
            origin | dict(visit="../"),
            origin | dict(day="2026-12-05"),
            origin | dict(quoted="2026-12-01"),
            origin | dict(quoted="2028-12-01T11:00:00+08:00"),
            origin | dict(rows=[row, row]),
            origin | dict(rows=[row + [1]]),
            origin | dict(unwanted=1),
            observation(watch=True) | dict(group="g1", codes=["600002"]),
            observation(filters=[dict(field="other", min="1", max="")]),
        ):
            with self.subTest(item=item), self.assertRaises(Invalid):
                self.history.observe(item)
        for index, bad in (
            (0, "hk00700"),
            (1, "2026-03-31"),
            (2, {}),
            (3, "x"),
            (4, 1),
            (5, None),
            (5, "15"),
            (5, True),
            (5, float("inf")),
            (5, float("nan")),
        ):
            other = observation("v2")
            other["rows"][0][index] = bad
            with self.subTest(bad=bad), self.assertRaises(Invalid):
                self.history.observe(other)
        self.assertEqual(self.history.observe(origin)["previous"]["rows"], [row])

    @unittest.skipUnless(
        shutil.which("node") and (ROOT / "node_modules/vite").is_dir(), "needs UI deps"
    )
    def test_screen_comparison_against_actual_filters(self):
        with tempfile.TemporaryDirectory() as folder:
            run = subprocess.run(
                ["node", "--input-type=module"],
                cwd=ROOT,
                input="const cacheDir=" + json.dumps(folder) + "\n" + UI_TEST,
                text=True,
                encoding="utf-8",
                capture_output=True,
                timeout=50,
                check=False,
            )
            self.assertEqual(run.returncode, 0, run.stdout + run.stderr)


UI_TEST = """
import {createServer} from 'vite'
import assert from 'node:assert/strict'
const server = await createServer({
  configFile:false,cacheDir,server:{middlewareMode:true,watch:null,hmr:false},
  optimizeDeps:{noDiscovery:true}
})
try {
  const {captureScreen,compareScreen}=await server.ssrLoadModule('/ui/ScreenTracking.tsx')
  const {emptyScreen}=await server.ssrLoadModule('/ui/Screen.tsx')
  const spec={...emptyScreen,filters:[{field:'amount',min:'5',max:''}]}
  const old='2026-12-15', day='2026-12-16'
  const stamp=d=>d+'T16:30:00+08:00'
  const group={id:'a',codes:['600001','000001','hk00700']}
  function quote(i,v,extras={}){
    return {code:String(600000+i),name:'示例',price:10,amount:v===null?null:v*1e8,currency:'CNY',
      volume:100,time:'15:00:00',...extras}
  }
  const market=(day,rows)=>({day,total:rows.length,received:rows.length,rows:rows.map(r=>({day,...r}))})
  const capture=(m,criteria=spec,f)=>captureScreen({name:'test',criteria},group,m,f,stamp(m.day),
    f?stamp(m.day):'','visit')
  const before=(m,criteria=spec,f)=>{
    const source=capture(m,criteria,f).request
    return {...source,known:source.rows.length,matched:source.rows.filter(r=>r[4]).length}
  }
  const prior=before(market(old,[quote(1,4),quote(2,5),quote(3,6),quote(4,2),quote(5,null)]))
  const current=market(day,[quote(1,5),quote(2,3),quote(3,null),quote(4,3),quote(5,10),quote(6,11)])
  const {request,omitted}=capture(current)
  const result=compareScreen(request,prior)
  assert.equal(omitted,1)
  assert.equal(result.comparable,3)
  assert.equal(result.lost,1)
  assert.equal(result.newlySeen,2)
  assert.deepEqual(result.changes.map(c=>[c.code,c.member]),[['600001',true],['600002',false]])
  const cause=result.changes[0].reasons[0]
  assert.equal(cause.before,4);assert.equal(cause.after,5);assert.equal(cause.unit,'亿')
  assert.equal(compareScreen(request,{...prior,day:'2026-12-19'}),undefined)
  assert.equal(compareScreen(request,{...prior,quoted:stamp('2026-12-19')}),undefined)
  assert.equal(compareScreen(request,null),undefined)
  const limited=capture(current,{...spec,watch:true})
  assert.equal(limited.request.rows.length,1)
  assert.equal(limited.omitted,1)
  assert.deepEqual(limited.request.codes,['000001','600001'])
  assert.throws(()=>capture({...current,received:2}))
  assert.throws(()=>capture(market(day,[quote(2,4),quote(2,5)])))
  const bad=market(day,[quote(1,9,{day:old}),quote(2,6,{currency:'HKD'}),quote(3,4,{volume:0})])
  assert.equal(capture(bad).request.rows.length,0)
  const f=(roe,period,sector='银行')=>({period:'latest',total:1,rows:[{code:'600001',period,sector,roe}]})
  const s={...emptyScreen,filters:[{field:'roe',min:'10',max:''}]}
  const a=market(old,[quote(1,4)]), b=market(day,[quote(1,6)])
  const oldFinance=before(a,s,f(9,'2026-06-30'))
  const same=capture(b,s,f(11,'2026-06-30')).request
  const changed=capture(b,s,f(11,'2026-09-30')).request
  assert.equal(compareScreen(same,oldFinance).comparable,1)
  const rollover=compareScreen(changed,oldFinance)
  assert.equal(rollover.comparable,0);assert.equal(rollover.switched,1)
  assert.equal(rollover.changes[0].beforePeriod,'2026-06-30')
  assert.equal(rollover.changes[0].period,'2026-09-30')
  assert.throws(()=>capture(b,s))
  assert.throws(()=>capture(b,{...s,period:'2026-06-30'},f(11,'2026-09-30')))
  const sector={...emptyScreen,sector:'银行'}
  const oldSector=before(a,sector,f(9,'2026-09-30','证券'))
  const nowSector=capture(b,sector,f(11,'2026-09-30')).request
  assert.equal(compareScreen(nowSector,oldSector).changes[0].reasons[0].before,'证券')
  assert.equal(capture(b,sector,f(11,'2026-09-30','未分类')).request.rows.length,0)
  const noST={...emptyScreen,noST:true}
  const flagged=capture(market(day,[quote(1,6,{name:'*ST示例'})]),noST).request
  assert.equal(compareScreen(flagged,before(a,noST)).changes[0].reasons[0].field,'简称')
} finally {await server.close()}
"""
