from __future__ import annotations

import json
import re
from copy import deepcopy
from datetime import date
from typing import Any

from ..api.document_workflow import has_completed_ocr
from .bank_statement_scoring import (
    analyze_bank_statement,
    normalize_bank_fields,
)
from .readiness_scoring import calculate_bank_score_assessment
from .transaction_normalization import normalize_transactions, parse_transaction_date


_GROUP_IDENTITY_FIELDS = {
    "accountHolderName": ("accountHolderName", "account_holder_name"),
    "accountNumber": ("accountNumber", "account_number", "accountNo"),
}


def _normalized_identity(value: Any, *, account_number: bool = False) -> str:
    normalized = str(value or "").casefold()
    if account_number:
        return "".join(character for character in normalized if character.isalnum())
    return " ".join(re.findall(r"\w+", normalized))


def _transaction_key(transaction: dict[str, Any]) -> tuple[Any, ...] | None:
    reference = str(
        transaction.get("referenceNumber")
        or transaction.get("reference_number")
        or transaction.get("reference")
        or ""
    ).strip().casefold()
    date_value = str(transaction.get("date") or transaction.get("transactionDate") or "")
    amount = transaction.get("amount")
    currency = str(transaction.get("currency") or "").upper()
    direction = str(transaction.get("direction") or transaction.get("type") or "").casefold()
    description = " ".join(
        str(transaction.get("description") or "").casefold().split()
    )
    balance = transaction.get(
        "running_balance",
        transaction.get("runningBalance", transaction.get("balance")),
    )
    if reference:
        return date_value, amount, currency, direction, reference
    if not date_value and amount is None and not description:
        return None
    return date_value, amount, currency, direction, description, balance


def _transaction_identity(transaction: dict[str, Any]) -> dict[str, Any]:
    reference = (
        transaction.get("referenceNumber")
        or transaction.get("reference_number")
        or transaction.get("reference")
    )
    return {
        "date": transaction.get("date"),
        "amount": transaction.get("amount"),
        "currency": transaction.get("currency"),
        "direction": transaction.get("direction") or transaction.get("type"),
        "description": transaction.get("description"),
        "reference": str(reference).strip() if reference else None,
    }


def _review_for_transaction(
    document: dict[str, Any],
    index: int,
    *,
    include_unfinalized: bool = False,
) -> dict[str, Any] | None:
    if (
        not include_unfinalized
        and int(document.get("transactionSourceReviewRevision") or 0)
        > int(document.get("bankStatementScoreRevision") or 0)
    ):
        return None
    reviews = document.get("transactionSourceReviews")
    if isinstance(reviews, dict):
        review = reviews.get(str(index), reviews.get(index))
        return review if isinstance(review, dict) else None
    if isinstance(reviews, list):
        return next(
            (
                item
                for item in reviews
                if isinstance(item, dict)
                and item.get("transactionIndex") == index
            ),
            None,
        )
    return None


def _merge_review_candidates(
    candidates: list[dict[str, Any]],
    transaction: dict[str, Any],
) -> dict[str, Any]:
    status_priority = {
        "UNVERIFIED": 3,
        "SOURCE_UNVERIFIED": 3,
        "PENDING_REVIEW": 2,
        "CONFIRMED": 1,
        "SOURCE_CONFIRMED": 1,
    }
    selected = max(
        candidates,
        key=lambda item: status_priority.get(
            str(item.get("status") or "PENDING_REVIEW").upper(), 2
        ),
    )
    merged = deepcopy(selected)
    history = [
        entry
        for item in candidates
        for entry in (
            item.get("decisionHistory")
            or item.get("reviewHistory")
            or []
        )
        if isinstance(entry, dict)
    ]
    if history:
        merged["decisionHistory"] = history
    references = [
        entry
        for item in candidates
        for entry in item.get("evidenceReferences") or []
    ]
    if references:
        merged["evidenceReferences"] = list(
            {json.dumps(item, sort_keys=True, default=str): item for item in references}.values()
        )
    merged["transactionIdentity"] = _transaction_identity(transaction)
    return merged


def _unique_records(documents: list[dict[str, Any]], field_name: str) -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    seen: set[str] = set()
    for document in documents:
        fields = normalize_bank_fields(document.get("extractedFields") or {})
        values = fields.get(field_name)
        if not isinstance(values, list):
            continue
        for item in values:
            if not isinstance(item, dict):
                continue
            identity = json.dumps(item, sort_keys=True, default=str)
            if identity in seen:
                continue
            seen.add(identity)
            records.append(dict(item))
    return records


def _period_date(fields: dict[str, Any], field: str) -> date | None:
    value = fields.get(field)
    if not value and isinstance(fields.get("statementPeriod"), dict):
        period_key = "startDate" if field == "statementStartDate" else "endDate"
        value = fields["statementPeriod"].get(period_key)
    parsed, ambiguous = parse_transaction_date(value)
    return parsed if not ambiguous else None


