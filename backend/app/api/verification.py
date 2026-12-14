from __future__ import annotations

import asyncio
import hashlib
import json
import logging
from datetime import datetime, timezone
from typing import Any
from uuid import uuid4

from fastapi import APIRouter, BackgroundTasks, Depends, Query
from fastapi.responses import JSONResponse
from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import PyMongoError

from ..core.errors import APIError
from ..services.application_verification_status import (
    application_verification_status,
)
from ..services.automated_document_verification import (
    evaluate_document_configuration,
)
from ..services.assessment_context import (
    applicable_requirement_ids,
    application_requirements,
    canonical_summary,
    policy_snapshot,
    prediction_fingerprint,
)
from ..services.document_metrics import (
    ordinary_requirement_assessment_statuses,
    requirement_matches_applicant,
)
from .document_workflow import document_workflow_status, has_completed_ocr
from .dependencies import (
    get_current_principal,
    get_mongo_database,
    require_roles,
)
from .documents import (
    _OCR_TASKS,
    _schedule_document_ocr,
    _is_bank_requirement,
    _persist_bank_statement_requirement_validation,
    _persist_initial_bank_statement_analysis,
    review_document,
)
from .ml import _audit
from .mongo_helpers import id_query, public_document, redact_sensitive_data

logger = logging.getLogger(__name__)
router = APIRouter()


def _review_input_fingerprint(
    application: dict[str, Any],
    customer: dict[str, Any],
    documents: list[dict[str, Any]],
) -> str:
    applicant_fields = (
        "fullName",
        "email",
        "phone",
        "nationality",
        "passportNumber",
        "dateOfBirth",
        "address",
    )
    payload = {
        "application": {
            field: application.get(field)
            for field in (
                "visaTypeId",
                "travelStartDate",
                "returnDate",
                "travelPurpose",
                "applicantFieldValues",
                "applicantFieldSnapshot",
                "applicableRequirementIds",
                "requirementSnapshot",
                "requirementsConfigurationVersion",
            )
        },
        "applicant": {
            field: customer.get(field) for field in applicant_fields
        },
        "documents": sorted(
            [
                {
                    field: document.get(field)
                    for field in (
                        "_id",
                        "requirementId",
                        "requirementCode",
                        "fileName",
                        "size",
                        "mimeType",
                        "isAdditionalDocument",
                        "additionalDocumentName",
                        "employmentType",
                    )
                }
                for document in documents
                if str(document.get("status") or "").upper()
                not in {"DELETED", "REPLACED"}
            ],
            key=lambda item: str(item.get("_id") or ""),
        ),
    }
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


async def _update_submission_job(
    database: AsyncDatabase,
    application_id: str,
    *,
    verification_status: str,
    job_status: str,
    progress: dict[str, Any],
    error: str | None = None,
) -> None:
    await database["visaapplications"].update_one(
        {"_id": application_id},
        {
            "$set": {
                "verificationStatus": verification_status,
                "verificationJobStatus": job_status,
                "verificationProgress": progress,
                "verificationError": error,
                "updatedAt": datetime.now(timezone.utc),
            }
        },
    )


def _submission_verification_fields(
    application: dict[str, Any],
    status: str,
    document_count: int,
) -> dict[str, Any]:
    if str(application.get("status") or "").upper() != "SUBMITTED":
        return {}
    normalized_status = str(status or "").upper()
    if normalized_status not in {
        "PENDING",
        "VERIFIED",
        "READY_FOR_STAFF_REVIEW",
        "NEEDS_REVIEW",
        "REJECTED",
    }:
        normalized_status = "NEEDS_REVIEW"
    return {
        "verificationStatus": normalized_status,
        "verificationJobStatus": "COMPLETED",
        "verificationProgress": {
            "stage": normalized_status,
            "completedDocuments": document_count,
            "totalDocuments": document_count,
            "percent": 100,
        },
        "verificationError": None,
    }


