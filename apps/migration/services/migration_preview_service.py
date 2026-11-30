from apps.core.repositories.background_upload_repository import (
    BackgroundUploadRepository,
)
from apps.migration.services.migration_batch_service import (
    MigrationBatchService,
)
from apps.migration.services.migration_file_parser import (
    MigrationFileParser,
)
from apps.migration.services.migration_mapping_service import (
    MigrationMappingService,
)
from apps.migration.services.migration_row_validation_service import (
    MigrationRowValidationService,
)


class MigrationPreviewError(
    ValueError,
):
    pass


class MigrationPreviewService:

    @classmethod
    def validate_batch(
        cls,
        *,
        batch,
        organization,
    ):
        # ==================================================
        # BASIC CONTEXT
        # ==================================================

        if batch is None:
            raise MigrationPreviewError(
                "Migration batch is required."
            )

        if organization is None:
            raise MigrationPreviewError(
                "Organization is required."
            )

        if (
            batch.organization
            !=
            organization
        ):
            raise MigrationPreviewError(
                "Migration batch does not belong "
                "to this organization."
            )

        if batch.status != "UPLOADED":
            raise MigrationPreviewError(
                "Migration batch must be in "
                "UPLOADED status."
            )

        upload_id = str(
            batch.upload_id or ""
        ).strip()

        if not upload_id:
            raise MigrationPreviewError(
                "Migration batch does not have "
                "an upload."
            )

        # ==================================================
        # TENANT-SCOPED UPLOAD
        # ==================================================

        upload = (
            BackgroundUploadRepository
            .get_by_id(
                organization=organization,
                upload_id=upload_id,
            )
        )

        if upload is None:
            raise MigrationPreviewError(
                "Migration upload was not found."
            )

        if upload.purpose != "DATA_MIGRATION":
            raise MigrationPreviewError(
                "Upload is not a data "
                "migration file."
            )

        if upload.status != "AVAILABLE":
            raise MigrationPreviewError(
                "Migration upload is not "
                "available."
            )

        if not upload.content:
            raise MigrationPreviewError(
                "Migration upload is empty."
            )

        # ==================================================
        # COMPLETE FILE PARSE
        # ==================================================

        parsed = (
            MigrationFileParser
            .read_rows(
                filename=upload.filename,
                content=upload.content,
            )
        )

        source_columns = (
            parsed["columns"]
        )

        source_rows = (
            parsed["rows"]
        )

        # ==================================================
        # MAPPING
        # ==================================================

        mapping = dict(
            batch.mapping
            or
            {}
        )

        # ==================================================
        # AUTOMATIC MAPPING
        # ==================================================

        mapping = {**MigrationMappingService.suggest_mapping(migration_type=batch.migration_type, source_columns=source_columns), **mapping}

        mapping_validation = (
            MigrationMappingService
            .validate_mapping(
                migration_type=(
                    batch.migration_type
                ),
                source_columns=(
                    source_columns
                ),
                mapping=mapping,
            )
        )

        if not mapping_validation[
            "valid"
        ]:
            raise MigrationPreviewError(
                "Migration mapping is invalid. " + " ".join(
                    f"{error.get('field') or error.get('source_column') or 'Mapping'}: {error.get('message') or error.get('code') or 'Check the column mapping.'}"
                    for error in mapping_validation["errors"]
                )
            )

        mapped_rows = (
            MigrationMappingService
            .apply_mapping(
                rows=source_rows,
                mapping=mapping,
            )
        )

        from apps.migration.services.migration_row_enricher import enrich
        mapped_rows = enrich(organization=organization, migration_type=batch.migration_type, rows=mapped_rows)

        # ==================================================
        # START VALIDATION
        # ==================================================

        MigrationBatchService.start_validation(
            batch=batch,
        )

        batch.status = "VALIDATING"

        try:
            validation = (
                MigrationRowValidationService
                .validate_rows(
                    organization=organization,
                    migration_type=(
                        batch.migration_type
                    ),
                    rows=mapped_rows,
                    skip_duplicates=bool(
                        (
                            getattr(
                                batch,
                                "options",
                                None,
                            )
                            or {}
                        ).get(
                            "skip_duplicates",
                            False,
                        )
                    ),
                )
            )

        except Exception as exc:
            MigrationBatchService.fail_validation(
                batch=batch,
                error_summary=str(exc),
            )

            raise

        # ==================================================
        # COMPLETE VALIDATION
        # ==================================================

        # Row numbers match the spreadsheet (a title block above the headings shifts them), and rows
        # that need fixing keep their original values for the downloadable error file.
        offset = int(parsed.get("header_row") or 1) - 1
        try:
            from apps.migration.services.migration_schema_service import MigrationSchemaService
            labels = {k: v.get("label", k) for k, v in MigrationSchemaService.get_fields(batch.migration_type).items()}
        except Exception:
            labels = {}
        missing = {"PRODUCT_NOT_FOUND": "Products", "WAREHOUSE_NOT_FOUND": "Warehouses", "CUSTOMER_NOT_FOUND": "Customers",
                   "SUPPLIER_NOT_FOUND": "Suppliers", "PO_NOT_FOUND": "Purchase orders"}
        for result_row, mapped_row in zip(validation["rows"], mapped_rows):
            for error in result_row.get("errors") or []:
                field, code = error.get("field"), error.get("code")
                value = str((mapped_row or {}).get(field) or "").strip() if field else ""
                if code in missing and value:
                    error["message"] = f"{labels.get(field, field)} {value} is not in NexEase yet. Import {missing[code].lower()} first, or correct the value."
                elif code == "DUPLICATE_IN_FILE":
                    who = str((mapped_row or {}).get("name") or value or "This row").strip()
                    error["message"] = f"{who} appears more than once in this file. Only the first row is imported."
        for result_row in validation["rows"]:
            for error in result_row.get("errors") or []:
                field, message = error.get("field"), str(error.get("message") or "")
                if field in labels and message.startswith(field + " "):
                    column = mapping.get(field)
                    name = labels[field] + (f" ({column})" if column and column.casefold() != labels[field].casefold() else "")
                    error["message"] = name + message[len(field):]
                    error["message"] = error["message"][0].upper() + error["message"][1:]
        for result_row, source_row in zip(validation["rows"], source_rows):
            result_row["row_number"] = int(result_row.get("row_number") or 0) + offset
            if not result_row.get("valid"):
                result_row["source"] = source_row

        summary = {
            "header_row": parsed.get("header_row") or 1,
            "migration_type":
                validation[
                    "migration_type"
                ],
            "total_rows":
                validation[
                    "total_rows"
                ],
            "valid_rows":
                validation[
                    "valid_rows"
                ],
            "invalid_rows":
                validation[
                    "invalid_rows"
                ],
            "can_import":
                validation[
                    "can_import"
                ],
            "columns":
                source_columns,
            "mapping":
                mapping,
            "sheet_name":
                parsed.get(
                    "sheet_name"
                ),
            "rows":
                validation[
                    "rows"
                ],
        }

        MigrationBatchService.complete_validation(
            batch=batch,
            total_rows=(
                validation[
                    "total_rows"
                ]
            ),
            valid_rows=(
                validation[
                    "valid_rows"
                ]
            ),
            invalid_rows=(
                validation[
                    "invalid_rows"
                ]
            ),
            validation_result=summary,
        )

        return summary