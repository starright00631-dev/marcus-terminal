"""Private, local research documents. No network calls and no source file paths."""

import base64
import binascii
import hashlib
import json
import re
import sqlite3
import subprocess
import sys
import threading
import uuid
from contextlib import contextmanager
from datetime import date
from pathlib import Path
from urllib.parse import urlsplit

from .global_markets import valid as global_code
from .net import Invalid, Unavailable, stamp, symbol
from .pdf_worker import MAX_CHARS, MAX_PAGE, MAX_PAGES

MAX_PDF = 16 * 1024 * 1024
MAX_BOOKS = 1_000
MAX_TOTAL = 100_000_000
_SLOT = threading.BoundedSemaphore(1)
_ID = re.compile(r"[0-9a-f]{32}")
_BAD = re.compile(r"[\x00-\x1f\x7f-\x9f\ud800-\udfff]")
_FIELDS = "id,code,title,date,source,url,kind,sha256,created,engine,limited,pageCount,chars"


def _clean(value, limit, name, *, optional=False):
    if not isinstance(value, str) or len(value) > limit or _BAD.search(value):
        raise Invalid(f"{name}无效或超过 {limit} 个字符")
    value = value.strip()
    if not optional and not value:
        raise Invalid(f"请填写{name}")
    return value


def _code(value):
    if not isinstance(value, str):
        raise Invalid("请选择证券")
    if not global_code(value):
        symbol(value, index=True)
    return value


def _identifier(value):
    if not isinstance(value, str) or not _ID.fullmatch(value):
        raise Invalid("资料编号无效")
    return value


def _url(value):
    # A manually supplied reference for a reader to follow. Never fetch it here.
    value = _clean(value, 1024, "原文链接", optional=True)
    if not value:
        return ""
    try:
        url = urlsplit(value)
        if (
            url.scheme == "https"
            and url.hostname
            and url.username is None
            and url.password is None
            and url.port in (None, 443)
            and re.fullmatch(r"[A-Za-z0-9.-]+(?::443)?", url.netloc)
            and not re.search(r'[\s\\<>"\u202a-\u202e\u2066-\u2069]', value)
        ):
            return value
    except ValueError:
        pass
    raise Invalid("原文链接须为 HTTPS 网址，请去掉账号、密码和空格")


def _metadata(body):
    if not isinstance(body, dict) or not body.keys() <= {
        "code",
        "title",
        "date",
        "source",
        "url",
        "text",
        "b64",
    }:
        raise Invalid("资料字段无效")
    if ("text" in body) == ("b64" in body):
        raise Invalid("请提交一份 PDF 或一段文字")
    day = _clean(body.get("date"), 10, "报告日期")
    try:
        if date.fromisoformat(day).isoformat() != day:
            raise ValueError
    except ValueError as exc:
        raise Invalid("报告日期无效，请使用 YYYY-MM-DD") from exc
    return dict(
        code=_code(body.get("code")),
        date=day,
        title=_clean(body.get("title"), 160, "标题"),
        source=_clean(body.get("source", ""), 80, "机构或作者", optional=True),
        url=_url(body.get("url", "")),
    )


