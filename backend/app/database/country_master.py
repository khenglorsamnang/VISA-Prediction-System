from datetime import datetime, timezone

import pycountry
from pymongo import ASCENDING, UpdateOne
from pymongo.asynchronous.database import AsyncDatabase


COUNTRY_MASTER = tuple(
    {
        "name": country.name,
        "isoCode": country.alpha_2,
        "flag": country.alpha_2,
        "nationality": country.alpha_3,
    }
    for country in pycountry.countries
)


async def seed_country_master(database: AsyncDatabase) -> int:
    countries = database["countries"]
    await countries.create_index(
        [("isoCode", ASCENDING)],
        unique=True,
        name="countries_iso_code_unique",
    )

    now = datetime.now(timezone.utc)
    operations = [
        UpdateOne(
            {"isoCode": country["isoCode"]},
            {
                "$setOnInsert": {
                    **country,
                    "active": True,
                    "createdAt": now,
                    "updatedAt": now,
                }
            },
            upsert=True,
        )
        for country in COUNTRY_MASTER
    ]
    result = await countries.bulk_write(operations, ordered=False)
    return result.upserted_count
