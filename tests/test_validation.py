"""The desk saved by the UI must be safe to open and to re-import."""

import json
import unittest
from copy import deepcopy
from tempfile import TemporaryDirectory

from marcus.net import Invalid
from marcus.store import Store
from marcus.validation import validate


def desk():
    """Data from each v1 editor, including optional quote metadata and indices."""
    return {
        "schema": 1,
        "active": "home",
        "groups": [
            {
                "id": "home",
                "name": "自选",
                "codes": ["600519", "920000", "sh000001", "hk00700", "usBRK.B"],
            },
            {"id": "group-2", "name": "美股", "codes": ["usBRK.B", "us.IXIC", "usAAPL"]},
        ],
        "peer": ["600519", "300750", "000333", "hkHSI", "us.INX"],
        "positions": {
            "usAAPL": {"shares": 1.5, "cost": 0, "currency": "USD"},
            "hk00700": {"shares": 220, "cost": 200, "currency": "HKD"},
            "000333": {"shares": 100, "cost": 73.8, "currency": "CNY"},
        },
        "notes": [
            {
                "code": "sh000001",
                "id": "note1",
                "at": "2026-11-01T09:01:02.345Z",
                "text": "指数跟踪\n下季复核",
                "due": "",
                "done": False,
                "price": None,
            },
            {
                "code": "usAAPL",
                "id": "note2",
                "at": "2024-02-29T12:00:00+08:00",
                "text": "目标核对",
                "due": "2026-11-01",
                "done": True,
                "price": 100.50,
                "day": "2024-02-28",
            },
        ],
        "rules": [
            {
                "code": "us.IXIC",
                "id": "r-1",
                "field": "pct",
                "op": "lte",
                "value": -1.5,
                "created": "2026-12-31",
            },
            {
                "code": "600519",
                "id": "r-2",
                "field": "roe",
                "op": "gte",
                "value": 20,
                "created": "2026-12-31",
            },
        ],
        "valuations": {
            "600519": {
                "method": "pe",
                "period": "2026-09-30",
                "pe": "23.86",
                "growth": "0",
                "margin": "44",
                "shares": "12.50081601",
            },
            "000001": {"method": "pb", "period": "2026-06-30", "pb": 1.1, "payout": "25", "roe": "9"},
        },
        "screens": [
            {
                "name": "增长",
                "criteria": {
                    "board": "沪市主板",
                    "sector": "白酒Ⅱ",
                    "noST": True,
                    "watch": False,
                    "period": "latest",
                    "sort": "profitYoY",
                    "desc": True,
                    "filters": [
                        {"field": "revenueYoY", "min": "10", "max": ""},
                        {"field": "margin", "min": "-1.5e1", "max": "25.1"},
                    ],
                },
            }
        ],
        "names": {"600519": "贵州茅台", "hk00700": "腾讯控股", "usAAPL": "Apple Inc."},
    }


