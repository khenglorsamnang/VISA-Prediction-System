from backend.app.services.bank_statement_scoring import analyze_bank_statement


def _fields(transactions):
    return {
        "bankName": "Example Bank",
        "accountHolderName": "Sample Applicant",
        "accountNumber": "123456789",
        "openingBalance": 5000,
        "closingBalance": 5000,
        "currency": "USD",
        "statementStartDate": "2026-01-01",
        "statementEndDate": "2026-03-31",
        "deposits": 0,
        "withdrawals": sum(abs(item["amount"]) for item in transactions),
        "averageBalance": 5000,
        "transactionHistory": transactions,
        "monthlyClosingBalances": [
            {"month": month, "closingBalance": 5000, "currency": "USD"}
            for month in ("2026-01", "2026-02", "2026-03")
        ],
    }


def test_source_review_count_is_one_dataset_and_paginates_133_rows():
    transactions = [
        {
            "date": "2026-03-01",
            "description": f"Statement row {index}",
            "amount": 1000,
            "type": "debit",
            "balance": 5000,
            "referenceNumber": f"TX-{index}",
        }
        for index in range(133)
    ]

    score = analyze_bank_statement(_fields(transactions))["bankStatementScore"]

    assert len(score["transactionReviews"]) == 133
    assert score["pendingTransactionReviews"] == 133
    assert score["confirmedTransactionCount"] == 0
    assert score["unverifiedTransactionCount"] == 0
    assert score["pendingTransactionReviews"] + score["confirmedTransactionCount"] == 133

    reviewed = analyze_bank_statement(
        _fields(transactions),
        transaction_source_reviews={
            "0": {"status": "CONFIRMED"},
            "1": {"status": "UNVERIFIED"},
        },
    )["bankStatementScore"]
    assert reviewed["confirmedTransactionCount"] == 1
    assert reviewed["unverifiedTransactionCount"] == 1
    assert reviewed["pendingTransactionReviews"] == 131
    assert (
        reviewed["confirmedTransactionCount"]
        + reviewed["unverifiedTransactionCount"]
        + reviewed["pendingTransactionReviews"]
        == 133
    )


def test_transaction_flags_use_inclusive_amounts_and_independent_balance_rule():
    transactions = [
        {
            "date": "2026-03-01",
            "description": "Below money-in threshold",
            "amount": 1999.99,
            "type": "credit",
            "balance": 5000,
            "referenceNumber": "IN-BELOW",
        },
        {
            "date": "2026-03-02",
            "description": "Money in at threshold and low balance",
            "amount": 2000,
            "type": "credit",
            "balance": 3999.99,
            "referenceNumber": "IN-AT",
        },
        {
            "date": "2026-03-02",
            "description": "Money in above threshold",
            "amount": 2500,
            "type": "credit",
            "balance": 5000,
            "referenceNumber": "IN-ABOVE",
        },
        {
            "date": "2026-03-03",
            "description": "Below money-out threshold",
            "amount": 999.99,
            "type": "debit",
            "balance": 5000,
            "referenceNumber": "OUT-BELOW",
        },
        {
            "date": "2026-03-04",
            "description": "Money out at threshold and low balance",
            "amount": 1000,
            "type": "debit",
            "balance": 3999.99,
            "referenceNumber": "OUT-AT",
        },
        {
            "date": "2026-03-04",
            "description": "Money out above threshold",
            "amount": 1500,
            "type": "debit",
            "balance": 5000,
            "referenceNumber": "OUT-ABOVE",
        },
        {
            "date": "2026-03-05",
            "description": "Balance unavailable",
            "amount": 50,
            "type": "debit",
            "balance": None,
            "referenceNumber": "NO-BALANCE",
        },
    ]

    score = analyze_bank_statement(_fields(transactions))["bankStatementScore"]
    flags = score["triggeredFlags"]

    assert [item["transactionReference"] for item in flags if item["flagType"] == "MONEY_IN_THRESHOLD"] == ["IN-AT", "IN-ABOVE"]
    assert [item["transactionReference"] for item in flags if item["flagType"] == "MONEY_OUT_THRESHOLD"] == ["OUT-AT", "OUT-ABOVE"]
    low_balance = [
        item for item in flags if item["flagType"] == "TRANSACTION_BALANCE_BELOW_MINIMUM"
    ]
    assert {item["transactionReference"] for item in low_balance} == {"IN-AT", "OUT-AT"}
    assert all(item["shortfall"] == 0.01 for item in low_balance)
    assert not any(item.get("transactionReference") == "NO-BALANCE" for item in low_balance)
    assert all(item["deductionPoints"] == 0 for item in flags)
    assert score["totalPenaltyPoints"] == 0


