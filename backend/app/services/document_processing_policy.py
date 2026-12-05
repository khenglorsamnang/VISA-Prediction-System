from __future__ import annotations

import re
from typing import Any


_BANK_STATEMENT_CODES = {
    "bank_statement",
    "bank_statements",
    "bank_statement_3_month",
    "bank_statement_3_months",
    "3_month_bank_statement",
    "3_months_bank_statement",
    "three_month_bank_statement",
    "three_months_bank_statement",
}


def _normalize_code(value: Any) -> str:
    return re.sub(r"[^a-z0-9]+", "_", str(value or "").strip().casefold()).strip("_")


def is_bank_statement_requirement(
    requirement: dict[str, Any] | None = None,
    document: dict[str, Any] | None = None,
) -> bool:
    """Only explicit Bank Statement configuration enters OCR and content review."""
    requirement = requirement or {}
    document = document or {}
    if any(
        str(value or "").strip().upper() == "ABA_STATEMENT_V1"
        for value in (requirement.get("qualityScorer"), document.get("qualityScorer"))
    ):
        return True
    if document.get("bankStatementAnalysis") or document.get("abaStatementAnalysis"):
        return True

    return any(
        _normalize_code(value) in _BANK_STATEMENT_CODES
        for value in (
            requirement.get("documentType"),
            requirement.get("code"),
            requirement.get("requirementCode"),
            document.get("documentType"),
            document.get("requirementCode"),
        )
    )


def document_processing_type(
    requirement: dict[str, Any] | None = None,
    document: dict[str, Any] | None = None,
) -> str:
    return (
        "BANK_STATEMENT"
        if is_bank_statement_requirement(requirement, document)
        else "UPLOAD_ONLY"
    )
