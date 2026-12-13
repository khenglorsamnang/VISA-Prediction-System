from backend.app.api.conditional_requirements import _normalise
from backend.app.services.document_applicability import requirement_matches_applicant


def test_conditional_rule_keeps_financial_instructions_administrator_configurable():
    rule, error = _normalise(
        {
            "name": "Female first-time traveller deposit guidance",
            "enabled": True,
            "conditions": {
                "gender": "female",
                "minAge": 18,
                "previousTravelHistory": "no",
            },
            "financialInstructions": {
                "title": "Agency financial guidance",
                "instructions": "Amount and evidence are set by the agency.",
                "required": True,
            },
        },
        creating=True,
    )
    assert error is None
    assert rule["financialInstructions"]["instructions"] == "Amount and evidence are set by the agency."
    assert requirement_matches_applicant(
        {"applicabilityConditions": rule["conditions"]},
        {"gender": "female", "age": 26, "previousTravelHistory": "no"},
    )
    assert not requirement_matches_applicant(
        {"applicabilityConditions": rule["conditions"]},
        {"gender": "male", "age": 26, "previousTravelHistory": "no"},
    )


def test_conditional_rule_can_require_marriage_certificate_only_for_married_applicants():
    rule, error = _normalise(
        {
            "name": "Marriage certificate",
            "conditions": {"maritalStatus": "married"},
            "documentRequirement": {
                "name": "Marriage Certificate",
                "documentType": "OTHER_SUPPORTING_DOCUMENTS",
                "category": "family",
                "required": True,
                "weight": 0,
                "acceptedFormats": ["pdf", "jpg"],
                "maxFileSize": 10485760,
            },
        },
        creating=True,
    )
    assert error is None
    assert rule["documentRequirement"]["conditional"] is True
    assert rule["conditions"] == {"maritalStatus": "married"}
