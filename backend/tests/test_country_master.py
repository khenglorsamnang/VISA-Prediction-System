import asyncio
from types import SimpleNamespace

from bson import ObjectId

from backend.app.database.country_master import COUNTRY_MASTER, seed_country_master


class MemoryCountries:
    def __init__(self, documents):
        self.documents = documents
        self.indexes = []

    async def create_index(self, keys, **options):
        self.indexes.append((keys, options))

    async def bulk_write(self, operations, ordered):
        upserted_count = 0
        for operation in operations:
            iso_code = operation._filter["isoCode"]
            if any(
                country.get("isoCode") == iso_code
                for country in self.documents
            ):
                continue
            self.documents.append(
                {
                    "_id": ObjectId(),
                    **operation._doc["$setOnInsert"],
                }
            )
            upserted_count += 1
        return SimpleNamespace(upserted_count=upserted_count)


class MemoryDatabase:
    def __init__(self, countries):
        self.countries = countries

    def __getitem__(self, collection_name):
        assert collection_name == "countries"
        return self.countries


def test_country_master_covers_iso_3166_1_without_duplicates():
    codes = [country["isoCode"] for country in COUNTRY_MASTER]

    assert len(COUNTRY_MASTER) == 249
    assert len(set(codes)) == 249
    assert {
        code: next(
            country["name"]
            for country in COUNTRY_MASTER
            if country["isoCode"] == code
        )
        for code in ("JP", "KH", "HK", "IN", "ID")
    } == {
        "JP": "Japan",
        "KH": "Cambodia",
        "HK": "Hong Kong",
        "IN": "India",
        "ID": "Indonesia",
    }


def test_country_seed_is_idempotent_and_preserves_existing_country_records():
    existing = [
        {
            "_id": ObjectId(),
            "isoCode": code,
            "name": f"Saved {name}",
            "active": False,
            "createdAt": "existing-created-at",
        }
        for code, name in (("JP", "Japan"), ("KH", "Cambodia"), ("HK", "Hong Kong"))
    ]
    existing_count = len(existing)
    existing_by_code = {country["isoCode"]: country for country in existing}
    collection = MemoryCountries(existing)
    database = MemoryDatabase(collection)

    added_first_run = asyncio.run(seed_country_master(database))
    added_second_run = asyncio.run(seed_country_master(database))

    assert added_first_run == 249 - existing_count
    assert added_second_run == 0
    assert len(collection.documents) == 249
    assert len({country["isoCode"] for country in collection.documents}) == 249
    assert all(options["unique"] for _, options in collection.indexes)
    for code, original in existing_by_code.items():
        saved = next(
            country for country in collection.documents if country["isoCode"] == code
        )
        assert saved == original
