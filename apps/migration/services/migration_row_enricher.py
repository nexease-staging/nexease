"""Fills in and tidies mapped rows before they are validated.

- Customers and suppliers without a code are numbered (C-0001, S-0001…), continuing after the codes
  already in NexEase. A name that appears again in the file, or that already exists in NexEase, gets
  the same code, so it is reported as a duplicate instead of being created twice.
- States written as "MH" or left empty are completed from the abbreviation or the GSTIN.
- Phone numbers, GSTINs and PIN codes lose spaces and separators; e-mail addresses are lower-cased.
- Products without a category or unit go to "General" and "PCS". "18%" style GST and HSN values are
  read as digits.
"""
import re

STATES = {
    "01": "Jammu and Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh", "05": "Uttarakhand", "06": "Haryana",
    "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim", "12": "Arunachal Pradesh", "13": "Nagaland",
    "14": "Manipur", "15": "Mizoram", "16": "Tripura", "17": "Meghalaya", "18": "Assam", "19": "West Bengal", "20": "Jharkhand",
    "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh", "24": "Gujarat", "26": "Dadra and Nagar Haveli and Daman and Diu",
    "27": "Maharashtra", "29": "Karnataka", "30": "Goa", "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry",
    "35": "Andaman and Nicobar Islands", "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh",
}
ABBREVIATIONS = {
    "JK": "01", "HP": "02", "PB": "03", "CH": "04", "UK": "05", "UA": "05", "HR": "06", "DL": "07", "RJ": "08", "UP": "09", "BR": "10",
    "SK": "11", "AR": "12", "NL": "13", "MN": "14", "MZ": "15", "TR": "16", "ML": "17", "AS": "18", "WB": "19", "JH": "20", "OD": "21",
    "OR": "21", "CG": "22", "CT": "22", "MP": "23", "GJ": "24", "DN": "26", "DD": "26", "MH": "27", "KA": "29", "GA": "30", "LD": "31",
    "KL": "32", "TN": "33", "PY": "34", "AN": "35", "TS": "36", "TG": "36", "AP": "37", "LA": "38",
}
OTHER_NAMES = {"orissa": "21", "pondicherry": "34", "uttaranchal": "05", "new delhi": "07", "nct of delhi": "07", "j&k": "01", "jammu & kashmir": "01",
               "daman and diu": "26", "dadra and nagar haveli": "26", "andaman & nicobar islands": "35", "chattisgarh": "22", "telengana": "36"}
BY_NAME = {name.casefold(): code for code, name in STATES.items()}
GSTIN = re.compile(r"^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$")
PREFIX = {"CUSTOMERS": "C", "SUPPLIERS": "S"}


def text(value):
    return "" if value is None else str(value).strip()


def state_name(value, gstin=""):
    v = text(value)
    if v:
        key = v.casefold()
        code = BY_NAME.get(key) or OTHER_NAMES.get(key) or ABBREVIATIONS.get(v.upper()) or (v if v in STATES else (v.zfill(2) if v.isdigit() and v.zfill(2) in STATES else None))
        return STATES[code] if code else v
    if GSTIN.match(gstin or ""):
        return STATES.get(gstin[:2], "")
    return ""


def phone(value):
    v = text(value)
    if isinstance(value, float) and value.is_integer():
        v = str(int(value))
    plus = v.startswith("+")
    digits = "".join(ch for ch in v if ch.isdigit())
    return ("+" if plus else "") + digits if digits else v


def digits_of(value):
    v = text(value)
    if v.endswith(".0"):
        v = v[:-2]
    return "".join(ch for ch in v if ch.isdigit())


def enrich(*, organization, migration_type, rows):
    if migration_type in PREFIX:
        return _parties(organization, migration_type, rows)
    if migration_type == "PRODUCTS":
        for r in rows:
            r["category"] = text(r.get("category")) or "General"
            r["unit"] = text(r.get("unit")) or "PCS"
            if r.get("hsn_code") not in (None, ""):
                r["hsn_code"] = digits_of(r.get("hsn_code"))
        return rows
    return rows


def _parties(organization, migration_type, rows):
    if migration_type == "CUSTOMERS":
        from apps.sales.models import Customer as Model
    else:
        from apps.purchasing.models import Supplier as Model
    prefix = PREFIX[migration_type] + "-"
    existing = {}
    highest = 0
    for party in Model.objects(organization=organization).only("code", "name"):
        existing.setdefault((party.name or "").strip().casefold(), party.code)
        m = re.fullmatch(re.escape(prefix) + r"(\d+)", (party.code or "").strip().upper())
        if m:
            highest = max(highest, int(m.group(1)))
    for r in rows:
        m = re.fullmatch(re.escape(prefix) + r"(\d+)", text(r.get("code")).upper())
        if m:
            highest = max(highest, int(m.group(1)))
    seen = {}
    for r in rows:
        r["gstin"] = text(r.get("gstin")).replace(" ", "").upper()
        if "phone" in r:
            r["phone"] = phone(r.get("phone"))
        if "email" in r:
            r["email"] = text(r.get("email")).lower()
        if r.get("pincode") not in (None, ""):
            r["pincode"] = digits_of(r.get("pincode"))
        r["state"] = state_name(r.get("state"), r["gstin"])
        name_key = text(r.get("name")).casefold()
        if not text(r.get("code")):
            if name_key and name_key in seen:
                r["code"] = seen[name_key]
            elif name_key and name_key in existing:
                r["code"] = existing[name_key]
            elif name_key:
                highest += 1
                r["code"] = f"{prefix}{highest:04d}"
        if name_key and text(r.get("code")):
            seen.setdefault(name_key, text(r.get("code")))
    return rows
