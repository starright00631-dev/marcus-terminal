"""Deterministic examples. No live upstream or local workspace is required."""

import json
import shutil
import subprocess
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

from marcus import calendar_data as cal
from marcus.net import CN, Invalid, Unavailable
from marcus.service import Service
from marcus.store import Store

ROOT = Path(__file__).resolve().parents[1]
CODE = "600001"
BASE = dict(SECURITY_CODE=CODE, SECUCODE=CODE + ".SH", SECURITY_NAME_ABBR="示例公司")


def payout(**kwargs):
    return (
        BASE
        | dict(
            REPORT_TIME="2026-06-30 00:00:00",
            REPORT_DATE="2026半年报",
            INFO_CODE="AN202612301234567891",
            ASSIGN_PROGRESS="实施方案",
            ASSIGN_OBJECT="全体股东",
            NEW_PROFILE="10送3股转1.5股派2.5元(含税)",
            DAT_YAGGR="2026-10-13",
            GMDECISION_NOTICE_DATE="2026-11-20",
            NOTICE_DATE="2026-12-31",
            EQUITY_RECORD_DATE="2027-01-07",
            EX_DIVIDEND_DATE="2027-01-08",
            PAY_CASH_DATE="2027-01-08",
        )
        | kwargs
    )


def report(**kwargs):
    return (
        BASE
        | dict(
            REPORT_DATE="2026-12-31",
            REPORT_TYPE_NAME="2026 年年报",
            FIRST_APPOINT_DATE="2027-04-26",
            FIRST_CHANGE_DATE="2027-04-20",
            APPOINT_PUBLISH_DATE="2027-04-20",
            IS_PUBLISH="0",
        )
        | kwargs
    )


def response(rows):
    return {"code": 0, "result": {"count": len(rows), "data": rows}}


def example(**kwargs):
    return cal._distribution(payout(**kwargs), [CODE])


class CalendarParsing(unittest.TestCase):
    def test_distribution_quantities_and_dates(self):
        row = example()
        self.assertTrue(row["eligibleEstimate"])
        self.assertEqual((row["cash10"], row["stock10"], row["transfer10"]), (2.5, 3, 1.5))
        self.assertEqual(row["period"], "2026-06-30")
        self.assertEqual(row["board"], "2026-10-13")
        self.assertEqual(row["shareholder"], "2026-11-20")
        self.assertEqual(row["notice"], "2026-12-31")
        self.assertEqual(row["record"], "2027-01-07")
        self.assertEqual(row["ex"], "2027-01-08")
        self.assertEqual(row["pay"], "2027-01-08")
        self.assertEqual(
            row["url"], "https://data.eastmoney.com/notices/detail/600001/AN202612301234567891.html"
        )
        self.assertIsNone(example(INFO_CODE="../invalid")["url"])
        self.assertEqual(cal._terms("10 派280.2423元（含税）"), (280.2423, None, None))
        self.assertEqual(cal._terms("10送3派3.5元(含税)"), (3.5, 3, None))
        self.assertEqual(cal._terms("10转4.5"), (None, None, 4.5))
        self.assertFalse(example(NEW_PROFILE="10转4.5", PAY_CASH_DATE=None)["eligibleEstimate"])

    def test_reject_ambiguous_units_or_scope(self):
        for profile in (
            "10派2元",
            "10派2港元(含税)",
            "10派-1元(含税)",
            "每10股至少3元",
            "10派3元(税后)",
        ):
            with self.subTest(profile=profile):
                row = example(NEW_PROFILE=profile)
                self.assertEqual(row["summary"], profile)
                self.assertIsNone(row["cash10"])
                self.assertFalse(row["eligibleEstimate"])
                self.assertTrue(row["warning"])
        for scope in ("B股股东", "H股股东"):
            self.assertIsNone(example(ASSIGN_OBJECT=scope))
        self.assertFalse(example(ASSIGN_OBJECT="受限股东")["eligibleEstimate"])
        self.assertIsNone(example(SECUCODE=CODE + ".SZ"))
        self.assertIsNone(example(SECURITY_CODE="600002", SECUCODE="600002.SH"))
        self.assertIsNone(example(REPORT_TIME="2026-06-31"))
        self.assertIsNone(example(REPORT_TIME="20260228"))
        self.assertIsNone(example(REPORT_TIME=None))

    def test_exclude_proposals_special_cases_and_partial_dates(self):
        for kwargs in (
            dict(ASSIGN_PROGRESS="董事会预案"),
            dict(ASSIGN_PROGRESS="股东大会预案"),
            dict(ASSIGN_PROGRESS="取消分配"),
            dict(IS_UNASSIGN=1),
            dict(NEW_PROFILE="不分配不转增"),
        ):
            with self.subTest(kwargs=kwargs):
                row = example(**kwargs)
                self.assertFalse(row["implemented"])
                self.assertFalse(row["eligibleEstimate"])
        for kwargs in (
            dict(EQUITY_RECORD_DATE="2027-02-29"),
            dict(EX_DIVIDEND_DATE="2027-01-06"),
            dict(PAY_CASH_DATE="2027-01-02"),
            dict(PAY_CASH_DATE=None),
            dict(NOTICE_DATE="2027-01-12"),
            dict(NOTICE_DATE=None),
        ):
            with self.subTest(kwargs=kwargs):
                row = example(**kwargs)
                self.assertTrue(row["warning"])
                self.assertFalse(row["eligibleEstimate"])

    def test_report_revisions_and_publication_are_independent(self):
        row = cal._earnings(report(), [CODE])
        self.assertEqual(row["first"], "2027-04-26")
        self.assertEqual(row["change1"], "2027-04-20")
        self.assertEqual(row["scheduled"], row["change1"])
        self.assertFalse(row["published"])
        self.assertEqual(row["reference"], "https://data.eastmoney.com/bbsj/202612/yysj.html")
        issued = cal._earnings(report(ACTUAL_PUBLISH_DATE="2027-04-19"), [CODE])
        self.assertTrue(issued["published"])
        self.assertEqual(issued["actual"], "2027-04-19")
        self.assertEqual(issued["scheduled"], "2027-04-20")
        missing = cal._earnings(report(IS_PUBLISH=1), [CODE])
        self.assertTrue(missing["published"])
        self.assertIsNone(missing["actual"])
        self.assertTrue(missing["warning"])
        unknown = cal._earnings(report(APPOINT_PUBLISH_DATE="2027-04-31"), [CODE])
        self.assertIsNone(unknown["scheduled"])
        self.assertTrue(unknown["warning"])


