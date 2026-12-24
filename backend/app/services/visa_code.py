from __future__ import annotations

import re
from collections.abc import Iterable
from typing import Any

_COUNTRY_PREFIX = re.compile(r"^(VISA-([A-Z]{2}))(?=$|[\s|/,;-])", re.IGNORECASE)
_ENTRY_CODES = {
    "SIN": "Single",
    "DOU": "Double",
    "MUL": "Multiple",
    "DIS": "As determined by Embassy",
}
_PURPOSE_CODES = {"TOU", "BUS", "VIS", "TRA", "STU", "MED", "FAM"}
_DURATION_CODES = {
    "30D",
    "60D",
    "90D",
    "180D",
    "1Y",
    "2Y",
    "5Y",
    "10Y",
    "DIS",
}
_DURATION_UNIT_ALIASES = {
    "D": "D",
    "DAY": "D",
    "DAYS": "D",
    "M": "M",
    "MONTH": "M",
    "MONTHS": "M",
    "Y": "Y",
    "YEAR": "Y",
    "YEARS": "Y",
}
_LEGACY_ALLOWED_STAY_MONTHS = {1, 2, 3, 6}
_SEPARATORS = re.compile(r"[\s|/,;-]+")
_CATEGORY_CODE = re.compile(r"[^A-Z0-9]")


def _purpose_code(value: Any) -> str:
    return _CATEGORY_CODE.sub("", str(value or "").upper())[:3]


def _purpose_token(value: str) -> tuple[str, str]:
    match = re.fullmatch(
        r"([A-Z0-9]{3})\s*\(([A-Z0-9]+)\)", value, re.IGNORECASE
    )
    if match:
        return match.group(1).upper(), match.group(2)
    return value.upper(), ""


def _custom_purpose_subcode(value: str) -> str:
    candidate = value
    parenthesized = re.fullmatch(r"\(([A-Z0-9]+)\)", value, re.IGNORECASE)
    if parenthesized:
        candidate = parenthesized.group(1)
    if not re.fullmatch(r"[A-Z0-9]+", candidate, re.IGNORECASE):
        return ""
    normalized = candidate.upper()
    if (
        normalized in _ENTRY_CODES
        or normalized in {"E", "S", "VE", "VS"}
        or _duration(normalized)
        or re.fullmatch(r"\d+[DM]", normalized)
    ):
        return ""
    return candidate


def _duration(token: str) -> tuple[str, str] | None:
    token = token.upper()
    if token == "DIS":
        return "DIS", "As determined by Embassy"
    match = re.fullmatch(r"V?(\d+)(D|DAYS?|Y|YEARS?)?", token)
    if not match:
        return None
    number = int(match.group(1))
    input_unit = (match.group(2) or "D").upper()
    unit = "Y" if input_unit.startswith("Y") else "D"
    if number == 365 and unit == "D":
        number, unit = 1, "Y"
    code = f"{number}{unit}"
    if code not in _DURATION_CODES:
        return None
    label = (
        f"{number} {'Year' if number == 1 else 'Years'}"
        if unit == "Y"
        else f"{number} {'Day' if number == 1 else 'Days'}"
    )
    return code, label


def _allowed_stay(token: str) -> dict[str, Any] | None:
    if token == "DIS":
        return {
            "allowedStayValue": None,
            "allowedStayUnit": "EMBASSY_DETERMINED",
            "allowedStayCode": "DIS",
            "allowedStayDays": None,
            "allowedStayMonths": None,
            "allowedStayType": "DISCRETIONARY",
        }
    match = re.fullmatch(r"(\d+)([DMY])", token)
    if not match:
        return None
    value = int(match.group(1))
    if value < 1:
        return None
    unit = match.group(2)
    return {
        "allowedStayValue": value,
        "allowedStayUnit": unit,
        "allowedStayCode": f"{value}{unit}",
        "allowedStayDays": value if unit == "D" else None,
        "allowedStayMonths": value if unit == "M" else None,
        "allowedStayType": "FIXED",
    }


def _normalize_spaced_duration_segments(segments: list[str]) -> list[str]:
    normalized = list(segments)
    for index in (1, 2):
        if index >= len(normalized):
            continue
        number_index = index
        prefix = ""
        if index == 1 and normalized[index] == "V":
            prefix = "V"
            number_index += 1
        if number_index >= len(normalized):
            continue
        pattern = r"(V?)(\d+)" if index == 1 else r"(\d+)"
        match = re.fullmatch(pattern, normalized[number_index])
        if not match:
            continue
        if index == 1:
            prefix += match.group(1).upper()
            number = match.group(2)
        else:
            number = match.group(1)

        unit_index = number_index + 1
        if unit_index >= len(normalized):
            if index == 1 and normalized[index] == "V":
                normalized[index] = f"V{number}"
                del normalized[index + 1]
            continue
        unit = _DURATION_UNIT_ALIASES.get(normalized[unit_index].upper())
        if not unit:
            if index == 1 and normalized[index] == "V":
                normalized[index] = f"V{number}"
                del normalized[index + 1]
            continue
        normalized[index] = f"{prefix}{number}{unit}"
        del normalized[index + 1 : unit_index + 1]
    return normalized


