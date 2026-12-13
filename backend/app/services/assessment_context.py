"""Shared immutable assessment context and deterministic prediction invalidation.

Fingerprints contain hashes, not exposed source text. Volatile workflow locks and
prediction timestamps are intentionally excluded so writing a result cannot make
that same result stale.
"""
from __future__ import annotations

import hashlib
import json
import math
from datetime import date, datetime, timezone
from decimal import Decimal
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .document_applicability import applicable_document_requirements, calculate_applicant_age

LEGACY_FEATURE_SCHEMA = "visa-legacy-v1"
ABA_FEATURE_SCHEMA = "visa-aba-evidence-v1"
BANK_TRANSACTION_THRESHOLD_RESOLVER_VERSION = 2


def _json_default(value: Any):
    if isinstance(value, datetime):
        normalized=value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)
        return normalized.isoformat()
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, Decimal):
        return str(value)
    return str(value)


def digest(value: Any) -> str:
    content = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, default=_json_default)
    return hashlib.sha256(content.encode("utf-8")).hexdigest()


def policy_snapshot(application: dict[str, Any]) -> dict[str, Any] | None:
    snapshot = application.get("evidencePolicySnapshot")
    return snapshot if isinstance(snapshot, dict) and isinstance(snapshot.get("requirements"), list) else None


def application_requirements(application: dict[str, Any], current: list[dict[str, Any]]) -> list[dict[str, Any]]:
    snapshot = policy_snapshot(application)
    application_snapshot = application.get("requirementSnapshot")
    rows = (
        snapshot["requirements"]
        if snapshot is not None
        else application_snapshot
        if isinstance(application_snapshot, list) and application_snapshot
        else current
    )
    return [{**row, "requirementId": str(row.get("requirementId") or row.get("_id") or "")} for row in rows]


def applicable_requirement_ids(
    application: dict[str, Any],
    requirements: list[dict[str, Any]],
) -> set[str]:
    applicant_context = dict(application.get("applicantContext") or {})
    applicant_context.setdefault("gender", application.get("gender") or "")
    applicant_context.setdefault(
        "dateOfBirth", applicant_context.get("dateOfBirth") or application.get("dateOfBirth")
    )
    if applicant_context.get("age") is None:
        applicant_context["age"] = calculate_applicant_age(
            applicant_context.get("dateOfBirth")
        )
    for field in ("gender", "maritalStatus", "previousTravelHistory"):
        applicant_context[field] = str(applicant_context.get(field) or "").strip().casefold()

    applicable = applicable_document_requirements(requirements, applicant_context)
    requirement_ids = {
        str(row.get("requirementId") or row.get("_id") or "")
        for row in applicable
        if isinstance(row, dict)
    }
    configured_ids = application.get("applicableRequirementIds")
    if not isinstance(configured_ids, list):
        return requirement_ids
    return {str(requirement_id) for requirement_id in configured_ids} & requirement_ids


def bank_statement_scoring_context(
    application: dict[str, Any],
    document: dict[str, Any],
) -> dict[str, Any]:
    requirement_id = str(document.get("requirementId") or "")
    requirement = next(
        (
            row
            for row in application_requirements(application, [])
            if row.get("requirementId") == requirement_id
        ),
        None,
    )
    document_configuration = (
        requirement.get("documentConfiguration")
        if isinstance(requirement, dict)
        else None
    )
    threshold_fields = (
        "moneyInThresholdUsd",
        "moneyOutThresholdUsd",
        "lowBalanceThresholdUsd",
    )
    transaction_review_thresholds: dict[str, Any] = {}
    if isinstance(document_configuration, dict):
        for field in threshold_fields:
            if field not in document_configuration:
                continue
            value = document_configuration[field]
            if isinstance(value, bool):
                raise ValueError(f"documentConfiguration.{field} must be numeric")
            try:
                number = float(value)
            except (TypeError, ValueError) as error:
                raise ValueError(
                    f"documentConfiguration.{field} must be numeric"
                ) from error
            if not math.isfinite(number) or number < 0:
                raise ValueError(f"documentConfiguration.{field} is out of range")
            transaction_review_thresholds[field] = number
        currency = str(document_configuration.get("currency") or "USD").upper()
        if transaction_review_thresholds and currency != "USD":
            raise ValueError("Transaction review thresholds must use USD")
        if transaction_review_thresholds:
            transaction_review_thresholds["currency"] = currency
    fingerprint_requirement = dict(requirement or {})
    if isinstance(document_configuration, dict):
        fingerprint_requirement["documentConfiguration"] = {
            key: value
            for key, value in document_configuration.items()
            if key != "minimumStatementPeriodMonths"
        }

    return {
        "transactionReviewThresholds": transaction_review_thresholds,
        "configurationFingerprint": digest(
            {
                "visaTypeId": application.get("visaTypeId"),
                "visaType": application.get("visaType"),
                "visaTypeCode": application.get("visaTypeCode"),
                "requirementsConfigurationVersion": application.get(
                    "requirementsConfigurationVersion"
                ),
                "policyVersionId": application.get("policyVersionId"),
                "requirement": fingerprint_requirement or None,
            }
        ),
    }