def _pdf_bytes(value):
    if not isinstance(value, str) or not 0 < len(value) <= 4 * ((MAX_PDF + 2) // 3):
        raise Invalid("请选择不超过 16 MB 的 PDF")
    try:
        raw = base64.b64decode(value, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise Invalid("PDF 数据无效，请重新选取文件") from exc
    if len(raw) > MAX_PDF or not raw.startswith(b"%PDF-"):
        raise Invalid("请选择不超过 16 MB 的 PDF")
    return raw


def _extract(raw):
    # The worker only sees bytes over stdin. No caller-controlled command,
    # filename, URL, or directory reaches the subprocess.
    arg = (
        "--marcus-pdf-worker"
        if getattr(sys, "frozen", False)
        else str(Path(__file__).resolve().with_name("pdf_worker.py"))
    )
    try:
        result = subprocess.run(
            [sys.executable, arg],
            input=raw,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=35,
            check=True,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        doc = json.loads(result.stdout)
        pages = doc["pages"]
        if (
            type(pages) is not list
            or len(pages) > MAX_PAGES
            or any(not isinstance(p, str) or len(p) > MAX_PAGE for p in pages)
            or sum(map(len, pages)) > MAX_CHARS
            or doc["engine"] not in ("pypdf", "pdftotext")
            or type(doc["limited"]) is not bool
        ):
            raise ValueError
    except subprocess.TimeoutExpired as exc:
        raise Unavailable("PDF 解析超过 35 秒。请拆分报告，或改为粘贴文字。") from exc
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError) as exc:
        raise Unavailable("无法提取 PDF 文字。请检查文件是否损坏或加密，或改为粘贴文字。") from exc
    if not any(page.strip() for page in pages):
        raise Invalid("没找到文字。扫描件请先在本机识别文字，再粘贴导入。")
    return pages, doc["engine"], doc["limited"]


def _text_bytes(value):
    if not isinstance(value, str) or not 0 < len(value) <= MAX_CHARS or not value.strip():
        raise Invalid("请提供非空正文，最多 180 万字符")
    if re.search(r"[\x00-\x08\x0b\x0e-\x1f\ud800-\udfff]", value):
        raise Invalid("正文中有无效字符，请确认是 UTF-8 纯文本")
    return value.replace("\r\n", "\n").replace("\r", "\n").encode("utf-8")


def _text_pages(raw):
    # Plain text has no fixed pagination. Keep explicit form feeds and split
    # long spans near a line break; citations call these sections, not PDF pages.
    pages = []
    for section in raw.decode().split("\f", MAX_PAGES):
        while len(section) > MAX_PAGE:
            end = section.rfind("\n", MAX_PAGE // 2, MAX_PAGE) + 1 or MAX_PAGE
            pages.append(section[:end])
            section = section[end:]
        pages.append(section)
        if len(pages) > MAX_PAGES:
            raise Invalid("文本分节过多，请拆分为多份后导入")
    return pages, "text", False


def _fold(text):
    """Literal substring search, including PDF text with inter-character spaces."""
    return "".join(text.split()).upper()


def _label(code):
    """Also find a security by the ticker and venue printed on notes."""
    if code.isdigit():
        venue = "SH" if code.startswith("6") else "BJ" if code.startswith("92") else "SZ"
        return code + "." + venue
    return (code[2:] + "." + code[:2]).upper()


def _excerpt(text, term):
    # Return plain text, never SQL/HTML markup. Preserve the original source.
    if not term:
        return " ".join(text[:240].split())[:110]
    start = _fold(text).find(term)
    # A page containing no spaces needs no offset conversion in the usual
    # case. Many Chinese reports have long paragraphs of continuous text.
    offset = count = start if len(_fold(text[:start])) == start else 0
    while count < start and offset < len(text):
        char = text[offset]
        if not char.isspace():
            count += len(char.upper())
        offset += 1
    return ("…" if offset > 40 else "") + " ".join(text[max(0, offset - 40) : offset + 110].split())


def _book(row):
    return {**dict(row), "limited": bool(row["limited"])}


class Library:
    """One private SQLite file beside the workspace. No automatic eviction."""

    def __init__(self, root: Path):
        try:
            root = Path(root)
            root.mkdir(parents=True, exist_ok=True)
            self._path = root / "library.sqlite"
        except OSError as exc:
            raise Unavailable("本机资料库目录不可用") from exc
        with self._db() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS books(
                    id TEXT PRIMARY KEY, code TEXT NOT NULL, title TEXT, date TEXT,
                    source TEXT, url TEXT, kind TEXT, sha256 TEXT NOT NULL,
                    created TEXT, engine TEXT, limited INTEGER, pageCount INTEGER,
                    chars INTEGER, firstPage INTEGER, UNIQUE(code, sha256)
                );
                CREATE TABLE IF NOT EXISTS pages(
                    book TEXT REFERENCES books(id) ON DELETE CASCADE,
                    n INTEGER, body TEXT, compact TEXT,
                    PRIMARY KEY(book,n)
                ) WITHOUT ROWID;
            """)

    @contextmanager
    def _db(self):
        db = None
        try:
            db = sqlite3.connect(self._path, timeout=8)
            db.row_factory = sqlite3.Row
            with db:
                db.execute("PRAGMA foreign_keys=ON")
                db.execute("PRAGMA secure_delete=ON")
                yield db
        except sqlite3.Error as exc:
            raise Unavailable("本机资料库读写失败，请检查可用空间及文件权限后重试") from exc
        finally:
            if db is not None:
                db.close()

    def list(self, code: str = "", q: str = "") -> dict:
        if code != "":
            _code(code)
        term = _fold(_clean(q, 96, "搜索词", optional=True))
        with self._db() as db:
            db.execute("BEGIN")
            records = db.execute(
                f"SELECT {_FIELDS}, firstPage FROM books WHERE ?='' OR code=? ORDER BY date DESC,rowid DESC",
                (code, code),
            ).fetchall()
            # Empty queries only read the first excerpt per document. For a
            # search, scan just the selected securities, once, in SQLite.
            hits = {}
            if term:
                hits = {
                    row["book"]: (row["first"], row["hits"])
                    for row in db.execute(
                        """SELECT book, min(n) AS first, count(*) AS hits FROM pages
                           WHERE book IN (SELECT id FROM books WHERE ?='' OR code=?)
                           AND instr(compact,?)>0 GROUP BY book""",
                        (code, code, term),
                    )
                }
            rows = []
            for row in records:
                info = _book(row)
                first = info.pop("firstPage")
                page, matched = hits.get(row["id"], (first, 0))
                if (
                    term
                    and not matched
                    and term != _label(info["code"])
                    and not any(
                        term in _fold(info[k]) for k in ("code", "date", "title", "source", "sha256")
                    )
                ):
                    continue
                excerpt = db.execute(
                    "SELECT substr(body,1,?) FROM pages WHERE book=? AND n=?",
                    (MAX_PAGE if matched else 240, row["id"], page),
                ).fetchone()[0]
                rows.append(
                    dict(
                        **info,
                        page=page,
                        hitPages=matched,
                        snippet=_excerpt(excerpt, term if matched else ""),
                    )
                )
            return {"rows": rows, "total": len(records)}

    def get(self, id: str) -> dict:
        _identifier(id)
        with self._db() as db:
            db.execute("BEGIN")
            row = db.execute(f"SELECT {_FIELDS} FROM books WHERE id=?", (id,)).fetchone()
            if row is None:
                raise Invalid("找不到这份资料，可能已在另一个窗口中删除")
            pages = [r[0] for r in db.execute("SELECT body FROM pages WHERE book=? ORDER BY n", (id,))]
            return {**_book(row), "pages": pages}

    def ingest(self, body: dict) -> dict:
        meta = _metadata(body)
        pdf = "b64" in body
        with _SLOT:
            raw = _pdf_bytes(body["b64"]) if pdf else _text_bytes(body["text"])
            digest = hashlib.sha256(raw).hexdigest()
            key = (meta["code"], digest)
            # Avoid an expensive second extraction on a retried request.
            duplicate = f"SELECT {_FIELDS} FROM books WHERE code=? AND sha256=?"
            with self._db() as db:
                found = db.execute(duplicate, key).fetchone()
                if found:
                    return {**_book(found), "duplicate": True}
            pages, engine, limited = _extract(raw) if pdf else _text_pages(raw)
            info = dict(
                **meta,
                id=uuid.uuid4().hex,
                sha256=digest,
                kind="pdf" if pdf else "text",
                created=stamp(),
                engine=engine,
                limited=limited,
                pageCount=len(pages),
                chars=sum(map(len, pages)),
            )
            first = next(i for i, p in enumerate(pages, 1) if p.strip())
            with self._db() as db:
                # Recheck after extraction to handle a second local process.
                db.execute("BEGIN IMMEDIATE")
                found = db.execute(duplicate, key).fetchone()
                if found:
                    return {**_book(found), "duplicate": True}
                entries, size = db.execute(
                    "SELECT count(*),coalesce(sum(chars),0) FROM books"
                ).fetchone()
                if entries >= MAX_BOOKS or size + info["chars"] > MAX_TOTAL:
                    raise Invalid("资料库已达上限（1,000 份或 1 亿字符），请先整理旧资料")
                db.execute(
                    f"INSERT INTO books({_FIELDS},firstPage) VALUES("
                    ":id,:code,:title,:date,:source,:url,:kind,:sha256,:created,:engine,"
                    ":limited,:pageCount,:chars,:first)",
                    {**info, "first": first},
                )
                db.executemany(
                    "INSERT INTO pages(book,n,body,compact) VALUES(?,?,?,?)",
                    ((info["id"], i, page, _fold(page)) for i, page in enumerate(pages, 1)),
                )
            return {**info, "duplicate": False}

    def remove(self, id: str) -> dict:
        _identifier(id)
        with self._db() as db:
            if not db.execute("DELETE FROM books WHERE id=?", (id,)).rowcount:
                raise Invalid("找不到这份资料，可能已在另一个窗口中删除")
        return {"id": id, "removed": True}
