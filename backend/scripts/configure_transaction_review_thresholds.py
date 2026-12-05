"""Opt-in versioned configuration update for the specified VISA code.

Dry-run by default; existing application requirement snapshots are not modified.
"""
from __future__ import annotations

import argparse
import asyncio
from copy import deepcopy
import json
from pathlib import Path
import sys
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from backend.app.api.mongo_helpers import reference_query
from backend.app.api.visa_types import VISA_FIELDS, _save_visa_and_requirements

TARGET_VISA_TYPE_CODE = "VISA-HK-TOU-SIN-V90D-15D-VS-KHM"
TARGET_THRESHOLD_CONFIGURATION = {
    "moneyInThresholdUsd": 2000,
    "moneyOutThresholdUsd": 1000,
    "lowBalanceThresholdUsd": 1000,
    "currency": "USD",
}


def build_versioned_update(
    visa: dict[str, Any],
    requirements: list[dict[str, Any]],
) -> dict[str, Any] | None:
    if visa.get("visaTypeCode") != TARGET_VISA_TYPE_CODE:
        raise ValueError("The VISA type code does not match the migration target")

    bank_requirements = [
        item
        for item in requirements
        if str(item.get("documentType") or "").upper() == "BANK_STATEMENT"
    ]
    if len(bank_requirements) != 1:
        raise ValueError(
            "The target VISA code must have exactly one Bank Statement requirement"
        )

    bank_requirement = bank_requirements[0]
    current_configuration = bank_requirement.get("documentConfiguration") or {}
    next_configuration = {
        key: value
        for key, value in current_configuration.items()
        if key != "minimumStatementPeriodMonths"
    }
    next_configuration.update(TARGET_THRESHOLD_CONFIGURATION)
    if next_configuration == current_configuration:
        return None

    requirement_payloads = []
    for requirement in requirements:
        payload = deepcopy(requirement)
        payload["requirementId"] = str(requirement.get("_id") or "")
        if requirement is bank_requirement:
            payload["documentConfiguration"] = next_configuration
        requirement_payloads.append(payload)

    visa_payload = {
        field: deepcopy(visa[field])
        for field in VISA_FIELDS
        if field in visa
    }
    visa_payload["countryId"] = str(visa.get("countryId") or "")
    visa_payload["requirements"] = requirement_payloads
    return visa_payload


async def configure(database: Any, *, apply: bool = False) -> dict[str, Any]:
    visa = await database["visatypes"].find_one(
        {"visaTypeCode": TARGET_VISA_TYPE_CODE}
    )
    if not visa:
        raise ValueError(f"VISA type {TARGET_VISA_TYPE_CODE} was not found")
    requirements = await database["visarequirements"].find(
        reference_query("visaTypeId", str(visa["_id"]))
    ).to_list(length=None)
    payload = build_versioned_update(visa, requirements)
    if payload is None:
        return {
            "visaTypeCode": TARGET_VISA_TYPE_CODE,
            "changed": False,
            "applied": False,
            "message": "The saved thresholds already match the requested values.",
        }
    if not apply:
        bank_requirement = next(
            item
            for item in payload["requirements"]
            if str(item.get("documentType") or "").upper() == "BANK_STATEMENT"
        )
        return {
            "visaTypeCode": TARGET_VISA_TYPE_CODE,
            "changed": True,
            "applied": False,
            "nextDocumentConfiguration": bank_requirement[
                "documentConfiguration"
            ],
        }

    response = await _save_visa_and_requirements(
        payload,
        database,
        {"id": "migration:transaction-review-thresholds", "role": "ADMIN"},
        str(visa["_id"]),
    )
    if response.status_code != 200:
        result = json.loads(response.body.decode("utf-8"))
        raise RuntimeError(
            result.get("message") or "The VISA threshold configuration was not saved"
        )
    result = json.loads(response.body.decode("utf-8"))
    return {
        "visaTypeCode": TARGET_VISA_TYPE_CODE,
        "changed": True,
        "applied": True,
        "requirementsConfigurationVersion": result["visaType"].get(
            "requirementsConfigurationVersion"
        ),
    }


async def main_async(apply: bool) -> None:
    from backend.app.core.config import settings
    from backend.app.database.mongodb import create_mongo_client

    client = create_mongo_client()
    try:
        await client.admin.command("ping")
        database = client.get_database(settings.mongodb_database)
        print(json.dumps(await configure(database, apply=apply), indent=2))
    finally:
        await client.close()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--apply",
        action="store_true",
        help="Save a new version of the target VISA requirement configuration.",
    )
    args = parser.parse_args()
    asyncio.run(main_async(args.apply))


if __name__ == "__main__":
    main()
