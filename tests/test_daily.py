"""Automatic samples should never overwrite a manually chosen point of reference."""

import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

from marcus.checkpoints import Checkpoints
from marcus.net import Invalid
from marcus.store import Store
from marcus.validation import validate
from tests.test_changes import item


class DailyTest(unittest.TestCase):
    def setUp(self):
        self.home = self.enterContext(tempfile.TemporaryDirectory())
        self.records = Checkpoints(Store(self.home))
        self.clock = self.enterContext(patch("marcus.checkpoints.stamp"))

    def observe(self, day, group="home", **updates):
        self.clock.return_value = f"2026-10-{day:02}T10:00:00+08:00"
        return self.records.observe(dict(group=group, items=[item(**updates)]))

    def test_reference_is_prior_observed_day_not_last_refresh(self):
        self.assertIsNone(self.observe(1, price=20)["previous"])
        self.assertIsNone(self.observe(1, price=25)["previous"])
        self.assertIsNone(self.observe(5, "other", price=91)["previous"])
        self.assertEqual(self.observe(8, price=32)["previous"]["items"][0]["price"], 20)
        self.assertEqual(self.observe(8, price=37)["previous"]["items"][0]["price"], 20)
        self.assertEqual(self.observe(9, price=46)["previous"]["items"][0]["price"], 32)
        self.assertEqual(self.records.get("home")["rows"], [])

    def test_stale_or_empty_feed_does_not_become_baseline(self):
        self.observe(1, price=36)
        self.assertIsNone(self.observe(2, price=None)["current"])
        self.assertIsNone(self.observe(3, quoteStale=True)["current"])
        self.assertIsNone(self.records.observe(dict(group="home", items=[]))["current"])
        self.assertEqual(self.observe(4, price=45)["previous"]["items"][0]["price"], 36)
        with self.assertRaises(Invalid):
            self.observe(4, price=-1)

    def test_bounded_concurrent_local_history(self):
        for i in range(1, 21):
            self.observe(i, price=i)
        self.clock.return_value = "2026-10-21T11:00:00+08:00"
        with ThreadPoolExecutor(5) as pool:
            samples = list(
                pool.map(
                    self.records.observe,
                    [dict(group="home", items=[item(price=10 + n)]) for n in range(6)],
                )
            )
        self.assertEqual({r["previous"]["items"][0]["price"] for r in samples}, {20})
        with self.records.store.db() as db:
            self.assertEqual(
                db.execute("SELECT COUNT(*) FROM daily WHERE grp='home'").fetchone()[0], 14
            )

    def test_named_scenarios_survive_backup_but_reject_invalid_types(self):
        data = dict(
            schema=1,
            groups=[dict(id="home", name="自选", codes=["000001"])],
            active="home",
            notes=[],
            peer=[],
            rules=[],
            positions={},
            screens=[],
            valuations={},
            names={},
        )
        validate(data)
        model = dict(period="2026-09-30", method="pb", pb=1.1, roe=12, payout=24)
        data["scenarios"] = {"000001": {"low": model, "base": {**model, "pb": 1.8}}}
        self.records.store.save(0, data)
        self.assertEqual(Store(self.home).workspace()["data"], data)
        for broken in ({"added": model}, {"base": []}, {"low": {**model, "payout": -20}}):
            with self.assertRaises(Invalid):
                validate({**data, "scenarios": {"000001": broken}})