def test_visa_transaction_review_thresholds_use_exact_boundaries_without_auto_deductions():
    fields = _fields(
        [
            {
                "date": "2026-03-01",
                "description": "Money in exactly at threshold",
                "amount": 2000,
                "type": "credit",
                "balance": 5000,
                "referenceNumber": "IN-AT",
            },
            {
                "date": "2026-03-02",
                "description": "Money in just below threshold",
                "amount": 1999.99,
                "type": "credit",
                "balance": 5000,
                "referenceNumber": "IN-BELOW",
            },
            {
                "date": "2026-03-03",
                "description": "Money out exactly at threshold",
                "amount": 1000,
                "type": "debit",
                "balance": 5000,
                "referenceNumber": "OUT-AT",
            },
            {
                "date": "2026-03-04",
                "description": "Money out just below threshold",
                "amount": 999.99,
                "type": "debit",
                "balance": 5000,
                "referenceNumber": "OUT-BELOW",
            },
            {
                "date": "2026-03-05",
                "description": "Balance just below threshold",
                "amount": 50,
                "type": "debit",
                "balance": 999.99,
                "referenceNumber": "BALANCE-BELOW",
            },
            {
                "date": "2026-03-06",
                "description": "Balance exactly at threshold",
                "amount": 50,
                "type": "debit",
                "balance": 1000,
                "referenceNumber": "BALANCE-AT",
            },
        ]
    )
    score = analyze_bank_statement(
        fields,
        config={
            "money_in_flag_threshold_usd": 2000,
            "money_out_flag_threshold_usd": 1000,
            "transaction_balance_flag_threshold_usd": 1000,
        },
    )["bankStatementScore"]
    flags = score["triggeredFlags"]

    assert {
        item["transactionReference"]
        for item in flags
        if item["flagType"] == "MONEY_IN_THRESHOLD"
    } == {"IN-AT"}
    assert {
        item["transactionReference"]
        for item in flags
        if item["flagType"] == "MONEY_OUT_THRESHOLD"
    } == {"OUT-AT"}
    assert {
        item["transactionReference"]
        for item in flags
        if item["flagType"] == "TRANSACTION_BALANCE_BELOW_MINIMUM"
    } == {"BALANCE-BELOW"}
    assert all(item["deductionPoints"] == 0 for item in flags)
    assert score["totalPenaltyPoints"] == 0

    reviews = {
        item["reference"]: item for item in score["transactionReviews"]
    }
    assert reviews["BALANCE-BELOW"]["status"] == "PENDING_REVIEW"
    assert reviews["BALANCE-BELOW"]["sourceDeduction"]["points"] == 0
    assert reviews["IN-AT"]["status"] == "PENDING_REVIEW"


def test_only_unverified_source_reviews_deduct_once():
    transactions = [
        {
            "date": "2026-03-01",
            "description": "Money in with low balance",
            "amount": 2000,
            "type": "credit",
            "balance": 3999.99,
            "referenceNumber": "TX-1",
        },
        {
            "date": "2026-03-02",
            "description": "Money out with low balance",
            "amount": 1000,
            "type": "debit",
            "balance": 3999.99,
            "referenceNumber": "TX-2",
        },
    ]
    fields = _fields(transactions)
    baseline = analyze_bank_statement(fields)["bankStatementScore"]
    pending = analyze_bank_statement(
        fields,
        transaction_source_reviews={"0": {"status": "PENDING_REVIEW"}},
    )["bankStatementScore"]
    confirmed = analyze_bank_statement(
        fields,
        transaction_source_reviews={"0": {"status": "CONFIRMED"}},
    )["bankStatementScore"]
    unverified = analyze_bank_statement(
        fields,
        transaction_source_reviews={"0": {"status": "UNVERIFIED"}},
    )["bankStatementScore"]

    assert pending["points"] == baseline["points"]
    assert confirmed["points"] == baseline["points"]
    assert unverified["totalPenaltyPoints"] == 0.5
    assert unverified["points"] == round(baseline["points"] - 0.5, 2)
    assert unverified["points"] == round(
        sum(item["points"] for item in unverified["components"].values()), 2
    )


