from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from ..api.document_workflow import has_completed_ocr
from .bank_statement_scoring import calculate_bank_statement_score
from .document_processing_policy import is_bank_statement_requirement

_INACTIVE_DOCUMENT_STATES = {"DELETED", "REPLACED", "MISSING", "OPTIONAL"}


def bank_requirement_points(
    analysis: dict[str, Any] | None,
    configured_points: float,
    document_status: str = "VERIFIED",
) -> float | None:
    """Map a diagnostic bank score only when coverage/evidence is reliable."""
    if document_status.upper() != "VERIFIED" or not isinstance(analysis, dict):
        return None
    financial_status = str(analysis.get("financialRequirementStatus") or "").upper()
    if financial_status in {"", "INSUFFICIENT_DATA", "NOT_AVAILABLE", "PENDING"}:
        return None
    if financial_status in {"FAIL", "FAILED", "REJECTED"}:
        return 0.0
    if financial_status not in {"PASS", "BELOW_MINIMUM"}:
        return None
    diagnostic = (
        analysis.get("computedBankScore")
        or analysis.get("bankStatementScore")
        or {}
    )
    if not diagnostic.get("available"):
        return None
    components = diagnostic.get("components")
    if isinstance(components, dict):
        canonical_score = calculate_bank_statement_score(components)
        if not canonical_score["available"]:
            return None
        diagnostic = canonical_score
    try:
        points = float(diagnostic["points"])
        maximum = float(diagnostic["maximum"])
    except (KeyError, TypeError, ValueError):
        return None
    if maximum <= 0:
        return None
    return round(min(configured_points, max(0.0, configured_points * points / maximum)), 2)


def _points(requirement: dict[str, Any]) -> float:
    try:
        return max(
            0.0,
            float(
                requirement.get(
                    "maximumEarnedPoints",
                    requirement.get("weight", requirement.get("points", 0)),
                )
                or 0
            ),
        )
    except (TypeError, ValueError):
        return 0.0


def requirement_awarded_points(
    requirement: dict[str, Any],
    document: dict[str, Any],
) -> float:
    """Score ordinary requirements by upload presence and bank statements by review."""
    maximum = _points(requirement)
    if is_bank_statement_requirement(requirement, document):
        if str(document.get("status") or "").upper() != "VERIFIED":
            return 0.0
        contribution = bank_requirement_points(
            document.get("bankStatementAnalysis"),
            maximum,
            str(document.get("status") or ""),
        )
        return contribution or 0.0
    return 0.0 if str(document.get("status") or "").upper() in _INACTIVE_DOCUMENT_STATES else maximum


def _document_points(
    document: dict[str, Any],
    requirement: dict[str, Any],
) -> float:
    maximum = _points(requirement)
    try:
        return min(
            maximum,
            max(0.0, requirement_awarded_points(requirement, document)),
        )
    except (TypeError, ValueError):
        return 0.0


def _requirement_id(requirement: dict[str, Any]) -> str:
    return str(requirement.get("requirementId") or requirement.get("_id") or "")


def requirement_matches_applicant(
    requirement: dict[str, Any],
    document: dict[str, Any],
) -> bool:
    applicant_id = requirement.get("applicantId")
    return not applicant_id or str(document.get("applicantId") or "") == str(applicant_id)


def ordinary_requirement_assessment_statuses(
    requirements: list[dict[str, Any]],
    documents: list[dict[str, Any]],
    *,
    submitted: bool,
    application_id: str | None = None,
) -> dict[str, str]:
    active_documents = [
        document
        for document in documents
        if str(document.get("status") or "").upper() not in _INACTIVE_DOCUMENT_STATES
        and (
            application_id is None
            or str(document.get("applicationId") or "") == application_id
        )
    ]
    documents_by_requirement: dict[str, list[dict[str, Any]]] = {}
    for document in active_documents:
        requirement_id = str(
            document.get("requirementId") or document.get("requirement") or ""
        )
        documents_by_requirement.setdefault(requirement_id, []).append(document)

    statuses = {}
    for requirement in requirements:
        requirement_id = _requirement_id(requirement)
        if not requirement_id:
            continue
        attached = [
            document
            for document in documents_by_requirement.get(requirement_id, [])
            if requirement_matches_applicant(requirement, document)
        ]
        if is_bank_statement_requirement(requirement, attached[0] if attached else {}):
            continue
        if attached:
            statuses[requirement_id] = "VERIFIED" if submitted else "UPLOADED"
        else:
            statuses[requirement_id] = (
                "MISSING" if requirement.get("required", True) else "OPTIONAL"
            )
    return statuses


