from __future__ import annotations

import json
import asyncio
import hashlib
import logging
import math
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx
from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, UploadFile
from fastapi.responses import JSONResponse, Response
from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import PyMongoError

from ..core.config import BANK_STATEMENT_MAX_FILE_SIZE, PROJECT_ROOT, settings
from ..core.errors import APIError
from ..services.business_rules import (
    DEFAULT_RULE_POLICY,
    evaluate_business_rules,
    validate_rule_policy,
)
from ..services.financial_analysis import calculate_financial_analysis
from ..services.aba_integration import (analyze_aba_pdf, aba_to_legacy_ocr, apply_correction, reviewed_analysis, decrypted_render_bytes)
from ..services.assessment_context import (
    application_requirements,
    bank_statement_analysis_input_fingerprint,
    bank_statement_scoring_policy,
    bank_statement_scoring_context,
)
from ..services.bank_statement_scoring import (
    _BANK_FIELD_ALIASES,
    SOURCE_UNVERIFIED_PENALTY_POINTS,
    _transaction_identity,
    REQUIRED_BANK_FIELDS,
    analyze_bank_statement as score_bank_statement,
    calculate_document_verification_score,
    normalize_bank_fields,
)
from ..services.document_metrics import bank_requirement_points
from ..services.document_processing_policy import is_bank_statement_requirement
from ..services.readiness_scoring import calculate_bank_score_assessment
from ..services.source_review_aggregation import (
    has_supported_source_review_flags,
    source_review_progress,
    source_review_tab_counts,
)
from .dependencies import get_mongo_database, require_roles
from .mongo_helpers import id_query, public_document

logger = logging.getLogger(__name__)
router = APIRouter()

_PRIVATE_DIR = PROJECT_ROOT / "backend" / "storage" / "private"
_SOURCE_REVIEW_CATEGORIES = {
    "SALARY": "Salary / ប្រាក់ខែ",
    "BUSINESS_INCOME": "Business Income / ចំណូលអាជីវកម្ម",
    "FAMILY_SUPPORT": "Family Support / គ្រួសារជួយ",
    "PERSONAL_SAVINGS": "Personal Savings / ប្រាក់សន្សំ",
    "OTHER": "Other / ផ្សេងៗ",
    "UNKNOWN": "Unknown / មិនដឹងប្រភពច្បាស់លាស់",
}
_SIGNATURES = {
    ".pdf": b"%PDF-",
    ".jpg": b"\xff\xd8\xff",
    ".jpeg": b"\xff\xd8\xff",
    ".png": b"\x89PNG\r\n\x1a\n",
}
_LOW_CONFIDENCE_THRESHOLD = 0.65
_DISCLAIMER = (
    "OCR and field-completeness results are for document review only. "
    "They do not predict visa approval or verify document authenticity."
)


def _financial_features(fields: dict[str, Any], transactions: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "currency": fields.get("currency"),
        "opening_balance": fields.get("openingBalance"),
        "closing_balance": fields.get("closingBalance"),
        "deposits": fields.get("deposits"),
        "withdrawals": fields.get("withdrawals"),
        "average_balance": fields.get("averageBalance"),
        "transaction_count": len(transactions),
    }


def _case_context(value: dict[str, Any]) -> dict[str, Any]:
    allowed = {
        "destination_country",
        "nationality",
        "citizenship",
        "has_overstay_history",
        "passport_expiry_date",
        "passportExpiryDate",
        "previous_visa_denials",
        "employment_letter",
        "business_evidence",
        "ties_to_cambodia",
        "fixed_deposit",
        "sponsor_support",
        "travel_history_count",
        "age",
        "gender",
        "first_time_traveller",
        "marital_status",
    }
    context = {key: value[key] for key in allowed if key in value}
    documents = value.get("documents")
    if isinstance(documents, list):
        context["documents"] = [
            {
                key: item[key]
                for key in ("type", "code", "status")
                if key in item and isinstance(item[key], (str, int, bool))
            }
            for item in documents[:100]
            if isinstance(item, dict)
        ]
    return context


def _mask_account_number(value: Any) -> str:
    normalized = re.sub(r"[^A-Za-z0-9]", "", str(value or ""))
    if len(normalized) <= 4:
        return "****"
    return f"{'*' * min(8, len(normalized) - 4)}{normalized[-4:]}"


def _account_number_from(record: dict[str, Any]) -> Any:
    extracted = record.get("result", {}).get("extracted", {})
    if not isinstance(extracted, dict):
        return None
    return extracted.get("accountNumber") or extracted.get("accountNo")


def _public_analysis(value: Any, account_numbers: set[str] | None = None) -> Any:
    known_numbers = account_numbers or set()
    if isinstance(value, dict):
        result = {}
        for key, item in value.items():
            normalized_key = re.sub(r"[^a-z]", "", str(key).casefold())
            if normalized_key in {"accountnumber", "accountno"} and item:
                result[key] = _mask_account_number(item)
            else:
                result[key] = _public_analysis(item, known_numbers)
        return result
    if isinstance(value, list):
        return [_public_analysis(item, known_numbers) for item in value]
    if isinstance(value, str):
        sanitized = value
        for account_number in known_numbers:
            compact = re.sub(r"[^A-Za-z0-9]", "", account_number)
            if len(compact) < 5:
                continue
            variants = {account_number, compact}
            variants.add(" ".join(compact))
            for variant in variants:
                if variant:
                    sanitized = re.sub(
                        re.escape(variant),
                        _mask_account_number(compact),
                        sanitized,
                        flags=re.IGNORECASE,
                    )
        return re.sub(
            r"(?im)(account\s*(?:number|no\.?|#)\s*[:#-]?\s*)([A-Z0-9][A-Z0-9 -]{3,})",
            lambda match: match.group(1) + _mask_account_number(match.group(2)),
            sanitized,
        )
    return value


def _build_result(
    ocr: dict[str, Any],
    applicant_context: dict[str, Any] | None = None,
    policy: dict[str, Any] | None = None,
    applicant_name: str = "",
    document_id: str | None = None,
) -> dict[str, Any]:
    fields = normalize_bank_fields(ocr.get("fields"))
    transactions = fields.get("transactionHistory")
    if not isinstance(transactions, list):
        transactions = []
    metrics = ocr.get("metrics") if isinstance(ocr.get("metrics"), dict) else {}
    failed_pages = ocr.get("failed_pages") or []
    ocr_incomplete = (
        str(ocr.get("status") or "").lower() == "partial"
        or str(ocr.get("status") or "").lower() == "failed"
        or bool(failed_pages)
        or metrics.get("status") == "OCR_PARTIAL"
    )
    if ocr_incomplete:
        required_fields = calculate_document_verification_score({})["missing_fields"]
        present_fields = [
            name for name in required_fields if fields.get(name) not in (None, "", [])
        ]
        missing_fields = [
            name for name in required_fields if name not in present_fields
        ]
        verification = {
            "document_verification_score": None,
            "score_type": "document_field_completeness",
            "required_fields": len(required_fields),
            "extracted_fields": len(present_fields),
            "missing_fields": missing_fields,
            "basis": (
                "Unavailable because OCR did not successfully process every page."
            ),
            "score_available": False,
        }
    else:
        verification = calculate_document_verification_score(fields)
    confidence = ocr.get("confidence")
    try:
        numeric_confidence = float(confidence)
    except (TypeError, ValueError):
        numeric_confidence = None
    if numeric_confidence is not None and not math.isfinite(numeric_confidence):
        numeric_confidence = None
    reported_confidence = None if metrics.get("source") == "ABA_NATIVE_LOCAL" else numeric_confidence
    warnings = list(ocr.get("warnings") or [])
    if ocr_incomplete:
        failed_page_numbers = [
            str(item.get("page"))
            for item in failed_pages
            if isinstance(item, dict) and item.get("page") is not None
        ]
        warnings.append(
            "OCR is incomplete; no final bank-statement verification score was generated."
            + (
                f" Failed page(s): {', '.join(failed_page_numbers)}."
                if failed_page_numbers
                else ""
            )
        )
    if metrics.get("source") == "ABA_NATIVE_LOCAL":
        warnings.append("No numeric OCR confidence was assigned to native/local ABA extraction; inspect its source and reconciliation checks.")
    elif numeric_confidence is not None and numeric_confidence < _LOW_CONFIDENCE_THRESHOLD:
        warnings.append("OCR confidence is low; verify extracted values against the original statement.")

    financial_assessment = {
        "status": (
            "manual_review"
            if ocr_incomplete
            or verification["missing_fields"]
            or (
                numeric_confidence is not None
                and numeric_confidence < _LOW_CONFIDENCE_THRESHOLD
            )
            else "extracted"
        ),
        "missing_fields": verification["missing_fields"],
        "warnings": warnings,
        "authenticity_verified": False,
    }
    ml_assessment = {
        "status": "unavailable",
        "reason": "No validated visa outcome model is configured.",
    }
    extracted = {
        **fields,
        "transactionHistory": transactions,
        "rawText": str(ocr.get("extracted_text") or ""),
        "confidence": reported_confidence,
        "pages": ocr.get("pages") or [],
        "metrics": metrics,
        "failed_pages": failed_pages,
    }
    score = {
        **verification,
        "ocr_confidence": reported_confidence,
    }
    if ocr_incomplete:
        score["status"] = "OCR_PARTIAL"
    active_policy = validate_rule_policy(policy or DEFAULT_RULE_POLICY)
    financial_analysis = calculate_financial_analysis(
        fields,
        transactions,
        active_policy["financial_scoring"],
    )
    if ocr_incomplete:
        financial_analysis = {
            **financial_analysis,
            "financial_score": None,
            "status": "manual_review",
            "human_review_required": True,
        }
    business_rules = evaluate_business_rules(
        applicant_context or {},
        financial_analysis,
        active_policy,
    )
    bank_score_config = dict(active_policy["bank_statement_scoring"])
    bank_statement_analysis = score_bank_statement(
        fields,
        raw_text=str(ocr.get("extracted_text") or ""),
        applicant_name=applicant_name or str(
            (applicant_context or {}).get("full_name")
            or (applicant_context or {}).get("fullName")
            or ""
        ),
        config=bank_score_config,
        financial_config=active_policy["financial_scoring"],
        ocr_complete=not ocr_incomplete,
        document_id=document_id,
    )
    normalized_transactions = bank_statement_analysis.get("transactions", [])
    ocr_page_count = metrics.get("page_count") or len(ocr.get("pages") or [])
    bank_statement_analysis.update(
        {
            "documentInformation": {
                "fileName": ocr.get("filename"),
                "ocrPageCount": ocr_page_count,
                "transactionPageCount": None,
            },
            "ocrProcessingSummary": {
                "status": "OCR_PARTIAL" if ocr_incomplete else "OCR_COMPLETED",
                "pagesProcessed": metrics.get("pages_processed") or len(ocr.get("pages") or []),
                "totalPages": ocr_page_count,
                "failedPages": failed_pages,
                "confidence": reported_confidence,
                "metrics": metrics,
            },
            "accountInformation": {
                "bankName": fields.get("bankName") or fields.get("bank_name"),
                "accountHolderName": fields.get("accountHolderName") or fields.get("account_holder_name"),
                "accountNumber": fields.get("accountNumber") or fields.get("account_number") or fields.get("accountNo"),
                "currency": fields.get("currency") or fields.get("currency_code"),
            },
            "documentVerificationScore": verification,
        }
    )
    bank_statement_analysis.update(
        calculate_bank_score_assessment(
            {
                "status": "NEEDS_REVIEW",
                "extractedFields": fields,
                "ocrConfidence": reported_confidence,
            },
            bank_statement_analysis,
            applicant_context,
        )
    )
    extracted["normalizedTransactions"] = normalized_transactions
    extracted["invalidTransactions"] = bank_statement_analysis.get("invalidTransactions", [])
    extracted["transactionNormalizationWarnings"] = bank_statement_analysis.get(
        "normalizationWarnings", []
    )
    if ocr_incomplete:
        business_rules = {
            **business_rules,
            "status": "manual_review",
            "reason": "OCR did not successfully process every page.",
        }
    return {
        "ocr_status": "OCR_PARTIAL" if ocr_incomplete else "OCR_COMPLETED",
        "extracted": extracted,
        "score": score,
        "financial_features": _financial_features(fields, transactions),
        "financial_analysis": financial_analysis,
        "business_rules": business_rules,
        "bank_statement_analysis": bank_statement_analysis,
        "document_information": bank_statement_analysis["documentInformation"],
        "ocr_processing_summary": bank_statement_analysis["ocrProcessingSummary"],
        "account_information": bank_statement_analysis["accountInformation"],
        "statement_period": bank_statement_analysis["statementPeriod"],
        "monthly_financial_summary": bank_statement_analysis["transactionSummary"]["monthly"],
        "balance_reconciliation": bank_statement_analysis["reconciliation"],
        "account_holder_verification": bank_statement_analysis["accountHolderCheck"],
        "source_of_funds_analysis": bank_statement_analysis["sourceOfFundsAnalysis"],
        "financial_scoring": bank_statement_analysis["bankStatementScore"],
        "review_flags": bank_statement_analysis["reviewFlags"],
        "missing_evidence": bank_statement_analysis["missingEvidence"],
        "extraction_warnings": list(dict.fromkeys(warnings + bank_statement_analysis["extractionWarnings"])),
        "financial_assessment": {
            **financial_analysis,
            "missing_fields": verification["missing_fields"],
            "ocr_confidence": reported_confidence,
        },
        "ml_assessment": ml_assessment,
        "warnings": warnings,
        "human_review_required": (
            ocr_incomplete
            or financial_assessment["status"] == "manual_review"
            or financial_analysis["human_review_required"]
            or business_rules["status"] == "manual_review"
            or bank_statement_analysis["status"] != "CONSISTENCY_CHECK_PASSED"
        ),
        "disclaimer": _DISCLAIMER,
    }


def _analysis_record(statement_id: str, filename: str, payload: dict[str, Any]) -> dict[str, Any]:
    result = {**payload["result"], "statement_id": statement_id}
    score = result["score"]
    now = datetime.now(timezone.utc).isoformat()
    status = "manual_review" if result["human_review_required"] else "complete"
    return {
        "_id": statement_id,
        "statementId": statement_id,
        "fileName": filename,
        "applicantName": payload["applicant_name"],
        "visaType": payload["visa_type"],
        "requirements": payload["requirements"],
        "status": status,
        "verification_status": status,
        "extraction_status": (
            "partial" if result.get("ocr_status") == "OCR_PARTIAL" else "completed"
        ),
        "document_verification_score": score["document_verification_score"],
        "score": score,
        "financial_score": result["financial_analysis"]["financial_score"],
        "financial_features": result["financial_features"],
        "financial_analysis": result["financial_analysis"],
        "business_rules": result["business_rules"],
        "bank_statement_analysis": result["bank_statement_analysis"],
        "bank_statement_score": result["bank_statement_analysis"][
            "bankStatementScore"
        ],
        "financial_assessment": result["financial_assessment"],
        "ml_assessment": result["ml_assessment"],
        "case_context": payload["applicant_context"],
        "warnings": result["warnings"],
        "result": result,
        "storagePath": payload["storage_path"],
        "createdAt": now,
        "updatedAt": now,
    }