async def process_submitted_application_verification(
    application_id: str,
    database: AsyncDatabase,
    principal: dict[str, str],
    *,
    expected_status: str = "SUBMITTED",
) -> None:
    """Process bank statements and score uploaded application evidence."""
    collection = database["visaapplications"]
    try:
        claimed = await collection.update_one(
            {
                "_id": application_id,
                "status": expected_status,
                "verificationJobStatus": "QUEUED",
            },
            {
                "$set": {
                    "verificationJobStatus": "PROCESSING",
                    "verificationStatus": "VERIFYING",
                    "updatedAt": datetime.now(timezone.utc),
                }
            },
        )
        if not claimed.matched_count:
            return

        application = await collection.find_one({"_id": application_id})
        if not application:
            return
        documents = await database["documents"].find(
            {"applicationId": application_id}
        ).to_list(length=None)
        documents = [
            item
            for item in documents
            if str(item.get("status") or "").upper()
            not in {"DELETED", "REPLACED"}
        ]
        current_requirements = await database["visarequirements"].find(
            {"visaTypeId": application.get("visaTypeId"), "status": "ACTIVE"}
        ).to_list(length=None)
        requirements = application_requirements(
            application,
            current_requirements or application.get("requirementSnapshot") or [],
        )
        requirement_by_id = {
            str(item.get("requirementId") or item.get("_id") or ""): item
            for item in requirements
            if isinstance(item, dict)
        }
        tasks = set()
        for document in documents:
            requirement = requirement_by_id.get(
                str(document.get("requirementId") or ""),
                {},
            )
            if not _is_bank_requirement(requirement, document):
                continue
            if has_completed_ocr(document) or str(
                document.get("ocrStatus") or ""
            ).upper() == "NOT_REQUIRED":
                continue
            document_id = str(document.get("_id") or "")
            try:
                attempt = max(1, int(document.get("ocrAttempt") or 1))
            except (TypeError, ValueError):
                attempt = 1
            _schedule_document_ocr(document, database, attempt)
            task = _OCR_TASKS.get(document_id)
            if task:
                tasks.add(task)
            elif not has_completed_ocr(document) and str(
                document.get("ocrStatus") or ""
            ).upper() != "NOT_REQUIRED":
                await database["documents"].update_one(
                    {"_id": document_id},
                    {
                        "$set": {
                            "status": "FAILED",
                            "workflowStatus": "OCR_FAILED",
                            "ocrStatus": "OCR_FAILED",
                            "ocrError": "Document reading could not be started.",
                            "updatedAt": datetime.now(timezone.utc),
                        }
                    },
                )

        total_documents = len(documents)
        while tasks:
            _, tasks = await asyncio.wait(
                tasks,
                timeout=1,
                return_when=asyncio.FIRST_COMPLETED,
            )
            current_documents = await database["documents"].find(
                {"applicationId": application_id}
            ).to_list(length=None)
            current_documents = [
                item
                for item in current_documents
                if str(item.get("status") or "").upper()
                not in {"DELETED", "REPLACED"}
            ]
            completed = sum(
                not _is_bank_requirement(
                    requirement_by_id.get(
                        str(item.get("requirementId") or ""),
                        {},
                    ),
                    item,
                )
                or has_completed_ocr(item)
                or str(item.get("ocrStatus") or "").upper() == "NOT_REQUIRED"
                or document_workflow_status(item)
                in {"OCR_FAILED", "OCR_PARTIAL", "FAILED"}
                for item in current_documents
            )
            await _update_submission_job(
                database,
                application_id,
                verification_status="OCR_PROCESSING",
                job_status="PROCESSING",
                progress={
                    "stage": "OCR_PROCESSING",
                    "completedDocuments": completed,
                    "totalDocuments": total_documents,
                    "percent": min(
                        90,
                        10 + round(80 * completed / total_documents)
                        if total_documents
                        else 90,
                    ),
                },
            )

        documents = await database["documents"].find(
            {"applicationId": application_id}
        ).to_list(length=None)
        documents = [
            item
            for item in documents
            if str(item.get("status") or "").upper()
            not in {"DELETED", "REPLACED"}
        ]
        await _update_submission_job(
            database,
            application_id,
            verification_status="VERIFYING",
            job_status="PROCESSING",
            progress={
                "stage": "VERIFYING",
                "completedDocuments": total_documents,
                "totalDocuments": total_documents,
                "percent": 95,
            },
        )
        response = await run_verification(
            {"applicationId": application_id}, database, principal
        )
        result = json.loads(response.body.decode("utf-8"))
        if response.status_code >= 400:
            await _update_submission_job(
                database,
                application_id,
                verification_status="NEEDS_REVIEW",
                job_status="FAILED",
                progress={
                    "stage": "NEEDS_REVIEW",
                    "completedDocuments": total_documents,
                    "totalDocuments": total_documents,
                    "percent": 100,
                },
                error=str(result.get("message") or "Verification needs staff review."),
            )
            return

        verification = result.get("verification") or {}
        status = str(
            verification.get("applicationVerificationStatus")
            or verification.get("status")
            or ""
        ).upper()
        if status not in {
            "PENDING",
            "VERIFIED",
            "READY_FOR_STAFF_REVIEW",
            "NEEDS_REVIEW",
            "REJECTED",
        }:
            status = "NEEDS_REVIEW"
        await _update_submission_job(
            database,
            application_id,
            verification_status=status,
            job_status="COMPLETED",
            progress={
                "stage": status,
                "completedDocuments": total_documents,
                "totalDocuments": total_documents,
                "percent": 100,
            },
        )
    except Exception as error:
        logger.error(
            "Application verification failed: application_id=%s error_type=%s",
            application_id,
            error.__class__.__name__,
        )
        try:
            await _update_submission_job(
                database,
                application_id,
                verification_status="NEEDS_REVIEW",
                job_status="FAILED",
                progress={"stage": "NEEDS_REVIEW", "percent": 100},
                error="Automatic document verification failed. Staff review is required.",
            )
        except PyMongoError as persistence_error:
            logger.error(
                "Could not persist failed verification status: application_id=%s error_type=%s",
                application_id,
                persistence_error.__class__.__name__,
            )


async def process_application_review_verification(
    application_id: str,
    database: AsyncDatabase,
    principal: dict[str, str],
) -> None:
    await process_submitted_application_verification(
        application_id,
        database,
        principal,
        expected_status="DRAFT",
    )


