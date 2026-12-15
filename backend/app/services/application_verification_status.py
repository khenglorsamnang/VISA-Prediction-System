
from __future__ import annotations

from datetime import datetime, timezone
import logging
import time
from typing import Any

from pymongo import DESCENDING
from pymongo.asynchronous.database import AsyncDatabase

from .document_metrics import ordinary_requirement_assessment_statuses
from .document_processing_policy import is_bank_statement_requirement

logger = logging.getLogger(__name__)

_INACTIVE_DOCUMENT_STATES = {"DELETED", "REPLACED", "MISSING", "OPTIONAL"}
_VERIFIED_STATES = {"VERIFIED", "APPROVED", "PASSED", "PASS"}
_REJECTED_STATES = {"REJECTED", "FAILED", "FAIL"}
_REVIEW_STATES = {
    "NEEDS_REVIEW",
    "SUSPICIOUS",
    "INSUFFICIENT_DATA",
    "MANUAL_REVIEW",
}
_PENDING_STATES = {
    "",
    "PENDING",
    "PROCESSING",
    "UPLOADED",
    "OCR_PENDING",
    "OCR_PROCESSING",
}
_RESULT_INFERABLE_STATES = (
    _VERIFIED_STATES
    | {"REJECTED"}
    | _REVIEW_STATES
    | _PENDING_STATES
) - {"UPLOADED"}


async def latest_verification_for_application(
    database: AsyncDatabase,
    application_id: str,
) -> dict[str, Any] | None:
    collection = database["verifications"]
    started_at = time.perf_counter()

    created_cursor = collection.find(
        {
            "applicationId": application_id,
            "createdAt": {
                "$exists": True,
                "$nin": [None, "", False, 0],
            },
        }
    ).sort("createdAt", DESCENDING).limit(1)
    created_rows = await created_cursor.to_list(length=1)
    logger.info(
        "performance event=mongo_query collection=verifications "
        "operation=latest_created_at duration_ms=%.2f",
        (time.perf_counter() - started_at) * 1000,
    )

    updated_started_at = time.perf_counter()
    updated_cursor = collection.find(
        {
            "applicationId": application_id,
            "$or": [
                {"createdAt": {"$exists": False}},
                {"createdAt": {"$in": [None, "", False, 0]}},
            ],
        }
    ).sort("updatedAt", DESCENDING).limit(1)
    updated_rows = await updated_cursor.to_list(length=1)
    logger.info(
        "performance event=mongo_query collection=verifications "
        "operation=latest_updated_at_fallback duration_ms=%.2f",
        (time.perf_counter() - updated_started_at) * 1000,
    )

    candidates = [*created_rows, *updated_rows]
    return max(
        candidates,
        key=lambda item: str(
            item.get("createdAt") or item.get("updatedAt") or ""
        ),
        default=None,
    )


def latest_verifications_by_application(
    verifications: list[dict[str, Any]],
) -> dict[str, dict[str, Any]]:
    latest: dict[str, dict[str, Any]] = {}

    for verification in verifications:
        application_id = str(verification.get("applicationId") or "")
        if not application_id:
            continue

        current = latest.get(application_id)

        timestamp = _timestamp(
            verification.get("createdAt") or verification.get("updatedAt")
        )
        current_timestamp = _timestamp(
            (current or {}).get("createdAt")
            or (current or {}).get("updatedAt")
        )

        if current is None or (
            timestamp is not None
            and (current_timestamp is None or timestamp > current_timestamp)
        ):
            latest[application_id] = verification

    return latest


