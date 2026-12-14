from __future__ import annotations

import logging
import time
from bson import BSON
from datetime import date, datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import PyMongoError

from ..core.errors import APIError
from ..services.application_verification_status import (
    application_verification_status,
    latest_verifications_by_application,
)
from ..services.assessment_context import application_requirements, canonical_summary
from ..services.document_metrics import requirement_awarded_points
from .dependencies import get_mongo_database
from .mongo_helpers import id_query, public_document

logger = logging.getLogger(__name__)
router = APIRouter()


DASHBOARD_DOCUMENT_PROJECTION = {
    "_id": 1,
    "applicationId": 1,
    "applicantId": 1,
    "requirementId": 1,
    "requirement": 1,
    "requirementCode": 1,
    "requirementName": 1,
    "fileName": 1,
    "status": 1,
    "ocrStatus": 1,
    "ocrTotalPages": 1,
    "ocrPagesProcessed": 1,
    "ocrProgressPercent": 1,
    "ocrPageNumbers": 1,
    "createdAt": 1,
    "updatedAt": 1,
    "contentHash": 1,
    "documentRevision": 1,
    "qualityAssessment": 1,

    # ABA fields required by evidence quality scoring
    "abaStatementAnalysis.reconciliationStatus": 1,
    "abaStatementAnalysis.reviewStatus": 1,
    "abaStatementAnalysis.statementStrengthScore": 1,
    "abaStatementAnalysis.modelVersion": 1,
    "abaStatementAnalysis.acceptedForPolicy": 1,
    "abaStatementAnalysis.provisional": 1,
    "abaStatementAnalysis.score.provisional": 1,
    "abaStatementAnalysis.metrics.days": 1,
    "abaStatementAnalysis.analysis.metrics.days": 1,
    "abaStatementAnalysis.statement.end": 1,
    "abaStatementAnalysis.periodEnd": 1,
    "abaStatementAnalysis.analysisRevision": 1,

    # Bank analysis financial status
    "bankStatementAnalysis.financialRequirementStatus": 1,

    # Computed bank score
    "bankStatementAnalysis.computedBankScore.available": 1,
    "bankStatementAnalysis.computedBankScore.points": 1,
    "bankStatementAnalysis.computedBankScore.maximum": 1,

    # Computed score components
    "bankStatementAnalysis.computedBankScore.components.ending_balance.points": 1,
    "bankStatementAnalysis.computedBankScore.components.ending_balance.maximum": 1,
    "bankStatementAnalysis.computedBankScore.components.ending_balance.available": 1,

    "bankStatementAnalysis.computedBankScore.components.starting_balance.points": 1,
    "bankStatementAnalysis.computedBankScore.components.starting_balance.maximum": 1,
    "bankStatementAnalysis.computedBankScore.components.starting_balance.available": 1,

    "bankStatementAnalysis.computedBankScore.components.transaction_history.points": 1,
    "bankStatementAnalysis.computedBankScore.components.transaction_history.maximum": 1,
    "bankStatementAnalysis.computedBankScore.components.transaction_history.available": 1,

    "bankStatementAnalysis.computedBankScore.components.transaction_period.points": 1,
    "bankStatementAnalysis.computedBankScore.components.transaction_period.maximum": 1,
    "bankStatementAnalysis.computedBankScore.components.transaction_period.available": 1,

    # Legacy bank score fallback
    "bankStatementAnalysis.bankStatementScore.available": 1,
    "bankStatementAnalysis.bankStatementScore.points": 1,
    "bankStatementAnalysis.bankStatementScore.maximum": 1,

    "bankStatementAnalysis.bankStatementScore.components.ending_balance.points": 1,
    "bankStatementAnalysis.bankStatementScore.components.ending_balance.maximum": 1,
    "bankStatementAnalysis.bankStatementScore.components.ending_balance.available": 1,

    "bankStatementAnalysis.bankStatementScore.components.starting_balance.points": 1,
    "bankStatementAnalysis.bankStatementScore.components.starting_balance.maximum": 1,
    "bankStatementAnalysis.bankStatementScore.components.starting_balance.available": 1,

    "bankStatementAnalysis.bankStatementScore.components.transaction_history.points": 1,
    "bankStatementAnalysis.bankStatementScore.components.transaction_history.maximum": 1,
    "bankStatementAnalysis.bankStatementScore.components.transaction_history.available": 1,

    "bankStatementAnalysis.bankStatementScore.components.transaction_period.points": 1,
    "bankStatementAnalysis.bankStatementScore.components.transaction_period.maximum": 1,
    "bankStatementAnalysis.bankStatementScore.components.transaction_period.available": 1,

    "bankStatementScoreRevision": 1,
    "automatedVerificationStatus": 1,
    "automatedVerification.status": 1,
    "verificationStatus": 1,
    "verificationSynchronization.status": 1,
}

