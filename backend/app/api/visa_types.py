from __future__ import annotations

import logging
import math
import re
from datetime import date, datetime, timezone
from typing import Any
from uuid import uuid4

from bson import ObjectId
from bson.errors import InvalidId
from fastapi import APIRouter, BackgroundTasks, Depends, Query
from fastapi.responses import JSONResponse
from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import DuplicateKeyError, PyMongoError

from ..core.errors import APIError
from ..services.application_verification_status import (
    application_verification_status,
    latest_verifications_by_application,
)
from ..services.application_ids import generate_application_id
from ..services.assessment_context import application_requirements, canonical_summary
from ..services.business_rules import _is_cambodian
from ..services.document_applicability import (
    applicable_document_requirements,
    calculate_applicant_age,
    required_applicant_condition_fields_for_applicant,
)
from ..services.evidence_scoring import SCORING_FIELDS, normalize_scoring_fields
from ..services.policy_profiles import requirement_snapshot
from ..services.visa_code import normalize_visa_code_payload
from . import requirements as requirements_api
from .conditional_requirements import matching_rule_requirements
from .dependencies import get_current_principal, get_mongo_database, require_roles
from .mongo_helpers import id_query, public_document, reference_query

logger = logging.getLogger(__name__)
router = APIRouter()
applications_router = APIRouter()

VISA_FIELDS = (
    "name",
    "visaTypeCode",
    "visa_type",
    "countryId",
    "countryCode",
    "destination",
    "category",
    "categoryCode",
    "entryType",
    "allowedStayType",
    "durationType",
    "validity",
    "validityDays",
    "allowedStayValue",
    "allowedStayUnit",
    "allowedStayCode",
    "allowedStayDays",
    "allowedStayMonths",
    "visaFormat",
    "visaClass",
    "applicantNationality",
    "officialSourceUrl",
    "effectiveDate",
    "additionalNotes",
    "applicantFieldConfiguration",
    "active",
)
VISA_TYPE_VALUES = frozenset({"FOREIGN_VISA", "KHMER_VISA"})
VISA_CODE_COUNTRY_PATTERN = re.compile(
    r"^VISA-([A-Z]{2})(?=$|[^A-Z])",
    re.IGNORECASE,
)
CHINA_VISA_GENDERS = frozenset({"male", "female"})

APPLICANT_INPUT_TYPES = {
    "text",
    "email",
    "tel",
    "number",
    "date",
    "textarea",
    "select",
}
SHARED_APPLICANT_FIELDS = {
    "fullName",
    "email",
    "phone",
    "nationality",
    "passportNumber",
    "dateOfBirth",
    "address",
}


def _as_object_id(value: str) -> Any:
    try:
        return ObjectId(value)
    except (InvalidId, TypeError):
        return value


