from backend.scripts.configure_transaction_review_thresholds import (
    TARGET_THRESHOLD_CONFIGURATION,
    TARGET_VISA_TYPE_CODE,
    build_versioned_update,
)


def _visa():
    return {
        "_id": "visa-hk",
        "visaTypeCode": TARGET_VISA_TYPE_CODE,
        "name": "Hong Kong Tourist Visa",
        "countryId": "country-hk",
        "category": "Tourist",
        "active": True,
    }


def _requirements(configuration=None):
    return [
        {
            "_id": "bank-requirement",
            "name": "Bank Statement",
            "code": "bank_statement",
            "documentType": "BANK_STATEMENT",
            "documentConfiguration": configuration
            or {
                "minimumStatementPeriodMonths": 1,
                "minimumBalanceUsd": 1000,
            },
            "required": True,
            "acceptedFormats": ["pdf"],
            "maxFileSize": 10_000_000,
            "status": "ACTIVE",
            "weight": 20,
            "displayOrder": 0,
        },
        {
            "_id": "passport-requirement",
            "name": "Passport",
            "code": "passport",
            "documentType": "PASSPORT",
            "required": True,
            "acceptedFormats": ["pdf"],
            "maxFileSize": 10_000_000,
            "status": "ACTIVE",
            "weight": 20,
            "displayOrder": 1,
        },
    ]


def test_target_configuration_migration_only_updates_bank_statement_thresholds():
    requirements = _requirements()

    payload = build_versioned_update(_visa(), requirements)

    bank = next(
        item
        for item in payload["requirements"]
        if item["documentType"] == "BANK_STATEMENT"
    )
    passport = next(
        item
        for item in payload["requirements"]
        if item["documentType"] == "PASSPORT"
    )
    assert bank["documentConfiguration"] == {
        "minimumBalanceUsd": 1000,
        **TARGET_THRESHOLD_CONFIGURATION,
    }
    assert passport.get("documentConfiguration") == requirements[1].get(
        "documentConfiguration"
    )
    assert "moneyInThresholdUsd" not in requirements[0]["documentConfiguration"]


def test_target_configuration_migration_refuses_other_visa_codes():
    visa = _visa()
    visa["visaTypeCode"] = "VISA-OTHER"

    try:
        build_versioned_update(visa, _requirements())
    except ValueError as error:
        assert "does not match" in str(error)
    else:
        raise AssertionError("Mismatched VISA code should be rejected")


def test_target_configuration_migration_is_idempotent():
    configuration = {
        "minimumBalanceUsd": 1000,
        **TARGET_THRESHOLD_CONFIGURATION,
    }

    assert build_versioned_update(_visa(), _requirements(configuration)) is None
