from __future__ import annotations

import csv
import io
import logging
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, Query
from fastapi.responses import JSONResponse, StreamingResponse
from openpyxl import Workbook
from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import PyMongoError

from ..core.errors import APIError
from ..services.application_verification_status import (
    application_verification_status,
    latest_verifications_by_application,
)
from ..services.assessment_context import application_requirements, canonical_summary
from .dependencies import get_mongo_database
from .mongo_helpers import public_document

logger = logging.getLogger(__name__)
router = APIRouter()


def _report_datetime(value: Any) -> datetime | None:
    if isinstance(value, datetime):
        parsed = value
    elif value:
        try:
            parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        except (TypeError, ValueError):
            return None
    else:
        return None

    if parsed.tzinfo is None or parsed.utcoffset() is None:
        return parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


async def _report_rows(
    database: AsyncDatabase, start_date: str | None, end_date: str | None
) -> list[dict[str, Any]]:
    try:
        applications = await database["visaapplications"].find({}).to_list(length=None)
        customers = {
            str(item["_id"]): item
            for item in await database["customers"].find({}).to_list(length=None)
        }
        visa_types = {
            str(item["_id"]): item
            for item in await database["visatypes"].find({}).to_list(length=None)
        }

        documents = await database["documents"].find(
            {
                "status": {
                    "$nin": ["DELETED", "REPLACED", "MISSING", "OPTIONAL"]
                }
            },
            {
                "_id": 1,
                "applicationId": 1,
                "application_id": 1,
                "status": 1,
                "requirementId": 1,
                "requirement": 1,
                "applicantId": 1,
                "documentType": 1,
                "code": 1,
                "requirementCode": 1,
                "qualityScorer": 1,

                # Document verification status
                "automatedVerificationStatus": 1,
                "automatedVerification.status": 1,
                "verificationStatus": 1,

                # OCR completion
                "ocrStatus": 1,
                "ocrTotalPages": 1,
                "ocrPagesProcessed": 1,
                "ocrProgressPercent": 1,
                "ocrPageNumbers": 1,

                # Report dates
                "automatedVerificationAt": 1,
                "verifiedAt": 1,
                "reviewedAt": 1,
                "updatedAt": 1,
                "createdAt": 1,
                "uploadedAt": 1,

                # Evidence scoring metadata
                "contentHash": 1,
                "documentRevision": 1,
                "bankStatementScoreRevision": 1,
                "qualityAssessment": 1,

                # Bank Statement financial scoring
                "bankStatementAnalysis.financialRequirementStatus": 1,
                "bankStatementAnalysis.computedBankScore.points": 1,
                "bankStatementAnalysis.computedBankScore.maximum": 1,
                "bankStatementAnalysis.computedBankScore.available": 1,
                "bankStatementAnalysis.computedBankScore.components": 1,
                "bankStatementAnalysis.bankStatementScore.points": 1,
                "bankStatementAnalysis.bankStatementScore.maximum": 1,
                "bankStatementAnalysis.bankStatementScore.available": 1,
                "bankStatementAnalysis.bankStatementScore.components": 1,

                # Legacy ABA scoring fallback
                "abaStatementAnalysis.reconciliationStatus": 1,
                "abaStatementAnalysis.reviewStatus": 1,
                "abaStatementAnalysis.modelVersion": 1,
                "abaStatementAnalysis.acceptedForPolicy": 1,
                "abaStatementAnalysis.score.provisional": 1,
                "abaStatementAnalysis.provisional": 1,
                "abaStatementAnalysis.metrics.days": 1,
                "abaStatementAnalysis.analysis.metrics.days": 1,
                "abaStatementAnalysis.statement.end": 1,
                "abaStatementAnalysis.periodEnd": 1,
                "abaStatementAnalysis.statementStrengthScore": 1,
                "abaStatementAnalysis.analysisRevision": 1,
            },
        ).to_list(length=None)

        verifications = await database["verifications"].find(
            {},
            {
                "_id": 1,
                "applicationId": 1,
                "createdAt": 1,
                "updatedAt": 1,

                # Verification result fields
                "results.requirementId": 1,
                "results.requirementName": 1,
                "results.conditional": 1,
                "results.required": 1,
                "results.status": 1,
                "results.documentIds": 1,
                "results.documentStatuses.documentId": 1,
                "results.documentStatuses.status": 1,
                "results.documentStatuses.assessmentStatus": 1,

                # Additional status helper inputs
                "requirementScores": 1,
                "checks": 1,
            },
        ).to_list(length=None)

        configured_requirements = await database["visarequirements"].find(
            {"status": "ACTIVE"}
        ).to_list(length=None)
    except PyMongoError as error:
        logger.exception("Could not prepare report: %s", error.__class__.__name__)
        raise APIError(503, "Report data is unavailable") from error
    documents_by_application: dict[str, list[dict[str, Any]]] = {}
    latest_verifications = latest_verifications_by_application(verifications)
    requirements_by_visa_type: dict[str, list[dict[str, Any]]] = {}
    for requirement in configured_requirements:
        visa_type_id = str(requirement.get("visaTypeId") or "")
        if visa_type_id:
            requirements_by_visa_type.setdefault(visa_type_id, []).append(requirement)
    for document in documents:
        application_id = str(
            document.get("applicationId") or document.get("application_id") or ""
        )
        if application_id:
            documents_by_application.setdefault(application_id, []).append(document)
    rows = []
    for application in applications:
        if application.get("deletedAt"):
            continue
        created = application.get("createdAt")
        created_text = created.isoformat() if isinstance(created, datetime) else str(created or "")
        if start_date and created_text[:10] < start_date:
            continue
        if end_date and created_text[:10] > end_date:
            continue
        result = public_document(application)
        customer = customers.get(str(application.get("customer") or ""))
        visa_type = visa_types.get(str(application.get("visaTypeId") or ""))
        result["applicant"] = customer.get("fullName", "") if customer else ""
        result["country"] = visa_type.get("destination", application.get("destination", "")) if visa_type else application.get("destination", "")
        result["visaTypeName"] = visa_type.get("name", "") if visa_type else ""
        application_documents = documents_by_application.get(
            str(application.get("_id") or ""), []
        )
        application_documents = [
            item
            for item in application_documents
            if str(item.get("status") or "").upper()
            not in {"DELETED", "REPLACED", "MISSING", "OPTIONAL"}
        ]
        application_id = str(application.get("_id") or "")
        visa_type_id = application.get("visaTypeId") or application.get("visaType")
        if isinstance(visa_type_id, dict):
            visa_type_id = visa_type_id.get("_id") or visa_type_id.get("id")
        application_requirement_set = application_requirements(
            application,
            requirements_by_visa_type.get(str(visa_type_id or ""), []),
        )
        latest_verification = latest_verifications.get(application_id)
        verification_status = application_verification_status(
            application,
            application_documents,
            latest_verification,
            application_requirement_set,
        )
        report_dates = []
        for document in application_documents:
            for field in (
                "automatedVerificationAt",
                "verifiedAt",
                "reviewedAt",
                "updatedAt",
                "createdAt",
                "uploadedAt",
            ):
                value = document.get(field)
                parsed_date = _report_datetime(value)
                if parsed_date is not None:
                    report_dates.append(parsed_date)
        report_status = verification_status.lower()
        not_applicable = {
            str(item.get("requirementId") or "")
            for item in (latest_verification or {}).get("results") or []
            if item.get("conditional") and item.get("status") == "NOT_APPLICABLE"
        }
        assessment = canonical_summary(
            application,
            application_requirement_set,
            application_documents,
            not_applicable,
        )
        score = assessment.get("documentAssessmentScore")
        if not application_requirement_set and not application.get("requirementSnapshot"):
            # Legacy/unconfigured applications have no source data for a fresh
            # requirement-weighted calculation; retain their last stored score.
            score = (
                application.get("documentReadiness")
                if application.get("documentReadiness") is not None
                else application.get("completenessScore")
                or application.get("documentAssessmentScore")
            )
        try:
            score = float(score) if score is not None else None
        except (TypeError, ValueError):
            score = None
        latest_application_date = (
            application.get("updatedAt")
            or application.get("createdAt")
        )
        latest_date = max(report_dates, default=None)
        if not latest_date and isinstance(latest_application_date, datetime):
            latest_date = latest_application_date
        result["documentCount"] = len(application_documents)
        result["verificationStatus"] = verification_status
        result["reportStatus"] = report_status
        result["score"] = score
        result["documentReadiness"] = score
        result["completenessScore"] = score
        result["documentAssessmentScore"] = score
        result["missingRequiredDocuments"] = assessment.get(
            "missingRequiredDocuments", []
        )
        result["reportDate"] = (
            latest_date.isoformat()
            if isinstance(latest_date, datetime)
            else str(latest_application_date or "")
        )
        rows.append(result)
    return rows