def _normalize_visa_type(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    normalized = value.strip().upper()
    return normalized if normalized in VISA_TYPE_VALUES else None


def _public_visa_type(visa_type: dict[str, Any]) -> dict[str, Any]:
    serialized = public_document(visa_type)
    serialized["visa_type"] = _normalize_visa_type(visa_type.get("visa_type"))
    return serialized


def _positive_integer_value(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if value > 0 else None
    if isinstance(value, float):
        return int(value) if math.isfinite(value) and value.is_integer() and value > 0 else None
    if isinstance(value, str) and re.fullmatch(r"\d+", value.strip()):
        parsed = int(value.strip())
        return parsed if parsed > 0 else None
    return None


def _normalize_allowed_stay_fields(payload: dict[str, Any]) -> None:
    structured_fields = (
        "allowedStayValue",
        "allowedStayUnit",
        "allowedStayCode",
    )
    if any(
        field in payload
        and payload[field] is not None
        and str(payload[field]).strip() != ""
        for field in structured_fields
    ):
        return

    days = _positive_integer_value(payload.get("allowedStayDays"))
    months = _positive_integer_value(payload.get("allowedStayMonths"))
    if days is not None and payload.get("allowedStayMonths") is None:
        payload.update(
            {
                "allowedStayValue": days,
                "allowedStayUnit": "D",
                "allowedStayCode": f"{days}D",
                "allowedStayType": payload.get("allowedStayType") or "FIXED",
            }
        )
    elif months is not None and payload.get("allowedStayDays") is None:
        payload.update(
            {
                "allowedStayValue": months,
                "allowedStayUnit": "M",
                "allowedStayCode": f"{months}M",
                "allowedStayType": payload.get("allowedStayType") or "FIXED",
            }
        )
    elif (
        payload.get("allowedStayType") == "DISCRETIONARY"
        and payload.get("allowedStayDays") is None
        and payload.get("allowedStayMonths") is None
    ):
        payload.update(
            {
                "allowedStayValue": None,
                "allowedStayUnit": "EMBASSY_DETERMINED",
                "allowedStayCode": "DIS",
            }
        )


def _visa_type_is_active(visa_type: dict[str, Any]) -> bool:
    active = visa_type.get("active")
    if isinstance(active, bool):
        return active
    if active is not None:
        return str(active).strip().casefold() in {"true", "1", "yes", "active"}
    status = str(visa_type.get("status") or "").strip().casefold()
    return not status or status == "active"


def _country_is_active(country: dict[str, Any]) -> bool:
    active = country.get("active")
    if isinstance(active, bool):
        return active
    if active is not None:
        return str(active).strip().casefold() in {"true", "1", "yes", "active"}
    return True


def _visa_code_country_code(visa_code: str) -> str:
    match = VISA_CODE_COUNTRY_PATTERN.match(str(visa_code or "").strip())
    return match.group(1).upper() if match else ""


async def _visa_code_country_conflict_error(
    database: AsyncDatabase,
    visa_code: str,
    selected_country: dict[str, Any],
) -> str | None:
    country_code = _visa_code_country_code(visa_code)
    if not country_code:
        return None

    detected_country = await database["countries"].find_one(
        {"isoCode": country_code}
    )
    if not detected_country or not _country_is_active(detected_country):
        return None

    selected_country_code = str(selected_country.get("isoCode") or "").upper()
    if selected_country_code != country_code:
        return (
            f"VISA code identifies {country_code}, but the selected country is "
            f"{selected_country_code or 'not ISO-coded'}"
        )
    return None


def _visa_code(data: dict[str, Any]) -> str:
    country = re.sub(r"[^A-Z0-9]", "", str(data.get("countryCode") or "XX").upper())
    category = re.sub(r"[^A-Z0-9]", "", str(data.get("categoryCode") or data.get("category") or "GEN").upper())
    return f"VISA-{country}-{category[:8]}-{uuid4().hex[:8].upper()}"


def _is_china_visa_code(visa_code: Any) -> bool:
    return str(visa_code or "").strip().upper().startswith("VISA-CN")


def _validated_application_gender(
    payload: dict[str, Any], required: bool
) -> tuple[str | None, str | None]:
    raw_gender = payload.get("gender")
    if raw_gender is None or raw_gender == "":
        if required:
            return None, "Gender is required for VISA-CN applications"
        return None, None
    if not isinstance(raw_gender, str):
        return None, "Gender must be male or female"
    gender = raw_gender.strip().casefold()
    if gender not in CHINA_VISA_GENDERS:
        return None, "Gender must be male or female"
    return (gender if required else None), None


async def _visa_code_duplicate_exists(
    collection: Any, visa_code: str, exclude_visa_id: Any = None
) -> bool:
    existing_visas = await collection.find({}).to_list(length=None)
    return any(
        str(visa.get("visaTypeCode") or "").strip().casefold()
        == visa_code.strip().casefold()
        and (
            exclude_visa_id is None
            or str(visa.get("_id")) != str(exclude_visa_id)
        )
        for visa in existing_visas
    )


def _validate_applicant_field_configuration(configuration: Any) -> str | None:
    if not isinstance(configuration, list):
        return "applicantFieldConfiguration must be a list"

    keys: set[str] = set()
    for index, field in enumerate(configuration):
        prefix = f"applicantFieldConfiguration[{index}]"
        if not isinstance(field, dict):
            return f"{prefix} must be an object"
        key = str(field.get("key") or "").strip()
        if not re.fullmatch(r"[a-z][a-z0-9_]{0,49}", key):
            return f"{prefix}.key must be a lowercase field key"
        if key in keys or key in SHARED_APPLICANT_FIELDS:
            return f"{prefix}.key must be unique and cannot replace a shared applicant field"
        keys.add(key)

        label = str(field.get("label") or "").strip()
        if not label or len(label) > 100:
            return f"{prefix}.label must contain 1 to 100 characters"
        input_type = str(field.get("inputType") or "").strip().lower()
        if input_type not in APPLICANT_INPUT_TYPES:
            return f"{prefix}.inputType is not supported"
        if not isinstance(field.get("required"), bool) or not isinstance(
            field.get("visible"), bool
        ):
            return f"{prefix}.required and visible must be true or false"
        if field["required"] and not field["visible"]:
            return f"{prefix} cannot be required while hidden"

        options = field.get("options", [])
        if input_type == "select":
            if (
                not isinstance(options, list)
                or not options
                or any(not isinstance(option, str) or not option.strip() for option in options)
            ):
                return f"{prefix}.options must contain select choices"
            if len({option.strip() for option in options}) != len(options):
                return f"{prefix}.options must be unique"
        elif options:
            return f"{prefix}.options are only supported for select fields"

        validation = field.get("validation", {})
        if not isinstance(validation, dict) or set(validation) - {
            "minLength",
            "maxLength",
            "min",
            "max",
        }:
            return f"{prefix}.validation contains unsupported rules"
        string_rules = {"minLength", "maxLength"}
        number_rules = {"min", "max"}
        if input_type in {"number", "date", "select"} and string_rules.intersection(validation):
            return f"{prefix} does not support string length rules"
        if input_type != "number" and number_rules.intersection(validation):
            return f"{prefix} only supports numeric bounds for number fields"
        for rule in string_rules.intersection(validation):
            value = validation[rule]
            if (
                isinstance(value, bool)
                or not isinstance(value, int)
                or value < 0
                or value > 10000
            ):
                return f"{prefix}.validation.{rule} must be an integer from 0 to 10000"
        if (
            validation.get("minLength") is not None
            and validation.get("maxLength") is not None
            and validation["minLength"] > validation["maxLength"]
        ):
            return f"{prefix}.validation.minLength cannot exceed maxLength"
        numeric_bounds: dict[str, float] = {}
        for rule in number_rules.intersection(validation):
            value = validation[rule]
            if isinstance(value, bool):
                return f"{prefix}.validation.{rule} must be numeric"
            try:
                number = float(value)
            except (TypeError, ValueError):
                return f"{prefix}.validation.{rule} must be numeric"
            if not math.isfinite(number):
                return f"{prefix}.validation.{rule} must be finite"
            numeric_bounds[rule] = number
        if numeric_bounds.get("min", -math.inf) > numeric_bounds.get("max", math.inf):
            return f"{prefix}.validation.min cannot exceed max"
    return None


def _validate_applicant_field_values(
    configuration: list[dict[str, Any]], values: Any
) -> str | None:
    if not isinstance(values, dict):
        return "applicantFieldValues must be an object"
    visible_fields = {
        field["key"]: field
        for field in configuration
        if field.get("visible", True)
    }
    if set(values) - set(visible_fields):
        return "Applicant values include fields not configured for the selected VISA code"

    for key, field in visible_fields.items():
        value = values.get(key)
        if value is None or (isinstance(value, str) and not value.strip()):
            if field.get("required"):
                return f"{field['label']} is required"
            continue
        if isinstance(value, (dict, list, bool)):
            return f"{field['label']} has an invalid value"
        normalized = str(value).strip()
        validation = field.get("validation") or {}
        input_type = field.get("inputType")
        if input_type == "email" and not re.fullmatch(
            r"[^\s@]+@[^\s@]+\.[^\s@]+", normalized
        ):
            return f"{field['label']} must be a valid email address"
        if input_type == "date":
            try:
                date.fromisoformat(normalized)
            except ValueError:
                return f"{field['label']} must be a valid date"
        if input_type == "select" and normalized not in field.get("options", []):
            return f"{field['label']} must be one of the configured options"
        if input_type == "number":
            try:
                number = float(normalized)
            except ValueError:
                return f"{field['label']} must be numeric"
            if not math.isfinite(number):
                return f"{field['label']} must be finite"
            if "min" in validation and number < float(validation["min"]):
                return f"{field['label']} must be at least {validation['min']}"
            if "max" in validation and number > float(validation["max"]):
                return f"{field['label']} must be at most {validation['max']}"
        if "minLength" in validation and len(normalized) < validation["minLength"]:
            return f"{field['label']} must contain at least {validation['minLength']} characters"
        if "maxLength" in validation and len(normalized) > validation["maxLength"]:
            return f"{field['label']} must contain at most {validation['maxLength']} characters"
    return None


def _validate_visa_payload(payload: dict[str, Any], creating: bool = False) -> str | None:
    if creating and not str(payload.get("name") or "").strip():
        return "Visa type name is required"
    if creating and not payload.get("countryId"):
        return "Country is required"
    if creating and _normalize_visa_type(payload.get("visa_type")) is None:
        return "visa_type must be FOREIGN_VISA or KHMER_VISA"
    if "visa_type" in payload and _normalize_visa_type(payload["visa_type"]) is None:
        return "visa_type must be FOREIGN_VISA or KHMER_VISA"
    if "active" in payload and not isinstance(payload["active"], bool):
        return "Active status must be true or false"
    if (
        payload.get("durationType") is not None
        and payload["durationType"] not in {"FIXED", "DISCRETIONARY"}
    ):
        return "durationType must be FIXED or DISCRETIONARY"
    if (
        payload.get("allowedStayType") is not None
        and payload["allowedStayType"] not in {"FIXED", "DISCRETIONARY"}
    ):
        return "allowedStayType must be FIXED or DISCRETIONARY"
    if "applicantFieldConfiguration" in payload:
        field_error = _validate_applicant_field_configuration(
            payload["applicantFieldConfiguration"]
        )
        if field_error:
            return field_error
    if "visaTypeCode" in payload:
        visa_code = payload.get("visaTypeCode")
        if not isinstance(visa_code, str) or not visa_code.strip():
            return "VISA code is required"
    for field in ("validityDays",):
        if field in payload and payload[field] is not None:
            try:
                if int(payload[field]) < 0:
                    return f"{field} cannot be negative"
            except (TypeError, ValueError):
                return f"{field} must be a non-negative integer"
    if "allowedStayDays" in payload and payload["allowedStayDays"] is not None:
        if _positive_integer_value(payload["allowedStayDays"]) is None:
            return "allowedStayDays must be a positive integer"
    if "allowedStayMonths" in payload and payload["allowedStayMonths"] is not None:
        allowed_stay_months = _positive_integer_value(
            payload["allowedStayMonths"]
        )
        if allowed_stay_months is None:
            return "allowedStayMonths must be a positive integer"

    structured_stay_fields = (
        "allowedStayValue",
        "allowedStayUnit",
        "allowedStayCode",
    )
    has_structured_stay = any(
        field in payload
        and payload[field] is not None
        and str(payload[field]).strip() != ""
        for field in structured_stay_fields
    )
    if has_structured_stay:
        if not all(field in payload for field in structured_stay_fields):
            return (
                "allowedStayValue, allowedStayUnit, and allowedStayCode "
                "must be provided together"
            )
        unit = str(payload["allowedStayUnit"] or "").strip().upper()
        code = str(payload["allowedStayCode"] or "").strip().upper()
        value = payload["allowedStayValue"]
        if unit == "EMBASSY_DETERMINED":
            if value is not None or code != "DIS":
                return "Embassy-determined allowed stay must use null and DIS"
            if payload.get("allowedStayType") not in (None, "DISCRETIONARY"):
                return "Embassy-determined allowed stay must be DISCRETIONARY"
            if (
                payload.get("allowedStayDays") is not None
                or payload.get("allowedStayMonths") is not None
            ):
                return "Embassy-determined allowed stay cannot include a numeric value"
        else:
            if unit not in {"D", "M", "Y"}:
                return "allowedStayUnit must be D, M, Y, or EMBASSY_DETERMINED"
            numeric_value = _positive_integer_value(value)
            if numeric_value is None:
                return "allowedStayValue must be a positive integer"
            code_match = re.fullmatch(r"(\d+)([DMY])", code)
            if (
                not code_match
                or int(code_match.group(1)) != numeric_value
                or code_match.group(2) != unit
            ):
                return "allowedStayCode must match allowedStayValue and allowedStayUnit"
            if payload.get("allowedStayType") not in (None, "FIXED"):
                return "Fixed allowed stay must use allowedStayType FIXED"
            legacy_days = payload.get("allowedStayDays")
            if legacy_days is not None and (
                unit != "D"
                or _positive_integer_value(legacy_days) != numeric_value
            ):
                return "allowedStayDays must match the structured allowed stay"
            legacy_months = payload.get("allowedStayMonths")
            if legacy_months is not None and (
                unit != "M"
                or _positive_integer_value(legacy_months) != numeric_value
            ):
                return "allowedStayMonths must match the structured allowed stay"
    if (
        payload.get("allowedStayDays") is not None
        and payload.get("allowedStayMonths") is not None
    ):
        return "Specify allowedStayDays or allowedStayMonths, not both"
    if (
        payload.get("allowedStayType") == "DISCRETIONARY"
        and (
            payload.get("allowedStayDays") is not None
            or payload.get("allowedStayMonths") is not None
        )
    ):
        return "Discretionary allowed stay cannot include a numeric value"
    return None


def _requirement_formats_error(requirement: dict[str, Any]) -> str | None:
    accepted_formats = requirement.get("acceptedFormats")
    if not isinstance(accepted_formats, list) or not accepted_formats:
        return "Accepted file formats are required"
    formats = {str(item).strip().lower().lstrip(".") for item in accepted_formats}
    allowed = {"pdf", "jpg", "jpeg", "png"}
    if formats - allowed:
        return "Only PDF, JPG, JPEG, and PNG file formats are supported"
    name = str(requirement.get("name") or "")
    code = str(requirement.get("code") or "")
    is_photo = (
        str(requirement.get("documentType") or "").upper() == "PHOTO"
        or "photo" in name.casefold()
        or "photo" in code.casefold()
        or "photograph" in name.casefold()
    )
    if is_photo and "pdf" in formats:
        return "Applicant photos support JPG, JPEG, and PNG only"
    return None


class _RequirementSaveFailure(RuntimeError):
    def __init__(self, name: str, error: Exception) -> None:
        self.failed_requirement = name
        super().__init__(f"Requirement '{name}' failed to save: {error}")


async def _save_visa_and_requirements(
    payload: dict[str, Any],
    database: AsyncDatabase,
    principal: dict[str, str],
    visa_type_id: str | None = None,
) -> JSONResponse:
    requirement_payloads = payload.get("requirements")
    if not isinstance(requirement_payloads, list) or not requirement_payloads:
        return JSONResponse(status_code=400, content={"message": "At least one requirement is required"})

    visa_payload = {key: value for key, value in payload.items() if key != "requirements"}
    if "visa_type" in visa_payload:
        normalized_visa_type = _normalize_visa_type(visa_payload["visa_type"])
        if normalized_visa_type is not None:
            visa_payload["visa_type"] = normalized_visa_type
    visa_code_error = normalize_visa_code_payload(visa_payload)
    if visa_code_error:
        return JSONResponse(status_code=400, content={"message": visa_code_error})
    _normalize_allowed_stay_fields(visa_payload)
    error_message = _validate_visa_payload(visa_payload, creating=visa_type_id is None)
    if error_message:
        return JSONResponse(status_code=400, content={"message": error_message})

    names: set[str] = set()
    codes: set[str] = set()
    for requirement in requirement_payloads:
        name = str(requirement.get("name") or "").strip() if isinstance(requirement, dict) else ""
        if not name:
            return JSONResponse(
                status_code=400,
                content={"message": "Requirement name is required", "failedRequirement": name},
            )
        key = name.casefold()
        if key in names:
            return JSONResponse(
                status_code=400,
                content={"message": "Requirement names must be unique for this VISA Type", "failedRequirement": name},
            )
        names.add(key)
        code = str(
            requirement.get("code")
            or re.sub(r"[^a-z0-9]+", "_", name.casefold()).strip("_")
        ).strip().casefold()
        if not code or code in codes:
            return JSONResponse(
                status_code=400,
                content={"message": "Requirement codes must be unique for this VISA Type", "failedRequirement": name},
            )
        codes.add(code)
        validation_error = requirements_api._validate(requirement)
        validation_error = validation_error or _requirement_formats_error(requirement)
        if validation_error:
            return JSONResponse(
                status_code=400,
                content={"message": validation_error, "failedRequirement": name},
            )
        for field in ("required", "status", "acceptedFormats", "maxFileSize"):
            if field not in requirement or requirement[field] is None:
                return JSONResponse(
                    status_code=400,
                    content={"message": f"{field} is required", "failedRequirement": name},
                )
        if str(requirement.get("status", "")).upper() not in {"ACTIVE", "INACTIVE", "ARCHIVED"}:
            return JSONResponse(
                status_code=400,
                content={"message": "Status must be ACTIVE, INACTIVE, or ARCHIVED", "failedRequirement": name},
            )
    total_error = requirements_api._validate_configuration_total(requirement_payloads)
    if total_error:
        return JSONResponse(status_code=400, content={"message": total_error})

    visa_collection = database["visatypes"]
    requirement_collection = database["visarequirements"]
    created_visa = False
    current_visa = None
    original_requirements: list[dict[str, Any]] = []
    written_requirement_ids: set[Any] = set()
    history_ids: list[ObjectId] = []
    try:
        country_id = str(visa_payload.get("countryId") or "")
        country = await database["countries"].find_one(id_query(country_id))
        if not country:
            return JSONResponse(status_code=400, content={"message": "Country not found"})

        if visa_type_id:
            current_visa = await visa_collection.find_one(id_query(visa_type_id))
            if not current_visa:
                return JSONResponse(status_code=404, content={"message": "Visa type not found"})
        if "visaTypeCode" in visa_payload:
            visa_code = visa_payload["visaTypeCode"].strip()
        else:
            visa_code = str(
                (current_visa or {}).get("visaTypeCode")
                or (
                    _visa_code(
                        {**visa_payload, "countryCode": country.get("isoCode", "")}
                    )
                    if not current_visa
                    else ""
                )
            ).strip()
        if not visa_code:
            return JSONResponse(
                status_code=400, content={"message": "VISA code is required"}
            )
        country_code_error = await _visa_code_country_conflict_error(
            database, visa_code, country
        )
        if country_code_error:
            return JSONResponse(
                status_code=400, content={"message": country_code_error}
            )
        visa_payload["visaTypeCode"] = visa_code
        visa_payload["countryCode"] = str(country.get("isoCode") or "").upper()
        if await _visa_code_duplicate_exists(
            visa_collection,
            visa_code,
            current_visa.get("_id") if current_visa else None,
        ):
            return JSONResponse(
                status_code=409,
                content={"message": "Visa type code already exists"},
            )
        original_requirements = await requirement_collection.find(
            reference_query("visaTypeId", str(current_visa["_id"]) if current_visa else visa_type_id or "")
        ).to_list(length=None) if current_visa else []

        now = datetime.now(timezone.utc)
        configuration_version = int(
            (current_visa or {}).get("requirementsConfigurationVersion") or 0
        ) + 1
        if current_visa:
            visa_type = dict(current_visa)
            for field in VISA_FIELDS:
                if field in visa_payload:
                    visa_type[field] = visa_payload[field]
            visa_type["countryId"] = country["_id"]
            visa_type["countryCode"] = visa_payload.get("countryCode") or country.get("isoCode", "")
            visa_type["destination"] = visa_payload.get("destination") or country.get("name", "")
            visa_type["requirementsConfigurationVersion"] = configuration_version
            visa_type["requirementsConfigurationUpdatedAt"] = now
            visa_type["updatedAt"] = now
            await visa_collection.replace_one({"_id": current_visa["_id"]}, visa_type)
        else:
            visa_type = {field: visa_payload[field] for field in VISA_FIELDS if field in visa_payload}
            visa_type.update(
                {
                    "_id": ObjectId(),
                    "countryId": country["_id"],
                    "countryCode": country.get("isoCode", ""),
                    "destination": visa_payload.get("destination") or country.get("name", ""),
                    "visaTypeCode": visa_code,
                    "active": visa_payload.get("active", True),
                    "requirementsConfigurationVersion": configuration_version,
                    "requirementsConfigurationUpdatedAt": now,
                    "createdAt": now,
                    "updatedAt": now,
                }
            )
            await visa_collection.insert_one(visa_type)
            created_visa = True

        visa_type.setdefault("applicantFieldConfiguration", [])
        previous_by_id = {str(item["_id"]): item for item in original_requirements}
        previous_by_name = {
            str(item.get("name", "")).strip().casefold(): item for item in original_requirements
        }
        retained_ids: set[str] = set()
        persisted_requirements = []
        for requirement_payload in requirement_payloads:
            name = str(requirement_payload["name"]).strip()
            existing = previous_by_id.get(str(requirement_payload.get("requirementId") or ""))
            if not existing:
                existing = previous_by_name.get(name.casefold())
            now = datetime.now(timezone.utc)
            requirement = dict(existing or {})
            requirement_id = existing["_id"] if existing else ObjectId()
            requirement.update(
                {
                    "_id": requirement_id,
                    "visaTypeId": visa_type["_id"],
                    "countryId": visa_type["countryId"],
                    "name": name,
                    "code": str(requirement_payload.get("code") or name.lower().replace(" ", "_")),
                    "description": requirement_payload.get("description"),
                    "applicabilityConditions": requirement_payload.get(
                        "applicabilityConditions",
                        (existing or {}).get("applicabilityConditions", {}),
                    ),
                    **(
                        {"documentType": requirement_payload["documentType"]}
                        if "documentType" in requirement_payload
                        else {}
                    ),
                    **(
                        {"category": requirement_payload["category"]}
                        if "category" in requirement_payload
                        else {}
                    ),
                    **(
                        {
                            "employmentSubcategory": requirement_payload[
                                "employmentSubcategory"
                            ]
                        }
                        if "employmentSubcategory" in requirement_payload
                        else {}
                    ),
                    **(
                        {
                            "documentConfiguration": requirement_payload[
                                "documentConfiguration"
                            ]
                        }
                        if "documentConfiguration" in requirement_payload
                        else {}
                    ),
                    "required": requirement_payload["required"],
                    "conditional": requirement_payload.get("conditional", False),
                    "weight": float(requirement_payload.get("maximumEarnedPoints", requirement_payload.get("weight", 0))),
                    "maximumEarnedPoints": float(requirement_payload.get("maximumEarnedPoints", requirement_payload.get("weight", 0))),
                    "displayOrder": int(requirement_payload.get("displayOrder") or 0),
                    "maxFileSize": int(requirement_payload["maxFileSize"]),
                    **(
                        {"maxFiles": int(requirement_payload["maxFiles"])}
                        if "maxFiles" in requirement_payload
                        else {}
                    ),
                    "source": str(requirement_payload.get("source") or ""),
                    "sourceStatus": str(requirement_payload.get("sourceStatus") or "UNVERIFIED"),
                    "effectiveFrom": requirement_payload.get("effectiveFrom"),
                    "acceptedFormats": sorted(
                        {str(item).strip().lower().lstrip(".") for item in requirement_payload["acceptedFormats"]}
                    ),
                    "allowMultiple": requirement_payload.get("allowMultiple", False),
                    "status": str(requirement_payload["status"]).upper(),
                    "configurationVersion": configuration_version,
                    "updatedAt": now,
                }
            )
            if str(requirement.get("documentType") or "").upper() != "BANK_STATEMENT":
                requirement.pop("maxFiles", None)
            if (
                str(requirement.get("documentType") or "").upper()
                == "BANK_STATEMENT"
                and isinstance(requirement.get("documentConfiguration"), dict)
            ):
                requirement["documentConfiguration"] = (
                    requirements_api._normalized_document_configuration(
                        requirement["documentType"],
                        requirement["documentConfiguration"],
                    )
                )
            if not existing:
                requirement["createdAt"] = now
            if (
                str(requirement_payload.get("documentType") or "").upper()
                == "PHOTO"
                or "photo" in requirement["code"].casefold()
                or "photo" in name.casefold()
                or "photograph" in name.casefold()
            ):
                requirement["photoRules"] = requirement_payload.get("photoRules", {})
            for field in SCORING_FIELDS:
                if field in requirement_payload:
                    requirement[field] = requirement_payload[field]
            if any(field in requirement_payload for field in SCORING_FIELDS):
                requirement = normalize_scoring_fields(requirement)

            try:
                if existing:
                    await requirement_collection.replace_one({"_id": requirement_id}, requirement)
                else:
                    await requirement_collection.insert_one(requirement)
                written_requirement_ids.add(requirement_id)
                retained_ids.add(str(requirement_id))
                history_id = ObjectId()
                history_ids.append(history_id)
                await database["requirementversions"].insert_one(
                    {
                        "_id": history_id,
                        "requirementId": requirement_id,
                        "visaTypeId": visa_type["_id"],
                        "action": "UPDATE" if existing else "CREATE",
                        "adminId": principal["id"],
                        "configurationVersion": configuration_version,
                        "previous": requirements_api._public_requirement(existing) if existing else None,
                        "current": requirements_api._public_requirement(requirement),
                        "createdAt": now,
                        "updatedAt": now,
                    }
                )
            except Exception as error:
                raise _RequirementSaveFailure(name, error) from error
            persisted_requirements.append(requirement)

        for previous in original_requirements:
            if str(previous["_id"]) in retained_ids:
                continue
            try:
                referenced = await database["visaapplications"].find_one(
                    {"requirementSnapshot.requirementId": str(previous["_id"])}
                )
                if referenced:
                    archived = {**previous, "status": "ARCHIVED", "updatedAt": datetime.now(timezone.utc)}
                    await requirement_collection.replace_one({"_id": previous["_id"]}, archived)
                    action = "ARCHIVE"
                else:
                    await requirement_collection.delete_one({"_id": previous["_id"]})
                    archived = None
                    action = "DELETE"
                history_id = ObjectId()
                history_ids.append(history_id)
                await database["requirementversions"].insert_one(
                    {
                        "_id": history_id,
                        "requirementId": previous["_id"],
                        "visaTypeId": visa_type["_id"],
                        "action": action,
                        "adminId": principal["id"],
                        "configurationVersion": configuration_version,
                        "previous": requirements_api._public_requirement(previous),
                        "current": requirements_api._public_requirement(archived) if archived else None,
                        "createdAt": now,
                        "updatedAt": now,
                    }
                )
            except Exception as error:
                raise _RequirementSaveFailure(str(previous.get("name") or "Unknown requirement"), error) from error

        reloaded_visa = await visa_collection.find_one({"_id": visa_type["_id"]})
        reloaded_requirements = await requirement_collection.find(
            reference_query("visaTypeId", str(visa_type["_id"]))
        ).to_list(length=None)
        expected = {item["name"].casefold(): item for item in persisted_requirements}
        actual = {str(item.get("name", "")).casefold(): item for item in reloaded_requirements}
        for name, saved in expected.items():
            restored = actual.get(name)
            if not restored or any(
                restored.get(field) != saved.get(field)
                for field in (
                    "required",
                    "acceptedFormats",
                    "maxFileSize",
                    "maxFiles",
                    "status",
                    "displayOrder",
                    "documentType",
                    "category",
                    "employmentSubcategory",
                    "documentConfiguration",
                    "applicabilityConditions",
                )
            ):
                raise _RequirementSaveFailure(
                    saved["name"],
                    RuntimeError("Persisted values did not match after reload"),
                )
        if (
            not reloaded_visa
            or reloaded_visa.get("visaTypeCode") != visa_type.get("visaTypeCode")
            or _normalize_visa_type(reloaded_visa.get("visa_type"))
            != _normalize_visa_type(visa_type.get("visa_type"))
            or reloaded_visa.get("applicantFieldConfiguration", [])
            != visa_type.get("applicantFieldConfiguration", [])
        ):
            raise RuntimeError("Persisted VISA Type could not be verified")
    except Exception as error:
        logger.exception("Could not save VISA Type requirements consistently")
        try:
            for requirement_id in written_requirement_ids:
                await requirement_collection.delete_one({"_id": requirement_id})
            for original in original_requirements:
                await requirement_collection.delete_one({"_id": original["_id"]})
                await requirement_collection.insert_one(original)
            if current_visa:
                await visa_collection.replace_one({"_id": current_visa["_id"]}, current_visa)
            elif created_visa:
                await visa_collection.delete_one({"_id": visa_type["_id"]})
            if history_ids:
                for history_id in history_ids:
                    await database["requirementversions"].delete_one({"_id": history_id})
        except Exception as rollback_error:
            logger.exception("VISA Type save rollback failed")
            return JSONResponse(
                status_code=500,
                content={
                    "message": f"Save failed: {error}. Rollback also failed: {rollback_error}",
                },
            )
        failed_name = getattr(error, "failed_requirement", None)
        return JSONResponse(
            status_code=503,
            content={
                "message": str(error),
                **({"failedRequirement": failed_name} if failed_name else {}),
            },
        )

    return JSONResponse(
        status_code=201 if created_visa else 200,
        content={
            "visaType": _public_visa_type(reloaded_visa),
            "requirements": [
                {
                    **requirements_api._public_requirement(item),
                    "visa_type": _normalize_visa_type(reloaded_visa.get("visa_type")),
                }
                for item in persisted_requirements
            ],
        },
    )


@router.post("/with-requirements", status_code=201)
async def create_visa_type_with_requirements(
    payload: dict[str, Any],
    database: AsyncDatabase = Depends(get_mongo_database),
    principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF")),
) -> JSONResponse:
    return await _save_visa_and_requirements(payload, database, principal)


@router.put("/{visa_type_id}/requirements")
async def update_visa_type_with_requirements(
    visa_type_id: str,
    payload: dict[str, Any],
    database: AsyncDatabase = Depends(get_mongo_database),
    principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF")),
) -> JSONResponse:
    return await _save_visa_and_requirements(payload, database, principal, visa_type_id)


@router.get("/")
@router.get("")
@router.get("/types")
async def list_visa_types(
    database: AsyncDatabase = Depends(get_mongo_database),
    country_id: str | None = Query(default=None, alias="countryId"),
    active: str | None = Query(default=None),
    visa_type_filter: str | None = Query(default=None, alias="visa_type"),
    search: str = Query(default=""),
) -> JSONResponse:
    normalized_type_filter = (
        _normalize_visa_type(visa_type_filter)
        if visa_type_filter is not None
        else None
    )
    if visa_type_filter is not None and normalized_type_filter is None:
        return JSONResponse(
            status_code=400,
            content={"message": "visa_type must be FOREIGN_VISA or KHMER_VISA"},
        )
    try:
        documents = await database["visatypes"].find({}).to_list(length=None)
        countries = await database["countries"].find({}).to_list(length=None)
        requirements = await database["visarequirements"].find({}).to_list(
            length=None
        )
    except PyMongoError as error:
        logger.exception("Could not load visa types: %s", error.__class__.__name__)
        raise APIError(503, "Visa types are unavailable") from error

    countries_by_id = {str(item.get("_id")): item for item in countries}
    requirements_by_visa_id: dict[str, list[dict[str, Any]]] = {}
    for requirement in requirements:
        if str(requirement.get("status", "ACTIVE")).strip().upper() != "ACTIVE":
            continue
        requirements_by_visa_id.setdefault(
            str(requirement.get("visaTypeId") or ""), []
        ).append(requirement)

    normalized_search = search.strip().casefold()
    result = []
    for visa_type in documents:
        if (
            normalized_type_filter
            and _normalize_visa_type(visa_type.get("visa_type"))
            != normalized_type_filter
        ):
            continue
        if country_id and str(visa_type.get("countryId")) != country_id:
            continue
        if active is not None and _visa_type_is_active(visa_type) != (
            active.strip().casefold() in {"true", "1", "yes", "active"}
        ):
            continue
        searchable = " ".join(
            str(visa_type.get(field) or "")
            for field in (
                "name",
                "visaTypeCode",
                "visa_code",
                "destination",
                "category",
                "travelPurpose",
                "travel_purpose",
            )
        ).casefold()
        if normalized_search and normalized_search not in searchable:
            continue
        serialized = _public_visa_type(visa_type)
        country = countries_by_id.get(str(visa_type.get("countryId")), {})
        country_name = country.get("name") or visa_type.get("destination") or ""
        country_code = (
            country.get("isoCode")
            or visa_type.get("countryCode")
            or visa_type.get("country_code")
            or ""
        )
        visa_code = visa_type.get("visaTypeCode") or visa_type.get("visa_code") or ""
        travel_purpose = (
            visa_type.get("travelPurpose")
            or visa_type.get("travel_purpose")
            or visa_type.get("category")
            or ""
        )
        serialized.update(
            {
                "visaTypeCode": visa_code,
                "visa_code": visa_code,
                "country": country_name,
                "country_code": str(country_code).upper(),
                "travel_purpose": travel_purpose,
                "visa_description": visa_type.get("description")
                or visa_type.get("visa_description")
                or visa_type.get("additionalNotes")
                or "",
                "status": "ACTIVE"
                if _visa_type_is_active(visa_type)
                else "INACTIVE",
                "requirements": [
                    requirements_api._public_requirement(item)
                    for item in requirements_by_visa_id.get(
                        str(visa_type.get("_id")), []
                    )
                ],
            }
        )
        result.append(serialized)
    return JSONResponse(content={"visaTypes": result, "count": len(result)})


async def get_visa_type(
    visa_type_id: str,
    database: AsyncDatabase = Depends(get_mongo_database),
) -> JSONResponse:
    try:
        visa_type = await database["visatypes"].find_one(id_query(visa_type_id))
    except PyMongoError as error:
        raise APIError(503, "Visa type is unavailable") from error
    if not visa_type:
        return JSONResponse(status_code=404, content={"message": "Visa type not found"})
    return JSONResponse(content={"visaType": _public_visa_type(visa_type)})


@router.post("/", status_code=201)
@router.post("", status_code=201)
@router.post("/types", status_code=201)
async def create_visa_type(
    payload: dict[str, Any],
    database: AsyncDatabase = Depends(get_mongo_database),
    _principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF")),
) -> JSONResponse:
    payload = dict(payload)
    if "visa_type" in payload:
        normalized_visa_type = _normalize_visa_type(payload["visa_type"])
        if normalized_visa_type is not None:
            payload["visa_type"] = normalized_visa_type
    visa_code_error = normalize_visa_code_payload(payload)
    if visa_code_error:
        return JSONResponse(status_code=400, content={"message": visa_code_error})
    _normalize_allowed_stay_fields(payload)
    error_message = _validate_visa_payload(payload, creating=True)
    if error_message:
        return JSONResponse(status_code=400, content={"message": error_message})

    country_id = _as_object_id(str(payload["countryId"]))
    try:
        country = await database["countries"].find_one(id_query(str(country_id)))
        if not country:
            return JSONResponse(status_code=400, content={"message": "Country not found"})
        visa_code = (
            payload["visaTypeCode"].strip()
            if "visaTypeCode" in payload
            else _visa_code({**payload, "countryCode": country.get("isoCode", "")})
        )
        country_code_error = await _visa_code_country_conflict_error(
            database, visa_code, country
        )
        if country_code_error:
            return JSONResponse(
                status_code=400, content={"message": country_code_error}
            )
        if await _visa_code_duplicate_exists(database["visatypes"], visa_code):
            return JSONResponse(
                status_code=409,
                content={"message": "Visa type code already exists"},
            )
        now = datetime.now(timezone.utc)
        data = {field: payload[field] for field in VISA_FIELDS if field in payload}
        data.update(
            {
                "_id": ObjectId(),
                "countryId": country["_id"],
                "countryCode": country.get("isoCode", ""),
                "destination": payload.get("destination") or country.get("name", ""),
                "visaTypeCode": visa_code,
                "active": payload.get("active", True),
                "applicantFieldConfiguration": payload.get(
                    "applicantFieldConfiguration", []
                ),
                "requirementsConfigurationVersion": 1,
                "createdAt": now,
                "updatedAt": now,
            }
        )
        await database["visatypes"].insert_one(data)
    except DuplicateKeyError:
        return JSONResponse(status_code=409, content={"message": "Visa type code already exists"})
    except PyMongoError as error:
        logger.exception("Could not create visa type: %s", error.__class__.__name__)
        raise APIError(503, "Visa type could not be saved") from error
    return JSONResponse(status_code=201, content={"visaType": _public_visa_type(data)})


@router.put("/{visa_type_id}")
async def update_visa_type(
    visa_type_id: str,
    payload: dict[str, Any],
    database: AsyncDatabase = Depends(get_mongo_database),
    _principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF")),
) -> JSONResponse:
    payload = dict(payload)
    if "visa_type" in payload:
        normalized_visa_type = _normalize_visa_type(payload["visa_type"])
        if normalized_visa_type is not None:
            payload["visa_type"] = normalized_visa_type
    visa_code_error = normalize_visa_code_payload(payload)
    if visa_code_error:
        return JSONResponse(status_code=400, content={"message": visa_code_error})
    _normalize_allowed_stay_fields(payload)
    error_message = _validate_visa_payload(payload)
    if error_message:
        return JSONResponse(status_code=400, content={"message": error_message})
    try:
        collection = database["visatypes"]
        current = await collection.find_one(id_query(visa_type_id))
        if not current:
            return JSONResponse(status_code=404, content={"message": "Visa type not found"})
        updated = dict(current)
        for field in VISA_FIELDS:
            if field in payload:
                updated[field] = payload[field]
        country = None
        if "countryId" in payload:
            country_id = _as_object_id(str(payload["countryId"]))
            country = await database["countries"].find_one(id_query(str(country_id)))
            if not country:
                return JSONResponse(status_code=400, content={"message": "Country not found"})
            updated["countryId"] = country["_id"]
            updated["countryCode"] = country.get("isoCode", "")
            updated["destination"] = payload.get("destination") or country.get("name", "")
        elif "visaTypeCode" in payload:
            country = await database["countries"].find_one(
                id_query(str(updated.get("countryId") or ""))
            )
            if not country:
                return JSONResponse(status_code=400, content={"message": "Country not found"})
        if "visaTypeCode" in payload:
            updated["visaTypeCode"] = payload["visaTypeCode"].strip()
        if "countryId" in payload or "visaTypeCode" in payload:
            country_code_error = await _visa_code_country_conflict_error(
                database,
                str(updated.get("visaTypeCode") or ""),
                country or {},
            )
            if country_code_error:
                return JSONResponse(
                    status_code=400, content={"message": country_code_error}
                )
            if await _visa_code_duplicate_exists(
                collection, str(updated["visaTypeCode"]), current.get("_id")
            ):
                return JSONResponse(
                    status_code=409,
                    content={"message": "Visa type code already exists"},
                )
        updated["updatedAt"] = datetime.now(timezone.utc)
        if (
            "applicantFieldConfiguration" in payload
            and payload["applicantFieldConfiguration"]
            != current.get("applicantFieldConfiguration", [])
        ):
            updated["requirementsConfigurationVersion"] = (
                int(current.get("requirementsConfigurationVersion") or 0) + 1
            )
            updated["requirementsConfigurationUpdatedAt"] = updated["updatedAt"]
        result = await collection.replace_one({"_id": current["_id"]}, updated)
        if not result.matched_count:
            return JSONResponse(status_code=404, content={"message": "Visa type not found"})
    except DuplicateKeyError:
        return JSONResponse(
            status_code=409,
            content={"message": "Visa type code already exists"},
        )
    except PyMongoError as error:
        logger.exception("Could not update visa type: %s", error.__class__.__name__)
        raise APIError(503, "Visa type changes could not be saved") from error
    return JSONResponse(content={"visaType": _public_visa_type(updated)})


@router.patch("/{visa_type_id}/archive")
async def archive_visa_type(
    visa_type_id: str,
    database: AsyncDatabase = Depends(get_mongo_database),
    _principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF")),
) -> JSONResponse:
    return await update_visa_type(
        visa_type_id,
        {"active": False},
        database,
        _principal,
    )


@router.post("/{visa_type_id}/duplicate", status_code=201)
async def duplicate_visa_type(
    visa_type_id: str,
    database: AsyncDatabase = Depends(get_mongo_database),
    principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF")),
) -> JSONResponse:
    visa_collection = database["visatypes"]
    requirement_collection = database["visarequirements"]
    version_collection = database["requirementversions"]
    duplicate_id = ObjectId()
    written_requirement_ids: list[ObjectId] = []
    written_version_ids: list[ObjectId] = []
    duplicate_inserted = False
    try:
        source = await visa_collection.find_one(id_query(visa_type_id))
        if not source:
            return JSONResponse(status_code=404, content={"message": "Visa type not found"})
        source_requirements = await requirement_collection.find(
            reference_query("visaTypeId", str(source["_id"]))
        ).to_list(length=None)
        source_requirements = [
            item
            for item in source_requirements
            if str(item.get("visaTypeId")) == str(source["_id"])
            and str(item.get("status", "ACTIVE")).upper() != "ARCHIVED"
        ]
        now = datetime.now(timezone.utc)
        duplicate = {
            key: value
            for key, value in source.items()
            if key
            not in {
                "_id",
                "__v",
                "createdAt",
                "updatedAt",
                "visaTypeCode",
                "requirementsConfigurationUpdatedAt",
            }
        }
        duplicate.update(
            {
                "_id": duplicate_id,
                "name": f"{source.get('name', 'Visa type')} (Copy)",
                "visaTypeCode": _visa_code(source),
                "active": False,
                "requirementsConfigurationVersion": 1,
                "requirementsConfigurationUpdatedAt": now,
                "createdAt": now,
                "updatedAt": now,
            }
        )
        existing_code = await visa_collection.find_one(
            {"visaTypeCode": duplicate["visaTypeCode"]}
        )
        if existing_code:
            return JSONResponse(
                status_code=409,
                content={"message": "Generated VISA code already exists"},
            )
        await visa_collection.insert_one(duplicate)
        duplicate_inserted = True
        for source_requirement in source_requirements:
            requirement_id = ObjectId()
            cloned_requirement = {
                key: value
                for key, value in source_requirement.items()
                if key not in {"_id", "__v", "createdAt", "updatedAt"}
            }
            cloned_requirement.update(
                {
                    "_id": requirement_id,
                    "visaTypeId": duplicate_id,
                    "countryId": duplicate["countryId"],
                    "configurationVersion": 1,
                    "createdAt": now,
                    "updatedAt": now,
                }
            )
            if (
                str(cloned_requirement.get("documentType") or "").upper()
                == "BANK_STATEMENT"
                and isinstance(cloned_requirement.get("documentConfiguration"), dict)
            ):
                cloned_requirement["documentConfiguration"] = (
                    requirements_api._normalized_document_configuration(
                        cloned_requirement["documentType"],
                        cloned_requirement["documentConfiguration"],
                    )
                )
            await requirement_collection.insert_one(cloned_requirement)
            written_requirement_ids.append(requirement_id)

            version_id = ObjectId()
            await version_collection.insert_one(
                {
                    "_id": version_id,
                    "requirementId": requirement_id,
                    "visaTypeId": duplicate_id,
                    "action": "CREATE",
                    "adminId": principal["id"],
                    "configurationVersion": 1,
                    "previous": None,
                    "current": requirements_api._public_requirement(
                        cloned_requirement
                    ),
                    "createdAt": now,
                    "updatedAt": now,
                }
            )
            written_version_ids.append(version_id)
    except Exception as error:
        logger.exception("Could not duplicate visa type")
        try:
            for version_id in written_version_ids:
                await version_collection.delete_one({"_id": version_id})
            for requirement_id in written_requirement_ids:
                await requirement_collection.delete_one({"_id": requirement_id})
            if duplicate_inserted:
                await visa_collection.delete_one({"_id": duplicate_id})
        except Exception as rollback_error:
            logger.exception("VISA Type duplicate rollback failed")
            raise APIError(
                500,
                f"VISA Type duplication failed and rollback was unsuccessful: {rollback_error}",
            ) from error
        raise APIError(503, "Visa type could not be duplicated") from error
    return JSONResponse(status_code=201, content={"visaType": _public_visa_type(duplicate)})


@router.delete("/{visa_type_id}")
async def delete_visa_type(
    visa_type_id: str,
    database: AsyncDatabase = Depends(get_mongo_database),
    _principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF")),
) -> JSONResponse:
    try:
        collection = database["visatypes"]
        visa_type = await collection.find_one(id_query(visa_type_id))
        if not visa_type:
            return JSONResponse(status_code=404, content={"message": "Visa type not found"})
        in_use = bool(
            await database["visaapplications"].find_one(
                reference_query("visaTypeId", str(visa_type["_id"]))
            )
            or await database["visarequirements"].find_one(
                reference_query("visaTypeId", str(visa_type["_id"]))
            )
        )
        if in_use:
            await collection.update_one(
                {"_id": visa_type["_id"]},
                {"$set": {"active": False, "updatedAt": datetime.now(timezone.utc)}},
            )
            return JSONResponse(content={"message": "Visa type is in use and has been deactivated"})
        await collection.delete_one({"_id": visa_type["_id"]})
    except PyMongoError as error:
        logger.exception("Could not delete visa type: %s", error.__class__.__name__)
        raise APIError(503, "Visa type could not be deleted") from error
    return JSONResponse(content={"message": "Visa type deleted"})


def _with_points(missing, requirements):
    points = {
        str(r.get("requirementId") or r.get("_id")):
            r.get("maximumEarnedPoints") or r.get("weight") or 0
        for r in requirements
    }
    return [{**m, "points": points.get(str(m.get("requirementId")), 0)} for m in missing]


async def _enrich_application(
    database: AsyncDatabase, application: dict[str, Any]
) -> dict[str, Any]:
    application_id = str(application.get("_id") or "")

    documents: list[dict[str, Any]] = []
    if application_id:
        documents = await database["documents"].find(
            {"applicationId": application_id}
        ).to_list(length=None)

        if any(
            isinstance(document.get("verificationSynchronization"), dict)
            and document["verificationSynchronization"].get("status") == "PENDING"
            for document in documents
        ):
            from .documents import _refresh_cross_document_consistency

            await _refresh_cross_document_consistency(
                database,
                application_id,
                raise_application_score_errors=True,
            )

            application = await database["visaapplications"].find_one(
                {"_id": application["_id"]}
            ) or application

            # Reload documents after synchronization so the assessment
            # uses the latest persisted document states.
            documents = await database["documents"].find(
                {"applicationId": application_id}
            ).to_list(length=None)

    result = public_document(application)

    application_number = application.get("application_id") or application.get(
        "applicationNumber"
    )
    if application_number:
        result["applicationNumber"] = str(application_number)
        result["application_id"] = str(application_number)

    customer_id = application.get("customer") or application.get("customerId")
    visa_type_id = application.get("visaTypeId") or application.get("visaType")

    if isinstance(customer_id, dict):
        customer_id = customer_id.get("_id") or customer_id.get("id")

    if isinstance(visa_type_id, dict):
        visa_type_id = visa_type_id.get("_id") or visa_type_id.get("id")

    customer = (
        await database["customers"].find_one(id_query(str(customer_id)))
        if customer_id
        else None
    )

    visa_type = (
        await database["visatypes"].find_one(id_query(str(visa_type_id)))
        if visa_type_id
        else None
    )

    result["visa_type"] = _normalize_visa_type(application.get("visa_type"))

    if result["visa_type"] is None and visa_type:
        result["visa_type"] = _normalize_visa_type(
            visa_type.get("visa_type")
        )

    result["applicant"] = customer.get("fullName", "") if customer else ""
    result["visaType"] = str(visa_type_id or "")
    result["visaTypeName"] = visa_type.get("name", "") if visa_type else ""
    result["visaTypeId"] = str(visa_type_id or "")

    # Load active configured requirements for legacy applications that
    # do not contain a requirement snapshot.
    configured_requirements: list[dict[str, Any]] = []

    if visa_type_id:
        configured_requirements = await database["visarequirements"].find(
            {
                **reference_query("visaTypeId", str(visa_type_id)),
                "status": "ACTIVE",
            }
        ).to_list(length=None)

    requirements = application_requirements(
        application,
        configured_requirements,
    )

    # Use the latest verification result to identify conditional
    # requirements that were explicitly marked NOT_APPLICABLE.
    verifications = (
        await database["verifications"].find(
            {"applicationId": application_id}
        ).to_list(length=None)
        if application_id
        else []
    )

    latest_verifications = latest_verifications_by_application(verifications)
    latest_verification = latest_verifications.get(application_id)

    not_applicable = {
        str(item.get("requirementId") or "")
        for item in (latest_verification or {}).get("results") or []
        if item.get("conditional")
        and str(item.get("status") or "").upper() == "NOT_APPLICABLE"
    }

    # Use the same canonical assessment as the applications list endpoint.
    assessment = canonical_summary(
        application,
        requirements,
        documents,
        not_applicable,
    )

    result["missingRequiredDocuments"] = _with_points(assessment.get("missingRequiredDocuments", []), requirements)

    readiness = assessment.get("documentAssessmentScore")

    # Preserve the existing readiness value for legacy applications
    # that have neither a requirement snapshot nor configured requirements.
    if not requirements and not application.get("requirementSnapshot"):
        readiness = (
            application.get("documentReadiness")
            if application.get("documentReadiness") is not None
            else application.get("completenessScore")
            or application.get("documentAssessmentScore")
        )

    if readiness is not None:
        result["documentReadiness"] = readiness
        result["completenessScore"] = readiness
        result["documentAssessmentScore"] = readiness

    return result



@applications_router.get("/")
@applications_router.get("")
@router.get("/applications")
async def list_applications(
    database: AsyncDatabase = Depends(get_mongo_database),
    customer_id: str | None = Query(default=None, alias="customerId"),
    visa_type_id: str | None = Query(default=None, alias="visaTypeId"),
    status: str | None = Query(default=None),
    search: str = Query(default=""),
    principal: dict[str, str] = Depends(get_current_principal),
) -> JSONResponse:
    try:
        applications = await database["visaapplications"].find({}).to_list(length=None)
        documents = await database["documents"].find({}).to_list(length=None)
        configured_requirements = await database["visarequirements"].find(
            {"status": "ACTIVE"}
        ).to_list(length=None)
        verifications = await database["verifications"].find({}).to_list(length=None)
        customer_map = {
            str(customer["_id"]): customer
            for customer in await database["customers"].find({}).to_list(length=None)
        }
    except PyMongoError as error:
        logger.exception("Could not load applications: %s", error.__class__.__name__)
        raise APIError(503, "Applications are unavailable") from error

    requirements_by_visa_type: dict[str, list[dict[str, Any]]] = {}
    for requirement in configured_requirements:
        requirement_visa_type_id = str(requirement.get("visaTypeId") or "")
        if requirement_visa_type_id:
            requirements_by_visa_type.setdefault(
                requirement_visa_type_id, []
            ).append(requirement)
    latest_verifications = latest_verifications_by_application(verifications)
    result = []
    for application in applications:
        if application.get("deletedAt"):
            continue
        owner_id = str(application.get("customer") or application.get("customerId") or "")
        if customer_id and owner_id != customer_id:
            continue
        if visa_type_id and str(application.get("visaTypeId") or application.get("visaType")) != visa_type_id:
            continue
        if status and str(application.get("status", "")).casefold() != status.casefold():
            continue
        enriched = await _enrich_application(database, application)
        application_id = str(application.get("_id") or "")
        application_documents = [
            item
            for item in documents
            if str(item.get("applicationId") or "") == application_id
        ]
        visa_reference = application.get("visaTypeId") or application.get("visaType")
        if isinstance(visa_reference, dict):
            visa_reference = visa_reference.get("_id") or visa_reference.get("id")
        requirements = application_requirements(
            application,
            requirements_by_visa_type.get(str(visa_reference or ""), []),
        )
        latest_verification = latest_verifications.get(application_id)
        verification_status = application_verification_status(
            application,
            application_documents,
            latest_verification,
            requirements,
        )
        if str(application.get("status") or "").upper() == "SUBMITTED":
            enriched["verificationStatus"] = verification_status
        not_applicable = {
            str(item.get("requirementId") or "")
            for item in (latest_verification or {}).get("results") or []
            if item.get("conditional") and item.get("status") == "NOT_APPLICABLE"
        }
        assessment = canonical_summary(
            application,
            requirements,
            application_documents,
            not_applicable,
        )
        readiness = assessment.get("documentAssessmentScore")
        if not requirements and not application.get("requirementSnapshot"):
            readiness = (
                application.get("documentReadiness")
                if application.get("documentReadiness") is not None
                else application.get("completenessScore")
                or application.get("documentAssessmentScore")
            )
        if readiness is not None:
            enriched["documentReadiness"] = readiness
            enriched["completenessScore"] = readiness
            enriched["documentAssessmentScore"] = readiness
        enriched["missingRequiredDocuments"] = _with_points(assessment.get("missingRequiredDocuments", []), requirements)
        if search and search.casefold() not in " ".join(
            str(enriched.get(key) or "")
            for key in ("applicationNumber", "applicant", "visaTypeName", "status")
        ).casefold():
            continue
        has_verification_result = application.get("verificationMetricsCurrent")
        if has_verification_result is None:
            has_verification_result = all(
                application.get(field) is not None
                for field in ("documentReadiness", "verificationPercentage")
            )
        enriched["hasVerificationResult"] = bool(has_verification_result)
        enriched.pop("verificationMetricsCurrent", None)
        if not has_verification_result:
            enriched.pop("documentReadiness", None)
            enriched.pop("verificationPercentage", None)
        result.append(enriched)
    result.sort(key=lambda item: item.get("createdAt") or "", reverse=True)
    return JSONResponse(content={"applications": result, "count": len(result)})


@applications_router.post("/", status_code=201)
@applications_router.post("", status_code=201)
@router.post("/applications", status_code=201)
async def create_application(
    payload: dict[str, Any],
    database: AsyncDatabase = Depends(get_mongo_database),
    _principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF")),
) -> JSONResponse:
    customer_id = str(payload.get("customer") or payload.get("customerId") or "")
    visa_type_id = str(payload.get("visaType") or payload.get("visaTypeId") or "")
    if not customer_id or not visa_type_id:
        return JSONResponse(status_code=400, content={"message": "Customer and visa type are required"})
    if payload.get("travelStartDate") and payload.get("returnDate") and str(payload["returnDate"]) <= str(payload["travelStartDate"]):
        return JSONResponse(status_code=400, content={"message": "Return date must be after travel start date"})
    travel_purpose = payload.get("travelPurpose")
    if travel_purpose is not None and (
        not isinstance(travel_purpose, str) or len(travel_purpose) > 500
    ):
        return JSONResponse(status_code=400, content={"message": "Travel purpose must be at most 500 characters"})
    try:
        customer = await database["customers"].find_one(id_query(customer_id))
        visa_type = await database["visatypes"].find_one(id_query(visa_type_id))
        if not customer:
            return JSONResponse(status_code=404, content={"message": "Customer not found"})
        if not visa_type or not _visa_type_is_active(visa_type):
            return JSONResponse(status_code=404, content={"message": "Active visa type not found"})
        visa_type_value = _normalize_visa_type(visa_type.get("visa_type"))
        if visa_type_value is None:
            return JSONResponse(
                status_code=409,
                content={
                    "message": "VISA program must be classified before applications can be created"
                },
            )
        requires_gender = _is_china_visa_code(
            visa_type.get("visaTypeCode") or visa_type.get("visa_code")
        )
        gender, gender_error = _validated_application_gender(
            payload, requires_gender
        )
        if gender_error:
            return JSONResponse(status_code=400, content={"message": gender_error})
        requested_visa_type = payload.get("visa_type")
        if requested_visa_type is not None:
            normalized_requested_type = _normalize_visa_type(requested_visa_type)
            if normalized_requested_type is None:
                return JSONResponse(
                    status_code=400,
                    content={"message": "visa_type must be FOREIGN_VISA or KHMER_VISA"},
                )
            if normalized_requested_type != visa_type_value:
                return JSONResponse(
                    status_code=409,
                    content={
                        "message": "Selected VISA Type does not match the selected VISA Code"
                    },
                )
        requested_country_id = payload.get("countryId")
        if requested_country_id is not None and str(
            requested_country_id
        ) != str(visa_type.get("countryId") or ""):
            return JSONResponse(
                status_code=409,
                content={
                    "message": "Selected country does not match the selected VISA Code"
                },
            )
        nationality = str(customer.get("nationality") or "").strip()
        if not nationality:
            return JSONResponse(
                status_code=400,
                content={"message": "Applicant nationality is required"},
            )
        expected_visa_type = (
            "KHMER_VISA" if _is_cambodian(nationality) else "FOREIGN_VISA"
        )
        if visa_type_value != expected_visa_type:
            return JSONResponse(
                status_code=409,
                content={
                    "message": "Selected VISA Code is not available for the applicant nationality"
                },
            )
        configuration_version = int(
            visa_type.get("requirementsConfigurationVersion", 0) or 0
        )
        requested_version = payload.get("requirementsConfigurationVersion")
        if requested_version is not None and requested_version != configuration_version:
            return JSONResponse(
                status_code=409,
                content={
                    "message": "VISA requirements changed. Refresh the selected code and try again.",
                    "requirementsChanged": True,
                },
            )
        applicant_fields = visa_type.get("applicantFieldConfiguration", [])
        configuration_error = _validate_applicant_field_configuration(
            applicant_fields
        )
        if configuration_error:
            return JSONResponse(
                status_code=409,
                content={"message": configuration_error},
            )
        applicant_field_values = payload.get("applicantFieldValues", {})
        field_error = _validate_applicant_field_values(
            applicant_fields, applicant_field_values
        )
        if field_error:
            return JSONResponse(status_code=400, content={"message": field_error})
        # Snapshot the current active requirements so later edits do not
        # silently change this application's scoring configuration.
        requirements = await database["visarequirements"].find(
            {
                **reference_query("visaTypeId", str(visa_type["_id"])),
                "status": "ACTIVE",
            }
        ).to_list(length=None)
        if not requirements:
            return JSONResponse(status_code=409, content={"message": "Visa type has no active requirements"})
        raw_applicant_context = payload.get("applicantContext", {})
        if not isinstance(raw_applicant_context, dict):
            return JSONResponse(
                status_code=400,
                content={"message": "applicantContext must be an object"},
            )
        applicant_context = {
            "gender": str(
                gender or raw_applicant_context.get("gender") or ""
            ).strip().casefold(),
            "maritalStatus": str(
                raw_applicant_context.get("maritalStatus") or ""
            ).strip().casefold(),
            "previousTravelHistory": str(
                raw_applicant_context.get("previousTravelHistory") or ""
            ).strip().casefold(),
            "dateOfBirth": customer.get("dateOfBirth"),
            "age": calculate_applicant_age(customer.get("dateOfBirth")),
        }
        # Rules are stored separately from base requirements.  Load their
        # conditions here so all condition inputs are mandatory when a rule
        # needs them, without exposing unrelated documents to the applicant.
        configured_rules = await database["visaconditionalrequirements"].find(
            {**reference_query("visaTypeId", str(visa_type["_id"])), "enabled": True}
        ).to_list(length=None)
        required_condition_fields = required_applicant_condition_fields_for_applicant(
            [*requirements, *[
                {"status": "ACTIVE", "applicabilityConditions": rule.get("conditions") or {}}
                for rule in configured_rules
            ]], applicant_context
        )
        # These are required inputs for every female VISA-CN application,
        # even when the administrator has not configured a female-only
        # document rule.  The frontend exposes them as part of the VISA-CN
        # workflow, and the API must not silently replace them with defaults.
        if requires_gender and applicant_context["gender"] == "female":
            required_condition_fields.update(
                {"maritalStatus", "previousTravelHistory"}
            )
        valid_condition_values = {
            "gender": {"male", "female"},
            "maritalStatus": {"single", "married"},
            "previousTravelHistory": {"yes", "no"},
        }
        for field, valid_values in valid_condition_values.items():
            value = applicant_context[field]
            if field in required_condition_fields and value not in valid_values:
                return JSONResponse(
                    status_code=400,
                    content={
                        "message": (
                            "Complete the applicant information required by "
                            "document conditions"
                        )
                    },
                )
            if value and value not in valid_values:
                return JSONResponse(
                    status_code=400,
                    content={"message": f"applicantContext.{field} is invalid"},
                )
        rule_requirements, financial_instructions = await matching_rule_requirements(
            database, visa_type, applicant_context
        )
        requirements = [*requirements, *rule_requirements]
        applicable_requirements = applicable_document_requirements(
            requirements, applicant_context
        )
        requirement_snapshots = [
            requirement_snapshot(item) for item in requirements
        ]
        applicable_requirement_ids = payload.get("applicableRequirementIds")
        if applicable_requirement_ids is None:
            applicable_requirement_ids = [
                str(item.get("_id") or item.get("requirementId") or "")
                for item in applicable_requirements
            ]
        if not isinstance(applicable_requirement_ids, list):
            return JSONResponse(
                status_code=400,
                content={"message": "applicableRequirementIds must be a list"},
            )
        known_requirement_ids = {
            str(item.get("requirementId") or item.get("_id") or "")
            for item in requirement_snapshots
        }
        applicable_requirement_ids = [
            str(requirement_id)
            for requirement_id in applicable_requirement_ids
        ]
        if set(applicable_requirement_ids) - known_requirement_ids:
            return JSONResponse(
                status_code=400,
                content={"message": "Applicable requirement IDs must belong to this VISA type"},
            )
        eligible_requirement_ids = {
            str(item.get("_id") or item.get("requirementId") or "")
            for item in applicable_requirements
        }
        if set(applicable_requirement_ids) - eligible_requirement_ids:
            return JSONResponse(
                status_code=400,
                content={
                    "message": "Applicable requirements include documents whose conditions are not met"
                },
            )
        if len(applicable_requirement_ids) != len(set(applicable_requirement_ids)):
            return JSONResponse(
                status_code=400,
                content={"message": "Applicable requirement IDs must be unique"},
            )
        now = datetime.now(timezone.utc)
        application_id = await generate_application_id(database, now.year)
        application = {
            "_id": str(uuid4()),
            "application_id": application_id,
            "applicationNumber": application_id,
            "customer": str(customer["_id"]),
            "countryId": visa_type.get("countryId"),
            "visaTypeId": visa_type["_id"],
            "visaTypeCode": visa_type.get("visaTypeCode"),
            "visa_type": visa_type_value,
            "destination": visa_type.get("destination"),
            "visaCategory": visa_type.get("category"),
            "requirementSnapshot": requirement_snapshots,
            "applicableRequirementIds": applicable_requirement_ids,
            "applicableFinancialInstructions": financial_instructions,
            "applicantFieldSnapshot": [
                dict(field) for field in applicant_fields
            ],
            "applicantFieldValues": dict(applicant_field_values),
            "requirementsConfigurationVersion": visa_type.get(
                "requirementsConfigurationVersion", 0
            ),
            "travelStartDate": payload.get("travelStartDate"),
            "returnDate": payload.get("returnDate"),
            "status": "DRAFT",
            "completenessScore": 0,
            "verificationMetricsCurrent": False,
            "createdAt": now,
            "updatedAt": now,
        }
        if travel_purpose is not None:
            application["travelPurpose"] = travel_purpose.strip()
        if gender:
            application["gender"] = gender
        application["applicantContext"] = applicant_context
        await database["visaapplications"].insert_one(application)
    except PyMongoError as error:
        logger.exception("Could not create application: %s", error.__class__.__name__)
        raise APIError(503, "Application could not be saved") from error
    enriched = await _enrich_application(database, application)
    enriched["hasVerificationResult"] = False
    return JSONResponse(status_code=201, content={"application": enriched})


@applications_router.get("/{application_id}")
async def get_application(
    application_id: str,
    database: AsyncDatabase = Depends(get_mongo_database),
    principal: dict[str, str] = Depends(get_current_principal),
) -> JSONResponse:
    try:
        application = await database["visaapplications"].find_one(id_query(application_id))
    except PyMongoError as error:
        raise APIError(503, "Application is unavailable") from error
    if not application or application.get("deletedAt"):
        return JSONResponse(status_code=404, content={"message": "Application not found"})
    return JSONResponse(content={"application": await _enrich_application(database, application)})


@applications_router.put("/{application_id}")
async def update_application(
    application_id: str,
    payload: dict[str, Any],
    background_tasks: BackgroundTasks,
    database: AsyncDatabase = Depends(get_mongo_database),
    _principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF")),
) -> JSONResponse:
    allowed = {
        "applicableRequirementIds",
        "applicantContext",
        "applicantFieldValues",
        "gender",
        "returnDate",
        "status",
        "travelPurpose",
        "travelStartDate",
    }
    try:
        collection = database["visaapplications"]
        current = await collection.find_one(id_query(application_id))
        if not current or current.get("deletedAt"):
            return JSONResponse(status_code=404, content={"message": "Application not found"})
        updated = dict(current)
        for field in allowed.intersection(payload):
            updated[field] = payload[field]
        visa_code = updated.get("visaTypeCode") or updated.get("visa_code")
        if not visa_code and (
            "gender" in payload
            or str(payload.get("status") or "").upper() == "SUBMITTED"
        ):
            visa_type_id = updated.get("visaTypeId") or updated.get("visaType")
            visa_type = (
                await database["visatypes"].find_one(id_query(str(visa_type_id)))
                if visa_type_id
                else None
            )
            visa_code = (
                visa_type.get("visaTypeCode") or visa_type.get("visa_code")
                if visa_type
                else ""
            )
        requires_gender = _is_china_visa_code(visa_code)
        if "gender" in payload:
            gender, gender_error = _validated_application_gender(
                payload, requires_gender
            )
            if gender_error:
                return JSONResponse(
                    status_code=400, content={"message": gender_error}
                )
            if gender:
                updated["gender"] = gender
            else:
                updated.pop("gender", None)
        elif not requires_gender:
            updated.pop("gender", None)
        if (
            requires_gender
            and str(payload.get("status") or "").upper() == "SUBMITTED"
            and (
                not isinstance(updated.get("gender"), str)
                or updated.get("gender") not in CHINA_VISA_GENDERS
            )
        ):
            return JSONResponse(
                status_code=400,
                content={"message": "Gender is required for VISA-CN applications"},
            )
        if "travelPurpose" in payload:
            travel_purpose = payload["travelPurpose"]
            if not isinstance(travel_purpose, str) or len(travel_purpose) > 500:
                return JSONResponse(
                    status_code=400,
                    content={"message": "Travel purpose must be at most 500 characters"},
                )
            updated["travelPurpose"] = travel_purpose.strip()
        applicant_context = updated.get("applicantContext") or {}
        if "applicantContext" in payload:
            if not isinstance(payload["applicantContext"], dict):
                return JSONResponse(
                    status_code=400,
                    content={"message": "applicantContext must be an object"},
                )
            applicant_context = {
                **applicant_context,
                **payload["applicantContext"],
            }
        if "gender" in payload and gender:
            applicant_context["gender"] = gender
        if "applicantContext" in payload or "gender" in payload:
            applicant_context = {
                **applicant_context,
                "gender": str(applicant_context.get("gender") or "").strip().casefold(),
                "maritalStatus": str(
                    applicant_context.get("maritalStatus") or ""
                ).strip().casefold(),
                "previousTravelHistory": str(
                    applicant_context.get("previousTravelHistory") or ""
                ).strip().casefold(),
            }
            if applicant_context.get("dateOfBirth"):
                applicant_context["age"] = calculate_applicant_age(
                    applicant_context["dateOfBirth"]
                )
            updated["applicantContext"] = applicant_context
        if "applicantFieldValues" in payload:
            applicant_field_values = payload["applicantFieldValues"]
            field_error = _validate_applicant_field_values(
                updated.get("applicantFieldSnapshot", []),
                applicant_field_values,
            )
            if field_error:
                return JSONResponse(status_code=400, content={"message": field_error})
            updated["applicantFieldValues"] = dict(applicant_field_values)
        requirement_snapshot = updated.get("requirementSnapshot", [])
        applicable_context = updated.get("applicantContext") or {}
        applicable_context = {
            **applicable_context,
            "gender": str(
                applicable_context.get("gender") or updated.get("gender") or ""
            ).strip().casefold(),
        }
        condition_fields = required_applicant_condition_fields_for_applicant(
            requirement_snapshot, applicable_context
        )
        if requires_gender and applicable_context.get("gender") == "female":
            condition_fields.update({"maritalStatus", "previousTravelHistory"})
        for field in condition_fields:
            accepted = {
                "gender": {"male", "female"},
                "maritalStatus": {"single", "married"},
                "previousTravelHistory": {"yes", "no"},
            }[field]
            if applicable_context.get(field) not in accepted:
                return JSONResponse(
                    status_code=400,
                    content={
                        "message": (
                            "Complete the applicant information required by "
                            "document conditions"
                        )
                    },
                )
        applicable_requirements = applicable_document_requirements(
            requirement_snapshot, applicable_context
        )
        eligible_requirement_ids = {
            str(item.get("requirementId") or item.get("_id") or "")
            for item in applicable_requirements
        }
        known_requirement_ids = {
            str(item.get("requirementId") or item.get("_id") or "")
            for item in requirement_snapshot
        }
        requested_ids = payload.get(
            "applicableRequirementIds",
            updated.get("applicableRequirementIds", list(eligible_requirement_ids)),
        )
        if not isinstance(requested_ids, list):
            return JSONResponse(
                status_code=400,
                content={"message": "applicableRequirementIds must be a list"},
            )
        applicable_requirement_ids = [str(item) for item in requested_ids]
        if set(applicable_requirement_ids) - known_requirement_ids:
            return JSONResponse(
                status_code=400,
                content={"message": "Applicable requirement IDs must belong to this application"},
            )
        if set(applicable_requirement_ids) - eligible_requirement_ids:
            return JSONResponse(
                status_code=400,
                content={
                    "message": "Applicable requirements include documents whose conditions are not met"
                },
            )
        if len(applicable_requirement_ids) != len(set(applicable_requirement_ids)):
            return JSONResponse(
                status_code=400,
                content={"message": "Applicable requirement IDs must be unique"},
            )
        updated["applicableRequirementIds"] = applicable_requirement_ids
        if updated.get("travelStartDate") and updated.get("returnDate") and str(updated["returnDate"]) <= str(updated["travelStartDate"]):
            return JSONResponse(status_code=400, content={"message": "Return date must be after travel start date"})
        queue_verification = (
            str(payload.get("status") or "").upper() == "SUBMITTED"
            and str(current.get("status") or "").upper() != "SUBMITTED"
            and str(current.get("verificationJobStatus") or "").upper()
            not in {"COMPLETED", "FAILED"}
        )
        if queue_verification:
            documents = await database["documents"].find(
                {"applicationId": application_id}
            ).to_list(length=None)
            active_documents = [
                document
                for document in documents
                if str(document.get("status") or "").upper()
                not in {"DELETED", "REPLACED"}
            ]
            updated.update(
                {
                    "verificationStatus": "OCR_PROCESSING",
                    "verificationJobStatus": "QUEUED",
                    "verificationProgress": {
                        "stage": "OCR_PROCESSING",
                        "completedDocuments": 0,
                        "totalDocuments": len(active_documents),
                        "percent": 0,
                    },
                    "verificationError": None,
                }
            )
        updated["updatedAt"] = datetime.now(timezone.utc)
        result = await collection.replace_one(
            {
                "_id": current["_id"],
                "status": current.get("status"),
                "verificationJobStatus": current.get("verificationJobStatus"),
            },
            updated,
        )
        if not result.matched_count:
            latest = await collection.find_one({"_id": current["_id"]})
            if not latest:
                return JSONResponse(
                    status_code=404, content={"message": "Application not found"}
                )
            updated = latest
        if str(payload.get("status") or "").upper() == "SUBMITTED":
            # Submission does not require complete documents. Persist the current
            # snapshot-based score and missing-required list before returning.
            from .documents import _refresh_application_score

            await _refresh_application_score(
                database,
                updated,
                raise_on_error=True,
            )
            updated = await collection.find_one({"_id": updated["_id"]}) or updated
        if result.matched_count and queue_verification:
            from .verification import process_submitted_application_verification

            background_tasks.add_task(
                process_submitted_application_verification,
                application_id,
                database,
                dict(_principal),
            )
    except PyMongoError as error:
        logger.exception("Could not update application: %s", error.__class__.__name__)
        raise APIError(503, "Application changes could not be saved") from error
    return JSONResponse(content={"application": await _enrich_application(database, updated)})


@applications_router.delete("/{application_id}")
@router.delete("/applications/{application_id}")
async def delete_application(
    application_id: str,
    database: AsyncDatabase = Depends(get_mongo_database),
    _principal: dict[str, str] = Depends(require_roles("ADMIN")),
) -> JSONResponse:
    try:
        collection = database["visaapplications"]
        query = id_query(application_id)
        query["$or"] = [
            {"deletedAt": {"$exists": False}},
            {"deletedAt": None},
        ]
        now = datetime.now(timezone.utc)
        result = await collection.update_one(
            query,
            {
                "$set": {
                    "status": "CANCELLED",
                    "deletedAt": now,
                    "updatedAt": now,
                }
            },
        )
        if not result.matched_count:
            return JSONResponse(status_code=404, content={"message": "Application not found"})
    except PyMongoError as error:
        logger.exception("Could not cancel application: %s", error.__class__.__name__)
        raise APIError(503, "Application could not be cancelled") from error
    return JSONResponse(content={"message": "Application cancelled"})


router.add_api_route("/{visa_type_id}", get_visa_type, methods=["GET"])
