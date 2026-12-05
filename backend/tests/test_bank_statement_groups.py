from copy import deepcopy

import pytest

from backend.app.services.bank_statement_groups import (
    calculate_bank_statement_group,
    merge_bank_statement_group,
)
from backend.app.services.bank_statement_scoring import (
    DEFAULT_BANK_STATEMENT_SCORING,
)
from backend.app.services.financial_analysis import DEFAULT_SCORING_CONFIG


def _document(
    document_id,
    *,
    application_id="application-1",
    requirement_id="bank-requirement",
    account_holder="Ratha Kong",
    start_date="2026-01-01",
    end_date="2026-01-31",
    opening_balance=4000,
    closing_balance=4200,
    transactions=None,
):
    return {
        "_id": document_id,
        "applicationId": application_id,
        "requirementId": requirement_id,
        "status": "NEEDS_REVIEW",
        "ocrStatus": "OCR_COMPLETED",
        "ocrTotalPages": 1,
        "ocrPagesProcessed": 1,
        "ocrProgressPercent": 100,
        "ocrPageNumbers": [1],
        "ocrText": f"OCR for {document_id}",
        "extractedFields": {
            "accountHolderName": account_holder,
            "accountNumber": "123456789",
            "bankName": "Example Bank",
            "currency": "USD",
            "statementStartDate": start_date,
            "statementEndDate": end_date,
            "openingBalance": opening_balance,
            "closingBalance": closing_balance,
            "transactionHistory": transactions or [],
            "monthlyClosingBalances": [
                {
                    "month": end_date[:7],
                    "closingBalance": closing_balance,
                    "currency": "USD",
                }
            ],
        },
    }


def test_merge_combines_periods_and_deduplicates_transactions_across_files():
    duplicate_transaction = {
        "date": "2026-01-15",
        "description": "Monthly salary",
        "amount": 2000,
        "direction": "credit",
        "currency": "USD",
        "referenceNumber": "SAL-1",
    }
    documents = [
        _document(
            "document-1",
            end_date="2026-01-31",
            closing_balance=4200,
            transactions=[duplicate_transaction],
        ),
        _document(
            "document-2",
            start_date="2026-02-01",
            end_date="2026-03-31",
            opening_balance=4200,
            closing_balance=5000,
            transactions=[
                duplicate_transaction,
                {
                    "date": "2026-03-10",
                    "description": "Rent payment",
                    "amount": 1000,
                    "direction": "debit",
                    "currency": "USD",
                    "referenceNumber": "RENT-1",
                },
            ],
        ),
    ]

    merged = merge_bank_statement_group(documents)

    assert merged["compatible"] is True
    assert merged["ocrComplete"] is True
    assert merged["fields"]["statementStartDate"] == "2026-01-01"
    assert merged["fields"]["statementEndDate"] == "2026-03-31"
    assert merged["fields"]["accountHolderName"] == "Ratha Kong"
    assert [item["referenceNumber"] for item in merged["fields"]["transactionHistory"]] == [
        "SAL-1",
        "RENT-1",
    ]


def test_merge_refuses_to_combine_different_account_holders():
    documents = [
        _document("document-1", account_holder="Ratha Kong"),
        _document("document-2", account_holder="Kom Dalin"),
    ]

    merged = merge_bank_statement_group(documents)

    assert merged["compatible"] is False
    assert "accountHolderName" in merged["conflicts"]
    assert merged["fields"] == {}


def test_merge_refuses_conflicting_account_numbers_saved_in_analysis():
    documents = [
        _document("document-1"),
        _document("document-2"),
    ]
    for document, account_number in zip(documents, ("111111", "222222")):
        document["extractedFields"].pop("accountNumber")
        document["bankStatementAnalysis"] = {
            "accountInformation": {"accountNumber": account_number}
        }

    merged = merge_bank_statement_group(documents)

    assert merged["compatible"] is False
    assert "accountNumber" in merged["conflicts"]
    assert merged["fields"] == {}


def test_merge_keeps_source_review_history_without_mutating_documents():
    transaction = {
        "date": "2026-01-15",
        "description": "Monthly salary",
        "amount": 2000,
        "direction": "credit",
        "currency": "USD",
        "referenceNumber": "SAL-1",
    }
    documents = [
        _document("document-1", transactions=[transaction]),
        _document("document-2", transactions=[transaction]),
    ]
    documents[0]["transactionSourceReviews"] = {
        "0": {
            "status": "CONFIRMED",
            "decisionHistory": [{"action": "confirm", "reviewer": "staff-1"}],
        }
    }
    documents[1]["transactionSourceReviews"] = {
        "0": {
            "status": "UNVERIFIED",
            "decisionHistory": [{"action": "reject", "reviewer": "staff-2"}],
        }
    }
    original_documents = deepcopy(documents)

    merged = merge_bank_statement_group(documents)

    assert merged["transactionCount"] == 1
    assert merged["transactionSourceReviews"]["0"]["status"] == "UNVERIFIED"
    assert merged["transactionSourceReviews"]["0"]["decisionHistory"] == [
        {"action": "confirm", "reviewer": "staff-1"},
        {"action": "reject", "reviewer": "staff-2"},
    ]
    assert documents == original_documents


