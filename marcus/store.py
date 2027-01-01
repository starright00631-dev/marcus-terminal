"""Atomic, versioned workspace writes and last-good network cache."""

import json
import logging
import sqlite3
import threading
import time
import zlib
from contextlib import contextmanager
from pathlib import Path

from .net import Invalid, Unavailable, stamp
from .validation import validate

logger = logging.getLogger("marcus")


def encode(data):
    return json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()


class Conflict(Exception):
    pass


class Store:
    def __init__(self, path):
        self.root = Path(path)
        self.root.mkdir(parents=True, exist_ok=True)
        self.locks = [threading.RLock() for _ in range(97)]
        with self.db() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("CREATE TABLE IF NOT EXISTS cache(key TEXT PRIMARY KEY, ts REAL, content BLOB)")
            db.execute(
                "CREATE TABLE IF NOT EXISTS desk(version INTEGER PRIMARY KEY, ts REAL, content BLOB)"
            )
            db.execute(
                "CREATE TABLE IF NOT EXISTS price_cache(code TEXT PRIMARY KEY, ts REAL, content BLOB)"
            )
            db.execute(
                "DELETE FROM cache WHERE ts < ? AND (key LIKE 'quotes:%' OR key LIKE 'symbol:%' OR key LIKE 'minutes:%')",
                (time.time() - 7 * 86400,),
            )
            db.execute(
                "DELETE FROM cache WHERE ts < ? AND key LIKE 'text:%'", (time.time() - 30 * 86400,)
            )

    @contextmanager
    def db(self):
        db = sqlite3.connect(self.root / "marcus.sqlite", timeout=10)
        try:
            with db:
                yield db
        finally:
            db.close()

    def read(self, key):
        with self.db() as db:
            row = db.execute("SELECT ts,content FROM cache WHERE key=?", (key,)).fetchone()
        if row:
            try:
                return row[0], json.loads(zlib.decompress(row[1]))
            except (ValueError, zlib.error):
                logger.warning("Unreadable cache entry %s", key)
        return 0, None

    def remember_quotes(self, rows, ts):
        """Keep last known prices across changes of watchlist and request batching."""
        with self.db() as db:
            db.executemany(
                "INSERT INTO price_cache VALUES(?,?,?) ON CONFLICT(code) DO UPDATE SET "
                "ts=excluded.ts,content=excluded.content WHERE excluded.ts>price_cache.ts",
                [(r["code"], ts, encode(r)) for r in rows if r.get("price")],
            )

    def recall_quotes(self, codes):
        if not codes:
            return []
        with self.db() as db:
            data = db.execute(
                "SELECT ts,content FROM price_cache WHERE code IN ("
                + ",".join("?" for _ in codes)
                + ")",
                list(codes),
            ).fetchall()
        return [(ts, json.loads(content)) for ts, content in data]

    def cached(self, key, ttl, loader, *, refresh=False, floor=5):
        # Don't hold a database transaction across network I/O. Requests for the
        # same resource serialize and see the first request's new timestamp.
        started = time.time()
        with self.locks[hash(key) % len(self.locks)]:
            ts, old = self.read(key)
            age = time.time() - ts
            if old is not None and (ts >= started or age < (floor if refresh else ttl)):
                return dict(data=old, fetched=stamp(ts), cached=True, stale=False)
            try:
                data = loader()
                payload = zlib.compress(encode(data), 3)
            except (Unavailable, KeyError, TypeError, ValueError, IndexError) as exc:
                if isinstance(exc, Invalid):
                    raise
                message = str(exc) if isinstance(exc, Unavailable) else "来源结构异常"
                if not isinstance(exc, Unavailable):
                    logger.exception("Unexpected provider response")
                if old is None:
                    raise Unavailable(message) from exc
                return dict(data=old, fetched=stamp(ts), cached=True, stale=True, warning=message)
            ts = time.time()
            with self.db() as db:
                db.execute("INSERT OR REPLACE INTO cache VALUES(?,?,?)", (key, ts, payload))
            return dict(data=data, fetched=stamp(ts), cached=False, stale=False)

    def workspace(self):
        with self.db() as db:
            row = db.execute(
                "SELECT version,content FROM desk ORDER BY version DESC LIMIT 1"
            ).fetchone()
        if not row:
            return {"version": 0, "data": None}
        return {"version": row[0], "data": json.loads(row[1])}

    def save(self, version, data):
        if type(version) is not int or not isinstance(data, dict) or data.get("schema") != 1:
            raise Invalid("工作区格式错误")
        validate(data)
        body = encode(data)
        if len(body) > 2_000_000:
            raise Invalid("工作区超过 2 MB，请先备份并整理笔记")
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            last = db.execute("SELECT coalesce(max(version),0) FROM desk").fetchone()[0]
            if last != version:
                raise Conflict("另一个窗口已保存更改。请备份当前修改，刷新后重试。")
            db.execute("INSERT INTO desk VALUES(?,?,?)", (last + 1, time.time(), body))
            db.execute("DELETE FROM desk WHERE version <= ?", (last - 19,))
        return {"version": last + 1}
