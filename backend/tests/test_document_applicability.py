from datetime import date

from backend.app.services.document_applicability import (
    applicable_document_requirements,
    calculate_applicant_age,
    required_applicant_condition_fields,
    requirement_matches_applicant,
    validate_applicability_conditions,
)


def test_document_condition_validation_accepts_supported_values_and_age_ranges():
    assert validate_applicability_conditions(
        {
            "gender": "female",
            "minAge": 18,
            "maxAge": 45,
            "maritalStatus": "married",
            "previousTravelHistory": "yes",
        }
    ) is None
    assert validate_applicability_conditions({"minAge": 50, "maxAge": 30})
    assert validate_applicability_conditions({"gender": "other"})
    assert validate_applicability_conditions({"unknown": "value"})


def test_age_and_multiple_document_conditions_are_evaluated_inclusive():
    assert calculate_applicant_age("2000-06-15", date(2026, 6, 14)) == 25
    requirement = {
        "applicabilityConditions": {
            "gender": "female",
            "minAge": 25,
            "maxAge": 35,
            "maritalStatus": "married",
            "previousTravelHistory": "yes",
        }
    }
    assert requirement_matches_applicant(
        requirement,
        {
            "gender": "female",
            "age": 25,
            "maritalStatus": "married",
            "previousTravelHistory": "yes",
        },
    )
    assert not requirement_matches_applicant(
        requirement,
        {
            "gender": "female",
            "age": 24,
            "maritalStatus": "married",
            "previousTravelHistory": "yes",
        },
    )


def test_only_active_conditional_documents_require_applicant_answers():
    requirements = [
        {"_id": "passport", "status": "ACTIVE"},
        {
            "_id": "marriage",
            "status": "ACTIVE",
            "applicabilityConditions": {"maritalStatus": "married"},
        },
        {
            "_id": "archived",
            "status": "ARCHIVED",
            "applicabilityConditions": {"gender": "male"},
        },
    ]
    assert required_applicant_condition_fields(requirements) == {"maritalStatus"}
    assert [
        item["_id"]
        for item in applicable_document_requirements(
            requirements, {"maritalStatus": "single"}
        )
    ] == ["passport"]


def test_china_checklist_scenarios_share_one_applicable_requirement_set():
    requirements = [
        {"_id": "passport", "status": "ACTIVE", "required": True},
        {"_id": "photo", "status": "ACTIVE", "required": True},
        {"_id": "national-id", "status": "ACTIVE", "required": True},
        {
            "_id": "female-proof",
            "status": "ACTIVE",
            "required": True,
            "applicabilityConditions": {"gender": "female"},
        },
        {
            "_id": "marriage",
            "status": "ACTIVE",
            "required": True,
            "applicabilityConditions": {
                "gender": "female",
                "maritalStatus": "married",
            },
        },
        {
            "_id": "young-traveller",
            "status": "ACTIVE",
            "required": False,
            "applicabilityConditions": {
                "gender": "female",
                "minAge": 18,
                "maxAge": 30,
            },
        },
        {
            "_id": "travel-history",
            "status": "ACTIVE",
            "required": False,
            "applicabilityConditions": {
                "gender": "female",
                "previousTravelHistory": "yes",
            },
        },
    ]

    def ids(applicant):
        return [
            item["_id"]
            for item in applicable_document_requirements(requirements, applicant)
        ]

    assert ids({"gender": "male", "age": 25}) == [
        "passport",
        "photo",
        "national-id",
    ]
    assert ids(
        {
            "gender": "female",
            "age": 25,
            "maritalStatus": "single",
            "previousTravelHistory": "no",
        }
    ) == ["passport", "photo", "national-id", "female-proof", "young-traveller"]
    assert ids(
        {
            "gender": "female",
            "age": 25,
            "maritalStatus": "married",
            "previousTravelHistory": "yes",
        }
    ) == [
        "passport",
        "photo",
        "national-id",
        "female-proof",
        "marriage",
        "young-traveller",
        "travel-history",
    ]
    assert ids(
        {
            "gender": "female",
            "age": 31,
            "maritalStatus": "single",
            "previousTravelHistory": "no",
        }
    ) == ["passport", "photo", "national-id"]


def test_fixed_female_age_eligibility_boundaries_and_gender_everyone():
    female_requirement = {"applicabilityConditions": {"gender": "female"}}
    for age in (18, 25, 30):
        assert requirement_matches_applicant(
            female_requirement, {"gender": "female", "age": age}
        )
    for age in (17, 31):
        assert not requirement_matches_applicant(
            female_requirement, {"gender": "female", "age": age}
        )

    male_requirement = {"applicabilityConditions": {"gender": "male"}}
    for age in (17, 31):
        assert requirement_matches_applicant(
            male_requirement, {"gender": "male", "age": age}
        )

    everyone_requirement = {
        "applicabilityConditions": {"maritalStatus": "married"}
    }
    for age in (17, 31):
        assert requirement_matches_applicant(
            everyone_requirement,
            {"gender": "female", "maritalStatus": "married", "age": age},
        )


def test_fixed_female_age_rejects_missing_invalid_dob_and_reads_legacy_aliases():
    female_requirement = {"applicabilityConditions": {"gender": "female"}}
    assert calculate_applicant_age("not-a-date") is None
    assert not requirement_matches_applicant(
        female_requirement, {"gender": "female", "age": None}
    )
    assert not requirement_matches_applicant(
        female_requirement, {"gender": "female", "age": float("nan")}
    )

    legacy_requirement = {
        "applicabilityConditions": {
            "gender": "female",
            "min_age": "21",
            "max_age": "28",
        }
    }
    assert requirement_matches_applicant(
        legacy_requirement, {"gender": "female", "age": 21}
    )
    assert not requirement_matches_applicant(
        legacy_requirement, {"gender": "female", "age": 29}
    )
    assert requirement_matches_applicant(
        {
            "gender": "female",
            "min_age": "21",
            "max_age": "28",
            "applicabilityConditions": {},
        },
        {"gender": "female", "age": 21},
    )