def test_group_score_uses_only_finalized_source_review_decisions():
    document = _document(
        "document-1",
        transactions=[
            {
                "date": "2026-01-15",
                "description": "Monthly salary",
                "amount": 2000,
                "direction": "credit",
                "currency": "USD",
                "referenceNumber": "SAL-1",
            }
        ],
    )
    document.update(
        {
            "transactionSourceReviewRevision": 1,
            "bankStatementScoreRevision": 0,
            "transactionSourceReviews": {
                "0": {
                    "status": "UNVERIFIED",
                    "reviewerId": "staff-1",
                    "reviewedAt": "2026-01-20T00:00:00+00:00",
                    "sourceCategory": "UNKNOWN",
                }
            },
        }
    )
    kwargs = {
        "applicant_name": "Ratha Kong",
        "config": DEFAULT_BANK_STATEMENT_SCORING,
        "financial_config": DEFAULT_SCORING_CONFIG,
        "requirement_maximum": 45,
    }

    pending_review = calculate_bank_statement_group([document], **kwargs)
    document["bankStatementScoreRevision"] = 1
    finalized_review = calculate_bank_statement_group([document], **kwargs)

    assert pending_review["analysis"]["bankStatementScore"]["totalPenaltyPoints"] == 0
    assert finalized_review["analysis"]["bankStatementScore"]["totalPenaltyPoints"] == 0.5


def test_merge_rejects_documents_from_different_applications_or_requirements():
    with pytest.raises(ValueError, match="same application and requirement"):
        merge_bank_statement_group(
            [
                _document("document-1", application_id="application-1"),
                _document("document-2", application_id="application-2"),
            ]
        )

    with pytest.raises(ValueError, match="same application and requirement"):
        merge_bank_statement_group(
            [
                _document("document-1", requirement_id="requirement-1"),
                _document("document-2", requirement_id="requirement-2"),
            ]
        )


def test_merge_requires_application_and_requirement_identifiers():
    missing_application = [
        _document("document-1", application_id=""),
        _document("document-2", application_id=""),
    ]
    with pytest.raises(ValueError, match="application and requirement"):
        merge_bank_statement_group(missing_application)

    missing_requirement = [
        _document("document-1", requirement_id=""),
        _document("document-2", requirement_id=""),
    ]
    with pytest.raises(ValueError, match="application and requirement"):
        merge_bank_statement_group(missing_requirement)


def test_combined_group_calculates_one_45_point_score_from_unique_transactions():
    fields = {
        "accountHolderName": "Ratha Kong",
        "accountNumber": "123456789",
        "bankName": "Example Bank",
        "currency": "USD",
        "statementStartDate": "2026-01-01",
        "statementEndDate": "2026-03-31",
        "openingBalance": 4000,
        "closingBalance": 5000,
        "deposits": 2000,
        "withdrawals": 1000,
        "averageBalance": 4200,
        "transactionHistory": [
            {
                "date": "2026-02-15",
                "description": "Monthly salary",
                "amount": 2000,
                "direction": "credit",
                "currency": "USD",
                "balance": 6000,
                "referenceNumber": "SAL-1",
            },
            {
                "date": "2026-03-10",
                "description": "Rent payment",
                "amount": 1000,
                "direction": "debit",
                "currency": "USD",
                "balance": 5000,
                "referenceNumber": "RENT-1",
            },
        ],
        "monthlyClosingBalances": [
            {"month": "2026-01", "closingBalance": 4000, "currency": "USD"},
            {"month": "2026-02", "closingBalance": 4200, "currency": "USD"},
            {"month": "2026-03", "closingBalance": 5000, "currency": "USD"},
        ],
        "monthlyBalanceHistory": [
            {
                "month": "2026-01",
                "openingBalance": 4000,
                "closingBalance": 4000,
                "currency": "USD",
            },
            {
                "month": "2026-02",
                "openingBalance": 4000,
                "closingBalance": 4200,
                "currency": "USD",
            },
            {
                "month": "2026-03",
                "openingBalance": 4200,
                "closingBalance": 5000,
                "currency": "USD",
            },
        ],
    }
    documents = [
        _document("document-1", start_date="2026-01-01", end_date="2026-03-31"),
        _document("document-2", start_date="2026-01-01", end_date="2026-03-31"),
    ]
    for document in documents:
        document["extractedFields"] = {
            **fields,
            "transactionHistory": list(fields["transactionHistory"]),
            "monthlyClosingBalances": list(fields["monthlyClosingBalances"]),
            "monthlyBalanceHistory": list(fields["monthlyBalanceHistory"]),
        }

    group = calculate_bank_statement_group(
        documents,
        applicant_name="Ratha Kong",
        config=DEFAULT_BANK_STATEMENT_SCORING,
        financial_config=DEFAULT_SCORING_CONFIG,
        requirement_maximum=45,
    )

    assert group["status"] == "NEEDS_REVIEW"
    assert group["transactionCount"] == 2
    assert group["computedBankScore"]["maximum"] == 45
    assert group["computedBankScore"]["available"] is True
    assert group["computedBankScore"]["points"] <= 45
