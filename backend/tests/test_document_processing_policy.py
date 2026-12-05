import pytest

from backend.app.services.document_processing_policy import (
    is_bank_statement_requirement,
)


@pytest.mark.parametrize(
    "requirement_code",
    [
        "passport",
        "national_id",
        "photo",
        "employment_letter",
        "salary_slip",
        "leave_letter",
        "patent",
        "business_registration",
        "marriage_certificate",
        "family_book",
        "birth_certificate",
        "other_supporting_document",
        "future_configured_evidence",
    ],
)
def test_only_bank_statement_requirements_use_bank_processing(requirement_code):
    assert not is_bank_statement_requirement({"code": requirement_code})


@pytest.mark.parametrize(
    "requirement",
    [
        {"code": "bank_statement"},
        {"code": "BANK-STATEMENT"},
        {"documentType": "BANK_STATEMENT"},
        {"qualityScorer": "ABA_STATEMENT_V1"},
    ],
)
def test_explicit_bank_statement_configuration_uses_bank_processing(requirement):
    assert is_bank_statement_requirement(requirement)


@pytest.mark.parametrize(
    "requirement",
    [
        {"name": "Bank Statement"},
        {"code": "custom_bank_statement_archive"},
        {"code": "fixed_deposit"},
    ],
)
def test_bank_processing_is_not_inferred_from_names_or_partial_codes(requirement):
    assert not is_bank_statement_requirement(requirement)
