"""Reads migration files the way people actually have them.

Exports from Tally, Busy, Vyapar or Excel often start with a title block (company name, report name,
period) and end with a "Grand Total" row. The header row is found within the first rows, blank and
total rows are dropped, trailing columns without a heading or data are ignored, and a template's
"Data" sheet is preferred over its example and guide sheets.
"""
import re
from csv import Error, Sniffer, reader as csv_reader
from datetime import datetime, time
from io import BytesIO, StringIO
from pathlib import Path

from openpyxl import load_workbook


class MigrationFileParserError(ValueError):
    pass


TOTAL_ROW = re.compile(r"^\s*(grand\s+total|sub\s*-?\s*total|total|totals|closing\s+balance|opening\s+balance)\s*:?\s*$", re.I)
SKIP_SHEETS = {"example only", "column guide", "read me", "readme", "instructions", "guide"}
HEADER_SCAN_ROWS = 30


class MigrationFileParser:

    SUPPORTED_EXTENSIONS = {".csv", ".xlsx"}
    MAX_SAMPLE_ROWS = 20

    @staticmethod
    def normalize_header(value):
        if value is None:
            return ""
        return " ".join(str(value).strip().split())

    @staticmethod
    def _csv_reader(text):
        try:
            dialect = Sniffer().sniff(text[:8192], delimiters=",;\t|")
        except Error:
            dialect = "excel"
        return csv_reader(StringIO(text), dialect=dialect)

    # ------------------------------------------------------------------ public API

    @classmethod
    def parse(cls, *, filename, content, sample_limit=10):
        extension = cls._check(filename, content)
        if not isinstance(sample_limit, int) or isinstance(sample_limit, bool) or sample_limit < 1 or sample_limit > cls.MAX_SAMPLE_ROWS:
            raise MigrationFileParserError(f"Sample limit must be between 1 and {cls.MAX_SAMPLE_ROWS}.")
        table = cls._table(extension, content)
        return {
            "filename": str(filename).strip(),
            "extension": extension,
            "sheet_name": table["sheet_name"],
            "columns": table["columns"],
            "total_rows": len(table["rows"]),
            "sample_rows": table["rows"][:sample_limit],
            "header_row": table["header_row"],
            "skipped_rows": table["skipped_rows"],
        }

    @classmethod
    def read_rows(cls, *, filename, content):
        extension = cls._check(filename, content)
        table = cls._table(extension, content)
        return {"columns": table["columns"], "rows": table["rows"], "total_rows": len(table["rows"]), "sheet_name": table["sheet_name"],
                "header_row": table["header_row"]}

    # ------------------------------------------------------------------ reading

    @classmethod
    def _check(cls, filename, content):
        filename = str(filename or "").strip()
        if not filename:
            raise MigrationFileParserError("Filename is required.")
        if not isinstance(content, bytes):
            raise MigrationFileParserError("File content must be bytes.")
        if not content:
            raise MigrationFileParserError("Migration file is empty.")
        extension = Path(filename).suffix.lower()
        if extension == ".xls":
            raise MigrationFileParserError("Old Excel .xls files cannot be read. Open the file in Excel and save it as .xlsx or CSV.")
        if extension not in cls.SUPPORTED_EXTENSIONS:
            raise MigrationFileParserError("Unsupported migration file type. Upload an Excel (.xlsx) or CSV file.")
        return extension

    @classmethod
    def _table(cls, extension, content):
        if extension == ".csv":
            for encoding in ("utf-8-sig", "cp1252"):
                try:
                    text = content.decode(encoding)
                    break
                except UnicodeDecodeError:
                    continue
            raw, sheet = [list(r) for r in cls._csv_reader(text)], None
        else:
            raw, sheet = cls._xlsx_rows(content)
        return cls._shape(raw, sheet)

    @staticmethod
    def _xlsx_rows(content):
        try:
            workbook = load_workbook(filename=BytesIO(content), read_only=True, data_only=True)
        except Exception as exc:
            raise MigrationFileParserError("Unable to read XLSX file.") from exc
        try:
            sheets = workbook.worksheets
            named = [s for s in sheets if s.title.strip().lower() == "data"]
            order = named + [workbook.active] + [s for s in sheets if s.title.strip().lower() not in SKIP_SHEETS]
            for ws in order:
                rows = [list(r) for r in ws.iter_rows(values_only=True)]
                if any(not MigrationFileParser._row_is_blank(r) for r in rows):
                    return rows, ws.title
            return [], (workbook.active.title if sheets else None)
        finally:
            workbook.close()

    @classmethod
    def _shape(cls, raw, sheet):
        if not any(not cls._row_is_blank(r) for r in raw):
            raise MigrationFileParserError("The file has no data. Fill in the rows below the column headings and upload it again.")
        header_index = cls._find_header(raw)
        raw_headers = [cls.normalize_header(v) for v in raw[header_index]]
        body = raw[header_index + 1:]
        width = max([len(raw_headers)] + [len(r) for r in body])
        raw_headers += [""] * (width - len(raw_headers))
        keep = []
        for i, h in enumerate(raw_headers):
            has_data = any(i < len(r) and not cls._blank(r[i]) for r in body)
            if h:
                keep.append(i)
            elif has_data:
                raise MigrationFileParserError(f"Blank column headers found at positions: {i + 1}. Add a heading for column {i + 1} in row {header_index + 1}.")
        headers = cls._validate_headers([raw_headers[i] for i in keep])
        rows, skipped = [], 0
        for r in body:
            values = [r[i] if i < len(r) else None for i in keep]
            if cls._row_is_blank(values):
                continue
            first = next((v for v in values if not cls._blank(v)), "")
            if isinstance(first, str) and TOTAL_ROW.match(first) and sum(not cls._blank(v) for v in values) <= max(2, len(values) // 2):
                skipped += 1
                continue
            rows.append(cls._serialize_row(headers=headers, values=values))
        return {"columns": headers, "rows": rows, "sheet_name": sheet, "header_row": header_index + 1, "skipped_rows": skipped}

    @classmethod
    def _find_header(cls, raw):
        """The first row with several text cells, after any title block, is the header row."""
        scan = raw[:HEADER_SCAN_ROWS]
        counts = [sum(1 for v in r if isinstance(v, str) and v.strip()) for r in scan]
        widest = max(counts) if counts else 0
        for i, n in enumerate(counts):
            if n >= 2 and n >= widest * 0.6:
                return i
        return next(i for i, r in enumerate(raw) if not cls._row_is_blank(r))

    @classmethod
    def _validate_headers(cls, raw_headers):
        if not raw_headers:
            raise MigrationFileParserError("Migration file does not contain columns.")
        headers = [cls.normalize_header(v) for v in raw_headers]
        blank = [str(i + 1) for i, h in enumerate(headers) if not h]
        if blank:
            raise MigrationFileParserError("Blank column headers found at positions: " + ", ".join(blank) + ".")
        seen = {}
        for h in headers:
            seen.setdefault(h.casefold(), []).append(h)
        duplicates = [v[0] for v in seen.values() if len(v) > 1]
        if duplicates:
            raise MigrationFileParserError("Duplicate column headers found: " + ", ".join(duplicates) + ". Rename one of them and upload again.")
        return headers

    @staticmethod
    def _blank(value):
        return value is None or (isinstance(value, str) and not value.strip())

    @classmethod
    def _row_is_blank(cls, values):
        return all(cls._blank(v) for v in values)

    @classmethod
    def _serialize_row(cls, *, headers, values):
        values = list(values)
        return {h: cls._serialize_value(values[i] if i < len(values) else None) for i, h in enumerate(headers)}

    @staticmethod
    def _serialize_value(value):
        if value is None:
            return None
        if isinstance(value, str):
            return value.strip()
        if isinstance(value, datetime) and value.time() == time.min:
            return value.date().isoformat()
        if hasattr(value, "isoformat"):
            try:
                return value.isoformat()
            except (TypeError, ValueError):
                pass
        if isinstance(value, float) and value.is_integer():
            return int(value)
        if isinstance(value, (str, int, float, bool)):
            return value
        return str(value)