def _verification_document_statuses(
    verification: dict[str, Any] | None,
) -> dict[str, str]:
    statuses: dict[str, str] = {}

    if not isinstance(verification, dict):
        return statuses

    for collection_name in ("results", "requirementScores", "checks"):
        checks = verification.get(collection_name)

        if not isinstance(checks, list):
            continue

        for check in checks:
            if not isinstance(check, dict):
                continue

            check_status = str(check.get("status") or "").upper()

            inferred_status = (
                "NEEDS_REVIEW"
                if check_status in {"FAIL", "FAILED", "BELOW_MINIMUM"}
                else check_status
            )

            document_statuses = check.get("documentStatuses")

            if isinstance(document_statuses, list):
                for document_status in document_statuses:
                    if not isinstance(document_status, dict):
                        continue

                    document_id = str(
                        document_status.get("documentId") or ""
                    )

                    raw_status = str(
                        document_status.get("status") or ""
                    ).upper()

                    status = str(
                        document_status.get("assessmentStatus")
                        or (
                            raw_status
                            if raw_status
                            in (
                                _VERIFIED_STATES
                                | _REJECTED_STATES
                                | _REVIEW_STATES
                            )
                            else inferred_status
                            if inferred_status in _RESULT_INFERABLE_STATES
                            else raw_status
                        )
                        or check_status
                    ).upper()

                    if document_id and status:
                        statuses[document_id] = status

            document_ids = check.get("documentIds")

            if not isinstance(document_ids, list):
                document_ids = []

            if inferred_status in _RESULT_INFERABLE_STATES:
                for document_id in document_ids:
                    normalized_id = str(document_id or "")

                    if normalized_id:
                        statuses.setdefault(
                            normalized_id,
                            inferred_status,
                        )

    return statuses


def _state_for_document(
    document: dict[str, Any],
    verification_status: str | None,
    requirement: dict[str, Any],
    ordinary_status: str | None,
) -> str:
    document_status = str(document.get("status") or "").upper()

    if document_status in (
        _VERIFIED_STATES
        | _REJECTED_STATES
        | _REVIEW_STATES
    ):
        return document_status

    if document_status in {"OCR_PARTIAL", "OCR_FAILED"}:
        return "NEEDS_REVIEW"

    if document_status and document_status in (
        _PENDING_STATES - {"UPLOADED"}
    ):
        if document_status in {"OCR_PARTIAL", "OCR_FAILED"}:
            return "NEEDS_REVIEW"

        return "PENDING"

    if document_status == "UPLOADED" or not document_status:
        automated_status = str(
            document.get("automatedVerificationStatus")
            or (
                document.get("automatedVerification", {}).get("status")
                if isinstance(
                    document.get("automatedVerification"),
                    dict,
                )
                else ""
            )
            or document.get("verificationStatus")
            or ""
        ).upper()

        if verification_status in _REJECTED_STATES:
            return "REJECTED"

        if verification_status in _REVIEW_STATES:
            return "NEEDS_REVIEW"

        if verification_status in (
            _PENDING_STATES - {"", "UPLOADED"}
        ):
            return "PENDING"

        if automated_status in _REJECTED_STATES:
            return "REJECTED"

        if automated_status in _REVIEW_STATES:
            return "NEEDS_REVIEW"

        if automated_status in (
            _PENDING_STATES - {"", "UPLOADED"}
        ):
            return "PENDING"

        if verification_status in _VERIFIED_STATES:
            return "VERIFIED"

        if (
            ordinary_status == "VERIFIED"
            and not is_bank_statement_requirement(
                requirement,
                document,
            )
        ):
            return "VERIFIED"

        if automated_status in _VERIFIED_STATES:
            return "VERIFIED"

        ocr_status = str(document.get("ocrStatus") or "").upper()

        if ocr_status in {"OCR_FAILED", "OCR_PARTIAL"}:
            return "NEEDS_REVIEW"

        return "PENDING"

    return "PENDING"


def _timestamp(value: Any) -> datetime | None:
    if isinstance(value, datetime):
        parsed = value

    elif value:
        try:
            parsed = datetime.fromisoformat(
                str(value).replace("Z", "+00:00")
            )
        except (TypeError, ValueError):
            return None

    else:
        return None

    if parsed.tzinfo is None or parsed.utcoffset() is None:
        return parsed.replace(tzinfo=timezone.utc)

    return parsed.astimezone(timezone.utc)


