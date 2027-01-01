"""Package a data-free Marcus template produced by build.ps1.

Use the native Excel writer for connections and M. Only remove file metadata
in the Open XML envelope. A workbook with stored results must never ship.
"""

import argparse
import base64
import io
import re
import struct
import xml.etree.ElementTree as ET
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

SHEET_NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
LOCAL_URL = "http://127.0.0.1:8765"
PATH = re.compile(r"(?i)(?:(?<![A-Z])[A-Z]:[\\/]|file://|\\Users\\|/Users/|/home/)")


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def verify_mashup(xml):
    """Check readable Power Query components without altering workbook permissions."""
    raw = base64.b64decode(ET.fromstring(xml).text)
    size = struct.unpack_from("<I", raw, 4)[0]
    with ZipFile(io.BytesIO(raw[8 : 8 + size])) as contents:
        formula = contents.read("Formulas/Section1.m").decode("utf-8-sig")
    require(not PATH.search(formula), "Local path in Power Query")
    require(set(re.findall(r'https?://[^"]+', formula)) == {LOCAL_URL}, "Unexpected Power Query URL")
    require(formula.count("Web.Contents(") == 1, "Unexpected HTTP connector")
    require('Marcus("quotes"' in formula and 'Marcus("financials"' in formula, "Missing Marcus query")
    require("Excel.CurrentWorkbook(" not in formula, "A query reads unrelated cells")
    n = 8 + size
    size = struct.unpack_from("<I", raw, n)[0]
    settings = ET.fromstring(raw[n + 4 : n + 4 + size])
    require(
        settings.findtext("FirewallEnabled") == "true", "Power Query data privacy must remain enabled"
    )


def clean(name, blob):
    if name == "docProps/core.xml":
        text = blob.decode("utf-8")
        text = re.sub(r"<(dc:creator|cp:lastModifiedBy)>[^<]*</\1>", r"<\1>Marcus</\1>", text)
        return text.encode("utf-8")
    if name == "docProps/app.xml":
        return re.sub(rb"<(Manager|Company)>[^<]*</\1>", rb"<\1/>", blob)
    if name == "xl/workbook.xml":
        blob = re.sub(
            rb"<mc:AlternateContent[^>]*>\s*<mc:Choice[^>]*>\s*<x15ac:absPath[^>]*/>\s*</mc:Choice>\s*</mc:AlternateContent>",
            b"",
            blob,
        )
        return re.sub(rb"<xr:revisionPtr[^>]*/>", b"", blob)
    return blob


def verify(package, *, layout=False):
    with ZipFile(package) as archive:
        require(archive.testzip() is None, "Corrupted ZIP member")
        sheets = []
        urls = []
        found = False
        for name in archive.namelist():
            require(name.endswith((".xml", ".rels")), "Unexpected binary workbook parts")
            blob = archive.read(name)
            root = ET.fromstring(blob)
            if name.startswith("customXml/item") and root.tag.endswith("DataMashup"):
                require(not layout and not found, "Unexpected Power Query payload")
                verify_mashup(blob)
                found = True
            if name.startswith("xl/worksheets/sheet"):
                sheets.append(name)
                for cell in root.iter(SHEET_NS + "c"):
                    if int(re.search(r"\d+", cell.attrib["r"])[0]) >= 8:
                        require(not list(cell), "Workbook contains stored results")
                    require(cell.get("t") != "e", "Workbook contains a formula error")
            if name.endswith(".rels"):
                for rel in root:
                    require(rel.get("TargetMode") != "External", "External relationship")
            if name == "xl/connections.xml":
                for con in root:
                    db = con.find(SHEET_NS + "dbPr")
                    require(db is not None, "Unexpected connection type")
                    urls.append(db.attrib["connection"])
            if name.startswith("xl/queryTables/"):
                require(root.get("refreshOnLoad", "0") == "0", "Automatic refresh enabled")
            if name == "docProps/core.xml":
                for child in root:
                    if child.tag.endswith(("creator", "lastModifiedBy")):
                        require(child.text in ("Marcus", None), "Personal document metadata")
            require(not PATH.search(blob.decode("utf-8", "ignore")), "File path in " + name)
        require(len(sheets) == 2, "Expected two sheets")
        if layout:
            require(not urls and not found, "Layout must not contain connections")
        else:
            require(found and len(urls) == 2, "Expected two connections and embedded queries")
            require(
                all("Provider=Microsoft.Mashup.OleDb.1;Data Source=$Workbook$;" in u for u in urls),
                "Unexpected external connection",
            )


def publish(source, dest):
    output = io.BytesIO()
    with ZipFile(source) as raw, ZipFile(output, "w", compression=ZIP_DEFLATED) as final:
        for name in raw.namelist():
            final.writestr(name, clean(name, raw.read(name)))
    verify(output)
    dest.parent.mkdir(parents=True, exist_ok=True)
    with dest.open("xb") as file:
        file.write(output.getvalue())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path, nargs="?")
    args = parser.parse_args()
    if args.destination is None:
        verify(args.source, layout=True)
    else:
        publish(args.source, args.destination)
