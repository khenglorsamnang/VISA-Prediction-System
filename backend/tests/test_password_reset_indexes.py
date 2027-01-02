from __future__ import annotations

from copy import deepcopy
from typing import Any

import pytest

from backend.app.main import _ensure_password_reset_indexes


class _Cursor:
    def __init__(self, rows: list[dict[str, Any]]) -> None:
        self.rows = rows

    async def to_list(self, length: int | None = None) -> list[dict[str, Any]]:
        return deepcopy(self.rows if length is None else self.rows[:length])


class _Collection:
    def __init__(
        self,
        indexes: list[dict[str, Any]],
        active_user_ids: list[Any] | None = None,
    ) -> None:
        self.indexes = deepcopy(indexes)
        self.active_user_ids = active_user_ids or []
        self.created: list[tuple[list[tuple[str, int]], dict[str, Any]]] = []
        self.dropped: list[str] = []

    async def list_indexes(self) -> _Cursor:
        return _Cursor(self.indexes)

    async def aggregate(self, _pipeline: list[dict[str, Any]]) -> _Cursor:
        counts: dict[Any, int] = {}
        for user_id in self.active_user_ids:
            counts[user_id] = counts.get(user_id, 0) + 1
        duplicates = [
            {"_id": user_id, "count": count}
            for user_id, count in counts.items()
            if count > 1
        ]
        return _Cursor(duplicates)

    async def create_index(
        self,
        keys: list[tuple[str, int]],
        **options: Any,
    ) -> str:
        self.created.append((keys, options))
        index = {
            "name": options["name"],
            "key": dict(keys),
            "unique": options.get("unique", False),
        }
        if "partialFilterExpression" in options:
            index["partialFilterExpression"] = options["partialFilterExpression"]
        if "expireAfterSeconds" in options:
            index["expireAfterSeconds"] = options["expireAfterSeconds"]
        self.indexes.append(index)
        return options["name"]

    async def drop_index(self, name: str) -> None:
        self.dropped.append(name)
        self.indexes = [index for index in self.indexes if index.get("name") != name]


class _Database:
    def __init__(self, collection: _Collection) -> None:
        self.collection = collection

    def __getitem__(self, name: str) -> _Collection:
        assert name == "password_reset_tokens"
        return self.collection


def _base_indexes() -> list[dict[str, Any]]:
    return [
        {
            "name": "password_reset_token_hash_unique",
            "key": {"tokenHash": 1},
            "unique": True,
        },
        {
            "name": "password_reset_expiry_ttl",
            "key": {"expiresAt": 1},
            "expireAfterSeconds": 0,
        },
    ]


@pytest.mark.asyncio
async def test_existing_legacy_index_is_replaced_without_touching_other_indexes():
    collection = _Collection(
        [
            *_base_indexes(),
            {
                "name": "password_reset_user_id",
                "key": {"userId": 1},
                "unique": False,
            },
        ],
        active_user_ids=["user-1"],
    )

    await _ensure_password_reset_indexes(_Database(collection))

    assert collection.dropped == ["password_reset_user_id"]
    assert collection.created[-1][1]["unique"] is True
    assert collection.created[-1][1]["partialFilterExpression"] == {"active": True}
    assert {
        index["name"] for index in collection.indexes
    } >= {
        "password_reset_token_hash_unique",
        "password_reset_expiry_ttl",
        "password_reset_user_id",
    }
    assert next(
        index
        for index in collection.indexes
        if index["name"] == "password_reset_token_hash_unique"
    )["unique"] is True
    assert next(
        index
        for index in collection.indexes
        if index["name"] == "password_reset_expiry_ttl"
    )["expireAfterSeconds"] == 0


@pytest.mark.asyncio
async def test_duplicate_active_users_block_migration_without_data_changes():
    collection = _Collection(
        [
            *_base_indexes(),
            {
                "name": "password_reset_user_id",
                "key": {"userId": 1},
                "unique": False,
            },
        ],
        active_user_ids=["duplicate-user", "duplicate-user"],
    )

    with pytest.raises(RuntimeError, match="duplicate active userId"):
        await _ensure_password_reset_indexes(_Database(collection))

    assert collection.dropped == []
    assert not any(
        create[1]["name"] == "password_reset_user_id"
        for create in collection.created
    )
    assert any(
        index["name"] == "password_reset_user_id"
        and index.get("unique") is False
        for index in collection.indexes
    )


@pytest.mark.asyncio
async def test_successful_migration_is_idempotent_on_repeated_startup():
    collection = _Collection(
        [
            *_base_indexes(),
            {
                "name": "password_reset_user_id",
                "key": {"userId": 1},
                "unique": False,
            },
        ],
        active_user_ids=["user-1"],
    )

    await _ensure_password_reset_indexes(_Database(collection))
    await _ensure_password_reset_indexes(_Database(collection))

    assert collection.dropped == ["password_reset_user_id"]
    user_index_creates = [
        create
        for create in collection.created
        if create[1]["name"] == "password_reset_user_id"
    ]
    assert len(user_index_creates) == 1
    assert user_index_creates[0][1]["unique"] is True
