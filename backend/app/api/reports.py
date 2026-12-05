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
            {"status": {"$nin": ["DELETED", "REPLACED"]}}
        ).to_list(length=None)
    except PyMongoError as error:
        logger.exception("Could not prepare report: %s", error.__class__.__name__)
        raise APIError(503, "Report data is unavailable") from error
    documents_by_application: dict[str, list[dict[str, Any]]] = {}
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
        document_statuses = []
        report_dates = []
        for document in application_documents:
            automated_verification = document.get("automatedVerification")
            automated_verification_status = (
                automated_verification.get("status")
                if isinstance(automated_verification, dict)
                else None
            )
            status = str(
                document.get("status")
                or document.get("automatedVerificationStatus")
                or automated_verification_status
                or document.get("verificationStatus")
                or ""
            ).upper()
            document_statuses.append(status)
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
        report_status = "pending"
        if any(status in {"REJECTED", "FAILED", "FAIL"} for status in document_statuses) or str(application.get("status") or "").upper() in {"REJECTED", "FINAL_FAIL", "FAILED"}:
            report_status = "rejected"
        else:
            verification_percentage = application.get("verificationPercentage")
            try:
                verification_percentage = float(verification_percentage)
            except (TypeError, ValueError):
                verification_percentage = None
            if str(application.get("status") or "").upper() in {"FINAL_PASS", "APPROVED", "VERIFIED"} or (
                application.get("hasVerificationResult") is True
                and verification_percentage is not None
                and verification_percentage >= 100
                and application_documents
                and all(
                    status in {"VERIFIED", "APPROVED", "PASSED", "PASS"}
                    for status in document_statuses
                )
            ):
                report_status = "verified"
        score = (
            application.get("completenessScore")
            or application.get("documentAssessmentScore")
        )
        readiness = application.get("documentReadiness")
        if readiness is not None:
            score = readiness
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
        result["reportStatus"] = report_status
        result["score"] = score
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
    statuses = [str(row.get("status") or "").upper() for row in rows]
    countries: dict[str, int] = {}
    for row in rows:
        country = str(row.get("country") or "Unknown")
        countries[country] = countries.get(country, 0) + 1
    return JSONResponse(
        content={
            "totalApplications": len(rows),
            "approved": sum(status in {"APPROVED", "FINAL_PASS"} for status in statuses),
            "rejected": sum(status in {"REJECTED", "FINAL_FAIL"} for status in statuses),
            "pending": sum(status not in {"APPROVED", "FINAL_PASS", "REJECTED", "FINAL_FAIL"} for status in statuses),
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
    columns = ("applicationNumber", "applicant", "country", "visaTypeName", "status", "completenessScore", "createdAt")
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
    columns = ("applicationNumber", "applicant", "country", "visaTypeName", "status", "completenessScore", "createdAt")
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
