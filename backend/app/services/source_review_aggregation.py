from __future__ import annotations

from typing import Any

from .bank_statement_scoring import _transaction_identity

SUPPORTED_SOURCE_REVIEW_FLAGS = frozenset(
    {
        "MONEY_IN_THRESHOLD",
        "MONEY_OUT_THRESHOLD",
        "TRANSACTION_BALANCE_BELOW_MINIMUM",
    }
)

_STATUS_ALIASES = {
    "SOURCE_CONFIRMED": "CONFIRMED",
    "SOURCE_UNVERIFIED": "UNVERIFIED",
}


def has_supported_source_review_flags(transaction_review: dict[str, Any]) -> bool:
    flags = transaction_review.get("transactionFlags")
    return isinstance(flags, list) and any(
        isinstance(flag, dict)
        and str(flag.get("flagType") or "").upper() in SUPPORTED_SOURCE_REVIEW_FLAGS
        for flag in flags
    )


def source_review_tab_counts(
    transactions: list[dict[str, Any]],
    transaction_reviews: list[dict[str, Any]],
) -> dict[str, int]:
    flags_by_transaction: dict[str, set[str]] = {}
    for review in transaction_reviews:
        if not isinstance(review, dict):
            continue
        transaction_index = review.get("transactionIndex")
        if (
            not isinstance(transaction_index, int)
            or isinstance(transaction_index, bool)
            or transaction_index < 0
            or transaction_index >= len(transactions)
        ):
            continue
        transaction_id = str(review.get("transactionId") or "").strip()
        transaction_key = (
            f"id:{transaction_id}"
            if transaction_id
            else f"index:{transaction_index}"
        )
        flags = flags_by_transaction.setdefault(transaction_key, set())
        for flag in review.get("transactionFlags") or []:
            if not isinstance(flag, dict):
                continue
            flag_type = str(flag.get("flagType") or "").upper()
            if flag_type in SUPPORTED_SOURCE_REVIEW_FLAGS:
                flags.add(flag_type)

    return {
        "all": len(transactions),
        "moneyIn": sum(
            "MONEY_IN_THRESHOLD" in flags
            for flags in flags_by_transaction.values()
        ),
        "moneyOut": sum(
            "MONEY_OUT_THRESHOLD" in flags
            for flags in flags_by_transaction.values()
        ),
        "balance": sum(
            "TRANSACTION_BALANCE_BELOW_MINIMUM" in flags
            for flags in flags_by_transaction.values()
        ),
    }


def _transaction_key(transaction_review: dict[str, Any]) -> str:
    transaction_id = transaction_review.get("transactionId")
    if transaction_id is not None and str(transaction_id).strip():
        return f"id:{str(transaction_id).strip()}"

    transaction_index = transaction_review.get("transactionIndex")
    return f"index:{transaction_index}"


def _legacy_identity_matches(
    saved_identity: dict[str, Any],
    current_identity: dict[str, Any],
) -> bool:
    identity_fields = ("date", "amount", "currency", "direction", "reference")
    return all(
        saved_identity.get(field) == current_identity.get(field)
        for field in identity_fields
    )


def _saved_decision(
    transaction_review: dict[str, Any],
    saved_reviews: dict[str, Any],
    transaction_index: int | None,
) -> tuple[dict[str, Any] | None, str | None, bool]:
    transaction_id = str(transaction_review.get("transactionId") or "").strip()
    identity = _transaction_identity(transaction_review)
    direct_key = str(transaction_index) if transaction_index is not None else None
    candidates: list[tuple[str, dict[str, Any]]] = []

    for saved_key, saved_review in saved_reviews.items():
        if not isinstance(saved_review, dict):
            continue
        saved_id = str(saved_review.get("transactionId") or "").strip()
        if transaction_id and saved_id == transaction_id:
            candidates.append((str(saved_key), saved_review))

    if not candidates and direct_key is not None:
        direct_review = saved_reviews.get(direct_key)
        if isinstance(direct_review, dict):
            saved_id = str(direct_review.get("transactionId") or "").strip()
            saved_identity = direct_review.get("transactionIdentity")
            if not saved_id:
                return direct_review, direct_key, False
            if (
                saved_id != transaction_id
                and isinstance(saved_identity, dict)
                and _legacy_identity_matches(saved_identity, identity)
            ):
                return direct_review, direct_key, False

    if not candidates:
        return None, None, False

    unique_candidates = {
        key: review for key, review in candidates
    }
    if len(unique_candidates) > 1:
        statuses = {
            _STATUS_ALIASES.get(
                str(review.get("status") or "").upper(),
                str(review.get("status") or "").upper(),
            )
            for review in unique_candidates.values()
        }
        if len(statuses) > 1:
            return None, None, True

    selected_key, selected_review = max(
        unique_candidates.items(),
        key=lambda item: str(item[1].get("reviewedAt") or ""),
    )
    return selected_review, selected_key, False