def test_source_deduction_uses_the_transaction_review_flag_component():
    fields = _fields(
        [
            {
                "date": "2026-03-01",
                "description": "Balance review",
                "amount": 50,
                "type": "debit",
                "balance": 3999.99,
                "referenceNumber": "BALANCE",
            },
            {
                "date": "2026-03-02",
                "description": "Money in review",
                "amount": 2000,
                "type": "credit",
                "balance": 5000,
                "referenceNumber": "MONEY-IN",
            },
            {
                "date": "2026-03-03",
                "description": "Money out review",
                "amount": 1000,
                "type": "debit",
                "balance": 5000,
                "referenceNumber": "MONEY-OUT",
            },
        ]
    )
    config = {
        "money_in_flag_threshold_usd": 2000,
        "money_out_flag_threshold_usd": 1000,
        "transaction_balance_flag_threshold_usd": 4000,
    }
    baseline = analyze_bank_statement(fields, config=config)["bankStatementScore"]
    reviewed = analyze_bank_statement(
        fields,
        config=config,
        transaction_source_reviews={
            "0": {"status": "UNVERIFIED"},
            "1": {"status": "UNVERIFIED"},
            "2": {"status": "UNVERIFIED"},
        },
    )["bankStatementScore"]
    reviews = {
        item["reference"]: item for item in reviewed["transactionReviews"]
    }

    assert reviews["BALANCE"]["sourceDeduction"] == {
        "points": 0.5,
        "status": "APPLIED",
        "componentKey": "ending_balance",
        "reviewCategoryFlag": "TRANSACTION_BALANCE_BELOW_MINIMUM",
    }
    assert reviews["MONEY-IN"]["sourceDeduction"]["componentKey"] == "transaction_history"
    assert reviews["MONEY-OUT"]["sourceDeduction"]["componentKey"] == "transaction_history"
    assert reviewed["components"]["ending_balance"]["points"] == (
        baseline["components"]["ending_balance"]["points"] - 0.5
    )
    assert reviewed["components"]["transaction_history"]["points"] == (
        baseline["components"]["transaction_history"]["points"] - 1.0
    )
    assert reviewed["sourceReviewDeductionAudit"]["endingBalanceDeductedPoints"] == 0.5
    assert reviewed["sourceReviewDeductionAudit"]["transactionHistoryDeductedPoints"] == 1.0
    assert reviewed["totalPenaltyPoints"] == 1.5
    assert reviewed["points"] == round(
        sum(item["points"] for item in reviewed["components"].values()), 2
    )


def test_unverified_result_applies_deduction_even_with_legacy_exemption():
    fields = _fields(
        [
            {
                "date": "2026-03-01",
                "description": "Unverified money in transaction",
                "amount": 2000,
                "type": "credit",
                "balance": 5000,
                "referenceNumber": "EXEMPT-1",
            },
        ]
    )
    baseline = analyze_bank_statement(
        fields,
        transaction_source_reviews={
            "0": {"status": "UNVERIFIED", "sourceCategory": "UNKNOWN"},
        },
    )["bankStatementScore"]
    legacy_exemption = analyze_bank_statement(
        fields,
        transaction_source_reviews={
            "0": {
                "status": "UNVERIFIED",
                "sourceCategory": "UNKNOWN",
                "deductionExempt": True,
            },
        },
    )["bankStatementScore"]
    reviewed = legacy_exemption["transactionReviews"][0]
    source_flags = [
        flag
        for flag in legacy_exemption["triggeredFlags"]
        if flag["flagType"] == "SOURCE_OF_FUNDS_UNCONFIRMED"
    ]

    assert baseline["totalPenaltyPoints"] == 0.5
    assert legacy_exemption["totalPenaltyPoints"] == 0.5
    assert legacy_exemption["points"] == baseline["points"]
    assert reviewed["status"] == "UNVERIFIED"
    assert reviewed["sourceCategory"] == "UNKNOWN"
    assert reviewed["sourceDeduction"] == {
        "points": 0.5,
        "status": "APPLIED",
        "componentKey": "transaction_history",
        "reviewCategoryFlag": "MONEY_IN_THRESHOLD",
    }
    assert len(source_flags) == 1
    assert source_flags[0]["deductionPoints"] == 0.5
    assert source_flags[0]["deductionStatus"] == "APPLIED"
    assert legacy_exemption["points"] == round(
        sum(item["points"] for item in legacy_exemption["components"].values()), 2
    )