class DeskValidation(unittest.TestCase):
    def rejected(self, path, *values):
        """Replace one field at a time; invalid values should never leak ValueError/TypeError."""
        for value in values:
            with self.subTest(path=path, value=str(type(value))):
                data = desk()
                obj = data
                for k in path[:-1]:
                    obj = obj[k]
                obj[path[-1]] = value
                with self.assertRaises(Invalid):
                    validate(data)

    def test_round_trip_without_mutation(self):
        data = desk()
        saved = deepcopy(data)
        self.assertIsNone(validate(data))
        self.assertEqual(saved, data)
        validate(json.loads(json.dumps(data, ensure_ascii=False)))

    def test_bad_import_keeps_the_last_good_workspace_and_revision(self):
        with TemporaryDirectory() as folder:
            store = Store(folder)
            saved = desk()
            self.assertEqual(store.save(0, saved), {"version": 1})
            broken = deepcopy(saved)
            broken["screens"][0]["criteria"]["filters"][1]["min"] = "30"
            with self.assertRaises(Invalid):
                store.save(1, broken)
            self.assertEqual(store.workspace(), {"version": 1, "data": saved})
            saved["notes"][0]["done"] = True
            self.assertEqual(store.save(1, saved), {"version": 2})
            self.assertEqual(store.workspace(), {"version": 2, "data": saved})

    def test_empty_working_lists(self):
        data = desk()
        data.update(
            notes=[],
            rules=[],
            valuations={},
            screens=[],
            positions={},
            peer=[],
            names={},
            groups=[dict(id="home", name="我的自选", codes=[])],
        )
        validate(data)

    def test_field_sets_and_version(self):
        for invalid in (
            None,
            1,
            [],
            {"schema": 1},
            {**desk(), "other": []},
            *({k: v for k, v in desk().items() if k != skip} for skip in desk()),
        ):
            with self.subTest(kind=type(invalid)), self.assertRaises(Invalid):
                validate(invalid)
        self.rejected(("schema",), True, 1.0, "1", 0, 2)
        for key in ("positions", "names", "valuations"):
            self.rejected((key,), None, [], False)
        for key in ("groups", "notes", "rules", "screens", "peer"):
            self.rejected((key,), None, {}, [{}], [[]], [""])

    def test_supported_tickers_and_indices(self):
        data = desk()
        data["groups"][0]["codes"] = [
            "000001",
            "300750",
            "600519",
            "920000",
            "hk00700",
            "usNVDA",
            "usBRK.B",
            "usABCDEF.XY",
            "sh000001",
            "sz399001",
            "sz399006",
            "sh000300",
            "sh000688",
            "sh000905",
            "sz899050",
            "hkHSI",
            "hkHSCEI",
            "hkHSTECH",
            "us.INX",
            "us.IXIC",
            "us.DJI",
        ]
        validate(data)
        self.rejected(
            ("peer", 0),
            None,
            True,
            ["600519"],
            "６００５１９",
            "000001\n",
            "sz000001",
            "hk700",
            "hk0a700",
            "usfoo",
            "us.ABC",
            "usTOOLONG",
            "usBRK.ZZZ",
            "/600519",
            "../../APP",
            "999999",
            "600519.SH",
        )

    def test_unique_ids_and_names_within_their_collection(self):
        self.rejected(("groups",), [], [dict(id="other", name="其他", codes=[])])
        self.rejected(("active",), "other", [], None)
        for col in ("groups", "notes", "rules"):
            self.rejected(
                (col, 0, "id"),
                desk()[col][1]["id"],
                "",
                " ",
                "a/b",
                "x\n",
                "__proto__",
                "constructor",
                [],
            )
        self.rejected(("groups", 0, "name"), "美股", "  美股 ", "  ", "0" * 15, False)
        self.rejected(("groups", 0, "codes"), ["000001", "000001"])
        self.rejected(("peer",), ["usAAPL", "usAAPL"])
        self.rejected(("screens",), desk()["screens"] * 2)
        self.rejected(("screens", 0, "name"), "", "a" * 33, None)

    def test_size_limits(self):
        data = desk()
        codes = [f"6{i:05d}" for i in range(121)]
        groups = [dict(id=f"g{i}", name=str(i), codes=codes[:120]) for i in range(26)]
        rules = [dict(desk()["rules"][1], id=f"r{i}") for i in range(101)]
        pos = {c: dict(shares=1, cost=0, currency="CNY") for c in codes[:100]}
        data.update(groups=groups[:25], active="g0", rules=rules[:100], positions=pos, peer=codes[:8])
        validate(data)
        self.rejected(("groups", 0, "codes"), codes)
        self.rejected(("groups",), [desk()["groups"][0], *groups[:25]])
        self.rejected(("rules",), rules)
        self.rejected(("peer",), codes[:9])
        self.rejected(("positions",), {**pos, codes[100]: pos[codes[0]]})

    def test_text_and_unicode(self):
        d = desk()
        d["notes"][0]["text"] = "😀" * 10_000
        d["groups"][1]["name"] = "😀" * 7
        validate(d)
        self.rejected(("notes", 0, "text"), "😀" * 10_001, "\ud800", " ", "", [])
        self.rejected(("names", "600519"), "\udcff", None, 42, True, "  ")
        self.rejected(("names",), {"bad": "bad"})
        self.rejected(("groups", 0, "name"), "😀" * 8)

    def test_holdings_are_stocks_and_have_finite_cost(self):
        h = desk()["positions"]["usAAPL"]
        # Mismatched but supported currencies are unpriced by the UI.
        d = desk()
        d["positions"]["usAAPL"]["currency"] = "HKD"
        validate(d)
        self.rejected(
            ("positions",), {"hkHSI": h}, {"us.INX": h}, {"sh000001": h}, {"foo": h}, {"600519": None}
        )
        self.rejected(("positions", "usAAPL", "shares"), -1, 0, True, "2", [], 10**500, float("inf"))
        self.rejected(("positions", "usAAPL", "cost"), -1, False, None, float("nan"))
        self.rejected(("positions", "usAAPL", "currency"), "人民币", "hkd", "ABC", ["USD"], 123)
        self.rejected(("positions", "usAAPL"), dict(h, cost=1e307, shares=1000))

    def test_note_dates_and_types(self):
        self.rejected(
            ("notes", 0, "at"),
            "2026-02-29",
            "2026-01-01abc",
            "2026-01-01T59:00:00Z",
            "2026-01-01T00:00:00+22:90",
            False,
            None,
            "",
        )
        self.rejected(("notes", 1, "due"), None, "2025-04-31", "2025-12-00", "2025-05-04T00:00:00Z")
        self.rejected(("notes", 1, "done"), 0, 1, "false", None)
        self.rejected(("notes", 1, "day"), "2026-13-00", [], None)
        self.rejected(("notes", 1, "price"), -1, "1.3", True, float("inf"))
        self.rejected(("notes", 1, "code"), "abc")
        d = desk()
        del d["notes"][1]["day"], d["notes"][1]["price"]
        validate(d)

    def test_rule_constraints(self):
        self.rejected(("rules", 0, "field"), "roe", "bogus", "constructor", [], False)
        self.rejected(("rules", 1, "op"), "eq", ">=", None, 0)
        self.rejected(("rules", 1, "value"), True, float("nan"), "2", ["10"])
        self.rejected(("rules", 1, "created"), "", "2026-09-31")
        self.rejected(("rules", 1, "code"), "hk00700", "usBRK.B", None)
        self.rejected(("rules", 1), dict(desk()["rules"][1], other=True))

    def test_screener_period_columns_switches_and_numeric_bounds(self):
        s = ("screens", 0, "criteria")
        self.rejected(
            s + ("period",), "2026Q1", "2026-04-30", "2026-01-01", 0, True, "2026-03-31&extra"
        )
        self.rejected(s + ("board",), "美股", "=", False)
        self.rejected(s + ("sector",), None, {})
        self.rejected(s + ("sort",), "bogus", "__proto__", [], True)
        for field in ("noST", "watch", "desc"):
            self.rejected(s + (field,), 1, None, "true")
        f = s + ("filters",)
        self.rejected(f, {}, ["pe"], True, None)
        self.rejected(f + (0, "field"), "bogus", [], False)
        self.rejected(f + (0, "min"), "NaN", "1e500", "0x10", "  ", False, 10, [])
        self.rejected(f + (0, "max"), "9.99", "-", None)
        data = desk()
        criteria = data["screens"][0]["criteria"]
        criteria.update(
            board="",
            sector="",
            period="2026-03-31",
            sort="floatCap",
            filters=[dict(field="cashPS", min="", max=""), dict(field="pe", min=".5", max="0.5")],
        )
        validate(data)

    def test_models_allow_numeric_text_and_exact_saved_shapes(self):
        pe = ("valuations", "600519")
        pb = ("valuations", "000001")
        self.rejected(pe + ("method",), "pb", False, "other")
        self.rejected(pe + ("period",), "latest", "2026-06-29", "")
        self.rejected(pe + ("pe",), False, 0, -1, 1e10, "", {}, [1], "1_0", "Infinity", "NaN")
        self.rejected(pe + ("growth",), -100, "-103")
        self.rejected(pe + ("margin",), 0, "-1")
        self.rejected(pe + ("shares",), 0, "-1")
        self.rejected(pb + ("pb",), None, "0", False)
        self.rejected(pb + ("payout",), "101", -0.5)
        self.rejected(pb + ("roe",), "-1")
        self.rejected(
            ("valuations",),
            {"hk00700": desk()["valuations"]["600519"]},
            {"000001": {}},
            {"600519": True},
        )
        d = desk()
        d["valuations"]["000001"].update(roe="-3", payout=0)
        validate(d)
        d["valuations"]["000001"]["roe"] = -100
        with self.assertRaises(Invalid):
            validate(d)


if __name__ == "__main__":
    unittest.main()