class CalendarRequests(unittest.TestCase):
    def setUp(self):
        # Fixed reporting window keeps the sample rows usable in later years.
        clock = patch.object(cal, "datetime").start()
        self.addCleanup(patch.stopall)
        clock.now.return_value = datetime(2027, 1, 1, tzinfo=CN)

    def test_bounded_batches_history_and_validation(self):
        with patch.object(cal, "fetch", return_value={"code": 9201}) as fetch:
            for invalid in ([], ["hk00700"], ["123456"], [None], [CODE] * 121):
                with self.assertRaises(Invalid):
                    cal.calendar(invalid)
            self.assertEqual(fetch.call_count, 0)
            result = cal.calendar([CODE, CODE])
            self.assertEqual(result["codes"], [CODE])
            self.assertEqual(result["since"], "2017-01-01")
            self.assertEqual(result["rows"], [])
            self.assertEqual(result["warnings"], [])
            self.assertEqual(fetch.call_count, 2)
            fetch.reset_mock()
            result = cal.calendar([str(600100 + n) for n in range(120)])
            self.assertEqual(result["since"], "2025-01-01")
            self.assertEqual(fetch.call_count, 6)
            for call in fetch.call_args_list:
                params = call.kwargs["params"]
                self.assertEqual(params["filter"].count('"'), 80)
                self.assertIn("2025-01-01", params["filter"])
                self.assertEqual(call.kwargs["attempts"], 1)

    def test_conflicts_and_duplicate_suppression(self):
        def fake(url, **kwargs):
            if url == cal._F10:
                return response([payout(), payout(), payout(NEW_PROFILE="10派1元(含税)")])
            return response([report(), report(), report(APPOINT_PUBLISH_DATE="2027-04-13")])

        with patch.object(cal, "fetch", side_effect=fake):
            rows = cal.calendar([CODE])["rows"]
        self.assertEqual(len(rows), 4)
        self.assertTrue(all(r["warning"] for r in rows))
        self.assertFalse(any(r.get("eligibleEstimate") for r in rows))

    def test_partial_and_total_error(self):
        def fake(url, **kwargs):
            if url == cal._F10:
                return {"result": {"count": 2, "data": [payout()]}}
            return response([report(), report(REPORT_DATE="2013-12-31")])

        with patch.object(cal, "fetch", side_effect=fake):
            result = cal.calendar([CODE])
            self.assertEqual(len(result["rows"]), 1)
            self.assertEqual(result["rows"][0]["kind"], "earnings")
            self.assertIn("分红数据", result["warnings"][0])
        with patch.object(cal, "fetch", side_effect=Unavailable("offline")):
            with self.assertRaises(Unavailable):
                cal.calendar([CODE])

    def test_service_and_csv_table(self):
        def fake(url, **kwargs):
            return response([payout()] if url == cal._F10 else [report()])

        with (
            tempfile.TemporaryDirectory() as folder,
            patch.object(cal, "fetch", side_effect=fake) as fetch,
        ):
            service = Service(Store(Path(folder) / "db"))
            data = service.get("calendar", {"codes": CODE + ",000001"})["data"]
            self.assertEqual(data["codes"], ["000001", CODE])
            self.assertEqual(len(data["rows"]), 2)
            rows = service.table("calendar", {"codes": "000001," + CODE})
            self.assertEqual(fetch.call_count, 2)
            self.assertTrue(all(row["source"] == data["source"] for row in rows))
            self.assertEqual({row["kind"] for row in rows}, {"earnings", "distribution"})
            with self.assertRaises(Invalid):
                service.get("calendar", {"codes": "usAAPL"})

    @unittest.skipUnless(
        shutil.which("node") and (ROOT / "node_modules/vite").is_dir(), "needs UI deps"
    )
    def test_calendar_ui_rules(self):
        with tempfile.TemporaryDirectory() as folder:
            examples = {
                "cacheDir": folder,
                "plan": example(),
                "filing": cal._earnings(report(), [CODE]),
            }
            run = subprocess.run(
                ["node", "--input-type=module"],
                cwd=ROOT,
                input="const {cacheDir,plan,filing}=" + json.dumps(examples) + "\n" + UI_TEST,
                text=True,
                encoding="utf-8",
                capture_output=True,
                timeout=45,
                check=False,
            )
            self.assertEqual(run.returncode, 0, run.stdout + run.stderr)


