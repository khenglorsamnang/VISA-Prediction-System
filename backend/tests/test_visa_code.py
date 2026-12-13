from __future__ import annotations

import pytest

from app.services.visa_code import normalize_visa_code_payload, parse_visa_code


@pytest.mark.parametrize(
    "code",
    [
        "VISA-HK | TOU | SIN-V90D-30D | E | KHM",
        "VISA-HK - TOU - SIN - V90D - 30D - E - KHM",
        "VISA-HK / TOU / SIN / V90D / 30D / E / KHM",
        "VISA-HK, TOU, SIN, V90D, 30D, E, KHM",
        "VISA-HK; TOU; SIN; V90D; 30D; E; KHM",
        "VISA-HK TOU SIN V90D 30D E KHM",
        "VISA-HK|TOU|SIN-V90D-30D|E|KHM",
        "VISA-HK-TOU-SIN-V90D-30D-E-KHM",
        "VISA-HK | TOU | SIN-V90D-30D | E | FOR",
        "VISA-HK | SIN-V90D-30D | E | KHM",
    ],
)
def test_flexible_visa_code_separators_parse_to_one_canonical_code(
    code: str,
) -> None:
    parsed = parse_visa_code(code, purposes=("Tourist",))
    assert parsed is not None
    assert parsed["complete"] is True
    assert parsed["countryCode"] == "HK"
    assert parsed["entryType"] == "Single"
    assert parsed["durationCode"] == "90D"
    assert parsed["allowedStayDays"] == 30
    assert parsed["visaFormat"] == "E"
    nationality = "FOR" if code.endswith("FOR") else "KHM"
    assert parsed["nationality"] == nationality
    assert parsed["canonicalCode"] == (
        f"VISA-HK | TOU | SIN-V90D-30D | E | {nationality}"
        if parsed["purposeCode"]
        else f"VISA-HK | SIN-V90D-30D | E | {nationality}"
    )


def test_embassy_determined_segments_and_unknown_tokens_are_preserved() -> None:
    code = "VISA-NZ / TOU / DIS / DIS / DIS / E / KHM"
    parsed = parse_visa_code(code, purposes=("Tourist",))
    assert parsed is not None
    assert parsed["complete"] is True
    assert parsed["entryType"] == "As determined by Embassy"
    assert parsed["durationCode"] == "DIS"
    assert parsed["allowedStayType"] == "DISCRETIONARY"
    assert parsed["allowedStayDays"] is None

    legacy = parse_visa_code("VISA-KH-TOU-T-SIN-V90D-30D-E-FOR")
    assert legacy is not None
    assert legacy["complete"] is True
    assert legacy["unrecognizedSegments"] == ["T"]
    assert legacy["canonicalCode"] == ""


@pytest.mark.parametrize(
    ("stay_code", "value", "unit"),
    [
        ("28D", 28, "D"),
        ("45D", 45, "D"),
        ("365D", 365, "D"),
        ("8M", 8, "M"),
        ("12M", 12, "M"),
        ("2Y", 2, "Y"),
        ("10Y", 10, "Y"),
    ],
)
def test_positive_allowed_stay_values_parse_without_unit_conversion(
    stay_code: str,
    value: int,
    unit: str,
) -> None:
    parsed = parse_visa_code(
        f"VISA-MM | TOU | DIS-DIS-{stay_code} | E | FOR"
    )
    assert parsed is not None
    assert parsed["complete"] is True
    assert parsed["allowedStayValue"] == value
    assert parsed["allowedStayUnit"] == unit
    assert parsed["allowedStayCode"] == stay_code
    assert parsed["allowedStayDays"] == (value if unit == "D" else None)
    assert parsed["allowedStayMonths"] == (value if unit == "M" else None)


def test_dynamic_allowed_stay_normalizes_the_required_mm_code() -> None:
    payload = {
        "visaTypeCode": "VISA-MM | TOU | DIS-DIS-28D | E | FOR",
        "category": "Tourist",
    }
    assert normalize_visa_code_payload(payload) is None
    assert payload["visaTypeCode"] == (
        "VISA-MM | TOU | DIS-DIS-28D | E | FOR"
    )
    assert payload["allowedStayValue"] == 28
    assert payload["allowedStayUnit"] == "D"
    assert payload["allowedStayCode"] == "28D"
    assert payload["allowedStayDays"] == 28
    assert payload["allowedStayMonths"] is None


def test_normalization_rejects_bad_segments_and_keeps_custom_codes() -> None:
    payload = {
        "visaTypeCode": "VISA-HK / TOU / BAD / V90D / 30D / E / KHM",
        "category": "Tourist",
    }
    assert normalize_visa_code_payload(payload) == (
        "VISA code has an invalid entryType segment"
    )

    unknown_purpose = {
        "visaTypeCode": "VISA-HK / XYZ / SIN / V90D / 30D / E / KHM",
        "category": "Tourist",
    }
    assert normalize_visa_code_payload(unknown_purpose) == (
        "VISA code has an invalid travelPurpose segment"
    )

    incomplete = {
        "visaTypeCode": "VISA-HK / TOU / SIN",
        "category": "Tourist",
    }
    assert normalize_visa_code_payload(incomplete) == (
        "VISA code structure is incomplete"
    )

    for code in ("VISA-AGENCY-CUSTOM", "VISA-JP-CONDITIONAL"):
        custom = {"visaTypeCode": code, "category": "Tourist"}
        assert normalize_visa_code_payload(custom) is None
        assert custom["visaTypeCode"] == code


def test_normalization_stores_canonical_code_without_guessing_purpose() -> None:
    with_purpose = {
        "visaTypeCode": "VISA-HK, TOU, SIN, V90, 30D, E, KHM",
        "category": "Tourist",
    }
    assert normalize_visa_code_payload(with_purpose) is None
    assert with_purpose["visaTypeCode"] == (
        "VISA-HK | TOU | SIN-V90D-30D | E | KHM"
    )

    without_purpose = {
        "visaTypeCode": "VISA-HK / SIN / V90D / 30D / E / KHM",
        "category": "Tourist",
    }
    assert normalize_visa_code_payload(without_purpose) is None
    assert without_purpose["visaTypeCode"] == (
        "VISA-HK | SIN-V90D-30D | E | KHM"
    )


@pytest.mark.parametrize(
    ("code", "sub_code"),
    [
        ("VISA-AU | TOU (TS) | SIN-V90D-60D | E | FOR", "TS"),
        ("VISA-AU | TOU (BUS) | SIN-V90D-60D | E | FOR", "BUS"),
        ("VISA-AU | TOU(TS) | SIN-V90D-60D | E | FOR", "TS"),
        ("VISA-AU | TOU - TS | SIN-V90D-60D | E | FOR", "TS"),
        ("VISA-AU | TOU (ts29) | SIN-V90D-60D | E | FOR", "ts29"),
    ],
)
def test_custom_purpose_subcodes_are_preserved_and_normalized(
    code: str,
    sub_code: str,
) -> None:
    parsed = parse_visa_code(code)
    assert parsed is not None
    assert parsed["complete"] is True
    assert parsed["purposeCode"] == "TOU"
    assert parsed["purposeSubCode"] == sub_code
    assert parsed["canonicalCode"] == (
        f"VISA-AU | TOU ({sub_code}) | SIN-V90D-60D | E | FOR"
    )

    payload = {"visaTypeCode": code, "category": "Tourist"}
    assert normalize_visa_code_payload(payload) is None
    assert payload["visaTypeCode"] == parsed["canonicalCode"]