async def _audit_statement_analysis(
    database: AsyncDatabase, actor_id: str, statement_id: str
) -> None:
    try:
        await database["ml_business_audit"].insert_one(
            {
                "_id": str(uuid4()),
                "actor_id": actor_id,
                "action": "bank_statement_analyzed",
                "details": {"statement_id": statement_id},
                "created_at": datetime.now(timezone.utc),
            }
        )
    except PyMongoError as error:
        logger.exception("Could not audit bank statement analysis")
        raise APIError(503, "Required audit record could not be saved") from error


async def _load_statement(
    statement_id: str,
    database: AsyncDatabase,
) -> dict[str, Any]:
    try:
        statement = await database["bank_statements"].find_one(id_query(statement_id))
    except PyMongoError as error:
        logger.exception("Could not load bank statement analysis")
        raise APIError(503, "Bank statement analysis is unavailable") from error
    if statement is None:
        raise APIError(404, "Bank statement analysis not found")
    return statement


@router.post("/analyze", status_code=201)
async def analyze_bank_statement(
    file: UploadFile = File(...),
    applicant_name: str = Form(default="", alias="applicant_name"),
    applicant_name_camel: str = Form(default="", alias="applicantName"),
    visa_type: str = Form(default="", alias="visa_type"),
    visa_type_camel: str = Form(default="", alias="visaType"),
    requirements_json: str = Form(default="{}", alias="requirements"),
    applicant_context_json: str = Form(default="{}", alias="applicant_context"),
    database: AsyncDatabase = Depends(get_mongo_database),
    _principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF")),
    pdf_password: str = Form(default="", alias="pdfPassword"),
    force_ocr: bool = Form(default=False, alias="forceOcr"),
) -> JSONResponse:
    filename = Path(file.filename or "bank-statement").name[:255]
    if len(pdf_password) > 1024:
        await file.close()
        raise APIError(400, "PDF password must contain at most 1024 characters")
    extension = Path(filename).suffix.lower()
    signature = _SIGNATURES.get(extension)
    if signature is None:
        await file.close()
        return JSONResponse(
            status_code=400,
            content={"message": "Only PDF, JPG, JPEG, and PNG files are supported"},
        )

    content = await file.read(BANK_STATEMENT_MAX_FILE_SIZE + 1)
    await file.close()
    if not content:
        return JSONResponse(status_code=400, content={"message": "The uploaded file is empty"})
    if len(content) > BANK_STATEMENT_MAX_FILE_SIZE:
        return JSONResponse(status_code=413, content={"message": "Uploaded file exceeds the configured maximum size"})
    if not content.startswith(signature):
        return JSONResponse(status_code=400, content={"message": "File content does not match its extension"})

    try:
        requirements = json.loads(requirements_json or "{}")
    except json.JSONDecodeError as error:
        raise APIError(400, "Requirements must be valid JSON") from error
    if not isinstance(requirements, (dict, list)):
        raise APIError(400, "Requirements must be a JSON object or array")
    try:
        applicant_context = json.loads(applicant_context_json or "{}")
    except json.JSONDecodeError as error:
        raise APIError(400, "Applicant context must be valid JSON") from error
    if not isinstance(applicant_context, dict):
        raise APIError(400, "Applicant context must be a JSON object")
    applicant_context = _case_context(applicant_context)

    statement_id = str(uuid4())
    aba_analysis = await asyncio.to_thread(analyze_aba_pdf, content, filename, password=pdf_password, document_id=statement_id, force_ocr=force_ocr) if extension == ".pdf" else None
    if aba_analysis is not None:
        ocr = aba_to_legacy_ocr(aba_analysis)
    else:
        try:
            async with httpx.AsyncClient(
                timeout=httpx.Timeout(settings.ai_service_timeout_seconds, connect=5.0)
            ) as client:
                response = await client.post(
                    f"{settings.ai_service_url}/ocr/extract",
                    files={"file": (filename, content)},
                    data={"requirement_code": "bank_statement"},
                )
            response.raise_for_status()
            ocr = response.json()
        except httpx.TimeoutException as error:
            logger.warning("OCR service timed out during bank-statement analysis")
            raise APIError(504, "OCR service timed out") from error
        except (httpx.HTTPError, ValueError) as error:
            logger.warning("OCR service failed during bank-statement analysis: %s", error.__class__.__name__)
            raise APIError(503, "OCR service is unavailable") from error
        if not isinstance(ocr, dict):
            raise APIError(503, "OCR service returned an invalid response")

    storage_path = _PRIVATE_DIR / f"{statement_id}{extension}"
    try:
        _PRIVATE_DIR.mkdir(parents=True, exist_ok=True)
        storage_path.write_bytes(content)
    except OSError as error:
        logger.exception("Could not retain uploaded bank statement")
        raise APIError(500, "Could not retain uploaded bank statement") from error

    try:
        policy_record = await database["business_rules"].find_one(
            {"_id": "visa_financial_rules"}
        )
        active_policy = validate_rule_policy(
            policy_record.get("policy") if policy_record else DEFAULT_RULE_POLICY
        )
    except PyMongoError as error:
        logger.exception("Could not load rules for bank statement analysis")
        raise APIError(503, "Business rules are unavailable") from error
    except ValueError as error:
        logger.exception("Stored business rules are invalid")
        raise APIError(503, "Business rules require administrator review") from error

    result = _build_result(
        ocr,
        applicant_context,
        active_policy,
        applicant_name or applicant_name_camel,
        document_id=statement_id,
    )
    if aba_analysis is not None:
        result["abaStatementAnalysis"] = aba_analysis
        result["human_review_required"] = True
        result["bank_statement_analysis"].update(
            calculate_bank_score_assessment(
                {
                    "status": "NEEDS_REVIEW",
                    "extractedFields": result["extracted"],
                    "ocrConfidence": result["score"].get("ocr_confidence"),
                    "abaStatementAnalysis": aba_analysis,
                },
                result["bank_statement_analysis"],
                applicant_context,
            )
        )
        result["warnings"].append(
            "ABA evidence requires staff review and independent reconciliation before points are confirmed."
        )
    payload = {
        "applicant_name": applicant_name or applicant_name_camel,
        "visa_type": visa_type or visa_type_camel,
        "requirements": requirements,
        "applicant_context": applicant_context,
        "storage_path": str(storage_path),
        "result": result,
    }
    record = _analysis_record(statement_id, filename, payload)
    record["createdBy"] = _principal["id"]
    if aba_analysis is not None:
        record["abaStatementAnalysis"] = aba_analysis
        if pdf_password:
            render_bytes = decrypted_render_bytes(content,pdf_password)
            if render_bytes:
                (_PRIVATE_DIR / f"{statement_id}.aba-render.pdf").write_bytes(render_bytes)
    pdf_password = ""
    try:
        await database["bank_statements"].insert_one(record)
    except PyMongoError as error:
        try:
            storage_path.unlink(missing_ok=True)
        except OSError:
            logger.exception("Could not clean up an unpersisted bank statement upload")
        logger.exception("Could not save bank statement analysis")
        raise APIError(503, "Bank statement analysis could not be saved") from error
    await _audit_statement_analysis(database, _principal["id"], statement_id)

    account_number = _account_number_from(record)
    public_result = _public_analysis(
        record["result"],
        {str(account_number)} if account_number else set(),
    )
    return JSONResponse(
        status_code=201,
        content={
            "statementId": statement_id,
            "abaStatementAnalysis": record.get("abaStatementAnalysis"),
            "status": record["status"],
            "extraction_status": record["extraction_status"],
            "financial_score": record["financial_score"],
            "financial_features": record["financial_features"],
            "financial_analysis": public_result["financial_analysis"],
            "business_rules": public_result["business_rules"],
            "bank_statement_analysis": public_result["bank_statement_analysis"],
            "financial_assessment": public_result["financial_assessment"],
            "ml_assessment": record["ml_assessment"],
            "human_review_required": record["result"]["human_review_required"],
            "document_verification_score": record["document_verification_score"],
            "bank_statement_score": public_result["bank_statement_analysis"][
                "bankStatementScore"
            ],
            "disclaimer": _DISCLAIMER,
            "result": public_result,
        },
    )


@router.get("/{statement_id}/result")
async def get_bank_statement_result(
    statement_id: str,
    database: AsyncDatabase = Depends(get_mongo_database),
    _principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF")),
) -> JSONResponse:
    statement = await _load_statement(statement_id, database)
    account_number = _account_number_from(statement)
    return JSONResponse(
        content={
            "result": _public_analysis(
                statement.get("result"),
                {str(account_number)} if account_number else set(),
            )
        }
    )


@router.get("/{statement_id}")
async def get_bank_statement(
    statement_id: str,
    database: AsyncDatabase = Depends(get_mongo_database),
    _principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF")),
) -> JSONResponse:
    statement = await _load_statement(statement_id, database)
    account_number = _account_number_from(statement)
    public_statement = _public_analysis(
        statement,
        {str(account_number)} if account_number else set(),
    )
    public_statement.pop("storagePath", None)
    return JSONResponse(content={"statement": public_statement})


@router.get("/{statement_id}/score")
async def get_bank_statement_score(
    statement_id: str,
    database: AsyncDatabase = Depends(get_mongo_database),
    _principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF")),
) -> JSONResponse:
    statement = await _load_statement(statement_id, database)
    return JSONResponse(
        content={
            "score": statement.get("score"),
            "abaStatementAnalysis": statement.get("abaStatementAnalysis"),
            "bank_statement_score": statement.get("bank_statement_analysis", {}).get(
                "bankStatementScore"
            ),
            "verification_status": statement.get("verification_status"),
            "document_verification_score": statement.get("document_verification_score"),
        }
    )


@router.post("/{statement_id}/recalculate")
async def recalculate_bank_statement_score(
    statement_id: str,
    database: AsyncDatabase = Depends(get_mongo_database),
    _principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF")),
) -> JSONResponse:
    statement = await _load_statement(statement_id, database)
    extracted = statement.get("result", {}).get("extracted", {})
    if (
        statement.get("extraction_status") == "partial"
        or statement.get("result", {}).get("ocr_status") == "OCR_PARTIAL"
        or extracted.get("failed_pages")
        or (extracted.get("metrics") or {}).get("status") == "OCR_PARTIAL"
    ):
        raise APIError(
            409,
            "OCR did not successfully process every page. Retry OCR before recalculating the bank-statement score.",
        )
    fields = normalize_bank_fields(extracted)
    score = {
        **calculate_document_verification_score(fields),
        "ocr_confidence": extracted.get("confidence"),
    }
    try:
        numeric_confidence = float(score["ocr_confidence"])
    except (TypeError, ValueError):
        numeric_confidence = None
    if numeric_confidence is not None and not math.isfinite(numeric_confidence):
        numeric_confidence = None
    needs_review = (
        bool(score["missing_fields"])
        or (
            numeric_confidence is not None
            and numeric_confidence < _LOW_CONFIDENCE_THRESHOLD
        )
    )
    update = {
        "score": score,
        "document_verification_score": score["document_verification_score"],
        "result.score": score,
        "result.human_review_required": needs_review,
        "result.financial_assessment.status": (
            "manual_review" if needs_review else "extracted"
        ),
        "verification_status": "manual_review" if needs_review else "complete",
        "updatedAt": datetime.now(timezone.utc).isoformat(),
    }
    try:
        policy_record = await database["business_rules"].find_one(
            {"_id": "visa_financial_rules"}
        )
        policy = validate_rule_policy(
            policy_record.get("policy") if policy_record else DEFAULT_RULE_POLICY
        )
    except PyMongoError as error:
        logger.exception("Could not load rules for statement recalculation")
        raise APIError(503, "Business rules are unavailable") from error
    financial_analysis = calculate_financial_analysis(
        extracted,
        extracted.get("transactionHistory") or [],
        policy["financial_scoring"],
    )
    bank_statement_analysis = score_bank_statement(
        extracted,
        raw_text=str(extracted.get("rawText") or ""),
        applicant_name=str(statement.get("applicantName") or ""),
        config=policy["bank_statement_scoring"],
        financial_config=policy["financial_scoring"],
        transaction_source_reviews=statement.get("transactionSourceReviews") or {},
        document_id=statement_id,
    )
    bank_statement_analysis.update(
        calculate_bank_score_assessment(
            {
                "status": "NEEDS_REVIEW",
                "extractedFields": extracted,
                "ocrConfidence": score["ocr_confidence"],
                "abaStatementAnalysis": statement.get("abaStatementAnalysis"),
            },
            bank_statement_analysis,
            statement.get("case_context") or {},
        )
    )
    business_rules = evaluate_business_rules(
        statement.get("case_context") or {},
        financial_analysis,
        policy,
    )
    update.update(
        {
            "financial_score": financial_analysis["financial_score"],
            "financial_analysis": financial_analysis,
            "business_rules": business_rules,
            "result.financial_analysis": financial_analysis,
            "result.business_rules": business_rules,
            "bank_statement_analysis": bank_statement_analysis,
            "result.bank_statement_analysis": bank_statement_analysis,
            "result.financial_assessment": {
                **financial_analysis,
                "missing_fields": score["missing_fields"],
                "ocr_confidence": score["ocr_confidence"],
            },
            "result.human_review_required": (
                bool(score["missing_fields"])
                or (
                    numeric_confidence is not None
                    and numeric_confidence < _LOW_CONFIDENCE_THRESHOLD
                )
                or financial_analysis["human_review_required"]
                or business_rules["status"] == "manual_review"
                or bank_statement_analysis["status"]
                != "CONSISTENCY_CHECK_PASSED"
            ),
        }
    )
    needs_review = bool(update["result.human_review_required"]) or bool(statement.get("abaStatementAnalysis") and (statement["abaStatementAnalysis"].get("reviewStatus") != "VERIFIED" or statement["abaStatementAnalysis"].get("reconciliationStatus") != "RECONCILED"))
    update["result.human_review_required"] = needs_review
    update["verification_status"] = "manual_review" if needs_review else "complete"
    update["status"] = update["verification_status"]
    try:
        await database["bank_statements"].update_one(id_query(statement_id), {"$set": update})
    except PyMongoError as error:
        logger.exception("Could not recalculate bank statement score")
        raise APIError(503, "Bank statement score could not be recalculated") from error
    return JSONResponse(
        content={
            "score": score,
            "verification_status": update["verification_status"],
            "document_verification_score": score["document_verification_score"],
            "bank_statement_score": bank_statement_analysis["bankStatementScore"],
            "bank_statement_analysis": bank_statement_analysis,
        }
    )