_BANK_TRANSACTION_THRESHOLD_FIELDS = (
    ("moneyInThresholdUsd", "money_in_flag_threshold_usd", "moneyIn"),
    ("moneyOutThresholdUsd", "money_out_flag_threshold_usd", "moneyOut"),
    (
        "lowBalanceThresholdUsd",
        "transaction_balance_flag_threshold_usd",
        "lowBalance",
    ),
)


def bank_statement_scoring_policy(
    default_policy: dict[str, Any],
    scoring_context: dict[str, Any],
) -> dict[str, Any]:
    policy = dict(default_policy)
    thresholds = scoring_context.get("transactionReviewThresholds") or {}
    threshold_sources = {}
    for requirement_key, policy_key, source_key in _BANK_TRANSACTION_THRESHOLD_FIELDS:
        value = thresholds.get(requirement_key)
        if value is not None:
            policy[policy_key] = value
            threshold_sources[source_key] = "VISA_CONFIGURATION"
        else:
            threshold_sources[source_key] = "SYSTEM_DEFAULT"
    policy["_transaction_review_threshold_sources"] = threshold_sources
    return policy


def bank_statement_analysis_thresholds_match_snapshot(
    analysis: dict[str, Any],
    scoring_context: dict[str, Any],
) -> bool:
    requirements = (
        (analysis.get("bankStatementScore") or {}).get(
            "transactionReviewRequirements"
        )
        or {}
    )
    if (
        requirements.get("thresholdResolverVersion")
        != BANK_TRANSACTION_THRESHOLD_RESOLVER_VERSION
    ):
        return False
    sources = requirements.get("thresholdSources") or {}
    thresholds = scoring_context.get("transactionReviewThresholds") or {}
    score = analysis.get("bankStatementScore") or {}
    expected_flag_thresholds = {
        "moneyInThresholdUsd": (
            "moneyInFlagThresholdUsd",
            "MONEY_IN_THRESHOLD",
        ),
        "moneyOutThresholdUsd": (
            "moneyOutFlagThresholdUsd",
            "MONEY_OUT_THRESHOLD",
        ),
        "lowBalanceThresholdUsd": (
            "lowBalanceThresholdUsd",
            "TRANSACTION_BALANCE_BELOW_MINIMUM",
        ),
    }
    for requirement_key, _, source_key in _BANK_TRANSACTION_THRESHOLD_FIELDS:
        expected = thresholds.get(requirement_key)
        if expected is None:
            continue
        response_key, flag_type = expected_flag_thresholds[requirement_key]
        actual = requirements.get(
            response_key
        )
        try:
            if float(actual) != float(expected):
                return False
        except (TypeError, ValueError):
            return False
        if sources.get(source_key) != "VISA_CONFIGURATION":
            return False
        for flag in score.get("triggeredFlags") or []:
            if not isinstance(flag, dict) or flag.get("flagType") != flag_type:
                continue
            try:
                if float(flag.get("thresholdUsd")) != float(expected):
                    return False
            except (TypeError, ValueError):
                return False
        for transaction in score.get("transactionReviews") or []:
            if not isinstance(transaction, dict):
                continue
            for flag in transaction.get("transactionFlags") or []:
                if not isinstance(flag, dict) or flag.get("flagType") != flag_type:
                    continue
                try:
                    if float(flag.get("thresholdUsd")) != float(expected):
                        return False
                except (TypeError, ValueError):
                    return False
    return True