def parse_visa_code(
    value: str, purposes: Iterable[str] = ()
) -> dict[str, Any] | None:
    """Parse a structured VISA code while leaving unstructured legacy codes alone."""
    code = str(value or "").strip()
    prefix = _COUNTRY_PREFIX.match(code)
    if not prefix:
        return None

    raw_remainder = re.sub(r"^[\s|/,;-]+", "", code[prefix.end() :])
    remainder = _SEPARATORS.sub(" ", raw_remainder).strip()
    result: dict[str, Any] = {
        "countryCode": prefix.group(2).upper(),
        "purposeCode": "",
        "purposeSubCode": "",
        "entryToken": "",
        "entryType": "",
        "durationCode": "",
        "validity": "",
        "allowedStayValue": None,
        "allowedStayUnit": "",
        "allowedStayCode": "",
        "allowedStayDays": None,
        "allowedStayMonths": None,
        "allowedStayType": "",
        "visaFormat": "",
        "nationality": "",
        "tokens": [],
        "unrecognizedSegments": [],
        "errors": [],
        "complete": False,
        "canonicalCode": "",
        "structured": False,
    }
    if not remainder:
        result["structured"] = len(code) > len(prefix.group(1))
        return result

    raw_tokens = remainder.split()
    tokens = [token.upper() for token in raw_tokens]
    registered_purposes = _PURPOSE_CODES | {
        _purpose_code(purpose) for purpose in purposes if _purpose_code(purpose)
    }
    first = tokens[0]
    has_spaced_purpose_subcode = (
        len(raw_tokens) > 1
        and re.fullmatch(r"[A-Z0-9]{3}", raw_tokens[0], re.IGNORECASE)
        and re.fullmatch(r"\([A-Z0-9]+\)", raw_tokens[1], re.IGNORECASE)
    )
    purpose_token_count = 2 if has_spaced_purpose_subcode else 1
    first_purpose_value = (
        f"{raw_tokens[0]} {raw_tokens[1]}"
        if has_spaced_purpose_subcode
        else raw_tokens[0]
    )
    first_purpose, inline_subcode = _purpose_token(first_purpose_value)
    has_explicit_field_separator = bool(
        re.search(r"[\s|/,;]", raw_remainder)
    )
    if (
        len(tokens) < 5
        and first_purpose not in _ENTRY_CODES
        and first_purpose not in registered_purposes
        and not has_explicit_field_separator
    ):
        return None
    result["tokens"] = tokens
    result["structured"] = True
    has_purpose = first_purpose in registered_purposes or (
        first_purpose not in _ENTRY_CODES and len(tokens) >= 6
    ) or (
        has_explicit_field_separator
        and first_purpose not in _ENTRY_CODES
        and re.fullmatch(r"[A-Z0-9]{2,3}", first_purpose)
    )
    segments = tokens[purpose_token_count:] if has_purpose else list(tokens)
    raw_segments = (
        raw_tokens[purpose_token_count:]
        if has_purpose
        else list(raw_tokens)
    )
    if has_purpose:
        if re.fullmatch(r"[A-Z0-9]{3}", first_purpose):
            result["purposeCode"] = first_purpose
            result["purposeSubCode"] = inline_subcode
            if first_purpose not in registered_purposes:
                result["errors"].append("travelPurpose")
                result["unrecognizedSegments"].append(first_purpose)
        else:
            result["errors"].append("travelPurpose")
            result["unrecognizedSegments"].append(first)

    if has_purpose and len(segments) >= 6 and segments[0] == "T":
        result["unrecognizedSegments"].append("T")
        segments = segments[1:]
        raw_segments = raw_segments[1:]

    if has_purpose and not result["purposeSubCode"] and segments:
        subcode = _custom_purpose_subcode(raw_segments[0])
        parenthesized_subcode = bool(
            re.fullmatch(r"\([A-Z0-9]+\)", raw_segments[0], re.IGNORECASE)
        )
        if subcode and (
            parenthesized_subcode
            or (len(segments) > 1 and segments[1] in _ENTRY_CODES)
        ):
            result["purposeSubCode"] = subcode
            segments = segments[1:]
            raw_segments = raw_segments[1:]

    segments = _normalize_spaced_duration_segments(segments)
    expected = segments[:5]
    extra = segments[5:]
    if extra:
        result["errors"].append("codeFormat")
        result["unrecognizedSegments"].extend(extra)

    if len(expected) > 0:
        entry = expected[0]
        if entry in _ENTRY_CODES:
            result["entryToken"] = entry
            result["entryType"] = _ENTRY_CODES[entry]
        else:
            result["errors"].append("entryType")
            result["unrecognizedSegments"].append(entry)

    if len(expected) > 1:
        parsed_duration = _duration(expected[1])
        if parsed_duration:
            result["durationCode"], result["validity"] = parsed_duration
        else:
            result["errors"].append("visaDuration")
            result["unrecognizedSegments"].append(expected[1])

    if len(expected) > 2:
        stay = expected[2]
        allowed_stay = _allowed_stay(stay)
        if allowed_stay:
            result.update(allowed_stay)
        else:
            result["errors"].append("allowedStay")
            result["unrecognizedSegments"].append(stay)

    if len(expected) > 3:
        visa_format = expected[3]
        if visa_format in {"E", "S", "VE", "VS"}:
            result["visaFormat"] = visa_format[-1]
        else:
            result["errors"].append("visaFormat")
            result["unrecognizedSegments"].append(visa_format)

    if len(expected) > 4:
        nationality = expected[4]
        if re.fullmatch(r"[A-Z0-9]{3}", nationality):
            result["nationality"] = nationality
        else:
            result["errors"].append("nationality")
            result["unrecognizedSegments"].append(nationality)

    result["complete"] = bool(
        result["entryType"]
        and result["durationCode"]
        and result["allowedStayType"]
        and result["visaFormat"]
        and result["nationality"]
        and not result["errors"]
    )
    if result["complete"] and not result["unrecognizedSegments"]:
        stay_code = result["allowedStayCode"]
        duration_code = (
            "DIS"
            if result["durationCode"] == "DIS"
            else f"V{result['durationCode']}"
        )
        grouped_configuration = (
            f"{result['entryToken']}-{duration_code}-{stay_code}"
        )
        canonical_parts = [f"VISA-{result['countryCode']}"]
        if result["purposeCode"]:
            purpose = result["purposeCode"]
            if result["purposeSubCode"]:
                purpose = f"{purpose} ({result['purposeSubCode']})"
            canonical_parts.append(purpose)
        canonical_parts.extend(
            [grouped_configuration, result["visaFormat"], result["nationality"]]
        )
        result["canonicalCode"] = " | ".join(canonical_parts)
    return result


