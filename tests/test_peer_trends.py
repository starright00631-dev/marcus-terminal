"""Compare the TypeScript peer view to independent synthetic financial histories."""

import json
import shutil
import subprocess
import unittest
from pathlib import Path

from marcus import financials

ROOT = Path(__file__).resolve().parents[1]
UNIT = 100_000_000

SCRIPT = """
import {createServer} from 'vite'
import {json} from 'node:stream/consumers'
const server=await createServer({
  configFile:false,logLevel:'silent',server:{middlewareMode:true,ws:false,watch:null},
  optimizeDeps:{noDiscovery:true}
})
try {
  const {comparableFields,peerTrend,peerSheets}=await server.ssrLoadModule('/ui/peerTrends.ts')
  const {sources,jobs}=await json(process.stdin)
  const results=jobs.map(([ids,key,freq,years,cutoff,download])=>{
    const data=ids.map(id=>sources[id])
    const fields=comparableFields(data,freq)
    const field=fields.find(f=>f.key===key)
    if(!key) return fields.map(f=>f.key)
    const trend=peerTrend(data,field,freq,years,cutoff)
    if(!trend) return null
    if(download) return Object.fromEntries(peerSheets(trend,['omitted']).map(s=>[s.name,s.rows]))
    trend.series=trend.series.map(({rows,data,meta,...summary})=>summary)
    return trend
  })
  const safe=(_,v)=>typeof v==='number'&&!Number.isFinite(v)?'Nonfinite':v
  process.stdout.write(JSON.stringify(results,safe))
}finally{await server.close()}
"""


def peer(code, start=2017, finish=2025, missing=(), bank=False, factor=1):
    org = "银行" if bank else "通用"
    fields = financials._fields(org)
    rows = {}
    for year in range(start, finish + 1):
        for i, ending in enumerate(financials.ENDS, 1):
            d = f"{year}-{ending}"
            if d in missing:
                continue
            # Exponential sales with a regular seasonal pattern, plus one loss and a zero.
            sales = UNIT * factor * 2 ** (year - 2017) * i
            profit = sales * (year - 2021) / 100
            rows[d] = dict(
                period=d,
                filed="2026-01-08",
                updated="2026-02-03",
                flags=["合并范围有变化"] if year == 2020 else [],
                substitutions={"revenue": "TOTALOPERATEREVE"} if year == 2024 else {},
                ytd=dict(
                    revenue=sales,
                    profit=profit,
                    roe=year - 2019,
                    assets=2 * sales,
                    bps=year - 2021,
                    **({} if bank else dict(currentAssets=sales, currentLiab=UNIT)),
                ),
            )
    financials._calculate(fields, rows, not bank)
    return dict(
        meta=dict(fetched="2026-04-03", stale=bank, cached=False),
        data=dict(
            org=org,
            fields=fields,
            code=code,
            name=f"测试{code}",
            source="测试",
            issues=[],
            url="#",
            rows=list(reversed(rows.values())),
        ),
    )


