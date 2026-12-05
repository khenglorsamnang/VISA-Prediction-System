from typing import Any

import pytest

from backend.app.api.requirements import (
    _normalized_document_configuration,
    _public_requirement,
    _validate,
    _validate_configuration_total,
)
from backend.app.services.policy_profiles import requirement_snapshot


def test_requirement_category_metadata_accepts_supported_categories_and_subcategories():
    assert _validate({"category": "personal"}) is None
    assert _validate({"category": "family"}) is None
    assert _validate({"category": "other"}) is None
    assert _validate(
        {"category": "employment", "employmentSubcategory": "businessOwner"}
    ) is None


@pytest.mark.parametrize(
    "payload",
    [
        {"category": "travel"},
        {"category": "employment"},
        {"category": "employment", "employmentSubcategory": "student"},
        {"category": ["personal"]},
        {"category": "employment", "employmentSubcategory": ["employee"]},
        {"category": "personal", "employmentSubcategory": "employee"},
        {"employmentSubcategory": "employee"},
    ],
)
def test_invalid_requirement_category_metadata_is_rejected(payload):
    assert _validate(payload) is not None


def test_requirement_category_metadata_remains_optional_for_legacy_records():
    assert _validate({"name": "Legacy passport requirement"}) is None


def test_requirement_snapshot_preserves_category_metadata():
    snapshot = requirement_snapshot(
        {
            "_id": "requirement-id",
            "name": "Employment Certificate",
            "category": "employment",
            "employmentSubcategory": "employee",
        }
    )

    assert snapshot["category"] == "employment"
    assert snapshot["employmentSubcategory"] == "employee"


def test_bank_statement_max_file_count_is_configurable_from_one_to_three():
    configuration = {"minimumBalanceUsd": 1}
    assert _validate(
        {
            "documentType": "BANK_STATEMENT",
            "documentConfiguration": configuration,
            "maxFiles": 1,
        }
    ) is None
    assert _validate(
        {
            "documentType": "BANK_STATEMENT",
            "documentConfiguration": configuration,
            "maxFiles": 3,
        }
    ) is None
    for invalid_limit in (0, 1.5, 4):
        assert _validate(
            {
                "documentType": "BANK_STATEMENT",
                "documentConfiguration": configuration,
                "maxFiles": invalid_limit,
            }
        ) is not None
    assert _validate(
        {
            "documentType": "BANK_STATEMENT",
            "documentConfiguration": configuration,
            "maxFiles": 4,
        }
    ) is not None
    assert _validate({"documentType": "PASSPORT", "maxFiles": 2}) is not None


@pytest.mark.parametrize("weight", [0, 1, 100, 12.5, "20"])
def test_requirement_points_accept_valid_numbers(weight: Any) -> None:
    assert _validate({"weight": weight}) is None


@pytest.mark.parametrize(
    "weight",
    [-1, -0.5, 101, 1_000_000_000, float("nan"), float("inf"), "invalid", True, None],
)
def test_requirement_points_reject_invalid_values(
    weight: Any,
) -> None:
    assert _validate({"weight": weight}) == "Points must be between 0 and 100."


def test_active_requirement_total_cannot_exceed_100() -> None:
    assert _validate_configuration_total([
        {"status": "ACTIVE", "weight": 60},
        {"status": "ACTIVE", "weight": 50},
        {"status": "INACTIVE", "weight": 500},
    ]) == "Active requirements total cannot exceed 100 points. Remaining points: 40"


def test_active_requirement_total_accepts_100() -> None:
    assert _validate_configuration_total([
        {"status": "ACTIVE", "weight": 60},
        {"status": "ACTIVE", "weight": 40},
        {"status": "INACTIVE", "weight": 500},
    ]) is None


@pytest.mark.parametrize("weight", [101, 1_000_000_000, -1, 12.75, "invalid"])
def test_requirement_points_reject_out_of_range_or_invalid(weight: Any) -> None:
    expected = "Points must be between 0 and 100."
    if weight == 12.75:
        assert _validate({"weight": weight}) is None
    else:
        assert _validate({"weight": weight}) == expected


