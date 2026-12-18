from datetime import datetime, timedelta, timezone
import json

import pytest
from bson import ObjectId

from backend.app.api.activity import online_users, session_status
from backend.app.api.mongo_helpers import public_document


class FakeCursor:
    def __init__(self, rows):
        self.rows = rows

    async def to_list(self, length=None):
        if length is None:
            return list(self.rows)
        return list(self.rows[:length])


class FakeCollection:
    def __init__(self, rows):
        self.rows = rows

    def find(self, query, projection=None):
        nested_in = next(
            (
                (key, value["$in"])
                for key, value in query.items()
                if isinstance(value, dict) and "$in" in value
            ),
            None,
        )
        if nested_in:
            field, values = nested_in
            return FakeCursor([
                row for row in self.rows
                if row.get(field) in values
            ])
        if "email" in query:
            return FakeCursor([
                row for row in self.rows
                if row.get("email") == query["email"]
            ])
        if "userId" in query:
            return FakeCursor([
                row for row in self.rows
                if row.get("userId") == query["userId"]
            ])
        return FakeCursor(self.rows)


class FakeDatabase:
    def __init__(self, users, sessions):
        self.collections = {
            "users": FakeCollection(users),
            "user_sessions": FakeCollection(sessions),
        }

    def __getitem__(self, name):
        return self.collections[name]


def test_online_status_with_recent_heartbeat():
    now = datetime.now(timezone.utc)
    assert session_status({
        "lastHeartbeatAt": now,
        "lastActivityAt": now,
    }, now) == "online"


def test_idle_status_after_five_minutes_without_activity():
    now = datetime.now(timezone.utc)
    assert session_status({
        "lastHeartbeatAt": now,
        "lastActivityAt": now - timedelta(minutes=6),
    }, now) == "idle"


def test_offline_status_after_missing_heartbeat():
    now = datetime.now(timezone.utc)
    assert session_status({
        "lastHeartbeatAt": now - timedelta(minutes=3),
        "lastActivityAt": now,
    }, now) == "offline"


def test_logout_marks_session_offline():
    now = datetime.now(timezone.utc)
    assert session_status({
        "lastHeartbeatAt": now,
        "lastActivityAt": now,
        "logoutAt": now,
    }, now) == "offline"


def test_public_document_serializes_datetime_and_objectid():
    now = datetime.now(timezone.utc)
    user_id = ObjectId()

    serialized = public_document({
        "_id": user_id,
        "loginAt": now,
        "lastActivityAt": now,
        "lastHeartbeatAt": now,
        "logoutAt": None,
    })

    assert serialized["_id"] == str(user_id)
    assert serialized["loginAt"].endswith("Z")
    assert serialized["lastActivityAt"].endswith("Z")
    assert serialized["lastHeartbeatAt"].endswith("Z")
    assert serialized["logoutAt"] is None


@pytest.mark.asyncio
async def test_online_users_endpoint_returns_serialized_json():
    now = datetime.now(timezone.utc)
    user_id = ObjectId()
    database = FakeDatabase(
        users=[{
            "_id": user_id,
            "name": "Test User",
            "email": "test@example.com",
            "avatarDataUrl": "data:image/png;base64,test",
        }],
        sessions=[{
            "userId": str(user_id),
            "sessionId": "browser-session",
            "loginAt": now,
            "lastActivityAt": now,
            "lastHeartbeatAt": now,
            "logoutAt": None,
        }],
    )

    response = await online_users(
        principal={"id": str(user_id), "email": "test@example.com", "role": "ADMIN"},
        database=database,
    )
    payload = json.loads(response.body)

    assert response.status_code == 200
    assert payload["users"][0]["_id"] == str(user_id)
    assert payload["users"][0]["onlineStatus"] == "online"
    assert payload["users"][0]["lastSeen"].endswith("Z")
