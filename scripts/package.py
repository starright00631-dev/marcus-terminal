"""Build a verified Windows x64 portable release, with a strict allow-list for private files."""

import argparse
import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import tomllib
from importlib.metadata import distribution
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

from excel.publish import verify

ROOT = Path(__file__).resolve().parent.parent
RELEASE = ROOT / "release"
WORK = ROOT / "build" / "windows"
EXE = RELEASE / "Marcus.exe"
ZIP = RELEASE / "Marcus-windows-x64.zip"
BOOK = ROOT / "outputs" / "marcus-v1" / "Marcus.xlsx"


def run(args):
    subprocess.run([str(a) for a in args], cwd=ROOT, check=True)


def notices():
    python_license = Path(sys.base_prefix) / "LICENSE.txt"
    lines = [
        "# Third-party notices",
        "## Python " + platform.python_version(),
        python_license.read_text("utf-8"),
    ]
    for project in ("xlsxwriter", "pypdf", "pyinstaller"):
        d = distribution(project)
        lines.append("## " + project + " " + d.version)
        path = next(
            d.locate_file(f) for f in d.files if "licenses/" in f.as_posix() and f.suffix != ".py"
        )
        lines.append(path.read_text("utf-8"))
    lines.append((ROOT / "dist" / ".vite" / "license.md").read_text("utf-8"))
    (WORK / "THIRD-PARTY.md").write_text("\n\n".join(lines), encoding="utf-8")


def checksum(p):
    with p.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def compile_app():
    npm = shutil.which("npm.cmd")
    if not npm:
        raise RuntimeError("Install Node.js and npm first.")
    run([npm, "run", "build"])
    notices()
    run(
        [
            sys.executable,
            "-m",
            "PyInstaller",
            "--noconfirm",
            "--clean",
            "--console",
            "--onefile",
            "--noupx",
            "--name",
            "Marcus",
            "--icon",
            ROOT / "scripts" / "Marcus.ico",
            "--workpath",
            WORK / "pyi",
            "--specpath",
            WORK,
            "--distpath",
            RELEASE,
            "--add-data",
            str(ROOT / "dist") + ";dist",
            "--add-data",
            str(ROOT / "LICENSE") + ";dist",
            "--add-data",
            str(WORK / "THIRD-PARTY.md") + ";dist",
            ROOT / "start.py",
        ]
    )


def package(book):
    # Package only named resources, never a workspace, a .env file or test results.
    files = {
        "Marcus.exe": EXE,
        "README.md": ROOT / "README.md",
        "LICENSE": ROOT / "LICENSE",
        "THIRD-PARTY.md": WORK / "THIRD-PARTY.md",
        "打开便携工作区.cmd": ROOT / "scripts" / "portable.cmd",
        "scripts/Marcus.pq": ROOT / "scripts" / "Marcus.pq",
        "scripts/read_marcus.py": ROOT / "scripts" / "read_marcus.py",
    }
    for file in sorted((ROOT / "docs").glob("*.md")):
        files["docs/" + file.name] = file
    for screenshot in ("today.png", "company.png"):
        files["docs/images/" + screenshot] = ROOT / "docs" / "images" / screenshot
    startup = """Marcus 投研终端

双击 Marcus.exe，保留控制台窗口，浏览器将打开本机页面。
手动打开请访问 http://127.0.0.1:8765/ 。关机前可在“数据与设置”关闭服务。
默认个人工作区位于 %LOCALAPPDATA%\\MarcusTerminal 。替换应用文件不会替换个人数据。
“打开便携工作区.cmd”仅用于打开从本机迁移 ZIP 解压出来的 MarcusData 数据目录。

首次使用需要联网。行情有延迟，数据源可能中断，财务以原始披露为准。
研究假设、持仓和私人文档保留在本机。备份未加密，请勿公开或发送给他人。
"""
    if book:
        verify(BOOK)
        files["Marcus.xlsx"] = BOOK
        startup += (
            "\nExcel 用户请启动终端后打开 Marcus.xlsx，在“数据”选择“全部刷新”。详见 docs/excel.md。\n"
        )
    with ZipFile(ZIP, "w", compression=ZIP_DEFLATED, compresslevel=6) as package:
        for name, path in files.items():
            if not path.is_file() or path.is_symlink() or not path.resolve().is_relative_to(ROOT):
                raise RuntimeError(f"Invalid distribution file for {name}")
            package.write(path, name)
        package.writestr("先读我.txt", startup.encode("utf-8-sig"))
    with ZipFile(ZIP) as final:
        if final.testzip() or hashlib.sha256(final.read("Marcus.exe")).hexdigest() != checksum(EXE):
            raise RuntimeError("Release validation failed")
    outputs = [EXE, ZIP]
    if book:
        shutil.copyfile(BOOK, RELEASE / "Marcus.xlsx")
        outputs.append(RELEASE / "Marcus.xlsx")
    manifest = "".join(f"{checksum(p)}  {p.name}\n" for p in outputs)
    (RELEASE / "SHA256SUMS.txt").write_text(manifest, encoding="ascii", newline="\n")
    print(manifest)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument(
        "--with-excel", action="store_true", help="Include the sanitized, empty Excel template"
    )
    args = ap.parse_args()
    if os.name != "nt" or platform.machine().lower() not in ("amd64", "x86_64") or sys.maxsize < 2**32:
        raise SystemExit("Build this target in 64-bit Windows with an x64 Python interpreter.")
    if args.with_excel:
        verify(BOOK)
    version = tomllib.loads((ROOT / "pyproject.toml").read_text("utf-8"))["project"]["version"]
    if version != json.loads((ROOT / "package.json").read_text("utf-8"))["version"]:
        raise SystemExit("Release versions do not match.")
    RELEASE.mkdir(exist_ok=True)
    WORK.mkdir(exist_ok=True, parents=True)
    compile_app()
    package(args.with_excel)


if __name__ == "__main__":
    main()