def _non_negative_int(value: Any) -> int:
    try:
        return max(0, int(value or 0))
    except (TypeError, ValueError):
        return 0


def _status(documents: list[dict[str, Any]], requirement: dict[str, Any]) -> str:
    if not documents:
        return "NOT_UPLOADED"
    if not is_bank_statement_requirement(requirement, documents[0]):
        return "UPLOADED"
    statuses = {str(item.get("status") or "PROCESSING").upper() for item in documents}
    if "VERIFIED" in statuses:
        return "VERIFIED"
    if "PARTIAL" in statuses:
        return "PARTIAL"
    if statuses <= {"REJECTED"}:
        return "REJECTED"
    if statuses & {"NEEDS_REVIEW", "SUSPICIOUS"}:
        return "NEEDS_REVIEW"
    if statuses & {"INSUFFICIENT_DATA", "FAILED"}:
        return "INSUFFICIENT_DATA"
    return "PROCESSING"


def summarize_documents(
    requirements: list[dict[str, Any]],
    documents: list[dict[str, Any]],
    not_applicable_requirement_ids: set[str] | None = None,
    *,
    include_optional: bool = False,
    calculated_at: datetime | None = None,
) -> dict[str, Any]:
    """Calculate document points from the application's configured requirements."""
    excluded = {str(item) for item in (not_applicable_requirement_ids or set())}
    current = [item for item in documents if str(item.get("status") or "").upper() not in _INACTIVE_DOCUMENT_STATES]
    by_requirement: dict[str, list[dict[str, Any]]] = {}
    for document in current:
        by_requirement.setdefault(str(document.get("requirementId") or document.get("requirement") or ""), []).append(document)

    requirement_scores: list[dict[str, Any]] = []
    missing: list[dict[str, Any]] = []
    total_points = earned_points = 0.0
    completed_required = submitted_required = verified_required = required_count = 0
    for requirement in requirements:
        requirement_id = _requirement_id(requirement)
        if not requirement_id or requirement_id in excluded:
            continue
        required = bool(
            requirement.get(
                "required",
                requirement.get("requiredForFinalAssessment", True),
            )
        )
        maximum = _points(requirement)
        attached = [
            document
            for document in by_requirement.get(requirement_id, [])
            if requirement_matches_applicant(requirement, document)
        ]
        if not requirement.get("allowMultiple", False) and attached:
            attached = sorted(attached, key=lambda item: item.get("updatedAt") or item.get("createdAt") or "", reverse=True)[:1]
        bank_requirement = is_bank_statement_requirement(
            requirement,
            attached[0] if attached else {},
        )
        status = _status(attached, requirement)
        awarded = min(
            maximum,
            sum(_document_points(item, requirement) for item in attached),
        )
        counted_in_total = (
            required
            or include_optional
            or bool(attached)
            or is_bank_statement_requirement(requirement, {})
        )
        if counted_in_total:
            total_points += maximum
            earned_points += awarded
        if required:
            required_count += 1
            if attached:
                submitted_required += 1
            if attached and (
                not bank_requirement
                or status == "VERIFIED"
                and any(
                    str(item.get("status") or "").upper() == "VERIFIED"
                    and has_completed_ocr(item)
                    for item in attached
                )
            ):
                completed_required += 1
            if (
                bank_requirement
                and status == "VERIFIED"
                and any(
                    str(item.get("status") or "").upper() == "VERIFIED"
                    and has_completed_ocr(item)
                    for item in attached
                )
            ):
                verified_required += 1
            if not attached:
                missing.append({"requirementId": requirement_id, "name": requirement.get("name") or "Required document"})
        requirement_scores.append({
            "requirementId": requirement_id,
            "applicantId": str(requirement.get("applicantId") or ""),
            "name": requirement.get("name") or "Requirement",
            "required": required,
            "optional": not required,
            "allowMultiple": bool(requirement.get("allowMultiple", False)),
            "configuredPoints": maximum,
            "earnedPoints": round(awarded, 2),
            "countedInTotal": counted_in_total,
            "status": status,
            "documentIds": [str(item.get("_id")) for item in attached],
        })

    statuses = [str(item.get("status") or "").upper() for item in current]
    requirement_by_id = {
        _requirement_id(item): item
        for item in requirements
        if _requirement_id(item)
    }
    is_bank_document = [
        is_bank_statement_requirement(
            requirement_by_id.get(
                str(item.get("requirementId") or item.get("requirement") or ""),
                {},
            ),
            item,
        )
        for item in current
    ]
    processing = sum(
        bank
        and (
            status == "PROCESSING"
            or str(item.get("ocrStatus") or "").upper()
            in {"OCR_PENDING", "OCR_PROCESSING"}
        )
        for item, status, bank in zip(current, statuses, is_bank_document)
    )
    rejected = sum(bank and status == "REJECTED" for status, bank in zip(statuses, is_bank_document))
    needs_review = sum(
        bank and status in {"NEEDS_REVIEW", "SUSPICIOUS"}
        for status, bank in zip(statuses, is_bank_document)
    )
    insufficient = sum(
        bank and status == "INSUFFICIENT_DATA"
        for status, bank in zip(statuses, is_bank_document)
    )
    failed = sum(
        bank
        and (
            status == "FAILED"
            or str(item.get("ocrStatus") or "").upper() == "OCR_FAILED"
        )
        for item, status, bank in zip(current, statuses, is_bank_document)
    )
    verified = sum(
        bank
        and status == "VERIFIED"
        and has_completed_ocr(item)
        for item, status, bank in zip(current, statuses, is_bank_document)
    )
    complete = required_count == completed_required and processing == 0
    processing_status = "PROCESSING" if processing else "FAILED" if failed else "REJECTED" if rejected else "NEEDS_REVIEW" if needs_review else "INSUFFICIENT_DATA" if insufficient else "VERIFIED" if current and all(is_bank_document) and verified == len(current) else "READY_FOR_STAFF_REVIEW" if complete else "UPLOADED"
    bank_documents = [
        item for item, is_bank in zip(current, is_bank_document) if is_bank
    ]
    total_pages = sum(_non_negative_int(item.get("ocrTotalPages")) for item in bank_documents)
    pages_processed = sum(_non_negative_int(item.get("ocrPagesProcessed")) for item in bank_documents)
    calculated = calculated_at or datetime.now(timezone.utc)
    score = round(100 * earned_points / total_points, 2) if total_points else 0.0
    gates = [
        {
            "slotId": item["requirementId"],
            "name": item["name"],
            "reasons": (
                []
                if item["status"] in {"VERIFIED", "UPLOADED"}
                else ["Required document is not uploaded"]
                if item["status"] == "NOT_UPLOADED"
                else ["Required document has not completed review"]
            ),
        }
        for item in requirement_scores
        if item["required"] and item["status"] not in {"VERIFIED", "UPLOADED"}
    ]
    return {
        "scoringVersion": "document-requirements-v3",
        "status": "READY_FOR_STAFF_REVIEW" if complete else "NEEDS_REVIEW",
        "complete": complete,
        "gates": gates,
        "totalDocuments": len(current),
        "uploadedDocuments": len(current),
        "ocrCompletedDocuments": sum(has_completed_ocr(item) for item in bank_documents),
        "verifiedDocuments": verified,
        "rejectedDocuments": rejected,
        "needsReviewDocuments": needs_review,
        "suspiciousDocuments": needs_review,
        "insufficientDataDocuments": insufficient,
        "failedDocuments": failed,
        "processingDocuments": processing,
        "totalRequiredDocuments": required_count,
        "submittedRequiredDocuments": submitted_required,
        "uploadedRequiredDocuments": submitted_required,
        "submissionCompleteness": round(100 * submitted_required / required_count, 2) if required_count else 0,
        "verifiedRequiredDocuments": verified_required,
        "verificationPercentage": round(100 * verified_required / required_count, 2) if required_count else 0,
        "totalAvailablePoints": round(total_points, 2),
        "maximumPoints": round(total_points, 2),
        "verifiedPoints": round(earned_points, 2),
        "earnedPoints": round(earned_points, 2),
        "documentReadiness": score,
        "documentAssessmentScore": score,
        "missingRequiredDocuments": missing,
        "requirementScores": requirement_scores,
        "documentProcessingStatus": processing_status,
        "lastCalculationAt": calculated,
        "ocrProgress": {"pagesProcessed": pages_processed, "totalPages": total_pages, "percentage": round(100 * pages_processed / total_pages, 2) if total_pages else 0},
    }