def application_verification_status(
    application: dict[str, Any],
    documents: list[dict[str, Any]],
    latest_verification: dict[str, Any] | None = None,
    requirements: list[dict[str, Any]] | None = None,
) -> str:
    """Derive application verification status from uploaded-document results."""

    application_status = str(
        application.get("status") or ""
    ).upper()

    # Explicit application rejection takes precedence.
    if application_status in {"REJECTED", "FINAL_FAIL", "FAILED"}:
        return "REJECTED"

    # Only active uploaded documents participate in verification.
    active_documents = [
        document
        for document in documents
        if str(document.get("status") or "").upper()
        not in _INACTIVE_DOCUMENT_STATES
        and document.get("_id") is not None
    ]

    # Handle applications without active uploaded documents.
    if not active_documents:

        if application_status in {"APPROVED", "FINAL_PASS"}:
            return "APPROVED"

        # Preserve a completed verification result.
        # A completed NEEDS_REVIEW result must not be reset to PENDING
        # just because the application currently has no active documents.
        verification_job_status = str(
            application.get("verificationJobStatus") or ""
        ).upper()

        persisted_verification_status = str(
            application.get("verificationStatus") or ""
        ).upper()

        if (
            verification_job_status == "COMPLETED"
            and persisted_verification_status in _REVIEW_STATES
        ):
            return "NEEDS_REVIEW"

        return "PENDING"

    # Use the saved requirement snapshot when requirements
    # are not explicitly provided.
    if not isinstance(requirements, list):
        requirement_snapshot = application.get("requirementSnapshot")

        requirements = (
            requirement_snapshot
            if isinstance(requirement_snapshot, list)
            else []
        )

    requirements = [
        requirement
        for requirement in requirements
        if isinstance(requirement, dict)
    ]

    # Filter requirements to those applicable to this application.
    applicable_ids = application.get("applicableRequirementIds")

    if isinstance(applicable_ids, list):
        applicable_ids = {
            str(item)
            for item in applicable_ids
        }

        requirements = [
            item
            for item in requirements
            if str(
                item.get("requirementId")
                or item.get("_id")
                or ""
            ) in applicable_ids
        ]

    requirements_by_id = {
        str(
            item.get("requirementId")
            or item.get("_id")
            or ""
        ): item
        for item in requirements
        if isinstance(item, dict)
    }

    # Calculate ordinary requirement assessment statuses.
    ordinary_statuses = ordinary_requirement_assessment_statuses(
        requirements,
        active_documents,
        submitted=application_status == "SUBMITTED",
        application_id=str(application.get("_id") or ""),
    )

    # Get document-level results from the latest verification.
    verification_statuses = _verification_document_statuses(
        latest_verification
    )

    document_states = [
        _state_for_document(
            document,
            verification_statuses.get(
                str(document.get("_id") or "")
            ),
            requirements_by_id.get(
                str(
                    document.get("requirementId")
                    or document.get("requirement")
                    or ""
                ),
                {},
            ),
            ordinary_statuses.get(
                str(
                    document.get("requirementId")
                    or document.get("requirement")
                    or ""
                )
            ),
        )
        for document in active_documents
    ]

    # Rejected documents take precedence.
    if any(
        status in _REJECTED_STATES
        for status in document_states
    ):
        return "REJECTED"

    # Any document requiring manual review makes the application
    # NEEDS_REVIEW.
    if any(
        status in _REVIEW_STATES
        for status in document_states
    ):
        return "NEEDS_REVIEW"

    # Any non-verified active document keeps the application PENDING.
    if any(
        status not in _VERIFIED_STATES
        for status in document_states
    ):
        return "PENDING"

    # Approval is only returned for explicitly approved applications.
    if application_status in {"APPROVED", "FINAL_PASS"}:
        return "APPROVED"

    # All active uploaded documents are verified.
    return "VERIFIED"
