from __future__ import annotations

import bcrypt
import base64
import json
import zipfile
from collections.abc import Iterator
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from backend.app.api import settings as settings_api
from backend.app.api import users as users_api
from backend.app.api.dependencies import get_current_principal, get_mongo_database
from backend.app.core.errors import APIError


class Cursor:
    def __init__(self, documents: list[dict]) -> None:
        self.documents = documents

    def sort(self, key: str, direction: int) -> Cursor:
        self.documents.sort(
            key=lambda item: item.get(key) or datetime.min.replace(tzinfo=timezone.utc),
            reverse=direction < 0,
        )
        return self

    def skip(self, amount: int) -> Cursor:
        self.documents = self.documents[amount:]
        return self

    def limit(self, amount: int) -> Cursor:
        self.documents = self.documents[:amount]
        return self

    async def to_list(self, length: int | None = None) -> list[dict]:
        return [dict(item) for item in self.documents]


class Collection:
    def __init__(self) -> None:
        self.documents: list[dict] = []

    async def find_one(self, query: dict) -> dict | None:
        for document in self.documents:
            if self._matches(document, query):
                return document
        return None

    async def insert_one(self, document: dict) -> SimpleNamespace:
        self.documents.append(dict(document))
        return SimpleNamespace(inserted_id=document["_id"])

    async def update_one(self, query: dict, update: dict, upsert: bool = False) -> SimpleNamespace:
        document = await self.find_one(query)
        if document is None and upsert:
            document = {"_id": query["_id"]}
            self.documents.append(document)
        if document is None:
            return SimpleNamespace(matched_count=0)
        for key, value in update.get("$set", {}).items():
            target = document
            pieces = key.split(".")
            for piece in pieces[:-1]:
                target = target.setdefault(piece, {})
            target[pieces[-1]] = value
        for key in update.get("$unset", {}):
            target = document
            pieces = key.split(".")
            for piece in pieces[:-1]:
                target = target.get(piece, {})
            target.pop(pieces[-1], None)
        return SimpleNamespace(matched_count=1)

    async def update_many(self, query: dict, update: dict) -> SimpleNamespace:
        matched = 0
        for document in self.documents:
            if self._matches(document, query):
                matched += 1
                for key, value in update.get("$set", {}).items():
                    document[key] = value
        return SimpleNamespace(matched_count=matched)

    def find(self, query: dict, projection: dict | None = None) -> Cursor:
        documents = [item for item in self.documents if self._matches(item, query)]
        if projection:
            documents = [
                {key: value for key, value in item.items() if projection.get(key)}
                for item in documents
            ]
        return Cursor(documents)

    async def distinct(self, key: str) -> list:
        return list(dict.fromkeys(item.get(key) for item in self.documents if key in item))

    async def aggregate(self, _pipeline: list[dict]) -> Cursor:
        groups: dict[tuple[str | None, str | None], dict] = {}
        for item in self.documents:
            key = (item.get("userId"), item.get("userEmail"))
            group = groups.setdefault(
                key,
                {
                    "_id": {"userId": key[0], "userEmail": key[1]},
                    "activityCount": 0,
                    "lastActivity": None,
                },
            )
            group["activityCount"] += 1
            if item.get("createdAt") and (
                group["lastActivity"] is None
                or item["createdAt"] > group["lastActivity"]
            ):
                group["lastActivity"] = item["createdAt"]
        return Cursor(list(groups.values()))

    @staticmethod
    def _matches(document: dict, query: dict) -> bool:
        for key, value in query.items():
            actual = document.get(key)
            if isinstance(value, dict) and "$in" in value:
                if actual not in value["$in"]:
                    return False
            elif isinstance(value, dict) and "$regex" in value:
                import re

                if not re.fullmatch(value["$regex"].strip("^$"), str(actual or ""), re.IGNORECASE):
                    return False
            elif actual != value:
                return False
        return True


class Database(dict):
    def __missing__(self, name: str) -> Collection:
        self[name] = Collection()
        return self[name]

    async def list_collection_names(self) -> list[str]:
        return list(self)


