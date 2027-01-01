import json
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

from marcus.archive import workspace_archive
from marcus.checkpoints import Checkpoints
from marcus.library import Library
from marcus.net import Unavailable
from marcus.store import Store
from tests.test_changes import item
from tests.test_library import report
from tests.test_service import empty_desk


class Portability(unittest.TestCase):
    def test_restore_separate_copy_without_cached_data_or_old_edits(self):
        directory = Path(self.enterContext(tempfile.TemporaryDirectory()))
        source = Store(directory / "before")
        source.save(0, {**empty_desk(), "names": {"600519": "removed-idea"}})
        source.save(
            1,
            {
                **empty_desk(),
                "positions": {"600519": dict(shares=1, cost=967, currency="CNY")},
                "notes": [
                    dict(
                        id="idea",
                        code="600519",
                        text="原文核对",
                        at="2026-01-12T08:08:53.000Z",
                        due="2026-05-12",
                        done=False,
                    )
                ],
                "scenarios": {
                    "600519": {
                        "base": dict(
                            period="2026-09-30", method="pe", growth=6, margin=38, shares=12.5, pe=17
                        )
                    }
                },
            },
        )
        records = Checkpoints(source)
        records.add({"group": "home", "items": [item()]})
        records.observe({"group": "home", "items": [item()]})
        library = Library(source.root)
        doc = library.ingest(report())
        removed = library.ingest(report(text="private-deleted-visit"))
        library.remove(removed["id"])
        source.cached("research-query", 500, lambda: ["cached-result"])
        source.remember_quotes([item()], 1234)
        (source.root / "marcus.log").write_text("LOGFILE-PRIVATE")
        (source.root / "unrelated").write_text("UNRELATED")
        with workspace_archive(source) as path:
            with self.assertRaises(Unavailable), workspace_archive(source):
                self.fail("concurrent backup")
            with ZipFile(path) as package:
                self.assertIsNone(package.testzip())
                self.assertEqual(
                    set(package.namelist()),
                    {
                        "manifest.json",
                        "使用说明.txt",
                        "MarcusData/marcus.sqlite",
                        "MarcusData/library.sqlite",
                    },
                )
                self.assertIn("created", json.loads(package.read("manifest.json")))
                self.assertNotIn(b"removed-idea", package.read("MarcusData/marcus.sqlite"))
                self.assertNotIn(b"private-deleted-visit", package.read("MarcusData/library.sqlite"))
                package.extractall(directory / "after")
        self.assertFalse(path.exists())
        target = Store(directory / "after" / "MarcusData")
        self.assertEqual(target.workspace(), source.workspace())
        self.assertEqual(Checkpoints(target).get("home"), records.get("home"))
        with target.db() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM daily").fetchone()[0], 1)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM desk").fetchone()[0], 1)
        self.assertEqual(Library(target.root).get(doc["id"]), library.get(doc["id"]))
        self.assertIsNone(target.read("research-query")[1])
        self.assertEqual(target.recall_quotes(["600519"]), [])
        target.save(2, empty_desk())
        self.assertNotEqual(target.workspace(), source.workspace())
        self.assertEqual(source.workspace()["version"], 2)
