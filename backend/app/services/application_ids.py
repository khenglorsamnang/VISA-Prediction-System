from __future__ import annotations

import re

from pymongo import ReturnDocument
from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import DuplicateKeyError


async def _highest_existing_sequence(
    database: AsyncDatabase, year: int
) -> int:
    pattern = rf"^APP-{year}-(\d{{6,}})$"
    applications = await database["visaapplications"].find(
        {"applicationNumber": {"$regex": pattern}},
        {"applicationNumber": 1},
    ).to_list(length=None)
    sequences = []
    for application in applications:
        match = re.fullmatch(
            pattern, str(application.get("applicationNumber") or "")
        )
        if match:
            sequences.append(int(match.group(1)))
    return max(sequences, default=0)


async def generate_application_id(database: AsyncDatabase, year: int) -> str:
    counter_id = f"application_{year}"
    counters = database["counters"]

    if await counters.find_one({"_id": counter_id}) is None:
        highest_existing_sequence = await _highest_existing_sequence(
            database, year
        )
        try:
            await counters.find_one_and_update(
                {"_id": counter_id},
                {"$setOnInsert": {"sequence_value": highest_existing_sequence}},
                upsert=True,
                return_document=ReturnDocument.AFTER,
            )
        except DuplicateKeyError:
            # A concurrent request initialized this year's counter first.
            pass

    counter = await counters.find_one_and_update(
        {"_id": counter_id},
        {"$inc": {"sequence_value": 1}},
        return_document=ReturnDocument.AFTER,
    )
    if not counter or not isinstance(counter.get("sequence_value"), int):
        raise RuntimeError("The application ID counter could not be incremented")

    return f"APP-{year}-{counter['sequence_value']:06d}"