@router.post("/auto", status_code=202)
async def start_application_review_verification(
    payload: dict[str, Any],
    background_tasks: BackgroundTasks,
    database: AsyncDatabase = Depends(get_mongo_database),
    principal: dict[str, str] = Depends(
        require_roles("ADMIN", "STAFF")
    ),
) -> JSONResponse:
    application_id = str(payload.get("applicationId") or "")
    if not application_id:
        return JSONResponse(
            status_code=400, content={"message": "Application ID is required"}
        )
    try:
        application = await database["visaapplications"].find_one(
            id_query(application_id)
        )
        if not application or application.get("deletedAt"):
            return JSONResponse(
                status_code=404, content={"message": "Application not found"}
            )
        owner_id = str(
            application.get("customer") or application.get("customerId") or ""
        )
        documents = await database["documents"].find(
            {"applicationId": application_id}
        ).to_list(length=None)
        customer = (
            await database["customers"].find_one(id_query(owner_id))
            if owner_id
            else {}
        ) or {}
        input_fingerprint = _review_input_fingerprint(
            application, customer, documents
        )
        if str(application.get("status") or "").upper() not in {
            "DRAFT",
            "SUBMITTED",
        }:
            return JSONResponse(
                status_code=409,
                content={"message": "This application cannot be reviewed"},
            )

        job_status = str(
            application.get("verificationJobStatus") or ""
        ).upper()
        if job_status in {"QUEUED", "PROCESSING"} or (
            job_status in {"COMPLETED", "FAILED"}
            and application.get("verificationInputFingerprint")
            == input_fingerprint
        ):
            return JSONResponse(
                status_code=202,
                content={
                    "verificationStatus": application.get("verificationStatus"),
                    "verificationJobStatus": job_status,
                    "verificationProgress": application.get("verificationProgress"),
                    "verificationError": application.get("verificationError"),
                },
            )

        now = datetime.now(timezone.utc)
        queued = await database["visaapplications"].update_one(
            {
                "_id": application["_id"],
                "status": application.get("status"),
                "verificationJobStatus": application.get("verificationJobStatus"),
            },
            {
                "$set": {
                    "verificationStatus": "VERIFYING",
                    "verificationJobStatus": "QUEUED",
                    "verificationProgress": {
                        "stage": "VERIFYING",
                        "completedDocuments": 0,
                        "totalDocuments": 0,
                        "percent": 0,
                    },
                    "verificationError": None,
                    "verificationInputFingerprint": input_fingerprint,
                    "updatedAt": now,
                }
            },
        )
        if not queued.matched_count:
            current = await database["visaapplications"].find_one(
                {"_id": application["_id"]}
            )
            current = current or {}
            return JSONResponse(
                status_code=202,
                content={
                    "verificationStatus": current.get("verificationStatus"),
                    "verificationJobStatus": current.get(
                        "verificationJobStatus", "QUEUED"
                    ),
                    "verificationProgress": current.get("verificationProgress"),
                    "verificationError": current.get("verificationError"),
                },
            )

        background_tasks.add_task(
            process_application_review_verification
            if str(application.get("status") or "").upper() == "DRAFT"
            else process_submitted_application_verification,
            application_id,
            database,
            dict(principal),
            **(
                {}
                if str(application.get("status") or "").upper() == "DRAFT"
                else {"expected_status": "SUBMITTED"}
            ),
        )
    except PyMongoError as error:
        logger.exception(
            "Could not queue application verification: %s", error.__class__.__name__
        )
        raise APIError(503, "Verification could not be started") from error

    return JSONResponse(
        status_code=202,
        content={
            "verificationStatus": "VERIFYING",
            "verificationJobStatus": "QUEUED",
            "verificationProgress": {
                "stage": "VERIFYING",
                "completedDocuments": 0,
                "totalDocuments": 0,
                "percent": 0,
            },
            "verificationError": None,
        },
    )

@router.get("/status/{application_id}")
async def get_application_verification_status(
    application_id: str,
    database: AsyncDatabase = Depends(get_mongo_database),
    _principal: dict[str, str] = Depends(get_current_principal),
) -> JSONResponse:
    try:
        application = await database["visaapplications"].find_one(
            id_query(application_id),
            {
                "verificationStatus": 1,
                "verificationJobStatus": 1,
                "verificationProgress": 1,
                "verificationError": 1,
            },
        )
    except PyMongoError as error:
        logger.exception(
            "Could not load verification job status: error_type=%s",
            error.__class__.__name__,
        )
        raise APIError(503, "Verification status is unavailable") from error

    if not application or application.get("deletedAt"):
        return JSONResponse(
            status_code=404,
            content={"message": "Application not found"},
        )

    return JSONResponse(
        content={
            "verificationStatus": application.get("verificationStatus"),
            "verificationJobStatus": application.get("verificationJobStatus"),
            "verificationProgress": application.get("verificationProgress"),
            "verificationError": application.get("verificationError"),
        },
    )
@router.get("/")
@router.get("")
async def list_verifications(
    application_id: str | None = Query(default=None, alias="applicationId"),
    database: AsyncDatabase = Depends(get_mongo_database),
    _principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF")),
) -> JSONResponse:
    try:
        records = await database["verifications"].find({}).to_list(length=None)
        if application_id:
            records = [
                item
                for item in records
                if str(item.get("applicationId") or "") == application_id
            ]
    except PyMongoError as error:
        logger.exception("Could not load verification history: %s", error.__class__.__name__)
        raise APIError(503, "Verification history is unavailable") from error

    def created_at_timestamp(item: dict[str, Any]) -> float:
        value = item.get("createdAt")
        if isinstance(value, datetime):
            timestamp = value
            if timestamp.tzinfo is None:
                timestamp = timestamp.replace(tzinfo=timezone.utc)
            return timestamp.timestamp()
        if isinstance(value, str):
            try:
                timestamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
            except ValueError:
                return float("-inf")
            if timestamp.tzinfo is None:
                timestamp = timestamp.replace(tzinfo=timezone.utc)
            return timestamp.timestamp()
        return float("-inf")

    records.sort(key=created_at_timestamp, reverse=True)
    return JSONResponse(content={"verifications": [public_document(item) for item in records]})