def normalize_visa_code_payload(payload: dict[str, Any]) -> str | None:
    """Validate structured codes and replace valid variants with canonical text."""
    purposes = tuple(
        purpose
        for purpose in (payload.get("category"), payload.get("categoryCode"))
        if purpose
    )
    parsed = parse_visa_code(
        str(payload.get("visaTypeCode") or ""),
        purposes=purposes,
    )
    if not parsed or not parsed["structured"]:
        return None
    if parsed["errors"]:
        if parsed["errors"][0] == "visaDuration":
            return (
                "VISA duration is unsupported or ambiguous. Please enter "
                "a supported value: V30D, V60D, V90D, V180D, V1Y, V2Y, "
                "V5Y, V10Y, or DIS."
            )
        return f"VISA code has an invalid {parsed['errors'][0]} segment"
    if parsed["structured"] and not parsed["complete"]:
        return "VISA code structure is incomplete"
    if payload.get("allowedStayType") not in (None, "FIXED", "DISCRETIONARY"):
        return "allowedStayType must be FIXED or DISCRETIONARY"

    configured_purpose = _purpose_code(
        payload.get("category") or payload.get("categoryCode")
    )
    if (
        parsed["purposeCode"]
        and configured_purpose
        and parsed["purposeCode"] != configured_purpose
    ):
        return "VISA code has an invalid travelPurpose segment"
    if parsed["complete"] and parsed["canonicalCode"]:
        payload["visaTypeCode"] = parsed["canonicalCode"]
        payload["allowedStayValue"] = parsed["allowedStayValue"]
        payload["allowedStayUnit"] = parsed["allowedStayUnit"]
        payload["allowedStayCode"] = parsed["allowedStayCode"]
        payload["allowedStayType"] = parsed["allowedStayType"]
        payload["allowedStayDays"] = parsed["allowedStayDays"]
        legacy_months = parsed["allowedStayMonths"]
        payload["allowedStayMonths"] = (
            legacy_months
            if legacy_months in _LEGACY_ALLOWED_STAY_MONTHS
            else None
        )
    return None