def test_photo_rules_accept_visa_specific_thresholds_and_manual_review():
    assert _validate(
        {
            "code": "applicant_photo",
            "acceptedFormats": ["jpg", "jpeg", "png"],
            "photoRules": {
                "minWidth": 800,
                "minHeight": 1000,
                "minSharpness": 60,
                "minBrightness": 30,
                "maxBrightness": 230,
                "faceCenterTolerance": 0.2,
                "minFaceHeightRatio": 0.25,
                "manualReviewRequired": True,
            },
        }
    ) is None


def test_legacy_face_count_rule_is_not_configurable_or_returned():
    requirement = {
        "photoRules": {
            "minWidth": 600,
            "exactlyOneFace": True,
            "manualReviewRequired": False,
        }
    }

    assert _validate({"photoRules": requirement["photoRules"]}) is not None
    assert "exactlyOneFace" not in _public_requirement(requirement)["photoRules"]
    assert requirement["photoRules"]["exactlyOneFace"] is True


@pytest.mark.parametrize("max_file_size", [float("nan"), float("inf"), 1.5])
def test_requirement_file_size_must_be_a_finite_integer(max_file_size):
    assert _validate({"maxFileSize": max_file_size}) is not None


def test_bank_statement_configuration_requires_balance_but_not_statement_period():
    assert _validate(
        {
            "documentType": "BANK_STATEMENT",
            "documentConfiguration": {
                "minimumBalanceUsd": 4000,
                "moneyInThresholdUsd": 2000,
                "moneyOutThresholdUsd": 1000,
                "lowBalanceThresholdUsd": 1000,
                "currency": "USD",
            },
        }
    ) is None


def test_legacy_statement_period_is_ignored_and_removed_from_normalized_configuration():
    assert _validate(
        {
            "documentType": "BANK_STATEMENT",
            "documentConfiguration": {
                "minimumStatementPeriodMonths": "legacy-invalid-value",
                "minimumBalanceUsd": 1000,
                "lowBalanceThresholdUsd": 750,
            },
        }
    ) is None
    assert _normalized_document_configuration(
        "BANK_STATEMENT",
        {
            "minimumStatementPeriodMonths": 120,
            "minimumBalanceUsd": 1000,
            "moneyInThresholdUsd": 2000,
        },
    ) == {
        "minimumBalanceUsd": 1000,
        "moneyInThresholdUsd": 2000,
    }


@pytest.mark.parametrize(
    "document_type,configuration",
    [
        ("BANK_STATEMENT", {"minimumBalanceUsd": float("inf")}),
        ("BANK_STATEMENT", {"minimumBalanceUsd": 1000, "minimumDepositAmountUsd": 1000}),
        ("BANK_STATEMENT", {"minimumBalanceUsd": 1000, "moneyInThresholdUsd": -1}),
        ("BANK_STATEMENT", {"minimumBalanceUsd": 1000, "moneyOutThresholdUsd": float("inf")}),
        ("BANK_STATEMENT", {"minimumBalanceUsd": 1000, "lowBalanceThresholdUsd": 500, "currency": "EUR"}),
        ("BANK_STATEMENT", {"minimumBalanceUsd": 1000, "currency": "USD"}),
        ("FIXED_DEPOSIT", {"minimumDepositAmountUsd": -1}),
    ],
)
def test_invalid_document_thresholds_are_rejected(document_type, configuration):
    assert _validate(
        {
            "documentType": document_type,
            "documentConfiguration": configuration,
        }
    ) is not None


@pytest.mark.parametrize(
    "payload",
    [
        {"photoRules": {"minWidth": 0}},
        {"photoRules": {"faceCenterTolerance": 0.6}},
        {"photoRules": {"manualReviewRequired": "yes"}},
        {"photoRules": {"exactlyOneFace": True}},
        {"photoRules": {"minBrightness": 240, "maxBrightness": 220}},
        {"code": "photo", "acceptedFormats": ["webp"]},
    ],
)
def test_invalid_photo_rules_and_formats_are_rejected(payload):
    assert _validate(payload) is not None