def source_review_progress(
    document: dict[str, Any],
    transaction_reviews: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    saved_reviews = document.get("transactionSourceReviews")
    if not isinstance(saved_reviews, dict):
        saved_reviews = {}

    groups: dict[str, list[dict[str, Any]]] = {}
    non_review_rows: list[dict[str, Any]] = []
    for item in transaction_reviews:
        if not isinstance(item, dict):
            continue
        if not has_supported_source_review_flags(item):
            non_review_rows.append(item)
            continue
        groups.setdefault(_transaction_key(item), []).append(item)

    decisions: dict[str, tuple[str, dict[str, Any] | None]] = {}
    identity_warnings: list[str] = []
    unresolved_transactions: list[dict[str, Any]] = []
    for key, group in groups.items():
        representative = group[0]
        transaction_index = representative.get("transactionIndex")
        saved_review, _, ambiguous = _saved_decision(
            representative,
            saved_reviews,
            transaction_index if isinstance(transaction_index, int) else None,
        )
        if ambiguous:
            identity_warnings.append(
                f"Source-review decision for transaction {transaction_index} "
                "could not be safely matched to a unique transaction."
            )
        if saved_review is None:
            item_status = str(representative.get("status") or "").upper()
            item_status = _STATUS_ALIASES.get(item_status, item_status)
            if (
                item_status in {"CONFIRMED", "UNVERIFIED"}
                and representative.get("reviewerId")
                and representative.get("reviewedAt")
            ):
                saved_review = {
                    "status": item_status,
                    "reviewerId": representative.get("reviewerId"),
                    "reviewedAt": representative.get("reviewedAt"),
                    "sourceCategory": representative.get("sourceCategory"),
                }
        status = str((saved_review or {}).get("status") or "").upper()
        status = _STATUS_ALIASES.get(status, status)
        has_audit = bool(
            saved_review
            and saved_review.get("reviewerId")
            and saved_review.get("reviewedAt")
        )
        if not has_audit or status not in {"CONFIRMED", "UNVERIFIED"}:
            status = "PENDING_REVIEW"
            saved_review = None
            unresolved_transactions.append(
                {
                    "transactionId": str(
                        representative.get("transactionId")
                        or f"transaction-index:{transaction_index}"
                    ),
                    "transactionIndex": transaction_index,
                    "transactionFlags": [
                        flag
                        for flag in representative.get("transactionFlags") or []
                        if isinstance(flag, dict)
                        and str(flag.get("flagType") or "").upper()
                        in SUPPORTED_SOURCE_REVIEW_FLAGS
                    ],
                }
            )
        decisions[key] = (status, saved_review)

    updated_reviews: list[dict[str, Any]] = []
    for item in transaction_reviews:
        if not isinstance(item, dict):
            continue
        if not has_supported_source_review_flags(item):
            updated_reviews.append(item)
            continue
        key = _transaction_key(item)
        status, saved_review = decisions[key]
        updated_reviews.append(
            {
                **item,
                "status": status,
                "reviewStatus": {
                    "CONFIRMED": "SOURCE_CONFIRMED",
                    "UNVERIFIED": "SOURCE_UNVERIFIED",
                }.get(status, "PENDING_REVIEW"),
                **(
                    {
                        "reviewerId": saved_review.get("reviewerId"),
                        "reviewedAt": saved_review.get("reviewedAt"),
                        "sourceCategory": saved_review.get("sourceCategory"),
                    }
                    if saved_review
                    else {}
                ),
                "sourceDeduction": {
                    "points": 0.0,
                    "status": "PENDING_FINAL_VERIFICATION",
                },
                "pendingFinalVerification": True,
            }
        )

    counts = {
        "confirmed": sum(status == "CONFIRMED" for status, _ in decisions.values()),
        "unverified": sum(status == "UNVERIFIED" for status, _ in decisions.values()),
        "pending": sum(status == "PENDING_REVIEW" for status, _ in decisions.values()),
    }
    total = len(decisions)
    progress = {
        "documentId": str(document.get("_id") or ""),
        "total": total,
        **counts,
        "remaining": counts["pending"],
        "unresolvedTransactions": unresolved_transactions,
        "completionPercentage": (
            round((counts["confirmed"] + counts["unverified"]) / total * 100, 2)
            if total
            else 100
        ),
    }
    if identity_warnings:
        progress["identityWarnings"] = identity_warnings

    by_index = {
        item.get("transactionIndex"): item
        for item in updated_reviews
        if isinstance(item, dict)
    }
    merged_reviews = [
        by_index.get(item.get("transactionIndex"), item)
        if isinstance(item, dict)
        else item
        for item in transaction_reviews
    ]
    return merged_reviews, progress
