"""Atomic, versioned workspace writes and last-good network cache."""

import json
import logging
import sqlite3
import threading
import time
import zlib
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

from .net import Invalid, Unavailable, is_offline, positive, stamp
from .validation import validate

logger = logging.getLogger("marcus")


def encode(data):
    return json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()


def _observation(row):
    """Local exchange time. Normalize both HH:MM and HH:MM:SS before sorting."""
    try:
        value = row["day"] + "T" + (row.get("time") or "00:00")
        return datetime.fromisoformat(value).isoformat(timespec="seconds")
    except (KeyError, AttributeError, TypeError, ValueError):
        return ""


def _stored_observation(content):
    try:
        return _observation(json.loads(content))
    except (ValueError, TypeError):
        return ""


def _offline_packet(ts, data):
    if data is None:
        raise Unavailable("离线模式，本机暂无这项数据的缓存")
    seconds = max(0, int(time.time() - ts))
    age = "不足 1 分钟"
    for divisor, unit in ((86400, "天"), (3600, "小时"), (60, "分钟")):
        if seconds >= divisor:
            age = f"约 {seconds // divisor} {unit}"
            break
    return dict(
        data=data,
        fetched=stamp(ts),
        cached=True,
        stale=True,
        ageSeconds=seconds,
        warning=f"离线模式，显示本机缓存，距取数{age}",
    )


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
            # A slower snapshot fetched later may contain an earlier trade.
            # Replace the entire row atomically, never fields from different times.
            db.create_function("observed", 1, _stored_observation, deterministic=True)
            db.executemany(
                "INSERT INTO price_cache VALUES(?,?,?) ON CONFLICT(code) DO UPDATE SET "
                "ts=excluded.ts,content=excluded.content WHERE "
                "(observed(excluded.content),excluded.ts) > (observed(price_cache.content),price_cache.ts)",
                [(r["code"], ts, encode(r)) for r in rows if positive(r.get("price"))],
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

    def offline_quotes(self, codes, batches):
        """An exact watchlist cache may be older than a single-symbol observation."""
        best = {}
        wanted = set(codes)

        def consider(ts, row):
            if not isinstance(row, dict) or not positive(row.get("price")):
                return
            code = row.get("code")
            if code not in wanted:
                return
            rank = _observation(row), ts
            if code not in best or rank > best[code][0]:
                best[code] = rank, row

        for batch in batches:
            ts, rows = self.read("quotes:" + ",".join(sorted(batch)))
            for row in rows or []:
                consider(ts, row)
        for ts, row in self.recall_quotes(codes):
            consider(ts, row)
        if not best:
            raise Unavailable("离线模式，本机暂无所选证券的行情缓存")
        # The aggregate retrieval timestamp is the oldest among the chosen
        # rows. Each quote keeps its own exchange day, time, currency and source.
        packet = _offline_packet(
            min(rank[1] for rank, _ in best.values()),
            [best[c][1] for c in codes if c in best],
        )
        missing = [c for c in codes if c not in best]
        if missing:
            packet["warning"] += "。暂无报价 " + ", ".join(missing[:10])
        return packet

    def cached(self, key, ttl, loader, *, refresh=False, floor=5):
        # Offline reads must never queue behind an in-flight provider call.
        if is_offline():
            return _offline_packet(*self.read(key))
        # Don't hold a database transaction across network I/O. Requests for the
        # same resource serialize and see the first request's new timestamp.
        started = time.time()
        with self.locks[hash(key) % len(self.locks)]:
            ts, old = self.read(key)
            if is_offline():
                return _offline_packet(ts, old)
            age = time.time() - ts
            if old is not None and (ts >= started or age < (floor if refresh else ttl)):
                return dict(data=old, fetched=stamp(ts), cached=True, stale=False)
            try:
                data = loader()
                payload = zlib.compress(encode(data), 3)
            except (Unavailable, KeyError, TypeError, ValueError, IndexError) as exc:
                if isinstance(exc, Invalid):
                    raise
                if is_offline():
                    return _offline_packet(ts, old)
                message = str(exc) if isinstance(exc, Unavailable) else "来源结构异常"
                if not isinstance(exc, Unavailable):
                    logger.exception("Unexpected provider response")
                if old is None:
                    raise Unavailable(message) from exc
                return dict(data=old, fetched=stamp(ts), cached=True, stale=True, warning=message)
            if is_offline():
                return _offline_packet(ts, old)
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