@pytest.fixture
def settings_client(monkeypatch, tmp_path: Path) -> Iterator[tuple[TestClient, Database, dict[str, str]]]:
    database = Database()
    database["users"].documents.append(
        {
            "_id": "admin-1",
            "name": "Workspace Admin",
            "email": "admin@example.test",
            "phone": "+855 12345678",
            "role": "ADMIN",
            "password": bcrypt.hashpw(b"CurrentPass123", bcrypt.gensalt()).decode(),
            "status": "ACTIVE",
            "isActive": True,
        }
    )
    principal = {"id": "admin-1", "email": "admin@example.test", "role": "ADMIN"}
    app = FastAPI()
    app.include_router(settings_api.router, prefix="/api/settings")
    app.include_router(users_api.router, prefix="/api/users")
    app.dependency_overrides[get_mongo_database] = lambda: database
    app.dependency_overrides[get_current_principal] = lambda: principal
    app.state.database_status = "connected"
    app.state.mongo_client = None

    @app.exception_handler(APIError)
    async def handle_api_error(_request: Request, error: APIError) -> JSONResponse:
        return JSONResponse(status_code=error.status_code, content={"message": error.message})

    @app.exception_handler(RequestValidationError)
    async def handle_validation(_request: Request, _error: RequestValidationError) -> JSONResponse:
        return JSONResponse(status_code=400, content={"message": "Validation error"})

    monkeypatch.setattr(settings_api, "BACKUP_DIRECTORY", tmp_path)
    with TestClient(app) as client:
        yield client, database, principal


def test_global_settings_update_persists_and_records_activity(settings_client) -> None:
    client, database, _principal = settings_client
    response = client.patch(
        "/api/settings/global",
        json={
            "general": {
                "appName": "Agency Workspace",
                "language": "kh",
                "dateFormat": "DD/MM/YYYY",
                "timezone": "Asia/Bangkok",
            },
            "agency": {"name": "Test Agency", "officialEmail": "office@example.test"},
        },
    )
    assert response.status_code == 200
    assert response.json()["general"]["language"] == "kh"
    assert database["app_settings"].documents[0]["agency"]["name"] == "Test Agency"
    assert database["settings_activity"].documents[0]["module"] == "Settings"
    assert client.get("/api/settings/global").json()["agency"]["officialEmail"] == "office@example.test"
    defaults = client.get("/api/settings/preferences").json()
    assert defaults["language"] == "kh"
    assert defaults["dateFormat"] == "DD/MM/YYYY"
    assert defaults["timezone"] == "Asia/Bangkok"


def test_user_management_returns_only_fields_needed_for_user_list(settings_client) -> None:
    client, database, _principal = settings_client
    database["users"].documents.append(
        {
            "_id": "staff-1",
            "name": "Staff User",
            "fullName": "Staff User",
            "email": "staff@example.test",
            "phone": "+855 12345678",
            "role": "STAFF",
            "status": "ACTIVE",
            "createdAt": datetime(2026, 12, 1, tzinfo=timezone.utc),
            "avatarDataUrl": "data:image/png;base64,large-avatar",
            "passwordHash": "must-not-be-returned",
            "largePrivateField": "not-needed-for-management",
        }
    )

    response = client.get("/api/users/management")

    assert response.status_code == 200
    staff = next(user for user in response.json()["users"] if user["_id"] == "staff-1")
    assert staff == {
        "_id": "staff-1",
        "name": "Staff User",
        "fullName": "Staff User",
        "email": "staff@example.test",
        "phone": "+855 12345678",
        "role": "STAFF",
        "status": "ACTIVE",
        "createdAt": "2026-12-01T00:00:00.000Z",
        "avatarDataUrl": "data:image/png;base64,large-avatar",
    }