@router.get("/statistics")
async def report_statistics(
    start_date: str | None = Query(default=None, alias="startDate"),
    end_date: str | None = Query(default=None, alias="endDate"),
    database: AsyncDatabase = Depends(get_mongo_database),
) -> JSONResponse:
    rows = await _report_rows(database, start_date, end_date)
    statuses = [str(row.get("verificationStatus") or "PENDING").upper() for row in rows]
    countries: dict[str, int] = {}
    for row in rows:
        country = str(row.get("country") or "Unknown")
        countries[country] = countries.get(country, 0) + 1
    return JSONResponse(
        content={
            "totalApplications": len(rows),
            "approved": sum(status == "APPROVED" for status in statuses),
            "verified": sum(status == "VERIFIED" for status in statuses),
            "rejected": sum(status == "REJECTED" for status in statuses),
            "pending": sum(status in {"PENDING", "NEEDS_REVIEW"} for status in statuses),
            "countryStatistics": [{"country": key, "applications": value} for key, value in sorted(countries.items())],
            "applications": rows,
        }
    )


@router.get("/export/csv")
async def export_csv(
    start_date: str | None = Query(default=None, alias="startDate"),
    end_date: str | None = Query(default=None, alias="endDate"),
    database: AsyncDatabase = Depends(get_mongo_database),
) -> StreamingResponse:
    rows = await _report_rows(database, start_date, end_date)
    output = io.StringIO(newline="")
    columns = ("applicationNumber", "applicant", "country", "visaTypeName", "verificationStatus", "completenessScore", "createdAt")
    writer = csv.DictWriter(output, fieldnames=columns, extrasaction="ignore")
    writer.writeheader()
    writer.writerows(rows)
    return StreamingResponse(
        iter([output.getvalue()]),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="visa-applications.csv"'},
    )


@router.get("/export/excel")
async def export_excel(
    start_date: str | None = Query(default=None, alias="startDate"),
    end_date: str | None = Query(default=None, alias="endDate"),
    database: AsyncDatabase = Depends(get_mongo_database),
) -> StreamingResponse:
    rows = await _report_rows(database, start_date, end_date)
    columns = ("applicationNumber", "applicant", "country", "visaTypeName", "verificationStatus", "completenessScore", "createdAt")
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Applications"
    sheet.append(list(columns))
    for row in rows:
        sheet.append([row.get(column, "") for column in columns])
    output = io.BytesIO()
    workbook.save(output)
    output.seek(0)
    return StreamingResponse(
        output,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="visa-applications.xlsx"'},
    )