@unittest.skipUnless(
    shutil.which("node") and (ROOT / "node_modules/vite").is_dir(), "run npm ci for UI math"
)
class PeerTrends(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        sources = [
            peer("000333"),
            peer("600519", start=2018, finish=2024, missing=("2020-12-31", "2021-03-31"), factor=3),
            peer("000001", bank=True),
            peer("600036", bank=True),
            peer("000568", start=2025),
        ]
        jobs = {
            "annual": [[0, 1], "revenue", "year", 5],
            "cutoff": [[0, 1], "revenue", "year", 3, "2022-12-31"],
            "half": [[0, 1], "revenue", "half", 0],
            "q": [[0, 1], "revenue", "quarter", 5, "2024-09-30"],
            "ttm": [[0, 1], "revenue", "ttm", 5, "2024-09-30"],
            "loss": [[0], "profit", "year", 0],
            "zero": [[0], "profit", "year", 3, "2024-12-31"],
            "margins": [[0, 1], "netMargin", "year", 5],
            "ratios": [[0], "currentRatio", "year", 3],
            "mixed": [[0, 2], "", "year", 3],
            "bank": [[2, 3], "", "q1", 3],
            "bank_q": [[2, 3], "", "quarter", 3],
            "disjoint": [[1, 4], "profit", "year", 0],
            "short": [[4], "revenue", "quarter", 5],
            "single": [[4], "revenue", "year", 5],
            "xlsx": [[0, 1], "revenue", "year", 5, "", True],
        }
        result = subprocess.check_output(
            ["node", "--input-type=module", "-e", SCRIPT],
            input=json.dumps(dict(sources=sources, jobs=list(jobs.values()))).encode(),
            cwd=ROOT,
            timeout=45,
        )
        if b"Nonfinite" in result:
            raise AssertionError("peer comparison returned nonfinite data")
        cls.got = dict(zip(jobs, json.loads(result), strict=True))

    def test_annual_uses_true_calendar_years_and_latest_common_end(self):
        annual = self.got["annual"]
        self.assertEqual((annual["start"], annual["end"]), ("2019-12-31", "2024-12-31"))
        first, second = annual["series"]
        self.assertEqual((first["latest"], second["latest"]), ("2025-12-31", "2024-12-31"))
        self.assertEqual(annual["complete"], 5)
        self.assertEqual(second["raw"], [48, None, 192, 384, 768, 1536])
        self.assertEqual(second["indexed"], [100, None, 400, 800, 1600, 3200])
        self.assertEqual(second["yoy"], [100, None, None, 100, 100, 100])
        self.assertEqual(second["delta"], 1488)
        for series in annual["series"]:
            self.assertAlmostEqual(series["cagr"], 100)
        cutoff = self.got["cutoff"]
        self.assertEqual(cutoff["start"], "2019-12-31")
        self.assertEqual(cutoff["end"], "2022-12-31")

    def test_only_compare_the_same_period_and_dont_interpolate(self):
        self.assertEqual(self.got["half"]["start"], "2018-06-30")
        self.assertEqual(self.got["half"]["series"][1]["raw"][-1], 768)
        q = self.got["q"]
        self.assertEqual(q["start"], "2019-09-30")
        self.assertEqual(len(q["dates"]), 21)
        values = dict(zip(q["dates"], q["series"][1]["raw"], strict=True))
        for d in ("2020-12-31", "2021-03-31", "2021-06-30"):
            self.assertIsNone(values[d])
        self.assertEqual(values["2021-09-30"], 48)
        self.assertEqual(values["2024-09-30"], 384)
        self.assertEqual(self.got["ttm"]["series"][1]["raw"][-1], 3 * (384 + 64))
        self.assertIsNone(self.got["disjoint"])
        self.assertIsNone(self.got["short"]["series"][0]["cagr"])
        self.assertIsNone(self.got["single"]["series"][0]["cagr"])

    def test_zero_losses_and_percentage_points(self):
        for key in ("loss", "zero"):
            self.assertFalse(self.got[key]["canIndex"])
            self.assertIsNone(self.got[key]["series"][0]["cagr"])
        self.assertIsNone(self.got["zero"]["series"][0]["yoy"][1])
        margin = self.got["margins"]
        self.assertEqual(margin["yoyUnit"], "百分点")
        self.assertFalse(margin["canIndex"])
        self.assertAlmostEqual(margin["series"][0]["delta"], 5)
        self.assertAlmostEqual(margin["series"][0]["yoy"][0], 1)
        self.assertIsNone(margin["series"][0]["cagr"])
        self.assertEqual(self.got["ratios"]["yoyUnit"], "倍")
        self.assertEqual(self.got["ratios"]["series"][0]["yoy"][-1], 512)

    def test_bank_definitions_and_cumulative_only_fields(self):
        for key in ("revenue", "netMargin", "grossMargin", "nim", "fcf"):
            self.assertNotIn(key, self.got["mixed"])
        self.assertIn("profit", self.got["mixed"])
        for key in ("nim", "roe", "eps"):
            self.assertIn(key, self.got["bank"])
            self.assertNotIn(key, self.got["bank_q"])
        self.assertIn("npl", self.got["bank_q"])

    def test_workbook_preserves_provenance_missing_values_and_units(self):
        sheets = self.got["xlsx"]
        self.assertEqual(sheets["财务原值"][2], ["2020-12-31", 32, None])
        self.assertEqual(sheets["相对走势"][-1], ["2024-12-31", 3200, 3200])
        sources = sheets["公告与来源"]
        self.assertEqual(sources[1][0], "000333")
        self.assertEqual(sources[-1][3:5], [1536 * UNIT, 768 * UNIT])
        self.assertEqual(sources[-1][5:8], ["2026-01-08", "2026-02-03", "TOTALOPERATEREVE"])
        self.assertIn("合并范围有变化", sources[2])
        self.assertIn("缺本期财报", sources[8])
        self.assertIn(["未纳入", "omitted"], sheets["计算口径"])