async def _run_profile_verification(application, applicant, requirements, documents, database, principal):
    summary=canonical_summary(application,requirements,documents)
    profile_requirement_ids = {
        str(score.get("requirementId") or "")
        for score in summary.get("requirementScores", [])
    }
    ordinary_statuses = ordinary_requirement_assessment_statuses(
        [
            requirement
            for requirement in requirements
            if str(requirement.get("requirementId") or requirement.get("_id") or "")
            in profile_requirement_ids
        ],
        documents,
        submitted=str(application.get("status") or "").upper() == "SUBMITTED",
        application_id=str(application.get("_id") or ""),
    )
    requirements_by_id = {
        str(item.get("requirementId") or item.get("_id") or ""): item
        for item in requirements
        if isinstance(item, dict)
    }
    for score in summary.get("requirementScores", []):
        requirement_id = str(score.get("requirementId") or "")
        if requirement_id in ordinary_statuses:
            score["status"] = ordinary_statuses[requirement_id]
    summary["verifiedOrdinaryDocuments"] = sum(
        1
        for document in documents
        if ordinary_statuses.get(
            str(document.get("requirementId") or document.get("requirement") or "")
        )
        == "VERIFIED"
        and requirement_matches_applicant(
            requirements_by_id.get(
                str(document.get("requirementId") or document.get("requirement") or ""),
                {},
            ),
            document,
        )
    )
    summary["totalOrdinaryRequirements"] = len(ordinary_statuses)
    now=datetime.now(timezone.utc)
    complete=bool(summary.get("complete")) and not summary.get("gates")
    status="READY_FOR_STAFF_REVIEW" if complete else str(summary.get("status") or "NEEDS_REVIEW")
    checks=[]
    for item in summary.get("requirementScores",[]):
        item_status=str(item.get("status") or "NEEDS_REVIEW").upper()
        checks.append({**item,"requirementName":item.get("name") or item.get("requirementName") or "Requirement",
                       "status":"PASS" if item_status == "PASS" else item_status,
                       "explanationEn":item.get("reason") or item.get("explanation") or "See the immutable evidence policy ledger."})
    def public_bank_analysis(document):
        fields = document.get("extractedFields")
        account_number = (
            fields.get("accountNumber") or fields.get("accountNo")
            if isinstance(fields, dict)
            else None
        )
        return redact_sensitive_data(
            document.get("bankStatementAnalysis") or {},
            {str(account_number)} if account_number else set(),
        )

    for check in checks:
        requirement_id = str(check.get("requirementId") or "")
        requirement = requirements_by_id.get(requirement_id, {})
        requirement_name = str(requirement.get("name") or "").casefold()
        requirement_code = str(
            requirement.get("code") or requirement.get("requirementCode") or ""
        ).casefold().replace("-", "_").replace(" ", "_")
        if not (
            str(requirement.get("documentType") or "").upper() == "BANK_STATEMENT"
            or requirement_code == "bank_statement"
            or "bank statement" in requirement_name
        ):
            continue
        attached = [
            item
            for item in documents
            if str(item.get("requirementId") or "") == requirement_id
            and str(item.get("status") or "").upper()
            not in {"DELETED", "REPLACED"}
            and requirement_matches_applicant(requirement, item)
        ]
        check["bankStatements"] = [
            {
                "documentId": str(item.get("_id") or ""),
                "documentReference": item.get("documentReference")
                or f"DOC-{str(item.get('_id') or '').replace('-', '')[:12].upper()}",
                "analysis": public_bank_analysis(item),
            }
            for item in attached
            if isinstance(item.get("bankStatementAnalysis"), dict)
        ]
        check["bankStatementRequirementChecks"] = [
            item["bankStatementRequirementValidation"]
            for item in attached
            if isinstance(item.get("bankStatementRequirementValidation"), dict)
        ]
    verification={"_id":str(uuid4()),"applicationId":str(application["_id"]),"verificationMethod":"EVIDENCE_PROFILE",
                  **summary,"status":status,"scoringVersion":"evidence-v3","policyVersionId":application.get("policyVersionId"),
                  "results":checks,"createdAt":now,"updatedAt":now,"bankStatementAnalysisStatus":"SEE_ABA_REVIEW"}
    application_status = application_verification_status(
        application,
        documents,
        verification,
        requirements,
    )
    verification["applicationVerificationStatus"] = application_status
    fingerprint=prediction_fingerprint(application,applicant,requirements,documents)
    verification["assessmentContextFingerprint"] = fingerprint
    # Compare-and-set the evidence revision after the calculation so another
    # concurrent review or replacement cannot be finalized by this stale job.
    original_updated=application.get("updatedAt")
    query={"_id":application["_id"]}
    if original_updated is not None:query["updatedAt"]=original_updated
    changed=application.get("assessmentInputFingerprint")!=fingerprint
    update={"evidenceAssessment":summary,"documentAssessmentScore":summary.get("documentAssessmentScore"),
            "confirmedReadinessPoints":summary.get("confirmedReadinessPoints"),"documentReadiness":summary.get("documentReadiness"),
            "verificationPercentage":summary.get("verificationPercentage",0),"submissionCompleteness":summary.get("submissionCompleteness",0),
            "documentProcessingStatus":summary.get("documentProcessingStatus",status),"assessmentInputFingerprint":fingerprint,
            "assessmentStatus":"READY_FOR_STAFF_REVIEW" if complete else status,"verificationMetricsCurrent":summary.get("processingDocuments",0)==0,
            "ordinaryRequirementAssessmentCurrent": True,
            "predictionStatus":"STALE" if changed and application.get("predictionStatus")=="COMPLETED" else application.get("predictionStatus","UNAVAILABLE"),
            "updatedAt":now}
    update.update(
        _submission_verification_fields(application, application_status, len(documents))
    )
    if changed and application.get("predictionStatus")=="COMPLETED":update.update(approvalProbability=None,rejectionProbability=None,approvalProbabilityNormalized=None,rejectionProbabilityNormalized=None,predictionMessage="Evidence verification changed. Recalculate prediction.")
    try:
        result=await database["visaapplications"].update_one(query,{"$set":update})
        if not result.matched_count:return JSONResponse(status_code=409,content={"message":"Application changed during verification; recalculate."})
        await database["verifications"].insert_one(verification)
        await _audit(database,principal["id"],"evidence_profile_assessed",{"application_id":str(application["_id"]),"policy_version_id":application.get("policyVersionId"),"input_fingerprint":fingerprint})
    except PyMongoError as error:
        raise APIError(503,"Evidence assessment could not be persisted") from error
    return JSONResponse(content={"verification":public_document(verification)})