DASHBOARD_VERIFICATION_PROJECTION = {
    "_id": 1,
    "applicationId": 1,
    "createdAt": 1,
    "updatedAt": 1,
    "results.conditional": 1,
    "results.status": 1,
    "results.requirementId": 1,
    "results.documentStatuses": 1,
    "results.documentIds": 1,
    "requirementScores.status": 1,
    "requirementScores.documentStatuses": 1,
    "requirementScores.documentIds": 1,
    "checks.status": 1,
    "checks.documentStatuses": 1,
    "checks.documentIds": 1,
}


def _status_is(status: str, *values: str) -> bool:
    return status.upper() in values


def _as_utc_date(value: Any) -> date | None:
    if isinstance(value, datetime):
        parsed = value
    elif isinstance(value, date):
        return value
    elif isinstance(value, str) and value.strip():
        try:
            parsed = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
        except ValueError:
            return None
    else:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc).date()




async def _timed_dashboard_find(
    database: AsyncDatabase,
    collection: str,
    query: dict[str, Any],
    projection: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    started = time.perf_counter()
    collection_ref = database[collection]

    if projection is None:
        cursor = collection_ref.find(query)
    else:
        try:
            cursor = collection_ref.find(query, projection)
        except TypeError as exc:
            error_message = str(exc)
            if (
                "positional argument" not in error_message
                and "unexpected keyword argument" not in error_message
            ):
                raise

            # Compatibility for test doubles that do not support projection.
            cursor = collection_ref.find(query)

    rows = await cursor.to_list(length=None)
    elapsed = time.perf_counter() - started

    total_bytes = 0
    largest_document = 0
    field_bytes: dict[str, int] = {}

    for row in rows:
        document_size = len(BSON.encode(row))
        total_bytes += document_size
        largest_document = max(largest_document, document_size)

        for key, value in row.items():
            try:
                field_bytes[key] = (
                    field_bytes.get(key, 0)
                    + len(BSON.encode({key: value}))
                )
            except Exception:
                continue

    largest_fields = sorted(
        field_bytes.items(),
        key=lambda item: item[1],
        reverse=True,
    )[:8]

    field_summary = ", ".join(
        f"{key}={size / (1024 * 1024):.2f}MB"
        for key, size in largest_fields
    )

    logger.info(
        "Dashboard Mongo query %s: %.2fs | rows=%d",
        collection,
        elapsed,
        len(rows),
    )
    logger.info(
        "Dashboard Mongo payload %s: total=%.2fMB | max_document=%.2fMB | fields=[%s]",
        collection,
        total_bytes / (1024 * 1024),
        largest_document / (1024 * 1024),
        field_summary,
    )
    return rows



@router.get("/")
@router.get("")
async def dashboard(
    database: AsyncDatabase = Depends(get_mongo_database),
) -> JSONResponse:
    dashboard_started = time.perf_counter()
    data_load_started = time.perf_counter()
    sync_elapsed = 0.0

    try:
        customers = await _timed_dashboard_find(database, "customers", {})
        applications = [
            application
            for application in await _timed_dashboard_find(database, "visaapplications", {})
            if not application.get("deletedAt")
        ]
        active_application_ids = {
            str(application["_id"])
            for application in applications
            if application.get("_id") is not None
        }
        documents = [
            document
            for document in await _timed_dashboard_find(
                database,
                "documents",
                {},
                DASHBOARD_DOCUMENT_PROJECTION,
            )
            if str(document.get("status") or "").upper()
            not in {"DELETED", "REPLACED", "MISSING", "OPTIONAL"}
            and (
                not document.get("applicationId")
                or str(document["applicationId"])
                in active_application_ids
            )
        ]
        pending_sync_application_ids = {
            str(document.get("applicationId") or "")
            for document in documents
            if isinstance(document.get("verificationSynchronization"), dict)
            and document["verificationSynchronization"].get("status") == "PENDING"
        }
        if pending_sync_application_ids:
            sync_started = time.perf_counter()
            from .documents import _refresh_cross_document_consistency

            for application_id in pending_sync_application_ids:
                await _refresh_cross_document_consistency(
                    database,
                    application_id,
                    raise_application_score_errors=True,
                )
            sync_elapsed = time.perf_counter() - sync_started
            logger.info(
                "Dashboard synchronization: %.2fs | pending applications: %d",
                sync_elapsed,
                len(pending_sync_application_ids),
            )
            applications = [
                application
                for application in await _timed_dashboard_find(database, "visaapplications", {})
                if not application.get("deletedAt")
            ]
            active_application_ids = {
                str(application["_id"])
                for application in applications
                if application.get("_id") is not None
            }
            documents = [
                document
                for document in await _timed_dashboard_find(
                    database,
                    "documents",
                    {},
                    DASHBOARD_DOCUMENT_PROJECTION,
                )
                if str(document.get("status") or "").upper()
                not in {"DELETED", "REPLACED", "MISSING", "OPTIONAL"}
                and (
                    not document.get("applicationId")
                    or str(document["applicationId"])
                    in active_application_ids
                )
            ]
        visa_types = await _timed_dashboard_find(database, "visatypes", {})
        configured_requirements = await _timed_dashboard_find(database, "visarequirements", {"status": "ACTIVE"})
        verifications = await _timed_dashboard_find(
            database,
            "verifications",
            {},
            DASHBOARD_VERIFICATION_PROJECTION,
        )
        latest_verifications = latest_verifications_by_application(verifications)

        logger.info(
            "Dashboard data loading: %.2fs | customers=%d applications=%d "
            "documents=%d visa_types=%d requirements=%d verifications=%d",
            time.perf_counter() - data_load_started,
            len(customers),
            len(applications),
            len(documents),
            len(visa_types),
            len(configured_requirements),
            len(verifications),
        )

        customers_by_id = {
            str(item.get("_id")): item
            for item in customers if item.get("_id") is not None
        }
        visa_types_by_id = {
            str(item.get("_id")): item
            for item in visa_types if item.get("_id") is not None
        }
        documents_by_application: dict[str, list[dict[str, Any]]] = {}
        for document in documents:
            app_id = str(document.get("applicationId") or "")
            if app_id:
                documents_by_application.setdefault(app_id, []).append(document)
        requirements_by_visa_type: dict[str, list[dict[str, Any]]] = {}
        for requirement in configured_requirements:
            requirement_visa_type_id = str(requirement.get("visaTypeId") or "")
            if requirement_visa_type_id:
                requirements_by_visa_type.setdefault(
                    requirement_visa_type_id, []
                ).append(requirement)

        requirements_cache = {}
        verification_status_cache = {}
        assessment_cache = {}

        def requirements_for(application):
            app_id = str(application.get("_id") or "")
            if app_id not in requirements_cache:
                visa_type_id = application.get("visaTypeId") or application.get("visaType")
                if isinstance(visa_type_id, dict):
                    visa_type_id = visa_type_id.get("_id") or visa_type_id.get("id")
                requirements_cache[app_id] = application_requirements(
                    application,
                    requirements_by_visa_type.get(str(visa_type_id or ""), []),
                )
            return requirements_cache[app_id]

        def not_applicable_for(app_id):
            latest = latest_verifications.get(app_id) or {}
            return {
                str(item.get("requirementId") or "")
                for item in latest.get("results") or []
                if item.get("conditional")
                and item.get("status") == "NOT_APPLICABLE"
            }

        def verification_status_for(application):
            app_id = str(application.get("_id") or "")
            if app_id not in verification_status_cache:
                verification_status_cache[app_id] = application_verification_status(
                    application,
                    documents_by_application.get(app_id, []),
                    latest_verifications.get(app_id),
                    requirements_for(application),
                )
            return verification_status_cache[app_id]

        def assessment_for(application):
            app_id = str(application.get("_id") or "")
            if app_id not in assessment_cache:
                assessment_cache[app_id] = canonical_summary(
                    application,
                    requirements_for(application),
                    documents_by_application.get(app_id, []),
                    not_applicable_for(app_id),
                )
            return assessment_cache[app_id]

        recent_applications: list[dict[str, Any]] = []
        for application in sorted(
            applications,
            key=lambda item: item.get("createdAt")
            or item.get("updatedAt")
            or "",
            reverse=True,
        )[:10]:
            enriched = public_document(application)
            customer_id = application.get("customer") or application.get(
                "customerId"
            )
            if isinstance(customer_id, dict):
                customer_id = customer_id.get("_id") or customer_id.get("id")
            customer = customers_by_id.get(str(customer_id)) if customer_id else None
            visa_type_ref = application.get("visaTypeId") or application.get(
                "visaType"
            )
            embedded_visa_type = (
                visa_type_ref if isinstance(visa_type_ref, dict) else {}
            )
            visa_type_id = (
                embedded_visa_type.get("_id") or embedded_visa_type.get("id")
                if embedded_visa_type
                else visa_type_ref
            )
            visa_type = visa_types_by_id.get(str(visa_type_id)) if visa_type_id else None
            enriched["applicant"] = (
                customer.get("fullName") or customer.get("name")
                if customer
                else application.get("applicant")
                or application.get("fullName", "")
            )
            enriched["visaTypeName"] = (
                visa_type.get("name") or visa_type.get("visaTypeCode")
                if visa_type
                else embedded_visa_type.get("name")
                or embedded_visa_type.get("visaTypeCode")
                or application.get("visaCategory", "")
            )
            enriched["visaTypeCode"] = (
                visa_type.get("visaTypeCode")
                if visa_type
                else embedded_visa_type.get("visaTypeCode")
                or application.get("visaTypeCode", "")
            ) or application.get("visaTypeCode", "")
            requirement_snapshot = requirements_for(application)
            application_id = str(application.get("_id") or "")
            application_documents = documents_by_application.get(application_id, [])
            verification_status = verification_status_for(application)
            assessment = assessment_for(application)
            readiness = assessment.get("documentAssessmentScore")
            if not requirement_snapshot and not application.get("requirementSnapshot"):
                readiness = (
                    application.get("documentReadiness")
                    if application.get("documentReadiness") is not None
                    else application.get("completenessScore")
                    or application.get("documentAssessmentScore")
                )
            enriched["verificationStatus"] = verification_status
            enriched["reportStatus"] = verification_status.lower()
            enriched["documentReadiness"] = readiness
            enriched["completenessScore"] = readiness
            enriched["documentAssessmentScore"] = readiness
            enriched["missingRequiredDocuments"] = assessment.get(
                "missingRequiredDocuments", []
            )
            enriched["documentCount"] = len(
                [
                    item
                    for item in application_documents
                    if str(item.get("status") or "").upper()
                    not in {"DELETED", "REPLACED", "MISSING", "OPTIONAL"}
                ]
            )
            enriched["documentVerification"] = []
            requirements_by_id = {
                str(item.get("requirementId") or item.get("_id") or ""): item
                for item in requirement_snapshot
            }
            for document in application_documents:
                if str(document.get("status") or "").upper() in {
                    "DELETED",
                    "REPLACED",
                    "MISSING",
                    "OPTIONAL",
                }:
                    continue
                requirement_id = str(document.get("requirementId") or "")
                requirement = requirements_by_id.get(requirement_id, {})
                maximum = requirement.get(
                    "maximumEarnedPoints",
                    requirement.get("weight", requirement.get("points", 0)),
                ) or 0
                score = {
                    "points": requirement_awarded_points(requirement, document),
                    "maximum": maximum,
                }
                enriched["documentVerification"].append(
                    {
                        "documentId": str(document.get("_id") or ""),
                        "requirementName": requirement.get("name")
                        or document.get("requirementName")
                        or document.get("requirementCode")
                        or document.get("fileName")
                        or "Document",
                        "status": str(document.get("status") or "PENDING").upper(),
                        "score": score,
                    }
                )
            recent_applications.append(enriched)
    except PyMongoError as error:
        logger.exception("Could not build dashboard: %s", error.__class__.__name__)
        raise APIError(503, "Dashboard data is unavailable") from error

    processing_started = time.perf_counter()

    statuses = []
    for application in applications:
        application_id = str(application.get("_id") or "")
        statuses.append(verification_status_for(application))
    scores = []
    for application in applications:
        application_id = str(application.get("_id") or "")
        requirement_snapshot = requirements_for(application)
        assessment = assessment_for(application)
        score = assessment.get("documentAssessmentScore")
        if not requirement_snapshot and not application.get("requirementSnapshot"):
            score = (
                application.get("documentReadiness")
                if application.get("documentReadiness") is not None
                else application.get("completenessScore")
                or application.get("documentAssessmentScore")
            )
        try:
            if score is not None:
                scores.append(float(score))
        except (TypeError, ValueError):
            continue
    verified_documents = sum(
        _status_is(str(item.get("status") or ""), "VERIFIED") for item in documents
    )
    pending_documents = sum(
        _status_is(str(item.get("status") or ""), "PENDING", "PROCESSING")
        for item in documents
    )
    document_status_counts = {
        "totalDocuments": len(documents),
        "processingDocuments": sum(
            _status_is(str(item.get("status") or ""), "PROCESSING")
            or _status_is(
                str(item.get("ocrStatus") or ""),
                "OCR_PENDING",
                "OCR_PROCESSING",
            )
            for item in documents
        ),
        "verifiedDocuments": verified_documents,
        "rejectedDocuments": sum(
            _status_is(str(item.get("status") or ""), "REJECTED")
            for item in documents
        ),
        "needsReviewDocuments": sum(
            _status_is(
                str(item.get("status") or ""),
                "NEEDS_REVIEW",
                "SUSPICIOUS",
            )
            for item in documents
        ),
        "insufficientDataDocuments": sum(
            _status_is(str(item.get("status") or ""), "INSUFFICIENT_DATA")
            for item in documents
        ),
        "failedDocuments": sum(
            _status_is(str(item.get("status") or ""), "FAILED")
            or _status_is(str(item.get("ocrStatus") or ""), "OCR_FAILED")
            for item in documents
        ),
    }
    today = datetime.now(timezone.utc).date()
    first_day = today - timedelta(days=29)
    trend_by_day = {
        first_day + timedelta(days=offset): {
            "approved": 0,
            "verified": 0,
            "pending": 0,
            "rejected": 0,
        }
        for offset in range(30)
    }
    approved_statuses = {"APPROVED"}
    verified_statuses = {"VERIFIED"}
    rejected_statuses = {"REJECTED"}
    finalized_statuses = approved_statuses | verified_statuses | rejected_statuses
    for application, status in zip(applications, statuses):
        application_date = _as_utc_date(application.get("createdAt"))
        if application_date not in trend_by_day:
            continue
        bucket = (
            "approved"
            if status in approved_statuses
            else "verified"
            if status in verified_statuses
            else "rejected"
            if status in rejected_statuses
            else "pending"
        )
        trend_by_day[application_date][bucket] += 1

    response = JSONResponse(
        content={
            "metrics": {
                **document_status_counts,
                "totalCustomers": len(customers),
                "totalVisaApplications": len(applications),
                "approvedApplications": sum(
                    status in approved_statuses for status in statuses
                ),
                "verifiedApplications": sum(
                    status in verified_statuses for status in statuses
                ),
                "rejectedApplications": sum(
                    status in rejected_statuses for status in statuses
                ),
                "pendingApplications": sum(
                    status not in finalized_statuses for status in statuses
                ),
                "pendingVerification": sum(
                    status in {"PENDING", "NEEDS_REVIEW"}
                    for status in statuses
                ),
                "pendingDocuments": pending_documents,
                "completeApplications": sum(score >= 100 for score in scores),
                "incompleteApplications": sum(score < 100 for score in scores),
                "averageReadinessScore": (
                    round(sum(scores) / len(scores), 1) if scores else 0
                ),
            },
            "analytics": {
                "visaTypeDistribution": [
                    {
                        "id": str(item["_id"]),
                        "name": item.get("name") or item.get("visaTypeCode", "Unknown"),
                        "value": sum(
                            str(application.get("visaTypeId") or application.get("visaType"))
                            == str(item.get("_id"))
                            for application in applications
                        ),
                    }
                    for item in visa_types
                    if any(
                        str(application.get("visaTypeId") or application.get("visaType"))
                        == str(item.get("_id"))
                        for application in applications
                    )
                ],
                "applicationTrend": [
                    {
                        "date": day.isoformat(),
                        **counts,
                        "total": sum(counts.values()),
                    }
                    for day, counts in trend_by_day.items()
                ],
            },
            "recentApplications": recent_applications,
            "recentActivities": [],
        }
    )

    logger.info(
        "Dashboard calculations: %.2fs | total: %.2fs | "
        "applications=%d documents=%d",
        time.perf_counter() - processing_started,
        time.perf_counter() - dashboard_started,
        len(applications),
        len(documents),
    )
    return response


@router.get("/stats")
async def dashboard_stats(
    database: AsyncDatabase = Depends(get_mongo_database),
) -> JSONResponse:
    response = await dashboard(database)
    payload = response.body
    import json

    return JSONResponse(content=json.loads(payload).get("metrics", {}))


@router.get("/recent-applications")
async def dashboard_recent_applications(
    database: AsyncDatabase = Depends(get_mongo_database),
) -> JSONResponse:
    response = await dashboard(database)
    import json

    payload = json.loads(response.body)
    return JSONResponse(content={"applications": payload["recentApplications"]})