def test_global_settings_reject_invalid_email_timezone_and_logo(settings_client) -> None:
    client, _database, _principal = settings_client
    invalid_email = client.patch("/api/settings/global", json={"agency": {"officialEmail": "not-an-email"}})
    invalid_timezone = client.patch("/api/settings/global", json={"general": {"timezone": "Not/AZone"}})
    invalid_logo = client.patch("/api/settings/global", json={"agency": {"logoDataUrl": "data:image/svg+xml;base64,abc"}})
    invalid_image_data = client.patch(
        "/api/settings/global",
        json={"agency": {"logoDataUrl": f"data:image/png;base64,{base64.b64encode(b'not png').decode()}"}},
    )
    invalid_phone = client.patch("/api/settings/global", json={"agency": {"phone": "not a phone"}})
    assert invalid_email.status_code == 400
    assert invalid_timezone.status_code == 400
    assert invalid_logo.status_code == 400
    assert invalid_image_data.status_code == 400
    assert invalid_phone.status_code == 400


def test_user_preferences_round_trip_to_user_document(settings_client) -> None:
    client, database, _principal = settings_client
    payload = {
        "language": "kh",
        "theme": "dark",
        "dateFormat": "DD/MM/YYYY",
        "timezone": "Asia/Bangkok",
        "notifications": {
            "visaApplications": False,
            "documentUploads": True,
            "verificationCompleted": False,
            "applicationStatusChanges": True,
            "verificationFailures": False,
            "systemAlerts": True,
        },
    }
    saved = client.put("/api/settings/preferences", json=payload)
    assert saved.status_code == 200
    assert database["users"].documents[0]["preferences"] == payload
    assert client.get("/api/settings/preferences").json() == payload


def test_profile_updates_and_password_changes_are_persisted_without_exposing_hash(settings_client) -> None:
    client, database, _principal = settings_client
    updated = client.patch(
        "/api/settings/profile",
        json={"fullName": "Updated Admin", "email": "updated@example.test", "phone": "+855 98765432"},
    )
    assert updated.status_code == 200
    assert updated.json()["user"]["name"] == "Updated Admin"
    assert "password" not in updated.json()["user"]

    wrong = client.post(
        "/api/settings/password",
        json={"currentPassword": "WrongPassword", "newPassword": "NewPassword123"},
    )
    assert wrong.status_code == 400
    changed = client.post(
        "/api/settings/password",
        json={"currentPassword": "CurrentPass123", "newPassword": "NewPassword123"},
    )
    assert changed.status_code == 200
    assert bcrypt.checkpw(
        b"NewPassword123",
        database["users"].documents[0]["password"].encode(),
    )
    assert any(item["module"] == "Security" for item in database["settings_activity"].documents)


def test_admin_backup_and_export_write_real_zip_data(settings_client) -> None:
    client, database, _principal = settings_client
    backup = client.post("/api/settings/backups")
    assert backup.status_code == 200
    record = backup.json()
    backup_path = settings_api.BACKUP_DIRECTORY / record["fileName"]
    assert backup_path.is_file()
    with zipfile.ZipFile(backup_path) as archive:
        user_data = json.loads(archive.read("collections/users.json"))
    assert user_data[0]["email"] == "admin@example.test"
    assert client.get("/api/settings/backups").json()["backups"][0]["_id"] == record["_id"]
    download = client.get(f"/api/settings/backups/{record['_id']}/download")
    assert download.status_code == 200
    export = client.get("/api/settings/export")
    assert export.status_code == 200
    with zipfile.ZipFile(__import__("io").BytesIO(export.content)) as archive:
        assert "collections/users.json" in archive.namelist()


def test_system_configuration_reports_real_local_health_fields_only(settings_client, monkeypatch) -> None:
    import httpx

    client, _database, _principal = settings_client

    class HealthClient:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return None

        async def get(self, _url):
            return SimpleNamespace(
                is_success=True,
                json=lambda: {
                    "health_status": "healthy",
                    "provider": "paddleocr",
                    "max_file_size": 20971520,
                    "max_pdf_pages": 40,
                    "jwt_secret": "must-not-leak",
                },
            )

    monkeypatch.setattr(httpx, "AsyncClient", lambda **_kwargs: HealthClient())
    response = client.get("/api/settings/system")
    assert response.status_code == 200
    result = response.json()
    assert result["ocr"]["provider"] == "paddleocr"
    assert result["uploads"]["pageLimit"] == 40
    assert "jwt_secret" not in response.text