@router.post("/run")
async def run_verification(
    payload: dict[str, Any],
    database: AsyncDatabase = Depends(get_mongo_database),
    principal: dict[str, str] = Depends(
        require_roles("ADMIN", "STAFF")
    ),
) -> JSONResponse:
    application_id = str(payload.get("applicationId") or "")
    if not application_id:
        return JSONResponse(status_code=400, content={"message": "Application ID is required"})
    supplied_exceptions = payload.get("notApplicableRequirements") or {}
    if not isinstance(supplied_exceptions, dict) or any(
        not isinstance(reason, str) for reason in supplied_exceptions.values()
    ):
        return JSONResponse(
            status_code=400,
            content={"message": "Conditional requirement exceptions must include text reasons"},
        )
    exceptions = {
        str(requirement_id): reason.strip()
        for requirement_id, reason in supplied_exceptions.items()
        if reason.strip()
    }
    try:
        application = await database["visaapplications"].find_one(id_query(application_id))
        if not application:
            return JSONResponse(status_code=404, content={"message": "Application not found"})
        owner_id = str(
            application.get("customer") or application.get("customerId") or ""
        )
        live_requirements = await database["visarequirements"].find(
            {"visaTypeId": application.get("visaTypeId"), "status": "ACTIVE"}
        ).to_list(length=None)
        snapshots = application_requirements(
            application,
            live_requirements or application.get("requirementSnapshot") or [],
        )
        selected_requirement_ids = applicable_requirement_ids(
            application,
            snapshots,
        )
        required_requirement_ids = {
            str(requirement.get("requirementId") or requirement.get("_id") or "")
            for requirement in snapshots
            if requirement.get("required", True)
            and str(
                requirement.get("requirementId") or requirement.get("_id") or ""
            )
            in selected_requirement_ids
        }
        documents = await database["documents"].find(
            {
                "applicationId": str(application["_id"]),
                "status": {"$nin": ["DELETED", "REPLACED"]},
            }
        ).to_list(length=None)
        documents = [
            item
            for item in documents
            if item.get("status") not in {"DELETED", "REPLACED"}
        ]
        applicant = (
            await database["customers"].find_one(id_query(owner_id))
            if owner_id
            else {}
        ) or {}
        if application.get("status") in {"VERIFIED", "REJECTED"}:
            receipt=application.get("verificationReport") or {}
            stored=receipt.get("assessmentContextFingerprint") or application.get("receiptInputFingerprint")
            current=prediction_fingerprint(application,applicant,snapshots,documents)
            if not application.get("receiptNumber") or stored==current or principal["role"] not in {"ADMIN","STAFF"}:
                return JSONResponse(status_code=409,content={"message":"Current finalized assessments cannot be re-verified. Staff may reassess a case after its evidence or policy changes."})
        requirement_by_id = {
            str(item.get("requirementId") or item.get("_id") or ""): item
            for item in snapshots
            if isinstance(item, dict)
        }
        for document in documents:
            requirement = requirement_by_id.get(
                str(document.get("requirementId") or ""),
                {},
            )
            if (
                str(document.get("requirementId") or "")
                in selected_requirement_ids
                and has_completed_ocr(document)
                and _is_bank_requirement(requirement, document)
            ):
                await _persist_initial_bank_statement_analysis(
                    document,
                    database,
                )
        documents = await database["documents"].find(
            {
                "applicationId": str(application["_id"]),
                "status": {"$nin": ["DELETED", "REPLACED"]},
            }
        ).to_list(length=None)
        documents = [
            item
            for item in documents
            if item.get("status") not in {"DELETED", "REPLACED"}
        ]
        requirement_by_id = {
            str(item.get("requirementId") or item.get("_id") or ""): item
            for item in snapshots
            if isinstance(item, dict)
        }
        for document in documents:
            requirement = requirement_by_id.get(
                str(document.get("requirementId") or ""), {}
            )
            if (
                str(document.get("requirementId") or "")
                in selected_requirement_ids
                and _is_bank_requirement(requirement, document)
                and has_completed_ocr(document)
            ):
                await _persist_bank_statement_requirement_validation(
                    application,
                    document,
                    requirement,
                    database,
                )
    except PyMongoError as error:
        logger.exception("Could not load verification inputs: %s", error.__class__.__name__)
        raise APIError(503, "Verification could not be completed") from error

    if policy_snapshot(application):
        if exceptions:
            return JSONResponse(status_code=409,content={"message":"Published evidence profiles require a reviewed replacement profile or predefined alternative; free-form exceptions cannot shrink the 100-point budget."})
        return await _run_profile_verification(application, applicant, snapshots, documents, database, principal)

    checks: list[dict[str, Any]] = []
    requirement_by_id = {
        str(item.get("requirementId") or item.get("_id") or ""): item
        for item in snapshots
        if isinstance(item, dict)
    }
    documents_requiring_ocr = [
        item
        for item in documents
        if item.get("status") not in {"DELETED", "REPLACED"}
        and str(item.get("requirementId") or "") in required_requirement_ids
        and _is_bank_requirement(
            requirement_by_id.get(str(item.get("requirementId") or "")),
            item,
        )
        and not has_completed_ocr(item)
        and str(item.get("ocrStatus") or "").upper()
        not in {"OCR_FAILED", "OCR_PARTIAL"}
        and str(item.get("status") or "").upper() != "FAILED"
    ]
    if documents_requiring_ocr:
        filenames = [
            str(item.get("fileName") or "Uploaded document")
            for item in documents_requiring_ocr
        ]
        return JSONResponse(
            status_code=409,
            content={
                "message": (
                    "Document reading is incomplete for: "
                    f"{', '.join(filenames)}. Wait for OCR to finish or retry failed "
                    "documents before verification."
                )
            },
        )
    valid_exceptions = {
        str(requirement.get("requirementId")): exceptions[str(requirement.get("requirementId"))]
        for requirement in snapshots
        if requirement.get("conditional")
        and str(requirement.get("requirementId")) in exceptions
        and str(requirement.get("requirementId")) in selected_requirement_ids
    }
    applicable_documents = (
        [
            item
            for item in documents
            if str(
                item.get("requirementId") or item.get("requirement") or ""
            )
            in selected_requirement_ids
        ]
        if isinstance(application.get("applicableRequirementIds"), list)
        else documents
    )
    document_summary = canonical_summary(
        application,
        snapshots,
        applicable_documents,
        set(valid_exceptions),
    )
    requirement_by_id = {
        str(item.get("requirementId") or item.get("_id") or ""): item
        for item in snapshots
        if isinstance(item, dict)
    }
    bank_analyses_by_requirement: dict[str, list[dict[str, Any]]] = {}
    for document in applicable_documents:
        requirement_id = str(document.get("requirementId") or "")
        requirement = requirement_by_id.get(requirement_id, {})
        if not requirement_matches_applicant(requirement, document):
            continue
        if not _is_bank_requirement(requirement, document):
            continue
        fields = document.get("extractedFields")
        fields = fields if isinstance(fields, dict) else {}
        account_number = fields.get("accountNumber") or fields.get("accountNo")
        analysis = document.get("bankStatementAnalysis")
        if not isinstance(analysis, dict):
            continue
        analysis_for_report = {
            **analysis,
            "documentInformation": {
            "documentId": str(document.get("_id") or ""),
            "fileName": document.get("fileName"),
            "ocrPageCount": document.get("ocrTotalPages") or 0,
            "transactionPageCount": None,
            },
            "ocrProcessingSummary": {
            "status": str(document.get("ocrStatus") or "OCR_COMPLETED").upper(),
            "pagesProcessed": document.get("ocrPagesProcessed") or 0,
            "totalPages": document.get("ocrTotalPages") or 0,
            "failedPages": document.get("ocrFailedPages") or [],
            "confidence": document.get("ocrConfidence"),
            },
        }
        analysis = redact_sensitive_data(
            analysis_for_report,
            {str(account_number)} if account_number else set(),
        )
        bank_analyses_by_requirement.setdefault(requirement_id, []).append(
            {
                "documentId": str(document.get("_id") or ""),
                "documentReference": document.get("documentReference")
                or f"DOC-{str(document.get('_id') or '').replace('-', '')[:12].upper()}",
                "analysis": analysis,
            }
        )

    scoring = document_summary
    ordinary_statuses = ordinary_requirement_assessment_statuses(
        [
            requirement
            for requirement in snapshots
            if str(requirement.get("requirementId") or requirement.get("_id") or "")
            in selected_requirement_ids
            and str(requirement.get("requirementId") or requirement.get("_id") or "")
            not in valid_exceptions
        ],
        applicable_documents,
        submitted=str(application.get("status") or "").upper() == "SUBMITTED",
        application_id=str(application.get("_id") or ""),
    )
    for score in scoring["requirementScores"]:
        requirement_id = str(score.get("requirementId") or "")
        if requirement_id in ordinary_statuses:
            score["status"] = ordinary_statuses[requirement_id]
    document_summary["verifiedOrdinaryDocuments"] = sum(
        1
        for document in applicable_documents
        if ordinary_statuses.get(
            str(document.get("requirementId") or document.get("requirement") or "")
        )
        == "VERIFIED"
        and requirement_matches_applicant(
            requirement_by_id.get(
                str(document.get("requirementId") or document.get("requirement") or ""),
                {},
            ),
            document,
        )
    )
    document_summary["totalOrdinaryRequirements"] = len(ordinary_statuses)
    applicable_weight = scoring["maximumPoints"]
    applicable_requirements = [
        requirement
        for requirement in snapshots
        if requirement.get("required", True)
        and str(requirement.get("requirementId")) not in valid_exceptions
        and str(requirement.get("requirementId")) in selected_requirement_ids
    ]
    earned_weight = scoring["earnedPoints"]
    passed_requirements = scoring["verifiedRequiredDocuments"]
    pending_required_documents = False
    for requirement in snapshots:
        requirement_id = str(requirement.get("requirementId") or "")
        if requirement_id not in selected_requirement_ids:
            continue
        if requirement_id in valid_exceptions:
            reason = valid_exceptions[requirement_id]
            checks.append(
                {
                    "requirementId": requirement_id,
                    "requirementName": requirement.get("name", "Requirement"),
                    "conditional": True,
                    "required": False,
                    "status": "NOT_APPLICABLE",
                    "scoreWeightPercent": requirement.get("weight", 0),
                    "explanationEn": reason,
                    "explanationKh": reason,
                    "documentIds": [],
                }
            )
            continue
        attached = [
            item
            for item in applicable_documents
            if str(item.get("requirementId")) == requirement_id
            and item.get("status") not in {"DELETED", "REPLACED"}
            and requirement_matches_applicant(requirement, item)
        ]
        required = bool(requirement.get("required", True))
        is_bank_statement_requirement = _is_bank_requirement(
            requirement,
            attached[0] if attached else {},
        )
        if not attached:
            result_status = ordinary_statuses.get(
                requirement_id,
                "MISSING" if required else "NOT_APPLICABLE",
            )
            explanation = (
                "Required document has not been uploaded."
                if required
                else "Optional document was not submitted."
            )
        elif not is_bank_statement_requirement:
            result_status = ordinary_statuses.get(requirement_id, "UPLOADED")
            explanation = (
                "Document upload and requirement completeness assessed; contents "
                "and authenticity were not validated."
                if result_status == "VERIFIED"
                else "Document uploaded as evidence; ordinary document contents are not analyzed."
            )
        elif any(str(item.get("status") or "").upper() == "VERIFIED" for item in attached):
            result_status = "PASS"
            explanation = (
                "Bank Statement checks passed. This does not establish document authenticity."
            )
        elif any(
            str(item.get("status") or "").upper() == "REJECTED"
            for item in attached
        ):
            result_status = "FAIL"
            explanation = "The document failed a defined mandatory automated requirement."
        elif any(
            str(item.get("status") or "").upper()
            in {"NEEDS_REVIEW", "SUSPICIOUS"}
            for item in attached
        ):
            result_status = "NEEDS_REVIEW"
            explanation = "Automated checks found information that conflicts or requires caution."
        elif any(
            str(item.get("status") or "").upper() == "INSUFFICIENT_DATA"
            for item in attached
        ):
            result_status = "INSUFFICIENT_DATA"
            explanation = "Automated checks could not reach a reliable result from the extracted evidence."
        else:
            result_status = "INSUFFICIENT_DATA"
            explanation = "No persisted automated verification result is available for this document."
            if required:
                pending_required_documents = True
        if is_bank_statement_requirement and required and any(
            str(item.get("status") or "").upper()
            not in {
                "VERIFIED",
                "REJECTED",
                "NEEDS_REVIEW",
                "SUSPICIOUS",
                "FAILED",
                "INSUFFICIENT_DATA",
            }
            for item in attached
        ):
            pending_required_documents = True
        bank_statements = bank_analyses_by_requirement.get(requirement_id, [])
        bank_statement_requirement_checks = []
        if is_bank_statement_requirement:
            for document in attached:
                configured_assessment = evaluate_document_configuration(
                    requirement,
                    document.get("extractedFields"),
                    document.get("bankStatementAnalysis"),
                )
                configured_assessment = (
                    document.get("bankStatementRequirementValidation")
                    or configured_assessment
                )
                bank_statement_requirement_checks.append(
                    {
                        "documentId": str(document.get("_id") or ""),
                        "applicationId": str(application.get("_id") or ""),
                        "documentReference": document.get("documentReference")
                        or f"DOC-{str(document.get('_id') or '').replace('-', '')[:12].upper()}",
                        **(
                            configured_assessment
                            if configured_assessment is not None
                            else {
                                "status": "NOT_CONFIGURED",
                                "reason": (
                                    "This VISA code has no complete saved "
                                    "Bank Statement period and balance configuration."
                                ),
                            }
                        ),
                    }
                )
        if is_bank_statement_requirement:
            configured_statuses = {
                item.get("status") for item in bank_statement_requirement_checks
            }
            failed_analysis = "FAIL" in configured_statuses
            below_minimum_analysis = False
            incomplete_analysis = bool(
                {"INSUFFICIENT_DATA", "NOT_CONFIGURED"} & configured_statuses
            )
            if failed_analysis:
                result_status = "FAIL"
            elif incomplete_analysis and required:
                result_status = "INSUFFICIENT_DATA"
                pending_required_documents = True
            elif required and not attached:
                result_status = "INSUFFICIENT_DATA"
                explanation = (
                    "Bank statement verification data is unavailable; "
                    "a persisted analysis is required."
                )
                pending_required_documents = True
            if incomplete_analysis:
                explanation += (
                    " The configured VISA bank-statement requirement could not "
                    "be confirmed from the available evidence or configuration."
                )
            elif failed_analysis:
                explanation += " The configured bank-statement requirement was not met."
            elif configured_statuses and configured_statuses == {"PASS"}:
                explanation += (
                    " The configured statement-period and minimum-balance "
                    "requirements are met; authenticity is not confirmed."
                )
        else:
            failed_analysis = False
            below_minimum_analysis = False
            incomplete_analysis = False
        checks.append(
            {
                "requirementId": requirement_id,
                "requirementName": requirement.get("name", "Requirement"),
                "conditional": bool(requirement.get("conditional", False)),
                "required": required,
                "status": result_status,
                "scoreWeightPercent": requirement.get("weight", 0),
                "explanationEn": explanation,
                "explanationKh": explanation,
                "documentIds": [str(item["_id"]) for item in attached],
                "documentStatuses": [
                    {
                        "documentId": str(item.get("_id") or ""),
                        "status": str(item.get("status") or "UNKNOWN").upper(),
                        **(
                            {"assessmentStatus": ordinary_statuses[requirement_id]}
                            if requirement_id in ordinary_statuses
                            else {}
                        ),
                        "ocrStatus": str(item.get("ocrStatus") or "UNAVAILABLE").upper(),
                    }
                    for item in attached
                ],
                "bankStatements": bank_statements,
                "bankStatementRequirementChecks": bank_statement_requirement_checks,
                "bankFinancialRequirementStatus": (
                    "FAIL"
                    if failed_analysis
                    else "INSUFFICIENT_DATA"
                    if incomplete_analysis
                    else "BELOW_MINIMUM"
                    if below_minimum_analysis
                    else "PASS"
                    if bank_statements or bank_statement_requirement_checks
                    else None
                ),
            }
        )

    completeness = scoring["documentAssessmentScore"]
    # Requirement weights are points, not percentages.  The UI needs the
    # normalized share as well as the raw points so a configuration totalling
    # (for example) 105 points is never presented as "105%".
    requirement_scores_by_id = {
        str(item.get("requirementId") or ""): item
        for item in scoring["requirementScores"]
    }
    for check in checks:
        score = requirement_scores_by_id.get(str(check.get("requirementId") or ""), {})
        configured_points = float(score.get("configuredPoints") or 0)
        earned_points = float(score.get("earnedPoints") or 0)
        counted_in_total = bool(score.get("countedInTotal", True))
        check["configuredPoints"] = round(configured_points, 2)
        check["earnedPoints"] = round(earned_points, 2)
        check["scoreWeightPercent"] = (
            round(100 * configured_points / applicable_weight, 2)
            if applicable_weight and counted_in_total
            else 0
        )
        check["earnedPercentage"] = (
            round(100 * earned_points / applicable_weight, 2)
            if applicable_weight and counted_in_total
            else 0
        )
    verification_percentage = (
        round(100 * passed_requirements / len(applicable_requirements), 2)
        if applicable_requirements
        else 0
    )
    document_summary["verificationPercentage"] = verification_percentage
    document_summary["documentReadiness"] = completeness
    blocking_checks = [item for item in checks if item.get("required", True)]
    if any(item["status"] == "MISSING" for item in blocking_checks):
        overall_status = "INSUFFICIENT_DATA"
    elif any(item["status"] == "FAIL" for item in blocking_checks):
        overall_status = "REJECTED"
    elif any(
        item["status"] in {"NEEDS_REVIEW", "SUSPICIOUS"}
        for item in blocking_checks
    ):
        overall_status = "NEEDS_REVIEW"
    elif any(
        item.get("bankFinancialRequirementStatus")
        in {"FAIL", "INSUFFICIENT_DATA"}
        for item in blocking_checks
    ):
        overall_status = (
            "REJECTED"
            if any(
                item.get("bankFinancialRequirementStatus") == "FAIL"
                for item in blocking_checks
            )
            else "INSUFFICIENT_DATA"
        )
    elif pending_required_documents:
        overall_status = "INSUFFICIENT_DATA"
    else:
        overall_status = "READY_FOR_STAFF_REVIEW"
    now = datetime.now(timezone.utc)
    application_status = application_verification_status(
        application,
        documents,
        {"results": checks},
        snapshots,
    )
    verification = {
        "_id": str(uuid4()),
        "applicationId": str(application["_id"]),
        "verificationMethod": "REQUIREMENT_COMPLETENESS",
        "status": overall_status,
        "completenessScore": completeness,
        "totalPoints": applicable_weight,
        "earnedPoints": earned_weight,
        "verificationPercentage": verification_percentage,
        "bankStatementAnalysisStatus": (
            "FAIL"
            if any(
                item.get("bankFinancialRequirementStatus") == "FAIL"
                for item in checks
            )
            else "INSUFFICIENT_DATA"
            if any(
                item.get("bankFinancialRequirementStatus")
                == "INSUFFICIENT_DATA"
                for item in checks
            )
            else "BELOW_MINIMUM"
            if any(
                item.get("bankFinancialRequirementStatus")
                == "BELOW_MINIMUM"
                for item in checks
            )
            else "PASS"
            if bank_analyses_by_requirement
            else "NOT_AVAILABLE"
        ),
        **document_summary,
        "status": overall_status,
        "applicationVerificationStatus": application_status,
        "maximumPoints": scoring["maximumPoints"],
        "earnedPoints": scoring["earnedPoints"],
        "requirementScores": scoring["requirementScores"],
        "lastCalculationAt": now,
        "scoringVersion": "document-requirements-v2",
        "policyVersion": max(
            (item.get("policyVersion") for item in snapshots if item.get("policyVersion")),
            default=None,
        ),
        "results": checks,
        "createdAt": now,
        "updatedAt": now,
    }

    try:
        lock_result = await database["visaapplications"].update_one(
            {
                "_id": application["_id"],
                "verificationInProgress": {"$ne": True},
            },
            {"$set": {"verificationInProgress": True}},
        )
    except PyMongoError as error:
        logger.exception("Could not start verification: %s", error.__class__.__name__)
        raise APIError(503, "Verification could not be started") from error
    if not lock_result.matched_count:
        return JSONResponse(
            status_code=409,
            content={"message": "Verification is already in progress"},
        )
    try:
        await database["verifications"].insert_one(verification)
        for requirement_analyses in bank_analyses_by_requirement.values():
            for entry in requirement_analyses:
                await _audit(
                    database,
                    principal["id"],
                    "application_bank_statement_analyzed",
                    {
                        "application_id": str(application["_id"]),
                        "document_id": entry["documentId"],
                        "status": entry["analysis"]["financialRequirementStatus"],
                    },
                )
        await database["visaapplications"].update_one(
            {"_id": application["_id"]},
            {
                "$set": {
                    "completenessScore": completeness,
                    "verificationPercentage": verification_percentage,
                    "submissionCompleteness": document_summary["submissionCompleteness"],
                    "documentReadiness": completeness,
                    "verificationMetricsCurrent": True,
                    "ordinaryRequirementAssessmentCurrent": True,
                    "documentProcessingStatus": document_summary[
                        "documentProcessingStatus"
                    ],
                    "ocrProgress": document_summary["ocrProgress"],
                    "bankStatementAnalysisStatus": verification[
                        "bankStatementAnalysisStatus"
                    ],
                    **_submission_verification_fields(
                        application, application_status, len(documents)
                    ),
                    "updatedAt": now,
                }
            },
        )
    except PyMongoError as error:
        logger.exception("Could not save verification result: %s", error.__class__.__name__)
        raise APIError(503, "Verification result could not be saved") from error
    finally:
        try:
            await database["visaapplications"].update_one(
                {"_id": application["_id"]},
                {"$unset": {"verificationInProgress": ""}},
            )
        except PyMongoError:
            logger.exception(
                "Could not release verification lock: application_id=%s",
                application_id,
            )
    return JSONResponse(content={"verification": public_document(verification)})


@router.put("/{document_id}")
async def update_document_verification(
    document_id: str,
    payload: dict[str, Any],
    database: AsyncDatabase = Depends(get_mongo_database),
    principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF")),
) -> JSONResponse:
    return await review_document(document_id, payload, database, principal)
