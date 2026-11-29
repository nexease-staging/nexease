"""Read bank statements the way Indian banks actually export them.

Real downloads (HDFC, SBI, ICICI, Axis, Kotak, ...) put account details above the table, separator rows
of asterisks under the header, a summary block at the end, two-digit years, "Cr"/"Dr" suffixes and
sometimes a single amount column with a Dr/Cr flag. This parser finds the header row, reads rows until
the table ends and infers the statement period and opening/closing balance when a balance column exists.
"""
import csv
import io
import re
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation

MAX_LINES = 5000

ALIASES = {
    "date": ["date", "txn date", "transaction date", "tran date", "trans date", "posting date", "value date", "value dt", "txn dt"],
    "description": ["narration", "description", "particulars", "transaction remarks", "remarks", "details", "transaction details", "transaction particulars"],
    "reference": ["chq/ref no", "chq / ref no", "ref no/cheque no", "cheque/ref no", "chq no", "cheque no", "cheque number", "ref no", "reference", "reference no",
                  "reference number", "utr", "utr no", "utr number", "transaction id", "instrument id", "chqno", "chq/refno", "ref no/chq no", "refno/chqno"],
    "debit": ["withdrawal amt", "withdrawal amount", "withdrawals", "withdrawal", "debit amount", "debit amt", "debit", "dr amount", "dr"],
    "credit": ["deposit amt", "deposit amount", "deposits", "deposit", "credit amount", "credit amt", "credit", "cr amount", "cr"],
    "amount": ["amount", "transaction amount", "txn amount", "amt"],
    "flag": ["dr/cr", "dr / cr", "cr/dr", "type", "debit/credit", "transaction type"],
    "balance": ["closing balance", "balance", "running balance", "available balance", "bal", "balance amount"],
}
DATE_FORMATS = ["%d/%m/%y", "%d/%m/%Y", "%d-%m-%Y", "%d-%m-%y", "%d.%m.%Y", "%d.%m.%y", "%Y-%m-%d", "%d-%b-%Y", "%d-%b-%y", "%d %b %Y", "%d %b %y",
                "%d/%b/%Y", "%d/%b/%y", "%d-%B-%Y", "%d %B %Y", "%b %d, %Y", "%Y/%m/%d", "%d/%m/%Y %H:%M:%S", "%d/%m/%Y %H:%M", "%d-%m-%Y %H:%M:%S",
                "%Y-%m-%d %H:%M:%S", "%d-%b-%Y %H:%M:%S"]


def norm(value):
    text = str(value or "").replace("﻿", "").strip().lower()
    text = re.sub(r"\((inr|rs\.?|₹)\s*\)|\binr\b|₹|rs\.", "", text)
    text = text.replace(".", "").replace("_", " ").replace(":", "")
    return re.sub(r"\s+", " ", text).strip()


def parse_date(value):
    if isinstance(value, datetime):
        return value
    if isinstance(value, date):
        return datetime.combine(value, datetime.min.time())
    if isinstance(value, (int, float)) and 20000 < value < 80000:  # Excel serial date
        return datetime(1899, 12, 30) + timedelta(days=int(value))
    text = re.sub(r"\s+", " ", str(value or "").strip())
    if not text:
        return None
    for fmt in DATE_FORMATS:
        try:
            return datetime.strptime(text, fmt)
        except ValueError:
            continue
    return None


def parse_amount(value):
    """Return (amount, flag) where flag is 'CR', 'DR' or '' from a suffix/sign."""
    if value is None:
        return None, ""
    if isinstance(value, (int, float, Decimal)):
        return Decimal(str(value)), ""
    text = str(value).strip().upper().replace(",", "").replace("₹", "").replace("INR", "").replace("RS.", "").strip()
    if not text or text in {"-", "--", "NIL"}:
        return None, ""
    flag = ""
    m = re.search(r"\b(CR|DR)\.?$", text)
    if m:
        flag, text = m.group(1), text[:m.start()].strip()
    negative = text.startswith("(") and text.endswith(")") or text.startswith("-")
    text = text.strip("()").lstrip("-").strip()
    try:
        amount = Decimal(text)
    except InvalidOperation:
        return None, ""
    return (-amount if negative else amount), flag