UI_TEST = r"""
import {createServer} from 'vite'
import assert from 'node:assert/strict'
const server = await createServer({
  configFile:false,cacheDir,server:{middlewareMode:true,watch:null,hmr:false},
  optimizeDeps:{noDiscovery:true}
})
try {
  const {calendarPath,calendarEvents,cashEstimate,calendarFile}=await server.ssrLoadModule('/ui/Calendar.tsx')
  const codes=['usAAPL','600001','hk00700','000001','600001','920000','900001']
  assert.equal(calendarPath(codes),'/api/calendar?codes=000001,600001,920000')
  assert.equal(calendarPath(['hk00700','usAAPL']),null)
  const date='2027-01-07',holding={currency:'CNY',shares:1000}
  assert.equal(cashEstimate(plan,holding,date),250)
  assert.equal(cashEstimate(plan,holding,date,true),null)
  assert.equal(cashEstimate(plan,holding,'2027-01-08'),null)
  for(const row of [{implemented:false},{warning:'待核对'},{eligibleEstimate:false},{noPayment:true},
    {pay:null},{notice:null},{record:null},{cash10:null},{cash10:0},{ex:'2027-01-05'}]){
    assert.equal(cashEstimate({...plan,...row},holding,date),null)
  }
  for(const pos of [{currency:'USD'},{shares:-100},{shares:0},{shares:1.5},{shares:Infinity}]){
    assert.equal(cashEstimate(plan,{...holding,...pos},date),null)
  }
  const ignore=[{...filing,published:true},{...filing,actual:'2027-01-06'},{...filing,scheduled:null},
    {...plan,implemented:false},{...plan,warning:'日期不全'},{...plan,noPayment:true}]
  assert.equal(calendarEvents(ignore,date).length,0)
  const upcoming=calendarEvents([filing,plan],date)
  assert.deepEqual(upcoming.map(e=>e.label),['股权登记','除权除息','现金派发','预约披露'])
  assert.equal(upcoming[3].date,'2027-04-20')
  assert.equal(calendarEvents([plan],'2027-01-08').length,2)
  assert.equal(calendarEvents([{...plan,cash10:null}],date).length,2)
  const text=calendarFile(upcoming,new Date('2027-01-01T03:21:00Z'))
  assert.ok(text.split('\r\n').every(s=>Buffer.byteLength(s)<=75))
  assert.equal((text.match(/BEGIN:VEVENT/g)||[]).length,4)
  assert.equal((text.match(/STATUS:TENTATIVE/g)||[]).length,1)
  assert.match(text,/DTSTAMP:20270101T032100Z/)
  assert.match(text,/DTSTART;VALUE=DATE:20270420/)
  assert.equal(new Set(text.match(/UID:.+/g)).size,4)
  const escaped=calendarFile([{...upcoming[0],name:'示例;公司,\nBEGIN:VEVENT'}])
  assert.ok(escaped.includes('示例\\;公司\\,\\nBEGIN:VEVENT'))
  assert.equal(escaped.split('\r\n').filter(s=>s==='BEGIN:VEVENT').length,1)
} finally {
  await server.close()
}
"""