def _boundary_balance(
    field_records: list[tuple[date | None, Any]],
    *,
    earliest: bool,
) -> Any:
    available = [(period, value) for period, value in field_records if period and value is not None]
    if not available:
        return None
    boundary = min(period for period, _ in available) if earliest else max(
        period for period, _ in available
    )
    values = {
        json.dumps(value, sort_keys=True, default=str)
        for period, value in available
        if period == boundary
    }
    if len(values) != 1:
        return None
    return next(
        value for period, value in available if period == boundary
    )


def merge_bank_statement_group(
    documents: list[dict[str, Any]],
    *,
    include_unfinalized_reviews: bool = False,
) -> dict[str, Any]:
    """Combine statement evidence only within one application and requirement."""
    if not documents:
        raise ValueError("A bank statement group must contain at least one document.")

    application_ids = {str(item.get("applicationId") or "") for item in documents}
    requirement_ids = {
        str(item.get("requirementId") or item.get("requirement") or "")
        for item in documents
    }
    if (
        len(application_ids) != 1
        or not next(iter(application_ids))
        or len(requirement_ids) != 1
        or not next(iter(requirement_ids))
    ):
        raise ValueError("Bank statement documents must share the same application and requirement.")

    normalized_fields = [
        normalize_bank_fields(item.get("extractedFields") or {})
        for item in documents
    ]
    normalized_transactions = [
        normalize_transactions(
            fields.get("transactionHistory") or [],
            default_currency=fields.get("currency"),
        )["transactions"]
        for fields in normalized_fields
    ]
    conflicts: list[str] = []
    common_fields: dict[str, Any] = {}
    for field, aliases in _GROUP_IDENTITY_FIELDS.items():
        values = []
        for document, fields in zip(documents, normalized_fields):
            value = next((fields.get(key) for key in aliases if fields.get(key)), None)
            account_information = (
                (document.get("bankStatementAnalysis") or {}).get(
                    "accountInformation"
                )
                or {}
            )
            if value is None and isinstance(account_information, dict):
                value = next(
                    (
                        account_information.get(key)
                        for key in aliases
                        if account_information.get(key)
                    ),
                    None,
                )
            if value not in (None, ""):
                values.append(value)
        normalized = {
            _normalized_identity(value, account_number=field == "accountNumber")
            for value in values
        }
        if len(normalized) > 1:
            conflicts.append(field)
        elif values:
            common_fields[field] = values[0]

    ocr_complete = all(has_completed_ocr(item) for item in documents)
    if conflicts:
        return {
            "compatible": False,
            "conflicts": conflicts,
            "ocrComplete": ocr_complete,
            "fields": {},
            "rawText": "",
            "transactionSourceReviews": {},
            "transactionCount": sum(len(items) for items in normalized_transactions),
        }

    start_dates = [_period_date(fields, "statementStartDate") for fields in normalized_fields]
    end_dates = [_period_date(fields, "statementEndDate") for fields in normalized_fields]
    known_starts = [item for item in start_dates if item]
    known_ends = [item for item in end_dates if item]
    transactions: list[dict[str, Any]] = []
    seen_transactions: dict[tuple[Any, ...], tuple[str, int]] = {}
    review_candidates: dict[int, list[dict[str, Any]]] = {}
    for document, normalized in zip(documents, normalized_transactions):
        document_id = str(document.get("_id") or "")
        for source_index, transaction in enumerate(normalized):
            key = _transaction_key(transaction)
            prior = seen_transactions.get(key) if key is not None else None
            cross_document_duplicate = prior is not None and prior[0] != document_id
            if cross_document_duplicate:
                target_index = prior[1]
            else:
                target_index = len(transactions)
                transactions.append(transaction)
                if key is not None:
                    seen_transactions.setdefault(key, (document_id, target_index))
            review = _review_for_transaction(
                document,
                source_index,
                include_unfinalized=include_unfinalized_reviews,
            )
            if review:
                review_candidates.setdefault(target_index, []).append(review)

    merged_reviews = {
        str(index): _merge_review_candidates(candidates, transactions[index])
        for index, candidates in review_candidates.items()
        if candidates
    }
    fields: dict[str, Any] = {
        **common_fields,
        "transactionHistory": transactions,
        "monthlyClosingBalances": _unique_records(
            documents, "monthlyClosingBalances"
        ),
        "monthlyBalanceHistory": _unique_records(
            documents, "monthlyBalanceHistory"
        ),
        "historicalTransactionHistory": [
            item
            for item in _unique_records(documents, "historicalTransactionHistory")
        ],
    }
    if known_starts:
        fields["statementStartDate"] = min(known_starts).isoformat()
    if known_ends:
        fields["statementEndDate"] = max(known_ends).isoformat()
    if known_starts and known_ends:
        fields["statementPeriod"] = {
            "startDate": fields["statementStartDate"],
            "endDate": fields["statementEndDate"],
        }
    fields["openingBalance"] = _boundary_balance(
        [
            (start_dates[index], normalized_fields[index].get("openingBalance"))
            for index in range(len(documents))
        ],
        earliest=True,
    )
    fields["closingBalance"] = _boundary_balance(
        [
            (end_dates[index], normalized_fields[index].get("closingBalance"))
            for index in range(len(documents))
        ],
        earliest=False,
    )
    currencies = {
        str(item.get("currency") or "").upper()
        for item in normalized_fields
        if item.get("currency")
    }
    if len(currencies) == 1:
        fields["currency"] = next(iter(currencies))
    for field in ("bankName", "averageBalance"):
        values = {
            json.dumps(item.get(field), sort_keys=True, default=str)
            for item in normalized_fields
            if item.get(field) not in (None, "")
        }
        if len(values) == 1:
            fields[field] = next(
                item[field] for item in normalized_fields if item.get(field) not in (None, "")
            )
    if transactions:
        fields["deposits"] = round(
            sum(
                float(item["amount"])
                for item in transactions
                if item.get("direction") == "credit" and item.get("amount") is not None
            ),
            2,
        )
        fields["withdrawals"] = round(
            sum(
                float(item["amount"])
                for item in transactions
                if item.get("direction") == "debit" and item.get("amount") is not None
            ),
            2,
        )
    return {
        "compatible": True,
        "conflicts": [],
        "ocrComplete": ocr_complete,
        "fields": fields,
        "rawText": "\n".join(
            str(item.get("ocrText") or "") for item in documents if item.get("ocrText")
        ),
        "transactionSourceReviews": merged_reviews,
        "transactionCount": len(transactions),
    }


