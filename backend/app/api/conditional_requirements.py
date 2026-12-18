"""Administrator-managed conditional document and financial instructions.

Rules deliberately live outside ``visarequirements``.  A matching rule is
materialised into an application's requirement snapshot when the application
is opened, which keeps historical assessments reproducible.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from bson import ObjectId
from fastapi import APIRouter, Depends, Query
from fastapi.responses import JSONResponse
from pymongo.asynchronous.database import AsyncDatabase

from ..services.document_applicability import validate_applicability_conditions
from .dependencies import get_mongo_database, require_roles
from .mongo_helpers import id_query, public_document, reference_query

router = APIRouter()

RULE_DOCUMENT_FIELDS = {
    "name", "code", "description", "documentType", "category",
    "employmentSubcategory", "documentConfiguration", "required",
    "weight", "maximumEarnedPoints", "displayOrder", "maxFileSize",
    "maxFiles", "acceptedFormats", "allowMultiple", "photoRules",
}


def _normalise(payload: dict[str, Any], creating: bool = False) -> tuple[dict[str, Any] | None, str | None]:
    conditions = payload.get("conditions", {})
    error = validate_applicability_conditions(conditions)
    if error:
        return None, error.replace("applicabilityConditions", "conditions")
    if not isinstance(payload.get("enabled", True), bool):
        return None, "enabled must be true or false"
    document = payload.get("documentRequirement")
    financial = payload.get("financialInstructions")
    if document is None and financial is None:
        return None, "A rule needs documentRequirement or financialInstructions"
    if document is not None:
        if not isinstance(document, dict) or not str(document.get("name") or "").strip():
            return None, "documentRequirement.name is required"
        unknown = set(document) - RULE_DOCUMENT_FIELDS
        if unknown:
            return None, "documentRequirement contains unsupported fields"
        document = {key: value for key, value in document.items() if key in RULE_DOCUMENT_FIELDS}
        document["name"] = str(document["name"]).strip()
        document["required"] = bool(document.get("required", True))
        document["conditional"] = True
        document["status"] = "ACTIVE"
        document["weight"] = float(document.get("maximumEarnedPoints", document.get("weight", 0)) or 0)
        document["maximumEarnedPoints"] = document["weight"]
        if not 0 <= document["weight"] <= 100:
            return None, "documentRequirement points must be between 0 and 100"
    if financial is not None and not isinstance(financial, dict):
        return None, "financialInstructions must be an object"
    if financial is not None:
        # Free-form instructions are intentional: agencies set financial rules.
        financial = {"title": str(financial.get("title") or "Financial condition").strip(),
                     "instructions": str(financial.get("instructions") or "").strip(),
                     "required": bool(financial.get("required", False))}
    name = str(payload.get("name") or "").strip()
    if creating and not name:
        return None, "Rule name is required"
    result: dict[str, Any] = {"conditions": conditions, "enabled": payload.get("enabled", True)}
    if name:
        result["name"] = name
    if document is not None:
        result["documentRequirement"] = document
    if financial is not None:
        result["financialInstructions"] = financial
    return result, None


async def matching_rule_requirements(database: AsyncDatabase, visa_type: dict[str, Any], applicant: dict[str, Any]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Return synthetic requirements and financial notices for one applicant."""
    from ..services.document_applicability import requirement_matches_applicant
    rules = await database["visaconditionalrequirements"].find({
        **reference_query("visaTypeId", str(visa_type["_id"])), "enabled": True
    }).to_list(length=None)
    requirements, financial = [], []
    for rule in rules:
        if not requirement_matches_applicant({"applicabilityConditions": rule.get("conditions") or {}}, applicant):
            continue
        if isinstance(rule.get("documentRequirement"), dict):
            requirement = dict(rule["documentRequirement"])
            requirement.update({"_id": rule["_id"], "requirementId": str(rule["_id"]),
                                "visaTypeId": visa_type["_id"], "countryId": visa_type.get("countryId"),
                                "applicabilityConditions": rule.get("conditions") or {}, "conditional": True})
            requirements.append(requirement)
        if isinstance(rule.get("financialInstructions"), dict):
            financial.append({"ruleId": str(rule["_id"]), **rule["financialInstructions"]})
    return requirements, financial


@router.get("")
async def list_rules(visa_type_id: str | None = Query(None, alias="visaTypeId"), country_id: str | None = Query(None, alias="countryId"), database: AsyncDatabase = Depends(get_mongo_database), _principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF"))) -> JSONResponse:
    rows = await database["visaconditionalrequirements"].find({}).to_list(length=None)
    result = [public_document(row) for row in rows if (not visa_type_id or str(row.get("visaTypeId")) == visa_type_id) and (not country_id or str(row.get("countryId")) == country_id)]
    return JSONResponse(content={"rules": result, "count": len(result)})


@router.post("", status_code=201)
async def create_rule(payload: dict[str, Any], database: AsyncDatabase = Depends(get_mongo_database), principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF"))) -> JSONResponse:
    visa_type_id = str(payload.get("visaTypeId") or "")
    visa = await database["visatypes"].find_one(id_query(visa_type_id))
    if not visa:
        return JSONResponse(status_code=404, content={"message": "Visa type not found"})
    item, error = _normalise(payload, True)
    if error:
        return JSONResponse(status_code=400, content={"message": error})
    now = datetime.now(timezone.utc)
    rule = {"_id": ObjectId(), "visaTypeId": visa["_id"], "countryId": visa.get("countryId"), **item, "createdBy": principal["id"], "createdAt": now, "updatedAt": now}
    await database["visaconditionalrequirements"].insert_one(rule)
    return JSONResponse(status_code=201, content={"rule": public_document(rule)})


@router.put("/{rule_id}")
async def update_rule(rule_id: str, payload: dict[str, Any], database: AsyncDatabase = Depends(get_mongo_database), _principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF"))) -> JSONResponse:
    current = await database["visaconditionalrequirements"].find_one(id_query(rule_id))
    if not current:
        return JSONResponse(status_code=404, content={"message": "Conditional rule not found"})
    item, error = _normalise({**current, **payload})
    if error:
        return JSONResponse(status_code=400, content={"message": error})
    updated = {**current, **item, "updatedAt": datetime.now(timezone.utc)}
    await database["visaconditionalrequirements"].replace_one({"_id": current["_id"]}, updated)
    return JSONResponse(content={"rule": public_document(updated)})


@router.delete("/{rule_id}")
async def delete_rule(rule_id: str, database: AsyncDatabase = Depends(get_mongo_database), _principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF"))) -> JSONResponse:
    result = await database["visaconditionalrequirements"].delete_one(id_query(rule_id))
    if not result.deleted_count:
        return JSONResponse(status_code=404, content={"message": "Conditional rule not found"})
    return JSONResponse(content={"message": "Conditional rule deleted"})