def test_user_permission_changes_are_audited(settings_client) -> None:
    client, database, _principal = settings_client
    database["users"].documents.append(
        {
            "_id": "staff-1",
            "name": "Suspended Staff",
            "email": "staff@example.test",
            "role": "STAFF",
            "status": "ACTIVE",
            "isActive": True,
        }
    )
    database["user_sessions"].documents.append(
        {
            "_id": "session-1",
            "userId": "staff-1",
            "sessionId": "browser-a",
            "status": "online",
        }
    )
    response = client.put("/api/users/staff-1", json={"status": "SUSPENDED"})
    assert response.status_code == 200
    assert database["users"].documents[1]["status"] == "SUSPENDED"
    assert database["users"].documents[1]["isActive"] is False
    revoked_session = database["user_sessions"].documents[0]
    assert revoked_session["status"] == "offline"
    assert revoked_session["logoutAt"] is not None
    assert database["users"].documents[0]["status"] == "ACTIVE"
    assert database["users"].documents[0]["isActive"] is True
    assert database["settings_activity"].documents[0]["module"] == "Users & Permissions"


def test_user_role_updates_allow_only_admin_and_staff(settings_client) -> None:
    client, database, _principal = settings_client
    database["users"].documents.append(
        {
            "_id": "staff-1",
            "name": "Workspace Staff",
            "email": "staff@example.test",
            "role": "STAFF",
            "status": "ACTIVE",
        }
    )

    rejected = client.put("/api/users/staff-1", json={"role": "CUSTOMER"})
    assert rejected.status_code == 400
    assert database["users"].documents[1]["role"] == "STAFF"

    promoted = client.put("/api/users/staff-1", json={"role": "ADMIN"})
    assert promoted.status_code == 200
    assert database["users"].documents[1]["role"] == "ADMIN"

    self_change = client.put("/api/users/admin-1", json={"role": "STAFF"})
    assert self_change.status_code == 400
    assert database["users"].documents[0]["role"] == "ADMIN"


def test_legacy_unassigned_account_needs_explicit_role_before_activation(settings_client) -> None:
    client, database, _principal = settings_client
    database["users"].documents.append(
        {
            "_id": "legacy-user",
            "name": "Legacy Account",
            "email": "legacy@example.test",
            "role": "CUSTOMER",
            "status": "INACTIVE",
        }
    )

    activation_without_role = client.put(
        "/api/users/legacy-user", json={"status": "ACTIVE"}
    )
    assert activation_without_role.status_code == 400
    assert database["users"].documents[1]["status"] == "INACTIVE"

    explicit_assignment = client.put(
        "/api/users/legacy-user", json={"role": "STAFF", "status": "ACTIVE"}
    )
    assert explicit_assignment.status_code == 200
    assert database["users"].documents[1]["role"] == "STAFF"
    assert database["users"].documents[1]["status"] == "ACTIVE"


def test_global_settings_and_backup_endpoints_enforce_admin_role(settings_client) -> None:
    client, _database, principal = settings_client
    principal.update(id="staff-1", email="staff@example.test", role="STAFF")
    assert client.patch("/api/settings/global", json={"agency": {"name": "Unauthorized"}}).status_code == 403
    assert client.post("/api/settings/backups").status_code == 403
    assert client.get("/api/settings/backups").status_code == 403
    assert client.get("/api/settings/system").status_code == 403
    assert client.get("/api/settings/preferences").status_code == 404


def test_backup_export_and_activity_are_role_limited_to_admin(settings_client) -> None:
    client, _database, principal = settings_client
    principal.update(id="staff-1", email="staff@example.test", role="STAFF")
    assert client.get("/api/settings/export").status_code == 403
    assert client.get("/api/settings/activity").status_code == 200


