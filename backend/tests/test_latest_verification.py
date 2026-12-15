from __future__ import annotations

from copy import deepcopy
from datetime import datetime, timezone
from typing import Any

import pytest

from backend.app.services.application_verification_status import (
    latest_verification_for_application,
)


class _Cursor:
    def __init__(self, rows: list[dict[str, Any]]) -> None:
        self.rows = rows

    def sort(self, field: str, direction: int) -> "_Cursor":
        self.rows.sort(key=lambda row: row.get(field) or "", reverse=direction < 0)
        return self

    def limit(self, length: int) -> "_Cursor":
        self.rows = self.rows[:length]
        return self

    async def to_list(self, length: int | None = None) -> list[dict[str, Any]]:
        return deepcopy(self.rows if length is None else self.rows[:length])


class _Collection:
    def __init__(self, rows: list[dict[str, Any]]) -> None:
        self.rows = rows

    def find(self, query: dict[str, Any]) -> _Cursor:
        app_id = query["applicationId"]
        rows = [row for row in self.rows if row.get("applicationId") == app_id]
        created_at = query.get("createdAt")
        if created_at:
            rows = [
                row
                for row in rows
                if "createdAt" in row
                and row.get("createdAt") not in created_at["$nin"]
            ]
        if "$or" in query:
            rows = [
                row
                for row in rows
                if any(
                    ("createdAt" not in row)
                    if condition["createdAt"].get("$exists") is False
                    else row.get("createdAt") in condition["createdAt"].get("$in", [])
                    for condition in query["$or"]
                )
            ]
        return _Cursor(rows)


class _Database:
    def __init__(self, collection: _Collection) -> None:
        self.collection = collection

    def __getitem__(self, name: str) -> _Collection:
        assert name == "verifications"
        return self.collection


@pytest.mark.asyncio
async def test_latest_verification_uses_timestamp_and_updated_at_fallback() -> None:
    rows = [
        {
            "_id": "older",
            "applicationId": "app-1",
            "createdAt": datetime(2026, 12, 1, tzinfo=timezone.utc),
        },
        {
            "_id": "newer",
            "applicationId": "app-1",
            "createdAt": datetime(2026, 12, 2, tzinfo=timezone.utc),
        },
        {
            "_id": "legacy-latest",
            "applicationId": "app-1",
            "updatedAt": datetime(2026, 12, 3, tzinfo=timezone.utc),
        },
        {
            "_id": "other-application",
            "applicationId": "app-2",
            "createdAt": datetime(2026, 12, 4, tzinfo=timezone.utc),
        },
    ]

    latest = await latest_verification_for_application(
        _Database(_Collection(rows)), "app-1"
    )

    assert latest is not None
    assert latest["_id"] == "legacy-latest"


@pytest.mark.asyncio
async def test_latest_verification_returns_none_when_application_has_no_records() -> None:
    latest = await latest_verification_for_application(
        _Database(_Collection([])), "app-1"
    )

    assert latest is None