def bank_statement_analysis_input_fingerprint(document: dict[str, Any]) -> str:
    return digest(
        {
            "contentHash": document.get("contentHash"),
            "ocrStatus": document.get("ocrStatus"),
            "extractedFields": document.get("extractedFields") or {},
            "transactionSourceReviews": document.get("transactionSourceReviews")
            or {},
        }
    )


def canonical_summary(application, requirements, documents, not_applicable=None, **kwargs):
    snapshot = policy_snapshot(application)
    if snapshot is None:
        from .document_metrics import summarize_documents
        applicable_ids = applicable_requirement_ids(application, requirements)
        requirement_ids = {
            str(row.get("requirementId") or row.get("_id") or "")
            for row in requirements
            if isinstance(row, dict)
        }
        excluded = {str(item) for item in (not_applicable or set())}
        excluded.update(requirement_ids - applicable_ids)
        applicable_documents = (
            [
                document
                for document in documents
                if str(
                    document.get("requirementId")
                    or document.get("requirement")
                    or ""
                )
                in applicable_ids
            ]
            if isinstance(application.get("applicableRequirementIds"), list)
            else documents
        )
        return summarize_documents(
            requirements,
            applicable_documents,
            excluded,
            **kwargs,
        )
    from .evidence_scoring import calculate_evidence_assessment
    return calculate_evidence_assessment(snapshot["requirements"], documents, policy=snapshot, application=application)


def prediction_fingerprint(application, customer, requirements, documents, model_version=None, financial_policy=None):
    app_fields = {key: application.get(key) for key in (
        "_id", "visaTypeId", "visaType", "countryId", "destination", "visaCategory", "category",
        "policyVersionId", "evidencePolicySnapshot", "requirementSnapshot", "selectedBankDocumentId", "selectedBankAnalysisRevision",
        "notApplicableRequirements", "applicabilityDecisions", "financialPolicySnapshot", "travelStartDate", "travelEndDate",
        "primaryDocumentSelections", "applicantContext", "assessmentTimezone",
        "verifiedPredictionInputs",
    )}
    # Document timestamps and all evidence/review revisions affect the result;
    # private content is represented only inside this non-reversible hash.
    evidence = [{k: v for k, v in d.items() if k not in {
        "ocrProgressPercent", "ocrProgress", "ocrPagesProcessed", "lastAccessedAt", "predictionStatus",
    }} for d in documents if str(d.get("status") or "").upper() not in {"DELETED", "REPLACED"}]
    evidence.sort(key=lambda d: str(d.get("_id") or ""))
    try:
        assessment_zone=ZoneInfo((policy_snapshot(application) or {}).get("timezone") or "Asia/Phnom_Penh")
    except ZoneInfoNotFoundError:
        assessment_zone=timezone.utc
    # Recency, expiry, and effective-date gates can change without any file edit.
    # Reuse is therefore scoped to the local policy assessment day.
    assessment_day=datetime.now(assessment_zone).date().isoformat()
    return digest({"application": app_fields, "customer": customer, "requirements": requirements, "assessmentDay":assessment_day,
                   "documents": evidence, "modelVersion": model_version, "financialPolicy": financial_policy})


def selected_bank_document(application, documents):
    candidates = [d for d in documents if str(d.get("requirementCode") or "").casefold() == "bank_statement"
                  or isinstance(d.get("abaStatementAnalysis"), dict)]
    selected = str(application.get("selectedBankDocumentId") or "")
    if selected:
        return next((d for d in candidates if str(d.get("_id") or "") == selected), None)
    # No arbitrary "first row" selection. A unique candidate is unambiguous,
    # while multiple candidates require a recorded primary choice.
    return candidates[0] if len(candidates) == 1 else None


def bank_verified_for_prediction(document):
    if not isinstance(document, dict) or str(document.get("status") or "").upper() != "VERIFIED":
        return False
    aba = document.get("abaStatementAnalysis")
    if not isinstance(aba, dict):
        return True  # legacy documents retain legacy-model compatibility
    return (aba.get("reconciliationStatus") == "RECONCILED" and aba.get("reviewStatus") == "VERIFIED"
            and aba.get("statementStrengthScore") is not None
            and not aba.get("issues"))