def calculate_bank_statement_group(
    documents: list[dict[str, Any]],
    *,
    applicant_name: str,
    config: dict[str, Any],
    financial_config: dict[str, Any],
    requirement_maximum: float,
    include_unfinalized_reviews: bool = False,
) -> dict[str, Any]:
    """Calculate one diagnostic score for a group without mutating its source files."""
    merged = merge_bank_statement_group(
        documents,
        include_unfinalized_reviews=include_unfinalized_reviews,
    )
    file_statuses = {
        str(item.get("status") or "PROCESSING").upper() for item in documents
    }
    source_manual_review = any(
        bool(
            (item.get("bankStatementAnalysis") or {}).get("manualReviewRequired")
            or (
                (item.get("bankStatementAnalysis") or {})
                .get("bankStatementScore", {})
                .get("manualReviewRequired")
            )
        )
        for item in documents
    )
    needs_review = (
        bool(merged["conflicts"])
        or source_manual_review
        or bool(file_statuses.intersection({"NEEDS_REVIEW", "SUSPICIOUS"}))
    )
    if needs_review:
        status = "NEEDS_REVIEW"
    elif not merged["ocrComplete"] or file_statuses.intersection(
        {"UPLOADED", "PROCESSING"}
    ):
        status = "PROCESSING"
    elif "FAILED" in file_statuses:
        status = "FAILED"
    elif "REJECTED" in file_statuses:
        status = "REJECTED"
    elif file_statuses == {"VERIFIED"}:
        status = "VERIFIED"
    else:
        status = "NEEDS_REVIEW"

    can_calculate = merged["compatible"] and merged["ocrComplete"]
    application_id = str(documents[0].get("applicationId") or "")
    requirement_id = str(
        documents[0].get("requirementId") or documents[0].get("requirement") or ""
    )
    group_id = f"{application_id}:{requirement_id}:BANK_STATEMENT"
    analysis = analyze_bank_statement(
        merged["fields"] if can_calculate else {},
        raw_text=merged["rawText"] if can_calculate else "",
        applicant_name=applicant_name,
        config=config,
        financial_config=financial_config,
        ocr_complete=can_calculate,
        transaction_source_reviews=merged["transactionSourceReviews"],
        document_id=group_id,
    )
    group_document = {
        "_id": group_id,
        "status": status,
        "transactionSourceReviews": merged["transactionSourceReviews"],
    }
    analysis.update(
        calculate_bank_score_assessment(
            group_document,
            analysis,
            requirement_maximum=requirement_maximum,
        )
    )
    if analysis.get("manualReviewRequired"):
        status = "NEEDS_REVIEW"
    return {
        "applicationId": application_id,
        "requirementId": requirement_id,
        "documentType": "BANK_STATEMENT",
        "documentIds": [str(item.get("_id") or "") for item in documents],
        "status": status,
        "ocrComplete": merged["ocrComplete"],
        "compatible": merged["compatible"],
        "conflicts": merged["conflicts"],
        "transactionCount": merged["transactionCount"],
        "financialRequirementStatus": analysis.get("financialRequirementStatus"),
        "manualReviewRequired": status == "NEEDS_REVIEW",
        "computedBankScore": analysis.get("computedBankScore"),
        "requirementContribution": analysis.get("requirementContribution"),
        "analysis": analysis,
    }