def find_columns(row):
    cells = [norm(c) for c in row]
    found = {}
    for key, names in ALIASES.items():
        for name in names:
            for i, cell in enumerate(cells):
                if i in found.values():
                    continue
                if cell == name or (len(name) > 3 and cell.startswith(name)):
                    found.setdefault(key, i)
                    break
            if key in found:
                break
    return found


def header_ok(cols):
    return "date" in cols and "description" in cols and (("debit" in cols and "credit" in cols) or "amount" in cols)


def read_rows(filename, data):
    name = filename.lower()
    if name.endswith(".xlsx"):
        from openpyxl import load_workbook
        wb = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
        ws = wb.active
        rows = [list(r) for r in ws.iter_rows(values_only=True)]
        wb.close()
        return rows
    if name.endswith(".csv") or name.endswith(".txt"):
        for enc in ("utf-8-sig", "cp1252", "latin-1"):
            try:
                text = data.decode(enc)
                break
            except UnicodeDecodeError:
                continue
        sample = text[:4000]
        delimiter = "\t" if sample.count("\t") > sample.count(",") else ","
        return list(csv.reader(io.StringIO(text), delimiter=delimiter))
    if name.endswith(".xls"):
        raise ValueError("Old Excel (.xls) files are not supported yet. Open the file in Excel and save it as .xlsx or CSV, then upload again.")
    raise ValueError("Upload the statement as a CSV or Excel (.xlsx) file downloaded from your bank.")


def parse(filename, data):
    rows = read_rows(filename, data)
    header_at, cols = None, None
    for i, row in enumerate(rows[:60]):
        c = find_columns(row)
        if header_ok(c):
            header_at, cols = i, c
            break
    if cols is None:
        raise ValueError("Could not find the transaction table. The file needs columns for date, narration and withdrawal/deposit (or amount).")

    def cell(row, key):
        i = cols.get(key)
        return row[i] if i is not None and i < len(row) else None

    lines, started, misses = [], False, 0
    for row in rows[header_at + 1:]:
        when = parse_date(cell(row, "date"))
        if not when:
            if started:
                misses += 1
                if misses >= 3:  # summary block or footer
                    break
            continue
        misses, started = 0, True
        description = re.sub(r"\s+", " ", str(cell(row, "description") or "")).strip()
        reference = re.sub(r"\s+", " ", str(cell(row, "reference") or "")).strip()
        if reference.replace("0", "") == "":
            reference = ""
        debit = credit = Decimal(0)
        if "debit" in cols:
            d, _ = parse_amount(cell(row, "debit"))
            c, _ = parse_amount(cell(row, "credit"))
            debit, credit = abs(d or Decimal(0)), abs(c or Decimal(0))
        else:
            a, flag = parse_amount(cell(row, "amount"))
            if a is None:
                continue
            f = str(cell(row, "flag") or flag or "").strip().upper()
            is_debit = f.startswith("D") or (not f.startswith("C") and a < 0)
            debit, credit = (abs(a), Decimal(0)) if is_debit else (Decimal(0), abs(a))
        if not debit and not credit:
            continue
        balance, flag = parse_amount(cell(row, "balance"))
        if balance is not None and flag == "DR":
            balance = -abs(balance)
        lines.append({"line_number": str(len(lines) + 1), "transaction_date": when, "value_date": None, "description": description[:1000],
                      "external_reference": reference[:150], "debit_amount": debit.quantize(Decimal("0.01")), "credit_amount": credit.quantize(Decimal("0.01")),
                      "running_balance": balance.quantize(Decimal("0.01")) if balance is not None else None})
        if len(lines) > MAX_LINES:
            raise ValueError(f"A statement can have at most {MAX_LINES} lines. Download a shorter period.")
    if not lines:
        raise ValueError("No transactions were found under the header row.")
    # Most banks list oldest first; some list newest first. Keep oldest first so balances chain correctly.
    if lines[0]["transaction_date"] > lines[-1]["transaction_date"]:
        lines.reverse()
        for n, line in enumerate(lines, 1):
            line["line_number"] = str(n)
    has_balance = all(line["running_balance"] is not None for line in lines)
    result = {"lines": lines, "start": min(l["transaction_date"] for l in lines), "end": max(l["transaction_date"] for l in lines),
              "has_balance": has_balance, "opening": None, "closing": None}
    if has_balance:
        first, last = lines[0], lines[-1]
        result["opening"] = first["running_balance"] - first["credit_amount"] + first["debit_amount"]
        result["closing"] = last["running_balance"]
    return result
