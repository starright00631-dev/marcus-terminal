"""Export private work to a new, portable directory without copying market caches."""

import json
import sqlite3
import tempfile
import threading
from contextlib import closing, contextmanager
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

from . import __version__
from .checkpoints import Checkpoints
from .net import Unavailable, stamp
from .screen_history import ScreenHistory
from .store import Store

_BUSY = threading.Lock()
README = r"""Marcus 私人资料备份

此备份包含工作区、研究笔记、持仓、估值情景、手动自选快照、每日参照和资料库提取文字。
不含网络请求缓存、已往的工作区版本、原始 PDF 或日志。
压缩包没有加密，请仅保存在可信设备上。

恢复到独立目录
1. 关闭 Marcus。把本压缩包解压到一个新文件夹，保留其中的 MarcusData 目录。
2. 将便携版 Marcus.exe 和“打开便携工作区.cmd”放到 MarcusData 同级目录，双击该启动脚本。
   也可以在 Marcus.exe 所在文件夹的 PowerShell 运行 .\Marcus.exe --data "解压后的 MarcusData 完整路径"
3. 在研究跟踪、个人资料库和我的组合核对记录。之后始终使用上述方式打开该工作区。
   直接双击 Marcus.exe 会使用默认工作区。

请勿向已在使用的数据目录覆盖解压。请保留自己的归档原件。
"""


def _workspace(store, path):
    target = Store(path)
    Checkpoints(target)
    ScreenHistory(target)
    with store.db() as source, target.db() as dest:
        source.execute("BEGIN")
        dest.executemany(
            "INSERT INTO desk VALUES(?,?,?)",
            source.execute("SELECT version,ts,content FROM desk ORDER BY version DESC LIMIT 1"),
        )
        dest.executemany(
            "INSERT INTO snapshots VALUES(?,?,?,?)",
            source.execute("SELECT id,grp,created,items FROM snapshots ORDER BY rowid"),
        )
        dest.executemany(
            "INSERT INTO daily VALUES(?,?,?,?)",
            source.execute("SELECT grp,day,created,items FROM daily"),
        )
        if source.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='screen_history'"
        ).fetchone():
            dest.executemany(
                "INSERT INTO screen_history VALUES(?,?,?,?,?,?,?,?,?,?)",
                source.execute("SELECT * FROM screen_history ORDER BY rowid"),
            )


def _library(source, destination):
    # Back up an open database including committed WAL records, then repack just live pages.
    with (
        closing(sqlite3.connect(source, timeout=10)) as src,
        closing(sqlite3.connect(destination, timeout=10)) as dest,
    ):
        src.backup(dest, pages=128)
        dest.execute("VACUUM")


def _verify(path):
    with closing(sqlite3.connect(path, timeout=10)) as db:
        db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        if db.execute("PRAGMA quick_check").fetchone() != ("ok",):
            raise Unavailable("本机备份完整性校验失败")


@contextmanager
def workspace_archive(store):
    if not _BUSY.acquire(blocking=False):
        raise Unavailable("已有备份正在生成，请稍后再试")
    try:
        with tempfile.TemporaryDirectory(prefix="marcus-private-") as tmp:
            root = Path(tmp)
            _workspace(store, root)
            files = [root / "marcus.sqlite"]
            library = store.root / "library.sqlite"
            if library.is_file():
                _library(library, root / "library.sqlite")
                files.append(root / "library.sqlite")
            bundle = root / "Marcus.zip"
            with ZipFile(bundle, "x", compression=ZIP_DEFLATED, compresslevel=4) as out:
                for path in files:
                    _verify(path)
                    out.write(path, "MarcusData/" + path.name)
                manifest = dict(version=__version__, created=stamp(), files=[p.name for p in files])
                out.writestr("manifest.json", json.dumps(manifest, indent=2))
                out.writestr("使用说明.txt", README.encode("utf-8-sig"))
            yield bundle
    finally:
        _BUSY.release()
