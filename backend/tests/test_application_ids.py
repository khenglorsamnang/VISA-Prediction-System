import asyncio
import re
from copy import deepcopy
from types import SimpleNamespace

import pytest
from pymongo.errors import DuplicateKeyError

from backend.app.database.indexes import ensure_application_id_index
from backend.app.services.application_ids import generate_application_id


class Cursor:
    def __init__(self, documents):
        self.documents = deepcopy(documents)

    async def to_list(self, length=None):
        return deepcopy(self.documents)


class MemoryCollection:
    def __init__(self):
        self.documents = []
        self.indexes = []
        self.lock = asyncio.Lock()

    async def find_one(self, query):
        return deepcopy(
            next(
                (
                    document
                    for document in self.documents
                    if all(document.get(key) == value for key, value in query.items())
                ),
                None,
            )
        )

    def find(self, query, projection=None):
        pattern = query.get("applicationNumber", {}).get("$regex")
        documents = [
            document
            for document in self.documents
            if pattern
            and re.search(pattern, str(document.get("applicationNumber") or ""))
        ]
        return Cursor(documents)

    async def find_one_and_update(
        self, query, update, upsert=False, return_document=None
    ):
        async with self.lock:
            document = next(
                (
                    item
                    for item in self.documents
                    if all(item.get(key) == value for key, value in query.items())
                ),
                None,
            )
            inserted = document is None
            if inserted:
                if not upsert:
                    return None
                document = deepcopy(query)
                self.documents.append(document)
            before = deepcopy(document)
            if inserted:
                document.update(deepcopy(update.get("$setOnInsert", {})))
            for key, value in update.get("$inc", {}).items():
                document[key] = document.get(key, 0) + value
            return deepcopy(document if return_document else before)

    async def create_index(self, keys, **options):
        self.indexes.append((keys, options))
        return options["name"]

    async def insert_one(self, document):
        unique_id_index = any(
            keys == [("application_id", 1)] and options.get("unique")
            for keys, options in self.indexes
        )
        if unique_id_index and any(
            item.get("application_id") == document.get("application_id")
            and isinstance(document.get("application_id"), str)
            for item in self.documents
        ):
            raise DuplicateKeyError("duplicate application_id")
        self.documents.append(deepcopy(document))
        return SimpleNamespace(inserted_id=document.get("_id"))


class MemoryDatabase(dict):
    def __missing__(self, name):
        collection = MemoryCollection()
        self[name] = collection
        return collection


@pytest.mark.asyncio
async def test_application_ids_are_sequential_and_counters_are_year_scoped():
    database = MemoryDatabase()

    assert await generate_application_id(database, 2026) == "APP-2026-000001"
    assert await generate_application_id(database, 2026) == "APP-2026-000002"
    assert await generate_application_id(database, 2027) == "APP-2027-000001"
    assert await database["counters"].find_one({"_id": "application_2026"}) == {
        "_id": "application_2026",
        "sequence_value": 2,
    }


@pytest.mark.asyncio
async def test_concurrent_application_id_generation_is_atomic():
    database = MemoryDatabase()

    generated = await asyncio.gather(
        *(generate_application_id(database, 2026) for _ in range(64))
    )

    assert len(set(generated)) == 64
    assert sorted(generated) == [
        f"APP-2026-{sequence:06d}" for sequence in range(1, 65)
    ]


@pytest.mark.asyncio
async def test_counter_starts_after_existing_ids_without_rewriting_them():
    database = MemoryDatabase()
    existing = {
        "_id": "legacy-app",
        "applicationNumber": "APP-2026-000009",
    }
    database["visaapplications"].documents.append(existing)

    assert await generate_application_id(database, 2026) == "APP-2026-000010"
    assert database["visaapplications"].documents == [existing]


@pytest.mark.asyncio
async def test_deleted_application_ids_are_not_reused():
    database = MemoryDatabase()
    first_id = await generate_application_id(database, 2026)
    database["visaapplications"].documents.append(
        {
            "_id": "deleted",
            "application_id": first_id,
            "applicationNumber": first_id,
        }
    )
    database["visaapplications"].documents.clear()

    assert await generate_application_id(database, 2026) == "APP-2026-000002"


@pytest.mark.asyncio
async def test_unique_application_id_index_prevents_duplicate_records():
    database = MemoryDatabase()

    await ensure_application_id_index(database)
    applications = database["visaapplications"]
    assert applications.indexes == [
        (
            [("application_id", 1)],
            {
                "unique": True,
                "partialFilterExpression": {
                    "application_id": {"$type": "string"}
                },
                "name": "application_id_unique",
            },
        )
    ]

    await applications.insert_one(
        {"_id": "first", "application_id": "APP-2026-000001"}
    )
    with pytest.raises(DuplicateKeyError):
        await applications.insert_one(
            {"_id": "duplicate", "application_id": "APP-2026-000001"}
        )