def test_activity_can_be_filtered_by_email_and_paginated(settings_client) -> None:
    client, database, _principal = settings_client
    older = datetime(2026, 12, 14, tzinfo=timezone.utc)
    newer = datetime(2026, 12, 15, tzinfo=timezone.utc)
    database["settings_activity"].documents.extend(
        [
            {
                "_id": "alice-older",
                "userId": "staff-1",
                "userEmail": "alice@example.test",
                "action": "Older action",
                "module": "Settings",
                "result": "success",
                "createdAt": older,
            },
            {
                "_id": "alice-newer",
                "userId": "staff-1",
                "userEmail": "alice@example.test",
                "action": "Newer action",
                "module": "Settings",
                "result": "success",
                "createdAt": newer,
            },
            {
                "_id": "bob-action",
                "userId": "staff-2",
                "userEmail": "bob@example.test",
                "action": "Other user's action",
                "module": "Settings",
                "result": "success",
                "createdAt": newer,
            },
        ]
    )

    first_page = client.get(
        "/api/settings/activity",
        params={"email": "alice@example.test", "limit": 1},
    )
    second_page = client.get(
        "/api/settings/activity",
        params={"email": "alice@example.test", "skip": 1, "limit": 1},
    )

    assert first_page.status_code == 200
    assert [row["action"] for row in first_page.json()["activity"]] == ["Newer action"]
    assert [row["action"] for row in second_page.json()["activity"]] == ["Older action"]


def test_activity_email_filter_keeps_non_admin_records_scoped(settings_client) -> None:
    client, database, principal = settings_client
    principal.update(id="staff-1", email="staff@example.test", role="STAFF")
    database["settings_activity"].documents.extend(
        [
            {
                "_id": "other-user",
                "userId": "staff-2",
                "userEmail": "other@example.test",
                "action": "Other user's action",
                "createdAt": datetime(2026, 12, 15, tzinfo=timezone.utc),
            },
            {
                "_id": "staff-user",
                "userId": "staff-1",
                "userEmail": "staff@example.test",
                "action": "Staff action",
                "createdAt": datetime(2026, 12, 14, tzinfo=timezone.utc),
            },
        ]
    )

    response = client.get(
        "/api/settings/activity",
        params={"email": "other@example.test"},
    )

    assert response.status_code == 200
    assert response.json()["activity"] == []


def test_activity_users_include_names_counts_search_and_pagination(settings_client) -> None:
    client, database, principal = settings_client
    database["users"].documents.extend(
        [
            {
                "_id": "alice-1",
                "name": "Alice Example",
                "email": "alice@example.test",
                "avatarDataUrl": "data:image/png;base64,YWxpY2U=",
            },
            {"_id": "bob-1", "name": "Bob Sample", "email": "bob@example.test"},
        ]
    )
    database["settings_activity"].documents.extend(
        [
            {
                "userId": "alice-1",
                "userEmail": "alice@example.test",
                "createdAt": datetime(2026, 12, 14),
            },
            {
                "userId": "alice-1",
                "userEmail": "alice@example.test",
                "createdAt": datetime(2026, 12, 15),
            },
            {
                "userId": "bob-1",
                "userEmail": "bob@example.test",
                "createdAt": datetime(2026, 12, 16),
            },
        ]
    )

    filtered = client.get(
        "/api/settings/activity/users",
        params={"search": "alice"},
    )
    second_page = client.get(
        "/api/settings/activity/users",
        params={"skip": 1, "limit": 1},
    )

    assert filtered.status_code == 200
    assert filtered.json()["total"] == 1
    alice = filtered.json()["users"][0]
    assert alice["name"] == "Alice Example"
    assert alice["email"] == "alice@example.test"
    assert alice["avatarDataUrl"] == "data:image/png;base64,YWxpY2U="
    assert alice["activityCount"] == 2
    assert datetime.fromisoformat(alice["lastActivity"].replace("Z", "+00:00")) == datetime(
        2026, 12, 15, tzinfo=timezone.utc
    )
    assert second_page.status_code == 200
    assert second_page.json()["total"] == 2
    assert second_page.json()["users"][0]["name"] == "Alice Example"

    principal.update(id="staff-1", email="staff@example.test", role="STAFF")
    assert client.get("/api/settings/activity/users").status_code == 403
