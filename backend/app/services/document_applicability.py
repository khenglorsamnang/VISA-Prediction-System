from __future__ import annotations

import math
from datetime import date, datetime, timezone
from typing import Any


_ALLOWED_CONDITION_FIELDS = {
    "gender",
    "minAge",
    "maxAge",
    "min_age",
    "max_age",
    "maritalStatus",
    "previousTravelHistory",
}
FEMALE_MIN_AGE = 18
FEMALE_MAX_AGE = 30


def _legacy_age_bounds(
    conditions: dict[str, Any],
) -> tuple[float | None, float | None, bool]:
    minimums: list[float] = []
    maximums: list[float] = []
    for field, target in (
        ("minAge", minimums),
        ("min_age", minimums),
        ("maxAge", maximums),
        ("max_age", maximums),
    ):
        value = conditions.get(field)
        if value in (None, ""):
            continue
        if isinstance(value, bool):
            return None, None, True
        try:
            number = float(value)
        except (TypeError, ValueError):
            return None, None, True
        if not math.isfinite(number):
            return None, None, True
        target.append(number)
    minimum = max(minimums) if minimums else None
    maximum = min(maximums) if maximums else None
    invalid = minimum is not None and maximum is not None and minimum > maximum
    return minimum, maximum, invalid
_ALLOWED_VALUES = {
    "gender": {"male", "female"},
    "maritalStatus": {"single", "married"},
    "previousTravelHistory": {"yes", "no"},
}


def validate_applicability_conditions(conditions: Any) -> str | None:
    if conditions is None:
        return None
    if not isinstance(conditions, dict):
        return "applicabilityConditions must be an object"
    unsupported = set(conditions) - _ALLOWED_CONDITION_FIELDS
    if unsupported:
        return "applicabilityConditions contains unsupported fields"
    for field, allowed_values in _ALLOWED_VALUES.items():
        value = conditions.get(field)
        if value in (None, ""):
            continue
        if not isinstance(value, str) or value not in allowed_values:
            return f"applicabilityConditions.{field} has an unsupported value"
    age_bounds: dict[str, int] = {}
    for field in ("minAge", "maxAge", "min_age", "max_age"):
        value = conditions.get(field)
        if value in (None, ""):
            continue
        if isinstance(value, bool):
            return f"applicabilityConditions.{field} must be an integer from 0 to 130"
        try:
            numeric_value = float(value)
        except (TypeError, ValueError):
            return f"applicabilityConditions.{field} must be an integer from 0 to 130"
        if (
            not math.isfinite(numeric_value)
            or not numeric_value.is_integer()
            or not 0 <= numeric_value <= 130
        ):
            return f"applicabilityConditions.{field} must be an integer from 0 to 130"
        age_bounds[field] = int(numeric_value)
    minimum = max(
        (age_bounds[field] for field in ("minAge", "min_age") if field in age_bounds),
        default=None,
    )
    maximum = min(
        (age_bounds[field] for field in ("maxAge", "max_age") if field in age_bounds),
        default=None,
    )
    if minimum is not None and maximum is not None and minimum > maximum:
        return "applicabilityConditions.minAge cannot exceed maxAge"
    return None


def required_applicant_condition_fields(
    requirements: list[dict[str, Any]],
) -> set[str]:
    required: set[str] = set()
    for requirement in requirements:
        if str(requirement.get("status", "ACTIVE")).upper() != "ACTIVE":
            continue
        conditions = requirement.get("applicabilityConditions") or {}
        if not isinstance(conditions, dict):
            continue
        for field in ("gender", "maritalStatus", "previousTravelHistory"):
            if conditions.get(field):
                required.add(field)
    return required


def required_applicant_condition_fields_for_applicant(
    requirements: list[dict[str, Any]], applicant: dict[str, Any]
) -> set[str]:
    """Fields needed by rules that can still apply to this applicant.

    Gender and age are known before the optional questions.  A male applicant
    must not be asked questions which only feed female-only document rules.
    """
    required: set[str] = set()
    for requirement in requirements:
        if str(requirement.get("status", "ACTIVE")).upper() != "ACTIVE":
            continue
        conditions = requirement.get("applicabilityConditions") or {}
        if not isinstance(conditions, dict):
            continue
        expected_gender = conditions.get("gender")
        if expected_gender and applicant.get("gender") and expected_gender != applicant.get("gender"):
            continue
        age = applicant.get("age")
        minimum, maximum, invalid_bounds = _legacy_age_bounds(
            {**requirement, **conditions}
        )
        if invalid_bounds:
            continue
        if minimum is not None or maximum is not None or (
            expected_gender == "female" and applicant.get("gender") == "female"
        ):
            if isinstance(age, bool):
                continue
            try:
                numeric_age = float(age)
            except (TypeError, ValueError):
                continue
            if not math.isfinite(numeric_age):
                continue
            if minimum is not None and numeric_age < minimum:
                continue
            if maximum is not None and numeric_age > maximum:
                continue
            if expected_gender == "female" and applicant.get("gender") == "female":
                if not FEMALE_MIN_AGE <= numeric_age <= FEMALE_MAX_AGE:
                    continue
        for field in ("gender", "maritalStatus", "previousTravelHistory"):
            if conditions.get(field):
                required.add(field)
    return required


def calculate_applicant_age(date_of_birth: Any, as_of: date | None = None) -> int | None:
    try:
        if isinstance(date_of_birth, datetime):
            birth_date = date_of_birth.date()
        elif isinstance(date_of_birth, date):
            birth_date = date_of_birth
        elif isinstance(date_of_birth, str):
            birth_date = date.fromisoformat(date_of_birth[:10])
        else:
            return None
    except ValueError:
        return None
    today = as_of or datetime.now(timezone.utc).date()
    age = today.year - birth_date.year
    if (today.month, today.day) < (birth_date.month, birth_date.day):
        age -= 1
    return age if age >= 0 else None


def requirement_matches_applicant(
    requirement: dict[str, Any], applicant: dict[str, Any]
) -> bool:
    conditions = requirement.get("applicabilityConditions") or {}
    if not isinstance(conditions, dict):
        return False
    for field in ("gender", "maritalStatus", "previousTravelHistory"):
        expected = conditions.get(field)
        if expected and applicant.get(field) != expected:
            return False

    age = applicant.get("age")
    minimum, maximum, invalid_bounds = _legacy_age_bounds(
        {**requirement, **conditions}
    )
    if invalid_bounds:
        return False
    female_specific = (
        conditions.get("gender") == "female"
        and applicant.get("gender") == "female"
    )
    if minimum is not None or maximum is not None or female_specific:
        if isinstance(age, bool):
            return False
        try:
            numeric_age = float(age)
        except (TypeError, ValueError):
            return False
        if not math.isfinite(numeric_age):
            return False
        if minimum is not None and numeric_age < minimum:
            return False
        if maximum is not None and numeric_age > maximum:
            return False
        if female_specific and not FEMALE_MIN_AGE <= numeric_age <= FEMALE_MAX_AGE:
            return False
    return True


def applicable_document_requirements(
    requirements: list[dict[str, Any]], applicant: dict[str, Any]
) -> list[dict[str, Any]]:
    return [
        requirement
        for requirement in requirements
        if str(requirement.get("status", "ACTIVE")).upper() == "ACTIVE"
        and requirement_matches_applicant(requirement, applicant)
    ]
