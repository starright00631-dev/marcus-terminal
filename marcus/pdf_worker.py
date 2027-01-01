"""Run text extraction outside the HTTP server. Input PDF bytes, output JSON."""

import io
import json
import shutil
import subprocess
import sys

MAX_PAGES = 450
MAX_CHARS = 1_800_000
MAX_PAGE = 50_000


def _bounded(pages, count, engine):
    kept = []
    size = 0
    limited = count > MAX_PAGES
    for i, text in enumerate(pages):
        if i >= MAX_PAGES or size >= MAX_CHARS:
            limited = True
            break
        text = (text or "").replace("\x00", "").strip()
        take = min(MAX_CHARS - size, MAX_PAGE)
        if len(text) > take:
            limited = True
        kept.append(text[:take])
        size += len(kept[-1])
    return dict(pages=kept, limited=limited, engine=engine)


def extract(raw):
    tool = shutil.which("pdftotext")
    if tool:
        try:
            result = subprocess.run(
                [tool, "-layout", "-enc", "UTF-8", "-f", "1", "-l", str(MAX_PAGES + 1), "-", "-"],
                input=raw,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                timeout=16,
                check=True,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            pages = result.stdout.decode("utf-8", "replace").split("\f")
            if pages and not pages[-1].strip():
                pages.pop()
            if any(p.strip() for p in pages):
                return _bounded(pages, len(pages), "pdftotext")
        except (OSError, subprocess.SubprocessError):
            pass
    from pypdf import PdfReader

    reader = PdfReader(io.BytesIO(raw), strict=False)
    count = len(reader.pages)
    return _bounded(
        (reader.pages[i].extract_text() for i in range(min(MAX_PAGES, count))), count, "pypdf"
    )


def main():
    result = extract(sys.stdin.buffer.read(32 * 1024 * 1024))
    sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False).encode("utf-8", "replace"))


if __name__ == "__main__":
    main()
