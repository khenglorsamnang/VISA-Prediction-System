from __future__ import annotations

from copy import deepcopy
from typing import Any

import pytest

from backend.app.database.indexes import (
    ensure_settings_activity_indexes,
    ensure_verification_report_indexes,
)


class _Cursor:
    def __init__(self, rows: list[dict[str, Any]]) -> None:
        self.rows = rows

    async def to_list(self, length: int | None = None) -> list[dict[str, Any]]:
        return deepcopy(self.rows if length is None else self.rows[:length])


class _Collection:
    def __init__(self, indexes: list[dict[str, Any]] | None = None) -> None:
        self.indexes = indexes or []
        self.created: list[tuple[list[tuple[str, int]], dict[str, Any]]] = []

    async def list_indexes(self) -> _Cursor:
        return _Cursor(self.indexes)

    async def create_index(
        self, keys: list[tuple[str, int]], **options: Any
    ) -> str:
        self.created.append((keys, options))
        self.indexes.append({"name": options["name"], "key": dict(keys)})
        return options["name"]


class _Database:
    def __init__(self) -> None:
        self.collections: dict[str, _Collection] = {}

    async def list_collection_names(self) -> list[str]:
        return list(self.collections)

    def __getitem__(self, name: str) -> _Collection:
        return self.collections.setdefault(name, _Collection())


@pytest.mark.asyncio
async def test_verification_report_indexes_are_created_once_and_reuse_existing_keys():
    database = _Database()
    database["documents"].indexes.append(
        {
            "name": "existing_documents_by_application",
            "key": {"applicationId": 1},
        }
    )

    await ensure_verification_report_indexes(database)
    await ensure_verification_report_indexes(database)

    assert len(database["documents"].created) == 0
    assert len(database["verifications"].created) == 2
    assert len(database["visarequirements"].created) == 1


@pytest.mark.asyncio
async def test_settings_activity_indexes_are_created_once():
    database = _Database()
    database["settings_activity"].indexes.append(
        {
            "name": "existing_activity_created_at",
            "key": {"createdAt": -1},
        }
    )

    await ensure_settings_activity_indexes(database)
    await ensure_settings_activity_indexes(database)

    assert len(database["settings_activity"].created) == 1
    assert database["settings_activity"].created[0][0] == [
        ("userEmail", 1),
        ("createdAt", -1),
    ]