@router.get("/{statement_id}/transactions")
async def get_bank_statement_transactions(
    statement_id: str,
    database: AsyncDatabase = Depends(get_mongo_database),
    _principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF")),
) -> JSONResponse:
    statement = await _load_statement(statement_id, database)
    result = statement.get("result", {})
    analysis = result.get("bank_statement_analysis", {})
    transactions = analysis.get("transactions")
    if not isinstance(transactions, list):
        transactions = result.get("extracted", {}).get("normalizedTransactions", [])
    invalid_transactions = analysis.get("invalidTransactions", [])
    account_number = _account_number_from(statement)
    return JSONResponse(
        content={
            "transactions": _public_analysis(
                transactions,
                {str(account_number)} if account_number else set(),
            ),
            "invalidTransactions": _public_analysis(
                invalid_transactions,
                {str(account_number)} if account_number else set(),
            ),
            "transactionCount": len(transactions),
            "invalidTransactionCount": len(invalid_transactions),
            "pagination": {
                "dataset": "normalized_transactions",
                "pageNumbersReferTo": "source_document_pages",
                "ocrPageCount": (result.get("extracted", {}).get("metrics") or {}).get("page_count"),
            },
        }
    )


async def _aba_case_document(document_id: str, database: AsyncDatabase) -> tuple[dict[str, Any], dict[str, Any]]:
    document = await database["documents"].find_one(id_query(document_id))
    if not document or document.get("status") in {"DELETED", "REPLACED"}:
        raise APIError(404, "Current bank document not found")
    application = await database["visaapplications"].find_one(id_query(str(document.get("applicationId") or "")))
    if not application or application.get("deletedAt"):
        raise APIError(404, "Application not found")
    if not isinstance(document.get("abaStatementAnalysis"), dict):
        raise APIError(409, "Local ABA extraction is not available for this document")
    requirement_rows = (
        (application.get("evidencePolicySnapshot") or {}).get("requirements")
        or application.get("requirementSnapshot")
        or []
    )
    requirement = next(
        (
            item
            for item in requirement_rows
            if str(item.get("requirementId") or item.get("_id") or "")
            == str(document.get("requirementId") or "")
        ),
        {},
    )
    configured_maximum = requirement.get(
        "maximumEarnedPoints",
        requirement.get("weight", requirement.get("points")),
    )
    if configured_maximum is not None:
        document["requirementMaximumPoints"] = configured_maximum
    return document, application


def _has_source_review_flags(transaction_review: dict[str, Any]) -> bool:
    return has_supported_source_review_flags(transaction_review)


def _saved_source_review_for_transaction(
    transaction_review: dict[str, Any],
    transaction_index: int,
    saved_reviews: dict[str, Any],
    used_review_keys: set[str] | None = None,
) -> tuple[dict[str, Any] | None, str | None]:
    used = used_review_keys or set()
    current_identity = _transaction_identity(transaction_review)
    transaction_id = str(transaction_review.get("transactionId") or "").strip()
    key = str(transaction_index)
    direct_review = saved_reviews.get(key)
    if isinstance(direct_review, dict) and key not in used:
        saved_transaction_id = str(direct_review.get("transactionId") or "").strip()
        saved_identity = direct_review.get("transactionIdentity")
        if (
            not saved_transaction_id
            or saved_transaction_id == transaction_id
            or (
                isinstance(saved_identity, dict)
                and _legacy_source_identity_matches(
                    saved_identity,
                    current_identity,
                )
            )
        ):
            return direct_review, key

    matching_reviews = [
        (str(review_key), review)
        for review_key, review in saved_reviews.items()
        if str(review_key) not in used
        and isinstance(review, dict)
        and transaction_id
        and str(review.get("transactionId") or "").strip() == transaction_id
    ]
    if not matching_reviews:
        return None, None
    matching_reviews.sort(
        key=lambda item: str(item[1].get("reviewedAt") or ""),
        reverse=True,
    )
    return matching_reviews[0][1], matching_reviews[0][0]


