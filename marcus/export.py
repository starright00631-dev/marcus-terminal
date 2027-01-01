"""Excel tables with real numbers, frozen panes and no formula interpretation."""

import csv
import io
import math
import re
import unicodedata

import xlsxwriter

from .net import Invalid


def width(value):
    if isinstance(value, (int, float)):
        return 16
    return sum(2 if unicodedata.east_asian_width(c) in "WF" else 1 for c in str(value or "")[:48])


def make_book(sheets):
    if not isinstance(sheets, list) or not 1 <= len(sheets) <= 25:
        raise Invalid("需提供 1 至 25 张工作表")
    output = io.BytesIO()
    total = 0
    seen = set()
    with xlsxwriter.Workbook(
        output, {"in_memory": True, "strings_to_urls": False, "strings_to_formulas": False}
    ) as book:
        book.set_properties({"title": "Marcus 投研终端", "author": "Marcus"})
        header = book.add_format(
            dict(
                font_name="Microsoft YaHei",
                font_color="#FFFFFF",
                bold=True,
                align="left",
                valign="vcenter",
                bg_color="#193359",
            )
        )
        formats = {}
        for shade, bg in enumerate(("#FFFFFF", "#F2F6FB")):
            for fmt in ("General", "#,##0", "#,##0.00", "#,##0.00####"):
                formats[shade, fmt] = book.add_format(
                    dict(
                        font_name="Microsoft YaHei",
                        font_size=10,
                        font_color="#172B48",
                        bg_color=bg,
                        valign="vcenter",
                        num_format=fmt,
                    )
                )
        for spec in sheets:
            if not isinstance(spec, dict) or not isinstance(spec.get("rows"), list):
                raise Invalid("表格格式不正确")
            rows = spec["rows"]
            if not rows or not all(isinstance(row, list) for row in rows):
                raise Invalid("请检查导出表格")
            cols = max(map(len, rows))
            total += len(rows) * cols
            if not 1 <= cols <= 256 or total > 650000:
                raise Invalid("单次导出上限为 65 万个单元格、256 列，请减少筛选范围")
            name = (
                re.sub(r"[\[\]:*?/\\\x00-\x1f]", " ", str(spec.get("name", "")))
                .strip(" '")[:31]
                .strip("'")
            )
            name = name or "数据"
            if name.lower() == "history":
                name += " 表"
            tab = name
            i = 1
            while tab.lower() in seen:
                i += 1
                tab = f"{name[:27]} {i}"
            seen.add(tab.lower())
            sheet = book.add_worksheet(tab)
            sheet.freeze_panes(1, 1)
            sheet.hide_gridlines(2)
            sheet.set_tab_color("#245BD8")
            sheet.set_default_row(20)
            sheet.set_row(0, 27)
            if len(rows) > 1 and cols > 1:
                sheet.autofilter(0, 0, len(rows) - 1, cols - 1)
            widths = [11] * cols
            for y, row in enumerate(rows):
                for x, val in enumerate(row):
                    if val is None:
                        continue
                    if not isinstance(val, (str, int, float)) or isinstance(val, bool):
                        raise Invalid("单元格类型不正确")
                    if isinstance(val, str) and len(val) > 32767:
                        raise Invalid("单元格文本过长")
                    if isinstance(val, (int, float)) and not math.isfinite(val):
                        raise Invalid("数字无效")
                    if y < 500:
                        widths[x] = min(52, max(widths[x], width(val) + (5 if y == 0 else 2)))
                    fmt = "General"
                    if isinstance(val, int) or (isinstance(val, float) and val.is_integer()):
                        fmt = "#,##0"
                    elif isinstance(val, float):
                        fmt = "#,##0.00" if round(val, 2) == val else "#,##0.00####"
                    sheet.write(y, x, val, header if y == 0 else formats[y % 2, fmt])
            for col, w in enumerate(widths):
                sheet.set_column(col, col, w)
    return output.getvalue()


def csv_bytes(rows):
    if not rows:
        raise Invalid("本次没有数据")

    def safe(value):
        if isinstance(value, str) and value.lstrip().startswith(("=", "+", "-", "@")):
            return "'" + value
        return value

    out = io.StringIO(newline="")
    keys = list(dict.fromkeys(k for r in rows for k in r))
    writer = csv.writer(out)
    writer.writerow(keys)
    for row in rows:
        writer.writerow([safe(row.get(key)) for key in keys])
    return out.getvalue().encode("utf-8-sig")
