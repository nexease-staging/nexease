"""Download the rows that need fixing, as they were in the file, with a "What to fix" column first."""
from io import BytesIO

from django.http import HttpResponse
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill

from apps.authorization.services import AuthorizationService
from apps.core.api.decorators import api_login_required
from apps.core.services.api_response_service import APIResponseService
from apps.migration.api.v1.employee_access import employee_migration_access
from apps.migration.services.migration_api_service import MigrationAPIService


@api_login_required
@employee_migration_access
def migration_error_report_api(request, batch_id):
    if request.method != "GET":
        return APIResponseService.method_not_allowed(message="Use GET to download the rows that need fixing.", request=request)
    if not AuthorizationService.has_permission(request.api_user, "migration.read"):
        return APIResponseService.forbidden(message="Permission denied.", request=request)
    try:
        batch = MigrationAPIService.get_batch(organization=request.api_organization, batch_id=batch_id)
    except LookupError:
        return APIResponseService.not_found(message="Migration batch not found.", request=request)
    result = batch.validation_result or {}
    rows = [r for r in result.get("rows", []) if not r.get("valid", True)]
    columns = list(result.get("columns") or [])
    for r in rows:
        for key in (r.get("source") or {}):
            if key not in columns:
                columns.append(key)
    wb = Workbook()
    ws = wb.active
    ws.title = "Rows to fix"
    ws.append(["What to fix", "Row in your file"] + columns)
    for cell in ws[1]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="16324F")
    for r in rows:
        problems = "; ".join(e.get("message", "") for e in r.get("errors", []) if e.get("message"))
        ws.append([problems, r.get("row_number")] + [(r.get("source") or {}).get(c) for c in columns])
        ws.cell(ws.max_row, 1).fill = PatternFill("solid", fgColor="FDECEA")
        ws.cell(ws.max_row, 1).alignment = Alignment(wrap_text=True, vertical="top")
    ws.column_dimensions["A"].width = 48
    ws.column_dimensions["B"].width = 10
    ws.freeze_panes = "C2"
    note = wb.create_sheet("How to use")
    for line in ("Fix each row using the What to fix column, save the file, and upload it again as a new import.",
                 "You can leave the What to fix and Row in your file columns in place: they are ignored on upload.",
                 "Rows that were already imported are not in this file, so nothing is imported twice."):
        note.append([line])
    note.column_dimensions["A"].width = 110
    out = BytesIO()
    wb.save(out)
    name = f"{(batch.migration_type or 'migration').lower()}-rows-to-fix.xlsx"
    response = HttpResponse(out.getvalue(), content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    response["Content-Disposition"] = f'attachment; filename="{name}"'
    return response