def _source_review_progress(
    document: dict[str, Any],
    bank_statement_analysis: dict[str, Any],
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    bank_score = bank_statement_analysis.get("bankStatementScore") or {}
    return source_review_progress(
        document,
        [
            item
            for item in bank_score.get("transactionReviews") or []
            if isinstance(item, dict)
        ],
    )


def _bank_statement_verification_eligible(
    document: dict[str, Any],
    analysis: dict[str, Any],
    progress: dict[str, Any],
    blockers: list[str],
) -> bool:
    already_verified = (
        document.get("staffReviewStatus") == "CONFIRMED"
        or analysis.get("staffReviewStatus") == "CONFIRMED"
        or document.get("status") == "VERIFIED"
    )
    return (
        not already_verified
        and not progress.get("unresolvedTransactions")
        and not blockers
    )


def _aba_response(document: dict[str, Any], application: dict[str, Any]) -> dict[str, Any]:
    analysis = document["abaStatementAnalysis"]
    bank_statement_analysis = document.get("bankStatementAnalysis") or {}
    bank_statement_analysis = {
        **bank_statement_analysis,
        **calculate_bank_score_assessment(document, bank_statement_analysis),
    }
    source_review_revision = int(
        document.get("transactionSourceReviewRevision") or 0
    )
    score_revision = int(document.get("bankStatementScoreRevision") or 0)
    review_changes_pending = source_review_revision > score_revision
    bank_statement_analysis = dict(bank_statement_analysis)
    bank_score = dict(bank_statement_analysis.get("bankStatementScore") or {})
    updated_reviews, source_review_progress = _source_review_progress(
        document,
        bank_statement_analysis,
    )
    statement_transactions = analysis.get("transactions")
    if not isinstance(statement_transactions, list):
        statement_transactions = []
    bank_score["transactionReviews"] = updated_reviews
    bank_statement_analysis["bankStatementScore"] = bank_score
    if review_changes_pending:
        bank_statement_analysis["sourceReviewStatus"] = "PENDING_FINAL_VERIFICATION"
    already_verified = (
        document.get("staffReviewStatus") == "CONFIRMED"
        or analysis.get("staffReviewStatus") == "CONFIRMED"
        or document.get("status") == "VERIFIED"
    )
    verification_blockers = (
        []
        if already_verified
        else _bank_statement_verification_blockers(
            document, analysis, bank_statement_analysis
        )
    )
    source_review_progress["verificationEligible"] = (
        _bank_statement_verification_eligible(
            document,
            analysis,
            source_review_progress,
            verification_blockers,
        )
    )
    return {
        "analysis": analysis,
        "documentId": str(document["_id"]),
        "bankStatementAnalysis": bank_statement_analysis,
        "sourceReviewProgress": source_review_progress,
        "sourceReviewCounts": source_review_tab_counts(
            statement_transactions,
            updated_reviews,
        ),
        "transactionSourceReviewRevision": source_review_revision,
        "bankStatementScoreRevision": score_revision,
        "sourceReviewRecalculationStatus": (
            "NOT_FINALIZED" if review_changes_pending else "COMPLETE"
        ),
        "transactionSourceReviewAudit": document.get("transactionSourceReviewAudit") or [],
        "verificationBlockers": verification_blockers,
        "staffReviewStatus": document.get("staffReviewStatus") or analysis.get("staffReviewStatus"),
        "documentReviewStatus": document.get("documentReviewStatus") or analysis.get("documentReviewStatus"),
        "financialEvidenceStatus": analysis.get("financialEvidenceStatus"),
        "confirmedBankScore": bank_statement_analysis.get("confirmedBankScore"),
        "reviewerId": document.get("reviewerId"),
        "reviewedAt": document.get("reviewedAt"),
        "reviewNote": document.get("reviewNote"),
        "manualReviewHistory": document.get("manualReviewHistory") or [],
        "status": document.get("status"),
        "verificationSynchronization": document.get(
            "verificationSynchronization"
        ),
        "awardedPoints": document.get("awardedPoints", 0.0),
        "selectedPrimary": str(application.get("selectedBankDocumentId") or "") == str(document["_id"])
        and application.get("selectedBankAnalysisRevision") == analysis.get("analysisRevision"),
    }


async def _invalidate_aba_case(
    database: AsyncDatabase,
    application: dict[str, Any],
    *,
    refresh_score: bool = True,
) -> None:
    await database["visaapplications"].update_one(
        {"_id": application["_id"]}, {"$set": {"verificationMetricsCurrent": False, "predictionInputsCurrent": False,
            "approvalProbability": None, "approvalProbabilityNormalized": None, "rejectionProbabilityNormalized": None,
            "predictionStatus": "STALE" if application.get("predictionStatus") == "COMPLETED" else application.get("predictionStatus", "UNAVAILABLE"),
            "updatedAt": datetime.now(timezone.utc)}})
    if refresh_score:
        from .documents import _refresh_application_score

        await _refresh_application_score(database, application)


async def _save_aba_document(database: AsyncDatabase, document: dict[str, Any], application: dict[str, Any],
                             analysis: dict[str, Any], status: str,
                             review_event: dict[str, Any] | None = None,
                             expected_source_review_revision: int | None = None,
                             precomputed_bank_statement_analysis: dict[str, Any] | None = None,
                             require_application_score_refresh: bool = False,
                             advance_selected_bank_revision: bool = False) -> dict[str, Any]:
    now = datetime.now(timezone.utc)
    fields = aba_to_legacy_ocr(analysis)["fields"]
    scoring_context = bank_statement_scoring_context(application, document)
    if precomputed_bank_statement_analysis is None:
        policy_record = await database["business_rules"].find_one(
            {"_id": "visa_financial_rules"}
        )
        policy = validate_rule_policy(
            policy_record.get("policy") if policy_record else DEFAULT_RULE_POLICY
        )
        owner_id = str(
            application.get("customer")
            or application.get("customerId")
            or document.get("customerId")
            or ""
        )
        applicant = (
            await database["customers"].find_one(id_query(owner_id))
            if owner_id
            else None
        ) or {}
        score_config = bank_statement_scoring_policy(
            policy["bank_statement_scoring"], scoring_context
        )
        bank_statement_analysis = score_bank_statement(
            fields,
            raw_text=str(document.get("ocrText") or ""),
            applicant_name=str(applicant.get("fullName") or ""),
            config=score_config,
            financial_config=policy["financial_scoring"],
            ocr_complete=str(document.get("ocrStatus") or "").upper()
            == "OCR_COMPLETED",
            transaction_source_reviews=document.get("transactionSourceReviews") or {},
            document_id=str(document.get("_id") or ""),
        )
        bank_statement_analysis[
            "visaRequirementConfigurationFingerprint"
        ] = scoring_context["configurationFingerprint"]
        bank_statement_analysis["bankAnalysisInputFingerprint"] = (
            bank_statement_analysis_input_fingerprint(
                {**document, "extractedFields": fields}
            )
        )
    else:
        bank_statement_analysis = dict(precomputed_bank_statement_analysis)
    bank_statement_analysis["sourceReviewAudit"] = (
        document.get("transactionSourceReviewAudit") or []
    )
    score_document = {
        **document,
        "status": status,
        "extractedFields": fields,
        "abaStatementAnalysis": analysis,
        "legacyBankDiagnosticsStale": False,
    }
    bank_statement_analysis.update(
        calculate_bank_score_assessment(
            score_document,
            bank_statement_analysis,
        )
    )
    try:
        requirement_maximum = max(
            0.0,
            float(document.get("requirementMaximumPoints") or 0),
        )
    except (TypeError, ValueError):
        requirement_maximum = 0.0
        logger.warning(
            "Invalid bank requirement points for document_id=%s",
            document.get("_id"),
        )
    awarded_points = bank_requirement_points(
        bank_statement_analysis,
        requirement_maximum,
        status,
    )
    # Compatibility fields are recalculated from the corrected local extraction.
    update: dict[str, Any] = {
        "$set": {"abaStatementAnalysis": analysis, "status": status, "workflowStatus": status,
                 "extractedFields": fields, "legacyBankDiagnosticsStale": False,
                 "bankStatementAnalysis": bank_statement_analysis,
                 "awardedPoints": awarded_points or 0.0, "updatedAt": now},
    }
    if expected_source_review_revision is not None:
        update["$set"]["bankStatementScoreRevision"] = (
            expected_source_review_revision
        )
    if review_event:
        update["$set"].update({
            "staffReviewStatus": "CONFIRMED",
            "documentReviewStatus": "CONFIRMED",
            "financialEvidenceStatus": "VERIFIED",
            "reviewedBy": review_event["reviewerId"],
            "reviewerId": review_event["reviewerId"],
            "reviewedAt": review_event["reviewedAt"],
            "reviewReason": review_event["note"],
            "reviewNote": review_event["note"],
        })
        update["$push"] = {"manualReviewHistory": review_event}
    if expected_source_review_revision is not None and status == "VERIFIED":
        update["$set"]["verificationSynchronization"] = {
            "status": "PENDING",
            "analysisRevision": analysis.get("analysisRevision"),
            "sourceAnalysisRevision": (
                document.get("abaStatementAnalysis") or {}
            ).get("analysisRevision"),
            "sourceReviewRevision": expected_source_review_revision,
            "requestedAt": now.isoformat(),
        }
    latest_application = await database["visaapplications"].find_one(
        id_query(str(application.get("_id") or ""))
    )
    latest_context = bank_statement_scoring_context(
        latest_application or {},
        document,
    )
    if latest_context["configurationFingerprint"] != scoring_context["configurationFingerprint"]:
        raise APIError(409, "VISA requirements changed; reload the bank statement before reviewing")
    update_filter = {
        "_id": document["_id"],
        "abaStatementAnalysis.analysisRevision": document["abaStatementAnalysis"]["analysisRevision"],
        "status": document.get("status")
        if "status" in document
        else {"$exists": False},
    }
    if expected_source_review_revision is not None:
        update_filter["transactionSourceReviewRevision"] = (
            {"$in": [0, None]}
            if expected_source_review_revision == 0
            and "transactionSourceReviewRevision" not in document
            else expected_source_review_revision
        )
    updated = await database["documents"].update_one(update_filter, update)
    if not updated.matched_count:
        raise APIError(409, "Document or analysis changed; reload before reviewing")
    selection_filter = None
    selected_document_id = str(application.get("selectedBankDocumentId") or "")
    if advance_selected_bank_revision and status == "VERIFIED":
        if selected_document_id == str(document["_id"]):
            selection_filter = {
                "_id": application["_id"],
                "selectedBankDocumentId": str(document["_id"]),
            }
            if "selectedBankAnalysisRevision" in application:
                selection_filter["selectedBankAnalysisRevision"] = application.get(
                    "selectedBankAnalysisRevision"
                )
            else:
                selection_filter["$or"] = [
                    {"selectedBankAnalysisRevision": {"$exists": False}},
                    {"selectedBankAnalysisRevision": None},
                ]
        elif not selected_document_id:
            bank_documents = await database["documents"].find(
                {
                    "applicationId": str(application.get("_id") or ""),
                    "status": {"$nin": ["DELETED", "REPLACED"]},
                    "$or": [
                        {"requirementCode": "bank_statement"},
                        {"abaStatementAnalysis": {"$exists": True}},
                    ],
                }
            ).to_list(length=None)
            active_bank_ids = {
                str(item.get("_id") or "")
                for item in bank_documents
                if str(item.get("status") or "").upper()
                not in {"DELETED", "REPLACED"}
                and (
                    str(item.get("requirementCode") or "").casefold()
                    == "bank_statement"
                    or isinstance(item.get("abaStatementAnalysis"), dict)
                )
            }
            if active_bank_ids == {str(document["_id"])}:
                selection_filter = {
                    "_id": application["_id"],
                    "$or": [
                        {"selectedBankDocumentId": {"$exists": False}},
                        {"selectedBankDocumentId": None},
                        {"selectedBankDocumentId": ""},
                    ],
                }
        else:
            selected_document = await database["documents"].find_one(
                {
                    "_id": selected_document_id,
                    "applicationId": str(application.get("_id") or ""),
                    "status": {"$nin": ["DELETED", "REPLACED"]},
                }
            )
            if not selected_document:
                selection_filter = {
                    "_id": application["_id"],
                    "selectedBankDocumentId": selected_document_id,
                    "selectedBankAnalysisRevision": application.get(
                        "selectedBankAnalysisRevision"
                    ),
                }
    if selection_filter:
        selected_revision = await database["visaapplications"].update_one(
            selection_filter,
            {
                "$set": {
                    "selectedBankDocumentId": str(document["_id"]),
                    "selectedBankAnalysisRevision": analysis["analysisRevision"],
                    "updatedAt": now,
                }
            },
        )
        if selected_revision.matched_count:
            application["selectedBankDocumentId"] = str(document["_id"])
            application["selectedBankAnalysisRevision"] = analysis[
                "analysisRevision"
            ]
    await _invalidate_aba_case(database, application, refresh_score=False)
    from .documents import _refresh_cross_document_consistency

    await _refresh_cross_document_consistency(
        database,
        str(application["_id"]),
        raise_application_score_errors=require_application_score_refresh,
    )
    return {**document, "abaStatementAnalysis": analysis, "extractedFields": fields,
            "bankStatementAnalysis": bank_statement_analysis,
            **({"bankStatementScoreRevision": expected_source_review_revision}
               if expected_source_review_revision is not None else {}),
            **({"staffReviewStatus": "CONFIRMED", "documentReviewStatus": "CONFIRMED",
                "financialEvidenceStatus": "VERIFIED", "reviewedBy": review_event["reviewerId"],
                "reviewerId": review_event["reviewerId"], "reviewedAt": review_event["reviewedAt"],
                "reviewReason": review_event["note"], "reviewNote": review_event["note"],
                "manualReviewHistory": [*(document.get("manualReviewHistory") or []), review_event]}
               if review_event else {}),
            "legacyBankDiagnosticsStale": False, "status": status, "workflowStatus": status, "updatedAt": now}


async def _synchronize_verified_bank_statement(
    database: AsyncDatabase,
    document: dict[str, Any],
    application: dict[str, Any],
) -> None:
    from .documents import _refresh_cross_document_consistency

    document_id = str(document.get("_id") or "")
    analysis_revision = (
        document.get("abaStatementAnalysis") or {}
    ).get("analysisRevision")
    selected_document_id = str(application.get("selectedBankDocumentId") or "")
    selection_filter: dict[str, Any] | None = None
    if selected_document_id == document_id:
        if application.get("selectedBankAnalysisRevision") != analysis_revision:
            selection_filter = {
                "_id": application["_id"],
                "selectedBankDocumentId": document_id,
                "selectedBankAnalysisRevision": application.get(
                    "selectedBankAnalysisRevision"
                ),
            }
    elif not selected_document_id:
        active_bank_documents = await database["documents"].find(
            {
                "applicationId": str(application.get("_id") or ""),
                "status": {"$nin": ["DELETED", "REPLACED"]},
                "$or": [
                    {"requirementCode": "bank_statement"},
                    {"abaStatementAnalysis": {"$exists": True}},
                ],
            }
        ).to_list(length=None)
        active_bank_ids = {
            str(item.get("_id") or "")
            for item in active_bank_documents
            if str(item.get("status") or "").upper()
            not in {"DELETED", "REPLACED"}
            and (
                str(item.get("requirementCode") or "").casefold()
                == "bank_statement"
                or isinstance(item.get("abaStatementAnalysis"), dict)
            )
        }
        if active_bank_ids == {document_id}:
            selection_filter = {
                "_id": application["_id"],
                "$or": [
                    {"selectedBankDocumentId": {"$exists": False}},
                    {"selectedBankDocumentId": None},
                    {"selectedBankDocumentId": ""},
                ],
            }
    else:
        selected_document = await database["documents"].find_one(
            {
                "_id": selected_document_id,
                "applicationId": str(application.get("_id") or ""),
                "status": {"$nin": ["DELETED", "REPLACED"]},
            }
        )
        if not selected_document:
            selection_filter = {
                "_id": application["_id"],
                "selectedBankDocumentId": selected_document_id,
                "selectedBankAnalysisRevision": application.get(
                    "selectedBankAnalysisRevision"
                ),
            }
    if selection_filter:
        await database["visaapplications"].update_one(
            selection_filter,
            {
                "$set": {
                    "selectedBankDocumentId": document_id,
                    "selectedBankAnalysisRevision": analysis_revision,
                    "updatedAt": datetime.now(timezone.utc),
                }
            },
        )

    await _refresh_cross_document_consistency(
        database,
        str(application["_id"]),
        raise_application_score_errors=True,
    )
    result = await database["documents"].update_one(
        {
            "_id": document["_id"],
            "status": "VERIFIED",
            "abaStatementAnalysis.analysisRevision": analysis_revision,
        },
        {
            "$set": {
                "verificationSynchronization.status": "COMPLETE",
                "verificationSynchronization.completedAt": datetime.now(
                    timezone.utc
                ).isoformat(),
            }
        },
    )
    if not result.matched_count:
        raise APIError(
            409,
            "Bank Statement changed while its application score was synchronizing.",
        )


def _application_verification_summary(
    document: dict[str, Any],
    application: dict[str, Any],
) -> dict[str, Any]:
    application = public_document(application)
    assessment = application.get("evidenceAssessment") or {}
    requirement_scores = [
        item
        for item in assessment.get("requirementScores") or []
        if isinstance(item, dict)
    ]
    requirements = application_requirements(application, [])
    bank_requirement_ids = {
        str(item.get("requirementId") or item.get("_id") or "")
        for item in requirements
        if is_bank_statement_requirement(item)
    }
    document_requirement_id = str(document.get("requirementId") or "")
    if document_requirement_id:
        bank_requirement_ids.add(document_requirement_id)
    bank_slots = [
        item
        for item in requirement_scores
        if str(item.get("requirementId") or "") in bank_requirement_ids
    ]
    other_slots = [
        item
        for item in requirement_scores
        if item not in bank_slots
        and (item.get("required") or item.get("documentIds"))
    ]

    def sum_points(items: list[dict[str, Any]], field: str) -> float:
        total = 0.0
        for item in items:
            try:
                value = float(item.get(field) or 0)
            except (TypeError, ValueError):
                continue
            if math.isfinite(value):
                total += value
        return round(total, 2)

    bank_analysis = document.get("bankStatementAnalysis") or {}
    contribution = bank_analysis.get("requirementContribution") or {}
    bank_earned = (
        sum_points(bank_slots, "earnedPoints")
        if bank_slots
        else contribution.get("points")
    )
    bank_maximum = (
        sum_points(bank_slots, "configuredPoints")
        if bank_slots
        else contribution.get("maximum")
    )
    total_earned = application.get(
        "earnedPoints", assessment.get("earnedPoints")
    )
    total_configured = application.get(
        "maximumPoints", assessment.get("maximumPoints")
    )
    try:
        total_earned_number = float(total_earned)
        total_configured_number = float(total_configured)
        overall_percentage = (
            round(total_earned_number / total_configured_number * 100, 2)
            if math.isfinite(total_earned_number)
            and math.isfinite(total_configured_number)
            and total_configured_number > 0
            else None
        )
    except (TypeError, ValueError):
        overall_percentage = None

    return {
        "applicationId": str(application.get("_id") or ""),
        "status": application.get("status"),
        "assessmentStatus": application.get("assessmentStatus"),
        "evidenceAssessment": assessment,
        "completenessScore": application.get("completenessScore"),
        "documentAssessmentScore": application.get(
            "documentAssessmentScore",
            assessment.get("documentAssessmentScore"),
        ),
        "documentReadiness": application.get("documentReadiness"),
        "earnedPoints": total_earned,
        "maximumPoints": total_configured,
        "totalEarnedPoints": total_earned,
        "totalConfiguredPoints": total_configured,
        "verificationPercentage": application.get("verificationPercentage"),
        "overallVerificationPercentage": overall_percentage,
        "submissionCompleteness": application.get("submissionCompleteness"),
        "bankStatementEarnedPoints": bank_earned,
        "bankStatementMaximumPoints": bank_maximum,
        "otherDocumentEarnedPoints": sum_points(other_slots, "earnedPoints"),
        "otherDocumentMaximumPoints": sum_points(other_slots, "configuredPoints"),
        "missingRequiredDocuments": assessment.get(
            "missingRequiredDocuments", []
        ),
        "unresolvedVerificationRequirements": assessment.get("gates", []),
    }


def _final_verification_response(
    document: dict[str, Any],
    application: dict[str, Any],
) -> dict[str, Any]:
    response = _aba_response(document, application)
    application_summary = _application_verification_summary(
        document,
        application,
    )
    response["applicationSummary"] = application_summary
    response["verificationResult"] = {
        "documentId": str(document.get("_id") or ""),
        "applicationId": str(application.get("_id") or ""),
        "status": document.get("status"),
        "bankStatementEarnedPoints": application_summary[
            "bankStatementEarnedPoints"
        ],
        "bankStatementMaximumPoints": application_summary[
            "bankStatementMaximumPoints"
        ],
        "totalEarnedPoints": application_summary["totalEarnedPoints"],
        "totalConfiguredPoints": application_summary["totalConfiguredPoints"],
        "overallVerificationPercentage": application_summary[
            "overallVerificationPercentage"
        ],
        "missingRequiredDocuments": application_summary[
            "missingRequiredDocuments"
        ],
        "unresolvedVerificationRequirements": application_summary[
            "unresolvedVerificationRequirements"
        ],
    }
    return response


async def _load_final_verification_response(
    database: AsyncDatabase,
    document: dict[str, Any],
    application: dict[str, Any],
) -> JSONResponse:
    if (
        document.get("verificationSynchronization") or {}
    ).get("status") != "COMPLETE":
        await _synchronize_verified_bank_statement(
            database,
            document,
            application,
        )
    persisted_document = await database["documents"].find_one(
        id_query(str(document.get("_id") or ""))
    )
    persisted_application = await database["visaapplications"].find_one(
        id_query(str(application.get("_id") or ""))
    )
    if not persisted_document or not persisted_application:
        raise APIError(
            503,
            "Final verification exists but its synchronized result could not be loaded.",
        )
    return JSONResponse(
        content=_final_verification_response(
            persisted_document,
            persisted_application,
        ),
        headers={"Cache-Control": "no-store"},
    )


def _legacy_source_identity_matches(
    saved_identity: dict[str, Any],
    current_identity: dict[str, Any],
) -> bool:
    return all(
        saved_identity.get(field) == current_identity.get(field)
        for field in ("date", "amount", "currency", "direction", "reference")
    )


@router.get("/documents/{document_id}/aba")
async def get_document_aba(document_id: str, database: AsyncDatabase = Depends(get_mongo_database),
                           _principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF"))) -> JSONResponse:
    document, application = await _aba_case_document(document_id, database)
    from .documents import _persist_initial_bank_statement_analysis

    await _persist_initial_bank_statement_analysis(document, database)
    document, application = await _aba_case_document(document_id, database)
    if (
        document.get("status") == "VERIFIED"
        and (document.get("verificationSynchronization") or {}).get("status")
        != "COMPLETE"
    ):
        try:
            await _synchronize_verified_bank_statement(
                database,
                document,
                application,
            )
        except PyMongoError as error:
            raise _bank_verification_database_error(error) from error
        document, application = await _aba_case_document(document_id, database)
    return JSONResponse(content=_aba_response(document, application), headers={"Cache-Control": "no-store"})


@router.get("/documents/{document_id}/aba/page/{page}")
async def get_document_aba_page(document_id: str, page: int, row: int | None = None,
                                database: AsyncDatabase = Depends(get_mongo_database),
                                _principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF"))) -> Response:
    document, _ = await _aba_case_document(document_id, database)
    return _render_aba_page(document, page, row)


def _render_aba_page(document: dict[str, Any], page: int, row: int | None = None) -> Response:
    import fitz
    original = Path(str(document.get("storagePath") or "")).resolve()
    render = (_PRIVATE_DIR / f'{document["_id"]}.aba-render.pdf').resolve()
    path = render if render.is_file() else original
    if not path.is_relative_to(_PRIVATE_DIR.resolve()) or not path.is_file():
        raise APIError(404, "Private source file is unavailable")
    with fitz.open(path) as pdf:
        if pdf.needs_pass:
            raise APIError(409, "Retry extraction with the PDF password to enable source images")
        if not 1 <= page <= len(pdf):
            raise APIError(404, "Source page not found")
        source = pdf[page-1]
        if row is not None:
            transaction = next((t for t in document["abaStatementAnalysis"].get("transactions", []) if t["id"] == row and t["page"] == page), None)
            if transaction and transaction.get("bbox"):
                source.draw_rect(fitz.Rect(transaction["bbox"]), color=(.08,.45,.39), width=1.5, fill=(.2,.7,.5), fill_opacity=.12)
        return Response(source.get_pixmap(matrix=fitz.Matrix(1.5,1.5), alpha=False).tobytes("png"), media_type="image/png", headers={"Cache-Control":"no-store", "X-Content-Type-Options":"nosniff"})


@router.post("/documents/{document_id}/aba/corrections")
async def correct_document_aba(document_id: str, payload: dict[str, Any],
                                database: AsyncDatabase = Depends(get_mongo_database),
                                principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF"))) -> JSONResponse:
    document, application = await _aba_case_document(document_id, database)
    try:
        analysis = apply_correction(document["abaStatementAnalysis"], payload, principal["id"])
    except (ValueError, ArithmeticError) as error:
        raise APIError(409, str(error)) from error
    updated = await _save_aba_document(database, document, application, analysis, "NEEDS_REVIEW")
    return JSONResponse(content=_aba_response(updated, application), headers={"Cache-Control":"no-store"})


@router.post("/documents/{document_id}/aba/review")
async def review_document_aba(document_id: str, payload: dict[str, Any],
                               database: AsyncDatabase = Depends(get_mongo_database),
                               principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF"))) -> JSONResponse:
    document, application = await _aba_case_document(document_id, database)
    try:
        analysis = reviewed_analysis(document["abaStatementAnalysis"], payload, principal["id"])
    except (ValueError, ArithmeticError) as error:
        raise APIError(409, str(error)) from error
    document_status = (
        "NEEDS_REVIEW"
        if analysis["reviewStatus"] == "VERIFIED"
        else analysis["reviewStatus"]
    )
    updated = await _save_aba_document(
        database,
        document,
        application,
        analysis,
        document_status,
    )
    return JSONResponse(content=_aba_response(updated, application), headers={"Cache-Control":"no-store"})


def _bank_statement_verification_blockers(
    document: dict[str, Any],
    analysis: dict[str, Any],
    bank_statement_analysis: dict[str, Any],
) -> list[str]:
    blockers: list[str] = []
    if analysis.get("reconciliationStatus") != "RECONCILED":
        blockers.append("Financial reconciliation must be RECONCILED.")
    financial_status = str(
        bank_statement_analysis.get("financialRequirementStatus") or ""
    ).upper()
    if financial_status not in {"PASS", "BELOW_MINIMUM"}:
        status = financial_status or "NOT_AVAILABLE"
        blockers.append(f"Required financial evidence checks must pass (current status: {status}).")

    score = bank_statement_analysis.get("bankStatementScore") or {}
    components = score.get("components") or {}
    missing_categories: list[str] = []
    component_points = 0.0
    component_maximum = 0.0
    for key, component in components.items():
        if not isinstance(component, dict) or component.get("available") is not True:
            missing_categories.append(str(key).replace("_", " ").title())
            continue
        try:
            points = float(component.get("points"))
            maximum = float(component.get("maximum"))
            if (
                not math.isfinite(points)
                or not math.isfinite(maximum)
                or maximum <= 0
                or points < 0
                or points > maximum
            ):
                raise ValueError
        except (TypeError, ValueError):
            missing_categories.append(str(key).replace("_", " ").title())
            continue
        component_points += points
        component_maximum += maximum
    try:
        score_points = float(score.get("points"))
        score_maximum = float(score.get("maximum"))
        aggregate_score_valid = (
            math.isfinite(score_points)
            and math.isfinite(score_maximum)
            and score_maximum > 0
            and abs(score_points - component_points) <= 0.01
            and abs(score_maximum - component_maximum) <= 0.01
        )
    except (TypeError, ValueError):
        aggregate_score_valid = False
    if (
        not components
        or missing_categories
        or not aggregate_score_valid
        or score.get("available") is not True
        or score.get("provisional")
    ):
        categories = ", ".join(missing_categories) or "the complete configured score"
        blockers.append(f"Required financial score checks are incomplete: {categories}.")

    required_fields = calculate_document_verification_score(
        document.get("extractedFields") or {}
    )["missing_fields"]
    if required_fields:
        blockers.append(
            "Required document review checklist items are incomplete: "
            + ", ".join(required_fields)
            + "."
        )

    review_blockers = analysis.get("reviewBlockers") or []
    if review_blockers:
        messages = [
            str(item.get("message") or "A required extraction or financial review remains unresolved.")
            for item in review_blockers
            if isinstance(item, dict)
        ]
        if messages:
            blockers.append("Unresolved statement review items: " + " ".join(messages))

    _, source_progress = _source_review_progress(document, bank_statement_analysis)
    unresolved_count = len(source_progress.get("unresolvedTransactions") or [])
    if unresolved_count:
        blockers.append(
            f"Source review is unresolved for {unresolved_count} unique flagged transaction(s). "
            "Confirm the source or explicitly mark it unverified."
        )
    for warning in source_progress.get("identityWarnings") or []:
        blockers.append(str(warning))
    return blockers


def _bank_verification_database_error(error: PyMongoError) -> APIError:
    logger.error(
        "Bank Statement verification failed during a database operation: %s",
        error,
        exc_info=True,
    )
    return APIError(
        503,
        "Bank Statement verification could not complete because a database operation failed. "
        "Reload the statement to check its status before retrying.",
    )


@router.post("/documents/{document_id}/aba/verify")
async def verify_document_aba(
    document_id: str,
    payload: dict[str, Any],
    database: AsyncDatabase = Depends(get_mongo_database),
    principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF")),
) -> JSONResponse:
    try:
        document, application = await _aba_case_document(document_id, database)
    except PyMongoError as error:
        raise _bank_verification_database_error(error) from error
    analysis = document["abaStatementAnalysis"]
    if (
        document.get("staffReviewStatus") == "CONFIRMED"
        or analysis.get("staffReviewStatus") == "CONFIRMED"
        or document.get("status") == "VERIFIED"
    ):
        if document.get("status") != "VERIFIED":
            raise APIError(
                409,
                "Bank Statement finalization is inconsistent; reload and contact support.",
            )
        synchronization = document.get("verificationSynchronization") or {}
        requested_revision = payload.get("analysisRevision")
        allowed_revisions = {
            analysis.get("analysisRevision"),
            synchronization.get("sourceAnalysisRevision"),
        }
        if requested_revision not in allowed_revisions:
            raise APIError(409, "Analysis changed. Reload before verification.")
        try:
            return await _load_final_verification_response(
                database,
                document,
                application,
            )
        except PyMongoError as error:
            raise _bank_verification_database_error(error) from error
    if payload.get("analysisRevision") != analysis.get("analysisRevision"):
        raise APIError(409, "Analysis changed. Reload before verification.")
    reason = str(payload.get("reason") or "").strip()
    source_review_revision = int(
        document.get("transactionSourceReviewRevision") or 0
    )
    fields = aba_to_legacy_ocr(analysis)["fields"]
    try:
        policy_record = await database["business_rules"].find_one(
            {"_id": "visa_financial_rules"}
        )
        policy = validate_rule_policy(
            policy_record.get("policy") if policy_record else DEFAULT_RULE_POLICY
        )
    except PyMongoError as error:
        raise _bank_verification_database_error(error) from error
    scoring_context = bank_statement_scoring_context(application, document)
    score_config = bank_statement_scoring_policy(
        policy["bank_statement_scoring"], scoring_context
    )
    applicant_id = str(
        application.get("customer")
        or application.get("customerId")
        or document.get("customerId")
        or ""
    )
    try:
        applicant = (
            await database["customers"].find_one(id_query(applicant_id))
            if applicant_id
            else None
        ) or {}
    except PyMongoError as error:
        raise _bank_verification_database_error(error) from error
    candidate_score = score_bank_statement(
        fields,
        raw_text=str(document.get("ocrText") or ""),
        config=score_config,
        financial_config=policy["financial_scoring"],
        applicant_name=str(applicant.get("fullName") or ""),
        ocr_complete=str(document.get("ocrStatus") or "").upper()
        == "OCR_COMPLETED",
        transaction_source_reviews=document.get("transactionSourceReviews") or {},
        document_id=str(document.get("_id") or ""),
    )
    candidate_score[
        "visaRequirementConfigurationFingerprint"
    ] = scoring_context["configurationFingerprint"]
    candidate_score["bankAnalysisInputFingerprint"] = (
        bank_statement_analysis_input_fingerprint(
            {
                **document,
                "extractedFields": fields,
            }
        )
    )
    candidate_score.update(
        calculate_bank_score_assessment(
            {
                **document,
                "extractedFields": fields,
                "abaStatementAnalysis": analysis,
                "bankStatementAnalysis": candidate_score,
            },
            candidate_score,
        )
    )
    blockers = _bank_statement_verification_blockers(
        document,
        analysis,
        candidate_score,
    )
    if blockers:
        raise APIError(409, "Verification blocked: " + " ".join(blockers))

    now = datetime.now(timezone.utc).isoformat()
    try:
        verified_analysis = reviewed_analysis(
            analysis,
            {
                "analysisRevision": analysis["analysisRevision"],
                "status": "VERIFIED",
                "reason": reason,
            },
            principal["id"],
            allow_empty_reason=True,
        )
    except (ValueError, ArithmeticError) as error:
        raise APIError(409, str(error)) from error
    verified_analysis.update({
        "staffReviewStatus": "CONFIRMED",
        "documentReviewStatus": "CONFIRMED",
        "financialEvidenceStatus": "VERIFIED",
        "authenticityStatus": analysis.get("authenticityStatus") or "NOT_VERIFIED",
    })
    review_event = {
        "status": "CONFIRMED",
        "reviewerId": principal["id"],
        "actorRole": principal["role"],
        "reviewedAt": now,
        "note": reason,
        "previousStatus": str(document.get("status") or "NEEDS_REVIEW").upper(),
    }
    try:
        updated = await _save_aba_document(
            database,
            document,
            application,
            verified_analysis,
            "VERIFIED",
            review_event,
            expected_source_review_revision=source_review_revision,
            precomputed_bank_statement_analysis=candidate_score,
            require_application_score_refresh=True,
            advance_selected_bank_revision=True,
        )
    except APIError as error:
        if error.status_code != 409:
            raise
        try:
            concurrent_document = await database["documents"].find_one(
                id_query(str(document.get("_id") or document_id))
            )
            concurrent_application = await database["visaapplications"].find_one(
                id_query(str(application.get("_id") or ""))
            )
            concurrent_sync = (
                concurrent_document.get("verificationSynchronization") or {}
                if concurrent_document
                else {}
            )
            if (
                concurrent_document
                and concurrent_application
                and concurrent_document.get("status") == "VERIFIED"
                and concurrent_sync.get("sourceAnalysisRevision")
                == analysis.get("analysisRevision")
            ):
                return await _load_final_verification_response(
                    database,
                    concurrent_document,
                    concurrent_application,
                )
        except PyMongoError as database_error:
            raise _bank_verification_database_error(database_error) from database_error
        raise
    except PyMongoError as error:
        raise _bank_verification_database_error(error) from error
    try:
        persisted_document = await database["documents"].find_one(
            id_query(str(updated.get("_id") or document_id))
        )
        persisted_application = await database["visaapplications"].find_one(
            id_query(str(application.get("_id") or ""))
        )
    except PyMongoError as error:
        raise _bank_verification_database_error(error) from error
    if not persisted_document or not persisted_application:
        raise APIError(503, "Final verification was saved but the updated application result could not be loaded")
    response = _final_verification_response(
        persisted_document,
        persisted_application,
    )
    return JSONResponse(
        content=response,
        headers={"Cache-Control": "no-store"},
    )


@router.post("/documents/{document_id}/transactions/{transaction_index}/source-review")
async def review_bank_transaction_source(
    document_id: str,
    transaction_index: int,
    payload: dict[str, Any],
    database: AsyncDatabase = Depends(get_mongo_database),
    principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF")),
) -> JSONResponse:
    if transaction_index < 0:
        raise APIError(400, "Transaction index must be non-negative")
    document = await database["documents"].find_one(id_query(document_id))
    if (
        not document
        or document.get("status") in {"DELETED", "REPLACED"}
        or not (
            str(document.get("requirementCode") or "").casefold() == "bank_statement"
            or isinstance(document.get("abaStatementAnalysis"), dict)
        )
    ):
        raise APIError(404, "Current bank statement not found")
    if document.get("status") == "VERIFIED":
        raise APIError(409, "Bank statement is finalized; reopen it before changing source reviews")
    analysis = document.get("bankStatementAnalysis")
    if not isinstance(analysis, dict):
        raise APIError(409, "Bank statement scoring is not available for this document")
    action = str(payload.get("action") or "").strip().upper()
    result_only = payload.get("sourceReviewResultOnly") is True
    status_by_action = {
        "CONFIRM_SOURCE": "CONFIRMED",
        "SOURCE_UNVERIFIED": "UNVERIFIED",
        "REQUEST_MORE_EVIDENCE": "PENDING_REVIEW",
        "RESET_SOURCE_REVIEW": "PENDING_REVIEW",
    }
    if action not in status_by_action:
        raise APIError(400, "Unsupported transaction source-review action")
    source_reviews = dict(document.get("transactionSourceReviews") or {})
    existing_review = source_reviews.get(str(transaction_index))
    if not isinstance(existing_review, dict):
        existing_review = {}
    evidence_references = payload.get("evidenceReferences") or []
    if isinstance(evidence_references, str):
        evidence_references = [evidence_references]
    if (
        not isinstance(evidence_references, list)
        or any(not isinstance(item, str) or not item.strip() for item in evidence_references)
    ):
        raise APIError(400, "Evidence references must be a list of non-empty strings")
    evidence_references = list(dict.fromkeys(item.strip()[:500] for item in evidence_references))
    if not evidence_references:
        evidence_references = list(existing_review.get("evidenceReferences") or [])
    notes_value = payload.get("notes")
    if result_only and notes_value is None:
        notes_value = existing_review.get("notes")
    notes = str(notes_value or "").strip()
    source_category = str(payload.get("sourceCategory") or "").strip().upper()
    if result_only and not source_category:
        source_category = str(existing_review.get("sourceCategory") or "").strip().upper()
    if source_category and source_category not in _SOURCE_REVIEW_CATEGORIES:
        raise APIError(400, "Choose a valid source category")
    if not source_category and not result_only:
        raise APIError(400, "A source category is required for every review decision")
    if not result_only and action == "CONFIRM_SOURCE" and source_category == "UNKNOWN":
        raise APIError(400, "Unknown source cannot be confirmed; mark it unverified after review")
    if not result_only and source_category == "OTHER" and not notes:
        raise APIError(400, "A Staff Review Note is required when the source category is Other")
    requested_evidence = str(payload.get("requestedEvidence") or "").strip()
    if action == "REQUEST_MORE_EVIDENCE" and not requested_evidence:
        raise APIError(400, "Describe the supporting evidence requested")
    if result_only and action == "RESET_SOURCE_REVIEW":
        requested_evidence = str(
            existing_review.get("requestedEvidence") or ""
        ).strip()
    return await update_bank_transaction_source_review_result(
        document_id,
        transaction_index,
        {
            "result": status_by_action[action],
            "sourceCategory": source_category,
            "notes": notes,
            "evidenceReferences": evidence_references,
            "requestedEvidence": requested_evidence,
        },
        database,
        principal,
    )

    policy_record = await database["business_rules"].find_one(
        {"_id": "visa_financial_rules"}
    )
    policy = validate_rule_policy(
        policy_record.get("policy") if policy_record else DEFAULT_RULE_POLICY
    )
    bank_policy = policy["bank_statement_scoring"]
    application = await database["visaapplications"].find_one(
        id_query(str(document.get("applicationId") or ""))
    )
    applicant_id = str(
        (application or {}).get("customer")
        or (application or {}).get("customerId")
        or document.get("customerId")
        or ""
    )
    applicant = (
        await database["customers"].find_one(id_query(applicant_id))
        if applicant_id
        else None
    ) or {}
    scoring_context = bank_statement_scoring_context(
        application or {},
        document,
    )
    score_config = bank_statement_scoring_policy(bank_policy, scoring_context)
    fields = document.get("extractedFields") or {}
    cached_analysis = document.get("bankStatementAnalysis")
    current_scoring = (
        cached_analysis
        if isinstance(cached_analysis, dict)
        and cached_analysis.get("visaRequirementConfigurationFingerprint")
        == scoring_context["configurationFingerprint"]
        and cached_analysis.get("bankAnalysisInputFingerprint")
        == bank_statement_analysis_input_fingerprint(document)
        else score_bank_statement(
            fields,
            raw_text=str(document.get("ocrText") or ""),
            config=score_config,
            financial_config=policy["financial_scoring"],
            applicant_name=str(applicant.get("fullName") or ""),
            ocr_complete=str(document.get("ocrStatus") or "").upper()
            == "OCR_COMPLETED",
            transaction_source_reviews=source_reviews,
            document_id=str(document.get("_id") or ""),
        )
    )
    current_scoring[
        "visaRequirementConfigurationFingerprint"
    ] = scoring_context["configurationFingerprint"]
    transaction_review = next(
        (
            item
            for item in (current_scoring.get("bankStatementScore") or {}).get(
                "transactionReviews", []
            )
            if item.get("transactionIndex") == transaction_index
        ),
        None,
    )
    if transaction_review is None:
        raise APIError(404, "Transaction does not meet the configured staff-review threshold")
    result_status = status_by_action[action]
    current_result = str(
        transaction_review.get("status") or "PENDING_REVIEW"
    )
    if result_only and current_result == result_status:
        account_number = _account_number_from(document)
        public_analysis = _public_analysis(
            document["bankStatementAnalysis"],
            {account_number} if account_number else set(),
        )
        public_transaction_review = next(
            (
                item
                for item in (
                    public_analysis.get("bankStatementScore") or {}
                ).get("transactionReviews") or []
                if item.get("transactionIndex") == transaction_index
            ),
            None,
        )
        return JSONResponse(
            content={
                "bankStatementAnalysis": public_analysis,
                "transactionReview": public_transaction_review,
                "audit": None,
                "auditHistory": document.get("transactionSourceReviewAudit") or [],
                "transactionSourceReviewRevision": int(
                    document.get("transactionSourceReviewRevision") or 0
                ),
            },
            headers={"Cache-Control": "no-store"},
        )
    requested_evidence = str(payload.get("requestedEvidence") or "").strip()
    if action == "REQUEST_MORE_EVIDENCE" and not requested_evidence:
        raise APIError(400, "Describe the supporting evidence requested")
    if result_only and action == "RESET_SOURCE_REVIEW":
        requested_evidence = str(existing_review.get("requestedEvidence") or "").strip()

    now = datetime.now(timezone.utc).isoformat()
    status = status_by_action[action]
    previous_result = current_result
    penalty_points = (
        SOURCE_UNVERIFIED_PENALTY_POINTS if status == "UNVERIFIED" else 0.0
    )
    if not evidence_references:
        evidence_references = list(
            transaction_review.get("evidenceReferences")
            or existing_review.get("evidenceReferences")
            or []
        )
    transaction_source_evidence = transaction_review.get("sourceEvidence")
    previous_history = list(existing_review.get("decisionHistory") or [])
    if not previous_history:
        previous_history = [
            event
            for event in document.get("transactionSourceReviewAudit") or []
            if event.get("transactionIndex") == transaction_index
        ]
    if not previous_history and existing_review.get("reviewerId"):
        previous_history = [
            {
                "status": existing_review.get("status"),
                "sourceCategory": existing_review.get("sourceCategory"),
                "sourceCategoryLabel": existing_review.get("sourceCategoryLabel"),
                "reviewerId": existing_review.get("reviewerId"),
                "reviewedAt": existing_review.get("reviewedAt"),
                "notes": existing_review.get("notes"),
                "evidenceReferences": existing_review.get("evidenceReferences", []),
            }
        ]
    audit_event = {
        "transactionIndex": transaction_index,
        "transactionAmount": transaction_review["amount"],
        "transactionCurrency": transaction_review["currency"],
        "amountUsd": transaction_review["amountUsd"],
        "exchangeRateToUsd": transaction_review["exchangeRateToUsd"],
        "staffReviewThresholdUsd": transaction_review["staffReviewThresholdUsd"],
        "transactionReference": transaction_review.get("reference"),
        "transactionSourceEvidence": transaction_source_evidence,
        "action": "SOURCE_REVIEW_RESULT_CHANGED" if result_only else action,
        "resultAction": action if result_only else None,
        "status": status,
        "previousStatus": previous_result,
        "newStatus": status,
        "previousResult": previous_result,
        "newResult": status,
        "sourceCategory": source_category or None,
        "sourceCategoryLabel": _SOURCE_REVIEW_CATEGORIES.get(source_category),
        "reviewerId": principal["id"],
        "reviewedAt": now,
        "evidenceReferences": evidence_references,
        "notes": notes,
        "requestedEvidence": requested_evidence if status == "PENDING_REVIEW" else None,
        "penaltyPoints": penalty_points,
        "penaltyReason": notes if status == "UNVERIFIED" else None,
        "deductionExempt": existing_review.get("deductionExempt") is True,
        "deductionExemptionUpdatedBy": existing_review.get(
            "deductionExemptionUpdatedBy"
        ),
        "deductionExemptionUpdatedAt": existing_review.get(
            "deductionExemptionUpdatedAt"
        ),
    }
    review = {
        "status": status,
        "transactionId": str(
            (transaction_review or {}).get("transactionId")
            or f"transaction-index:{transaction_index}"
        ),
        "transactionIdentity": _transaction_identity(
            (current_scoring.get("transactions") or [])[transaction_index]
        ),
        "transactionAmount": transaction_review["amount"],
        "transactionCurrency": transaction_review["currency"],
        "amountUsd": transaction_review["amountUsd"],
        "exchangeRateToUsd": transaction_review["exchangeRateToUsd"],
        "staffReviewThresholdUsd": transaction_review["staffReviewThresholdUsd"],
        "transactionReference": transaction_review.get("reference"),
        "transactionSourceEvidence": transaction_source_evidence,
        "sourceCategory": source_category or None,
        "sourceCategoryLabel": _SOURCE_REVIEW_CATEGORIES.get(source_category),
        "reviewerId": principal["id"],
        "reviewedAt": now,
        "evidenceReferences": evidence_references,
        "notes": notes,
        "decisionHistory": [*previous_history, audit_event],
        "requestedEvidence": requested_evidence if status == "PENDING_REVIEW" else None,
        "penaltyPoints": penalty_points,
        "penaltyReason": notes if status == "UNVERIFIED" else None,
        "deductionExempt": existing_review.get("deductionExempt") is True,
        "deductionExemptionUpdatedBy": existing_review.get(
            "deductionExemptionUpdatedBy"
        ),
        "deductionExemptionUpdatedAt": existing_review.get(
            "deductionExemptionUpdatedAt"
        ),
    }
    source_reviews[str(transaction_index)] = review
    rescored = score_bank_statement(
        fields,
        raw_text=str(document.get("ocrText") or ""),
        config=score_config,
        financial_config=policy["financial_scoring"],
        applicant_name=str(applicant.get("fullName") or ""),
        ocr_complete=str(document.get("ocrStatus") or "").upper() == "OCR_COMPLETED",
        transaction_source_reviews=source_reviews,
        document_id=str(document.get("_id") or ""),
    )
    rescored[
        "visaRequirementConfigurationFingerprint"
    ] = scoring_context["configurationFingerprint"]
    rescored["bankAnalysisInputFingerprint"] = (
        bank_statement_analysis_input_fingerprint(
            {
                **document,
                "extractedFields": fields,
                "transactionSourceReviews": source_reviews,
            }
        )
    )
    rescored.update(
        calculate_bank_score_assessment(
            {**document, "bankStatementAnalysis": rescored},
            rescored,
        )
    )
    bank_score = rescored.get("bankStatementScore") or {}
    reviewed_transaction = next(
        (
            item
            for item in bank_score.get("transactionReviews") or []
            if isinstance(item, dict)
            and item.get("transactionIndex") == transaction_index
        ),
        {},
    )
    source_deduction = reviewed_transaction.get("sourceDeduction") or {}
    applied_deduction = float(source_deduction.get("points") or 0.0)
    audit_event.update(
        {
            "requestedPenaltyPoints": penalty_points,
            "penaltyPoints": applied_deduction,
            "deductionPoints": applied_deduction,
            "deductionComponent": source_deduction.get("componentKey"),
            "reviewCategoryFlag": source_deduction.get("reviewCategoryFlag"),
        }
    )
    review.update(
        {
            "penaltyPoints": applied_deduction,
            "deductionComponent": source_deduction.get("componentKey"),
            "reviewCategoryFlag": source_deduction.get("reviewCategoryFlag"),
        }
    )
    pending_transaction_reviews = int(
        bank_score.get("pendingTransactionReviews") or 0
    )
    transaction_reviews = [
        item
        for item in bank_score.get("transactionReviews") or []
        if isinstance(item, dict)
    ]
    all_transaction_reviews_complete = bool(transaction_reviews) and pending_transaction_reviews == 0
    completed_review_timestamp = (
        max(
            (
                str(item.get("reviewedAt") or "")
                for item in transaction_reviews
                if item.get("status") in {"CONFIRMED", "UNVERIFIED"}
                and item.get("reviewedAt")
            ),
            default=now,
        )
        if all_transaction_reviews_complete
        else None
    )
    completed_review_fields = (
        {
            "status": "VERIFIED",
            "workflowStatus": "VERIFIED",
            "staffReviewStatus": "VERIFIED",
            "documentReviewStatus": "VERIFIED",
            "financialEvidenceStatus": "VERIFIED",
            "reviewedAt": completed_review_timestamp,
        }
        if all_transaction_reviews_complete
        else {
            "status": "NEEDS_REVIEW",
            "workflowStatus": "NEEDS_REVIEW",
            "staffReviewStatus": "PENDING_REVIEW",
            "documentReviewStatus": "PENDING_REVIEW",
        }
    )
    revision = int(document.get("transactionSourceReviewRevision") or 0)
    rescored["sourceReviewAudit"] = [
        *(document.get("transactionSourceReviewAudit") or []),
        audit_event,
    ]
    latest_application = (
        await database["visaapplications"].find_one(
            id_query(str(application.get("_id") or ""))
        )
        if application
        else None
    )
    latest_context = bank_statement_scoring_context(
        latest_application or {},
        document,
    )
    if latest_context["configurationFingerprint"] != scoring_context["configurationFingerprint"]:
        raise APIError(409, "VISA requirements changed; reload before saving the source review")
    updated = await database["documents"].update_one(
        {
            "_id": document["_id"],
            "transactionSourceReviewRevision": revision,
        },
        {
            "$set": {
                "transactionSourceReviews": source_reviews,
                "transactionSourceReviewRevision": revision + 1,
                "bankStatementAnalysis": rescored,
                "updatedAt": datetime.now(timezone.utc),
                **completed_review_fields,
                "abaStatementAnalysis.staffReviewStatus": completed_review_fields["staffReviewStatus"],
                "abaStatementAnalysis.documentReviewStatus": completed_review_fields["documentReviewStatus"],
                "abaStatementAnalysis.financialEvidenceStatus": (
                    completed_review_fields.get("financialEvidenceStatus")
                    or "NEEDS_REVIEW"
                ),
                "abaStatementAnalysis.reviewedAt": completed_review_timestamp,
            },
            "$push": {"transactionSourceReviewAudit": audit_event},
        },
    )
    if not synchronized.matched_count:
        raise APIError(
            409,
            "Bank Statement was finalized but its synchronization status could not be saved.",
        )
    if not updated.matched_count and revision == 0:
        updated = await database["documents"].update_one(
            {
                "_id": document["_id"],
                "transactionSourceReviewRevision": {"$exists": False},
            },
            {
                "$set": {
                    "transactionSourceReviews": source_reviews,
                    "transactionSourceReviewRevision": 1,
                    "bankStatementAnalysis": rescored,
                    "updatedAt": datetime.now(timezone.utc),
                    **completed_review_fields,
                    "abaStatementAnalysis.staffReviewStatus": completed_review_fields["staffReviewStatus"],
                    "abaStatementAnalysis.documentReviewStatus": completed_review_fields["documentReviewStatus"],
                    "abaStatementAnalysis.financialEvidenceStatus": (
                        completed_review_fields.get("financialEvidenceStatus")
                        or "NEEDS_REVIEW"
                    ),
                    "abaStatementAnalysis.reviewedAt": completed_review_timestamp,
                },
                "$push": {"transactionSourceReviewAudit": audit_event},
            },
        )
    if not updated.matched_count:
        raise APIError(409, "Transaction review changed; reload before saving")
    if application:
        await _invalidate_aba_case(database, application)
    account_number = _account_number_from(document)
    public_analysis = _public_analysis(
        rescored,
        {account_number} if account_number else set(),
    )
    public_transaction_review = next(
        (
            item
            for item in (
                public_analysis.get("bankStatementScore") or {}
            ).get("transactionReviews") or []
            if item.get("transactionIndex") == transaction_index
        ),
        None,
    )
    return JSONResponse(
        content={
            "bankStatementAnalysis": public_analysis,
            "transactionReview": public_transaction_review,
            "audit": audit_event,
            "auditHistory": [
                *(document.get("transactionSourceReviewAudit") or []),
                audit_event,
            ],
            "transactionSourceReviewRevision": revision + 1,
        },
        headers={"Cache-Control": "no-store"},
    )


@router.post(
    "/documents/{document_id}/transactions/{transaction_index}/source-review-result"
)
@router.patch(
    "/documents/{document_id}/transactions/{transaction_index}/source-review-result"
)
async def patch_bank_transaction_source_review_result(
    document_id: str,
    transaction_index: int,
    payload: dict[str, Any],
    background_tasks: BackgroundTasks,
    database: AsyncDatabase = Depends(get_mongo_database),
    principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF")),
) -> JSONResponse:
    return await update_bank_transaction_source_review_result(
        document_id,
        transaction_index,
        payload,
        database,
        principal,
        background_tasks,
    )


async def _recalculate_source_review_scores(
    document_id: str,
    target_revision: int,
    database: AsyncDatabase,
) -> None:
    document = await database["documents"].find_one(id_query(document_id))
    if (
        not document
        or int(document.get("transactionSourceReviewRevision") or 0)
        != target_revision
    ):
        return

    try:
        application = await database["visaapplications"].find_one(
            id_query(str(document.get("applicationId") or ""))
        )
        policy_record = await database["business_rules"].find_one(
            {"_id": "visa_financial_rules"}
        )
        policy = validate_rule_policy(
            policy_record.get("policy") if policy_record else DEFAULT_RULE_POLICY
        )
        scoring_context = bank_statement_scoring_context(application or {}, document)
        score_config = bank_statement_scoring_policy(
            policy["bank_statement_scoring"], scoring_context
        )
        applicant_id = str(
            (application or {}).get("customer")
            or (application or {}).get("customerId")
            or document.get("customerId")
            or ""
        )
        applicant = (
            await database["customers"].find_one(id_query(applicant_id))
            if applicant_id
            else None
        ) or {}
        fields = document.get("extractedFields") or {}
        rescored = await asyncio.to_thread(
            score_bank_statement,
            fields,
            raw_text=str(document.get("ocrText") or ""),
            config=score_config,
            financial_config=policy["financial_scoring"],
            applicant_name=str(applicant.get("fullName") or ""),
            ocr_complete=str(document.get("ocrStatus") or "").upper()
            == "OCR_COMPLETED",
            transaction_source_reviews=document.get("transactionSourceReviews") or {},
            document_id=str(document.get("_id") or ""),
        )
        rescored[
            "visaRequirementConfigurationFingerprint"
        ] = scoring_context["configurationFingerprint"]
        rescored["bankAnalysisInputFingerprint"] = (
            bank_statement_analysis_input_fingerprint(document)
        )
        rescored["sourceReviewAudit"] = (
            document.get("transactionSourceReviewAudit") or []
        )
        rescored.update(
            calculate_bank_score_assessment(
                {**document, "bankStatementAnalysis": rescored},
                rescored,
            )
        )

        latest_application = (
            await database["visaapplications"].find_one(
                id_query(str(application["_id"]))
            )
            if application
            else None
        )
        latest_context = bank_statement_scoring_context(
            latest_application or {},
            document,
        )
        if (
            latest_context["configurationFingerprint"]
            != scoring_context["configurationFingerprint"]
        ):
            raise RuntimeError(
                "VISA requirements changed during source-review recalculation"
            )

        bank_score = rescored.get("bankStatementScore") or {}
        transaction_reviews = [
            item
            for item in bank_score.get("transactionReviews") or []
            if isinstance(item, dict)
        ]
        all_reviews_complete = bool(transaction_reviews) and int(
            bank_score.get("pendingTransactionReviews") or 0
        ) == 0
        completed_at = (
            max(
                (
                    str(item.get("reviewedAt") or "")
                    for item in transaction_reviews
                    if item.get("status") in {"CONFIRMED", "UNVERIFIED"}
                    and item.get("reviewedAt")
                ),
                default=None,
            )
            if all_reviews_complete
            else None
        )
        review_fields = (
            {
                "status": "VERIFIED",
                "workflowStatus": "VERIFIED",
                "staffReviewStatus": "VERIFIED",
                "documentReviewStatus": "VERIFIED",
                "financialEvidenceStatus": "VERIFIED",
                "reviewedAt": completed_at,
            }
            if all_reviews_complete
            else {
                "status": "NEEDS_REVIEW",
                "workflowStatus": "NEEDS_REVIEW",
                "staffReviewStatus": "PENDING_REVIEW",
                "documentReviewStatus": "PENDING_REVIEW",
            }
        )
        rescored.update(review_fields)
        update_filter = {
            "_id": document["_id"],
            "transactionSourceReviewRevision": target_revision,
        }
        if "updatedAt" in document:
            update_filter["updatedAt"] = document["updatedAt"]
        updated = await database["documents"].update_one(
            update_filter,
            {
                "$set": {
                    "bankStatementAnalysis": rescored,
                    "bankStatementScoreRevision": target_revision,
                    "sourceReviewRecalculationStatus": "COMPLETE",
                    "updatedAt": datetime.now(timezone.utc),
                    **review_fields,
                    "abaStatementAnalysis.staffReviewStatus": review_fields[
                        "staffReviewStatus"
                    ],
                    "abaStatementAnalysis.documentReviewStatus": review_fields[
                        "documentReviewStatus"
                    ],
                    "abaStatementAnalysis.financialEvidenceStatus": (
                        review_fields.get("financialEvidenceStatus")
                        or "NEEDS_REVIEW"
                    ),
                    "abaStatementAnalysis.reviewedAt": completed_at,
                }
            },
        )
        if not updated.matched_count:
            return
        if application:
            await _invalidate_aba_case(database, application, refresh_score=True)
    except Exception:
        logger.exception(
            "Source-review score recalculation failed: document_id=%s revision=%s",
            document_id,
            target_revision,
        )
        await database["documents"].update_one(
            {
                "_id": document["_id"],
                "transactionSourceReviewRevision": target_revision,
            },
            {
                "$set": {
                    "sourceReviewRecalculationStatus": "FAILED",
                    "updatedAt": datetime.now(timezone.utc),
                }
            },
        )


async def update_bank_transaction_source_review_result(
    document_id: str,
    transaction_index: int,
    payload: dict[str, Any],
    database: AsyncDatabase = Depends(get_mongo_database),
    principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF")),
    background_tasks: BackgroundTasks | None = None,
) -> JSONResponse:
    if transaction_index < 0:
        raise APIError(400, "Transaction index must be non-negative")
    result = str(payload.get("result") or "").strip().upper()
    if result not in {"CONFIRMED", "UNVERIFIED", "PENDING_REVIEW"}:
        raise APIError(
            400,
            "Source review result must be CONFIRMED, UNVERIFIED, or PENDING_REVIEW",
        )

    transaction_key = str(transaction_index)
    review_path = f"transactionSourceReviews.{transaction_key}"
    source_review_projection = {
        "applicationId": 1,
        "requirementCode": 1,
        "status": 1,
        "staffReviewStatus": 1,
        "transactionSourceReviewRevision": 1,
        "bankStatementScoreRevision": 1,
        "sourceReviewRecalculationStatus": 1,
        "transactionSourceReviews": 1,
        "abaStatementAnalysis.analysisRevision": 1,
        "abaStatementAnalysis.reconciliationStatus": 1,
        "abaStatementAnalysis.reviewBlockers": 1,
        "abaStatementAnalysis.staffReviewStatus": 1,
        "bankStatementAnalysis.financialRequirementStatus": 1,
        "bankStatementAnalysis.bankStatementScore.transactionReviews": 1,
        "bankStatementAnalysis.bankStatementScore.components": 1,
        "bankStatementAnalysis.bankStatementScore.points": 1,
        "bankStatementAnalysis.bankStatementScore.maximum": 1,
        "bankStatementAnalysis.bankStatementScore.available": 1,
        "bankStatementAnalysis.bankStatementScore.provisional": 1,
    }
    for field in REQUIRED_BANK_FIELDS:
        for field_name in (field, *_BANK_FIELD_ALIASES.get(field, ())):
            source_review_projection[f"extractedFields.{field_name}"] = (
                {"$slice": [0, 1]} if field == "transactionHistory" else 1
            )
    for period_field in ("startDate", "start_date", "endDate", "end_date"):
        source_review_projection[
            f"extractedFields.statementPeriod.{period_field}"
        ] = 1
        source_review_projection[
            f"extractedFields.statement_period.{period_field}"
        ] = 1
    source_review_projection["bankStatementAnalysis.transactions"] = {
        "$slice": [transaction_index, 1]
    }
    document = await database["documents"].find_one(
        id_query(document_id),
        source_review_projection,
    )
    if (
        not document
        or document.get("status") in {"DELETED", "REPLACED"}
        or not (
            str(document.get("requirementCode") or "").casefold()
            == "bank_statement"
            or isinstance(document.get("abaStatementAnalysis"), dict)
        )
    ):
        raise APIError(404, "Current bank statement not found")
    if document.get("status") == "VERIFIED":
        raise APIError(
            409,
            "Bank statement is finalized; reopen it before changing source reviews",
        )

    bank_statement_analysis = document.get("bankStatementAnalysis") or {}
    transaction_reviews = (
        (bank_statement_analysis.get("bankStatementScore") or {}).get(
            "transactionReviews"
        )
        or []
    )
    transaction_review = next(
        (
            item
            for item in transaction_reviews
            if isinstance(item, dict)
            and item.get("transactionIndex") == transaction_index
        ),
        None,
    )
    transactions = bank_statement_analysis.get("transactions") or []
    transaction = transactions[0] if transactions else None
    if (
        not isinstance(transaction_review, dict)
        or not has_supported_source_review_flags(transaction_review)
        or not isinstance(transaction, dict)
    ):
        raise APIError(
            404,
            "Transaction does not have a supported source-review flag",
        )
    transaction_id = str(transaction_review.get("transactionId") or "").strip()
    requested_transaction_id = str(payload.get("transactionId") or "").strip()
    if requested_transaction_id and requested_transaction_id != transaction_id:
        raise APIError(409, "Transaction changed; reload before saving the review")
    transaction_identity = _transaction_identity(transaction)

    existing_review = (document.get("transactionSourceReviews") or {}).get(
        transaction_key
    )
    if not isinstance(existing_review, dict):
        existing_review = {}
    saved_transaction_id = str(existing_review.get("transactionId") or "").strip()
    saved_identity = existing_review.get("transactionIdentity")
    if (
        saved_transaction_id
        and transaction_id
        and saved_transaction_id != transaction_id
        and not (
            isinstance(saved_identity, dict)
            and _legacy_source_identity_matches(
                saved_identity,
                transaction_identity,
            )
        )
    ) or (
        not saved_transaction_id
        and isinstance(saved_identity, dict)
        and not _legacy_source_identity_matches(
            saved_identity,
            transaction_identity,
        )
    ):
        raise APIError(409, "Transaction changed; reload before saving the review")
    source_category = str(
        payload.get("sourceCategory")
        or existing_review.get("sourceCategory")
        or ""
    ).strip().upper()
    if source_category and source_category not in _SOURCE_REVIEW_CATEGORIES:
        raise APIError(400, "Choose a valid source category")
    if result == "CONFIRMED" and source_category == "UNKNOWN":
        raise APIError(
            400,
            "Unknown source cannot be confirmed; mark it unverified after review",
        )
    notes = str(payload.get("notes", existing_review.get("notes")) or "").strip()
    evidence_references = payload.get(
        "evidenceReferences", existing_review.get("evidenceReferences") or []
    )
    if isinstance(evidence_references, str):
        evidence_references = [evidence_references]
    if (
        not isinstance(evidence_references, list)
        or any(
            not isinstance(item, str) or not item.strip()
            for item in evidence_references
        )
    ):
        raise APIError(400, "Evidence references must be a list of non-empty strings")
    evidence_references = list(
        dict.fromkeys(item.strip()[:500] for item in evidence_references)
    )
    requested_evidence = str(
        payload.get("requestedEvidence")
        or existing_review.get("requestedEvidence")
        or ""
    ).strip()
    if result == "PENDING_REVIEW" and payload.get("requestedEvidence") and not requested_evidence:
        raise APIError(400, "Describe the supporting evidence requested")

    status_aliases = {
        "SOURCE_CONFIRMED": "CONFIRMED",
        "SOURCE_UNVERIFIED": "UNVERIFIED",
    }
    saved_status = str(existing_review.get("status") or "PENDING_REVIEW").upper()
    current_result = status_aliases.get(saved_status, saved_status)
    if current_result not in {"CONFIRMED", "UNVERIFIED", "PENDING_REVIEW"}:
        current_result = "PENDING_REVIEW"

    old_history = existing_review.get("decisionHistory")
    if not isinstance(old_history, list):
        old_history = []
    source_category_label = _SOURCE_REVIEW_CATEGORIES.get(source_category)
    source_deduction = transaction_review.get("sourceDeduction") or {}
    transaction_flags = transaction_review.get("transactionFlags") or []
    balance_flag = next(
        (
            flag
            for flag in transaction_flags
            if flag.get("flagType") == "TRANSACTION_BALANCE_BELOW_MINIMUM"
        ),
        None,
    )
    deduction_component = source_deduction.get("componentKey") or (
        "ending_balance" if balance_flag else "transaction_history"
    )

    def transaction_result_fields(status: str, review: dict[str, Any]) -> dict[str, Any]:
        requested_penalty_points = (
            SOURCE_UNVERIFIED_PENALTY_POINTS if status == "UNVERIFIED" else 0.0
        )
        current_deduction_component = (
            deduction_component if status == "UNVERIFIED" else None
        )
        return {
            "transactionIndex": transaction_index,
            "transactionId": transaction_id,
            "status": status,
            "reviewStatus": {
                "CONFIRMED": "SOURCE_CONFIRMED",
                "UNVERIFIED": "SOURCE_UNVERIFIED",
            }.get(status, "PENDING_REVIEW"),
            "sourceCategory": review.get("sourceCategory"),
            "sourceCategoryLabel": review.get("sourceCategoryLabel"),
            "reviewerId": review.get("reviewerId"),
            "reviewedAt": review.get("reviewedAt"),
            "reviewNotes": review.get("notes"),
            "sourceDeduction": {
                "points": 0.0,
                "requestedPoints": requested_penalty_points,
                "status": "PENDING_FINAL_VERIFICATION",
                **(
                    {"componentKey": current_deduction_component}
                    if current_deduction_component
                    else {}
                ),
            },
            "penaltyPoints": 0.0,
            "requestedPenaltyPoints": requested_penalty_points,
            "appliedDeductions": [],
        }

    has_saved_audit = bool(
        existing_review.get("reviewerId")
        and existing_review.get("reviewedAt")
        and old_history
    )
    if current_result == result and has_saved_audit:
        source_review_revision = int(
            document.get("transactionSourceReviewRevision") or 0
        )
        _, source_review_progress = _source_review_progress(
            document,
            document.get("bankStatementAnalysis") or {},
        )
        return JSONResponse(
            content={
                "transactionReview": transaction_result_fields(
                    current_result, existing_review
                ),
                "transactionSourceReviewRevision": source_review_revision,
                "sourceReviewRecalculationStatus": "NOT_FINALIZED",
                "sourceReviewProgress": source_review_progress,
                "audit": old_history[-1],
                "auditHistory": old_history,
            },
            headers={"Cache-Control": "no-store"},
        )

    now = datetime.now(timezone.utc).isoformat()
    new_penalty_points = (
        SOURCE_UNVERIFIED_PENALTY_POINTS if result == "UNVERIFIED" else 0.0
    )
    audit_event = {
        "action": "SOURCE_REVIEW_RESULT_CHANGED",
        "resultAction": {
            "CONFIRMED": "CONFIRM_SOURCE",
            "UNVERIFIED": "SOURCE_UNVERIFIED",
            "PENDING_REVIEW": "RESET_SOURCE_REVIEW",
        }[result],
        "transactionIndex": transaction_index,
        "transactionId": transaction_id,
        "transactionIdentity": transaction_identity,
        "transactionAmount": transaction_review.get("amount"),
        "transactionCurrency": transaction_review.get("currency"),
        "amountUsd": transaction_review.get("amountUsd"),
        "exchangeRateToUsd": transaction_review.get("exchangeRateToUsd"),
        "staffReviewThresholdUsd": transaction_review.get(
            "staffReviewThresholdUsd"
        ),
        "transactionReference": transaction_review.get("reference"),
        "transactionSourceEvidence": transaction_review.get("sourceEvidence"),
        "status": result,
        "previousStatus": current_result,
        "newStatus": result,
        "previousResult": current_result,
        "newResult": result,
        "sourceCategory": source_category,
        "sourceCategoryLabel": source_category_label,
        "reviewerId": principal["id"],
        "reviewedAt": now,
        "evidenceReferences": evidence_references,
        "notes": notes,
        "requestedEvidence": requested_evidence if result == "PENDING_REVIEW" else None,
        "requestedPenaltyPoints": new_penalty_points,
        "penaltyPoints": 0.0,
        "deductionPoints": 0.0,
        "deductionStatus": "PENDING_FINAL_VERIFICATION",
        "penaltyReason": notes if result == "UNVERIFIED" else None,
        "deductionComponent": (
            deduction_component if result == "UNVERIFIED" else None
        ),
        "deductionExempt": existing_review.get("deductionExempt") is True,
        "deductionExemptionUpdatedBy": existing_review.get(
            "deductionExemptionUpdatedBy"
        ),
        "deductionExemptionUpdatedAt": existing_review.get(
            "deductionExemptionUpdatedAt"
        ),
    }
    review_revision = int(existing_review.get("reviewRevision") or 0)
    review = {
        **existing_review,
        "status": result,
        "transactionId": str(
            transaction_review.get("transactionId")
            or transaction.get("transactionId")
            or f"transaction-index:{transaction_index}"
        ),
        "transactionIdentity": transaction_identity,
        "transactionAmount": transaction_review.get("amount"),
        "transactionCurrency": transaction_review.get("currency"),
        "amountUsd": transaction_review.get("amountUsd"),
        "exchangeRateToUsd": transaction_review.get("exchangeRateToUsd"),
        "staffReviewThresholdUsd": transaction_review.get(
            "staffReviewThresholdUsd"
        ),
        "transactionReference": transaction_review.get("reference"),
        "transactionSourceEvidence": transaction_review.get("sourceEvidence"),
        "sourceCategory": source_category,
        "sourceCategoryLabel": source_category_label,
        "reviewerId": principal["id"],
        "reviewedAt": now,
        "evidenceReferences": evidence_references,
        "notes": notes,
        "decisionHistory": [*old_history, audit_event],
        "requestedEvidence": requested_evidence if result == "PENDING_REVIEW" else None,
        "penaltyPoints": 0.0,
        "requestedPenaltyPoints": new_penalty_points,
        "penaltyReason": notes if result == "UNVERIFIED" else None,
        "reviewRevision": review_revision + 1,
        "deductionExempt": existing_review.get("deductionExempt") is True,
        "deductionExemptionUpdatedBy": existing_review.get(
            "deductionExemptionUpdatedBy"
        ),
        "deductionExemptionUpdatedAt": existing_review.get(
            "deductionExemptionUpdatedAt"
        ),
    }

    revision_path = f"{review_path}.reviewRevision"
    update_query: dict[str, Any] = {
        "_id": document["_id"],
        "status": {"$nin": ["DELETED", "REPLACED"]},
    }
    if "reviewRevision" in existing_review:
        update_query[revision_path] = review_revision
    else:
        update_query[revision_path] = {"$exists": False}
    updated = await database["documents"].update_one(
        update_query,
        {
            "$set": {
                review_path: review,
                "updatedAt": datetime.now(timezone.utc),
            },
            "$inc": {"transactionSourceReviewRevision": 1},
            "$push": {"transactionSourceReviewAudit": audit_event},
        },
    )
    if not updated.matched_count:
        raise APIError(409, "Transaction review changed; try again")

    progress_projection = {
        key: value
        for key, value in source_review_projection.items()
        if key != "bankStatementAnalysis.transactions"
    }
    latest = await database["documents"].find_one(
        {"_id": document["_id"]},
        progress_projection,
    )
    transaction_source_review_revision = int(
        (latest or {}).get("transactionSourceReviewRevision") or 0
    )
    latest = latest or {}
    latest_bank_statement_analysis = dict(
        latest.get("bankStatementAnalysis") or {}
    )
    updated_reviews, source_review_progress = _source_review_progress(
        latest,
        latest_bank_statement_analysis,
    )
    latest_bank_score = dict(
        latest_bank_statement_analysis.get("bankStatementScore") or {}
    )
    latest_bank_score["transactionReviews"] = updated_reviews
    latest_bank_statement_analysis["bankStatementScore"] = latest_bank_score
    verification_blockers = _bank_statement_verification_blockers(
        latest,
        latest.get("abaStatementAnalysis") or {},
        latest_bank_statement_analysis,
    )
    source_review_progress["verificationEligible"] = (
        _bank_statement_verification_eligible(
            latest,
            latest.get("abaStatementAnalysis") or {},
            source_review_progress,
            verification_blockers,
        )
    )
    return JSONResponse(
        content={
            "transactionReview": transaction_result_fields(result, review),
            "transactionSourceReviewRevision": transaction_source_review_revision,
            "sourceReviewRecalculationStatus": "NOT_FINALIZED",
            "sourceReviewProgress": source_review_progress,
            "verificationBlockers": verification_blockers,
            "audit": audit_event,
            "auditHistory": [*old_history, audit_event],
        },
        headers={"Cache-Control": "no-store"},
    )


@router.post(
    "/documents/{document_id}/transactions/{transaction_index}/source-review-deduction-exemption"
)
async def set_transaction_source_review_deduction_exemption(
    document_id: str,
    transaction_index: int,
    payload: dict[str, Any],
    database: AsyncDatabase = Depends(get_mongo_database),
    principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF")),
) -> JSONResponse:
    if transaction_index < 0:
        raise APIError(400, "Transaction index must be non-negative")
    deduction_exempt = payload.get("deductionExempt")
    if not isinstance(deduction_exempt, bool):
        raise APIError(400, "deductionExempt must be a boolean")

    document = await database["documents"].find_one(id_query(document_id))
    if (
        not document
        or document.get("status") in {"DELETED", "REPLACED"}
        or not (
            str(document.get("requirementCode") or "").casefold()
            == "bank_statement"
            or isinstance(document.get("abaStatementAnalysis"), dict)
        )
    ):
        raise APIError(404, "Current bank statement not found")
    if not isinstance(document.get("bankStatementAnalysis"), dict):
        raise APIError(409, "Bank statement scoring is not available for this document")

    policy_record = await database["business_rules"].find_one(
        {"_id": "visa_financial_rules"}
    )
    policy = validate_rule_policy(
        policy_record.get("policy") if policy_record else DEFAULT_RULE_POLICY
    )
    application = await database["visaapplications"].find_one(
        id_query(str(document.get("applicationId") or ""))
    )
    applicant_id = str(
        (application or {}).get("customer")
        or (application or {}).get("customerId")
        or document.get("customerId")
        or ""
    )
    applicant = (
        await database["customers"].find_one(id_query(applicant_id))
        if applicant_id
        else None
    ) or {}
    scoring_context = bank_statement_scoring_context(application or {}, document)
    score_config = bank_statement_scoring_policy(
        policy["bank_statement_scoring"],
        scoring_context,
    )
    fields = document.get("extractedFields") or {}
    source_reviews = dict(document.get("transactionSourceReviews") or {})
    current_scoring = score_bank_statement(
        fields,
        raw_text=str(document.get("ocrText") or ""),
        config=score_config,
        financial_config=policy["financial_scoring"],
        applicant_name=str(applicant.get("fullName") or ""),
        ocr_complete=str(document.get("ocrStatus") or "").upper() == "OCR_COMPLETED",
        transaction_source_reviews=source_reviews,
        document_id=str(document.get("_id") or ""),
    )
    current_scoring[
        "visaRequirementConfigurationFingerprint"
    ] = scoring_context["configurationFingerprint"]
    transaction_review = next(
        (
            item
            for item in (current_scoring.get("bankStatementScore") or {}).get(
                "transactionReviews",
                [],
            )
            if item.get("transactionIndex") == transaction_index
        ),
        None,
    )
    if transaction_review is None:
        raise APIError(
            404,
            "Transaction does not meet the configured staff-review threshold",
        )
    current_exemption = transaction_review.get("deductionExempt") is True
    if current_exemption == deduction_exempt:
        account_number = _account_number_from(document)
        return JSONResponse(
            content={
                "bankStatementAnalysis": _public_analysis(
                    document["bankStatementAnalysis"],
                    {account_number} if account_number else set(),
                ),
                "deductionExempt": current_exemption,
                "audit": None,
                "auditHistory": document.get("transactionSourceReviewAudit") or [],
                "transactionSourceReviewRevision": int(
                    document.get("transactionSourceReviewRevision") or 0
                ),
            },
            headers={"Cache-Control": "no-store"},
        )

    current_transactions = current_scoring.get("transactions") or []
    if transaction_index >= len(current_transactions):
        raise APIError(404, "Transaction was not found in the current statement")
    transaction_identity = _transaction_identity(
        current_transactions[transaction_index]
    )
    source_review_key = str(transaction_index)
    existing_review = source_reviews.get(source_review_key)
    if not isinstance(existing_review, dict):
        existing_review = {}
    if (
        existing_review.get("transactionIdentity")
        and existing_review["transactionIdentity"] != transaction_identity
    ):
        existing_review = {}
    previous_history = existing_review.get("decisionHistory")
    if not isinstance(previous_history, list):
        previous_history = []

    now = datetime.now(timezone.utc).isoformat()
    audit_event = {
        "action": "DEDUCTION_EXEMPTION_CHANGED",
        "transactionIndex": transaction_index,
        "transactionIdentity": transaction_identity,
        "transactionReference": transaction_review.get("reference"),
        "reviewerId": principal["id"],
        "reviewedAt": now,
        "previousValue": current_exemption,
        "newValue": deduction_exempt,
        "previousDeductionPoints": float(
            (transaction_review.get("sourceDeduction") or {}).get("points") or 0.0
        ),
    }
    source_reviews[source_review_key] = {
        **existing_review,
        "status": transaction_review.get("status", "PENDING_REVIEW"),
        "transactionIdentity": transaction_identity,
        "deductionExempt": deduction_exempt,
        "deductionExemptionUpdatedBy": principal["id"],
        "deductionExemptionUpdatedAt": now,
        "decisionHistory": [*previous_history, audit_event],
    }

    rescored = score_bank_statement(
        fields,
        raw_text=str(document.get("ocrText") or ""),
        config=score_config,
        financial_config=policy["financial_scoring"],
        applicant_name=str(applicant.get("fullName") or ""),
        ocr_complete=str(document.get("ocrStatus") or "").upper() == "OCR_COMPLETED",
        transaction_source_reviews=source_reviews,
        document_id=str(document.get("_id") or ""),
    )
    rescored[
        "visaRequirementConfigurationFingerprint"
    ] = scoring_context["configurationFingerprint"]
    rescored["bankAnalysisInputFingerprint"] = (
        bank_statement_analysis_input_fingerprint(
            {
                **document,
                "extractedFields": fields,
                "transactionSourceReviews": source_reviews,
            }
        )
    )
    rescored.update(
        calculate_bank_score_assessment(
            {
                **document,
                "transactionSourceReviews": source_reviews,
                "bankStatementAnalysis": rescored,
            },
            rescored,
        )
    )
    existing_analysis = document.get("bankStatementAnalysis") or {}
    for field in (
        "status",
        "workflowStatus",
        "staffReviewStatus",
        "documentReviewStatus",
        "financialEvidenceStatus",
        "sourceReviewStatus",
        "reviewedAt",
        "reviewerId",
        "reviewNote",
    ):
        if field in existing_analysis:
            rescored[field] = existing_analysis[field]
    reviewed_transaction = next(
        (
            item
            for item in (
                rescored.get("bankStatementScore") or {}
            ).get("transactionReviews", [])
            if item.get("transactionIndex") == transaction_index
        ),
        {},
    )
    updated_source_deduction = reviewed_transaction.get("sourceDeduction") or {}
    audit_event.update(
        {
            "newDeductionPoints": float(
                updated_source_deduction.get("points") or 0.0
            ),
            "deductionComponent": updated_source_deduction.get("componentKey"),
        }
    )
    source_reviews[source_review_key]["decisionHistory"][-1] = audit_event
    rescored["sourceReviewAudit"] = [
        *(document.get("transactionSourceReviewAudit") or []),
        audit_event,
    ]

    latest_application = (
        await database["visaapplications"].find_one(
            id_query(str(application.get("_id") or ""))
        )
        if application
        else None
    )
    latest_context = bank_statement_scoring_context(
        latest_application or {},
        document,
    )
    if (
        latest_context["configurationFingerprint"]
        != scoring_context["configurationFingerprint"]
    ):
        raise APIError(
            409,
            "VISA requirements changed; reload before saving the deduction setting",
        )

    revision = int(document.get("transactionSourceReviewRevision") or 0)
    update = {
        "$set": {
            "transactionSourceReviews": source_reviews,
            "transactionSourceReviewRevision": revision + 1,
            "bankStatementAnalysis": rescored,
            "updatedAt": datetime.now(timezone.utc),
        },
        "$push": {"transactionSourceReviewAudit": audit_event},
    }
    updated = await database["documents"].update_one(
        {
            "_id": document["_id"],
            "transactionSourceReviewRevision": revision,
        },
        update,
    )
    if not updated.matched_count and revision == 0:
        updated = await database["documents"].update_one(
            {
                "_id": document["_id"],
                "transactionSourceReviewRevision": {"$exists": False},
            },
            {
                "$set": {
                    **update["$set"],
                    "transactionSourceReviewRevision": 1,
                },
                "$push": update["$push"],
            },
        )
    if not updated.matched_count:
        raise APIError(409, "Transaction review changed; reload before saving")
    if application:
        await _invalidate_aba_case(database, application)

    account_number = _account_number_from(document)
    return JSONResponse(
        content={
            "bankStatementAnalysis": _public_analysis(
                rescored,
                {account_number} if account_number else set(),
            ),
            "deductionExempt": deduction_exempt,
            "audit": audit_event,
            "auditHistory": [
                *(document.get("transactionSourceReviewAudit") or []),
                audit_event,
            ],
            "transactionSourceReviewRevision": revision + 1,
        },
        headers={"Cache-Control": "no-store"},
    )


@router.post("/documents/{document_id}/aba/select-primary")
async def select_primary_document_aba(document_id: str, payload: dict[str, Any],
                                       database: AsyncDatabase = Depends(get_mongo_database),
                                       principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF"))) -> JSONResponse:
    document, application = await _aba_case_document(document_id, database)
    analysis = document["abaStatementAnalysis"]
    if payload.get("analysisRevision") != analysis["analysisRevision"]:
        raise APIError(409, "Analysis changed; reload before selecting")
    reason = str(payload.get("reason") or "").strip()
    if len(reason) < 8:
        raise APIError(400, "A selection reason of at least 8 characters is required")
    if analysis.get("reviewStatus") != "VERIFIED" or analysis.get("reconciliationStatus") != "RECONCILED":
        raise APIError(409, "Review the exact bank evidence and reconciliation before selecting it")
    event = {"documentId": document_id, "analysisRevision": analysis["analysisRevision"], "reason": reason,
             "actorId": principal["id"], "at": datetime.now(timezone.utc).isoformat()}
    await database["visaapplications"].update_one({"_id": application["_id"]},
        {"$set": {"selectedBankDocumentId": document_id, "selectedBankAnalysisRevision": analysis["analysisRevision"]},
         "$push": {"bankSelectionHistory": event}})
    await _invalidate_aba_case(database, {**application,"selectedBankDocumentId":document_id})
    fresh = await database["documents"].find_one(id_query(document_id))
    if not fresh or (fresh.get("abaStatementAnalysis") or {}).get("analysisRevision") != analysis["analysisRevision"]:
        raise APIError(409, "Bank evidence changed during selection; reload and review the current revision")
    return JSONResponse(content=_aba_response(document, {**application,"selectedBankDocumentId":document_id,"selectedBankAnalysisRevision":analysis["analysisRevision"]}), headers={"Cache-Control":"no-store"})
