import asyncio
from collections.abc import Iterator
from dataclasses import replace
from datetime import datetime, timedelta, timezone
import hashlib
import logging
import smtplib
from urllib.parse import parse_qs, urlsplit

import bcrypt
import httpx
import jwt
import pytest
from bson import ObjectId
from fastapi.testclient import TestClient
from pymongo.errors import DuplicateKeyError, OperationFailure

from backend.app import main
from backend.app.api import auth as auth_api
from backend.app.api import dependencies as auth_dependencies
from backend.app.api.dependencies import require_roles
from backend.app.core.config import settings
from backend.app.core.errors import APIError
from backend.app.core import rate_limit

TEST_JWT_SECRET = "fastapi-auth-test-secret-with-32-bytes"


class FakeUsersCollection:
    def __init__(self) -> None:
        self.documents: list[dict[str, object]] = []

    async def find_one(
        self,
        query: dict[str, object],
        projection: dict[str, object] | None = None,
    ) -> dict[str, object] | None:
        for document in self.documents:
            if _matches_document(document, query):
                return document
        return None

    async def insert_one(self, document: dict[str, object]) -> None:
        if any(existing["_id"] == document["_id"] for existing in self.documents):
            raise DuplicateKeyError("duplicate _id")
        self.documents.append(document.copy())

    async def update_one(
        self, query: dict[str, object], update: dict[str, object]
    ) -> "FakeUpdateResult":
        for document in self.documents:
            if _matches_document(document, query):
                _apply_update(document, update)
                return FakeUpdateResult(matched_count=1)
        return FakeUpdateResult(matched_count=0)


class FakeUpdateResult:
    def __init__(self, matched_count: int) -> None:
        self.matched_count = matched_count


def _matches_document(
    document: dict[str, object], query: dict[str, object]
) -> bool:
    if "$or" in query:
        alternatives = query["$or"]
        if not isinstance(alternatives, list):
            return False
        if not any(_matches_document(document, alternative) for alternative in alternatives):
            return False
        query = {key: value for key, value in query.items() if key != "$or"}
    for key, value in query.items():
        actual = document.get(key)
        if not isinstance(value, dict):
            if actual != value:
                return False
            continue
        for operator, expected in value.items():
            if operator == "$in" and actual not in expected:
                return False
            if operator == "$regex":
                import re

                flags = (
                    re.IGNORECASE
                    if value.get("$options") == "i"
                    else 0
                )
                if not re.fullmatch(str(expected), str(actual or ""), flags):
                    return False
            if operator == "$gt" and not (
                actual is not None and actual > expected
            ):
                return False
            if operator == "$exists" and ((key in document) is not expected):
                return False
    return True


def _apply_update(
    document: dict[str, object], update: dict[str, object]
) -> None:
    for key, values in update.items():
        if key == "$set":
            document.update(values)
        elif key == "$setOnInsert":
            document.update(values)
        elif key == "$unset":
            for field in values:
                document.pop(field, None)


class FakePasswordResetTokensCollection:
    def __init__(self) -> None:
        self.documents: list[dict[str, object]] = []
        self.indexes: list[tuple[object, dict[str, object]]] = []

    async def create_index(
        self, keys: object, **options: object
    ) -> str:
        self.indexes.append((keys, options))
        return str(options.get("name", "fake-index"))

    async def delete_many(self, query: dict[str, object]) -> None:
        self.documents = [
            document
            for document in self.documents
            if not _matches_document(document, query)
        ]

    async def insert_one(self, document: dict[str, object]) -> None:
        self.documents.append({"_id": len(self.documents) + 1, **document})

    async def find_one(
        self, query: dict[str, object]
    ) -> dict[str, object] | None:
        return next(
            (
                document
                for document in self.documents
                if _matches_document(document, query)
            ),
            None,
        )

    async def update_one(
        self, query: dict[str, object], update: dict[str, object]
    ) -> FakeUpdateResult:
        for document in self.documents:
            if _matches_document(document, query):
                _apply_update(document, update)
                return FakeUpdateResult(matched_count=1)
        return FakeUpdateResult(matched_count=0)

    async def update_many(
        self, query: dict[str, object], update: dict[str, object]
    ) -> FakeUpdateResult:
        matched_count = 0
        for document in self.documents:
            if _matches_document(document, query):
                _apply_update(document, update)
                matched_count += 1
        return FakeUpdateResult(matched_count=matched_count)


class FakeUserSessionsCollection:
    def __init__(self) -> None:
        self.documents: list[dict[str, object]] = []

    async def find_one(
        self,
        query: dict[str, object],
        projection: dict[str, object] | None = None,
    ) -> dict[str, object] | None:
        for document in self.documents:
            if _matches_document(document, query):
                return document
        return None

    async def update_one(
        self,
        query: dict[str, object],
        update: dict[str, object],
        upsert: bool = False,
    ) -> FakeUpdateResult:
        for document in self.documents:
            if _matches_document(document, query):
                _apply_update(document, update)
                return FakeUpdateResult(matched_count=1)
        if upsert:
            document = dict(query)
            _apply_update(document, update)
            self.documents.append(document)
            return FakeUpdateResult(matched_count=1)
        return FakeUpdateResult(matched_count=0)


class FakeVisaTypesCollection:
    def find(self, _query: dict[str, object]) -> "FakeVisaTypesCollection":
        return self

    async def to_list(self, length: int | None = None) -> list[dict[str, object]]:
        assert length is None
        return []


class FakeVisaApplicationsCollection:
    def __init__(self) -> None:
        self.indexes: list[tuple[object, dict[str, object]]] = []

    async def create_index(self, keys: object, **options: object) -> str:
        self.indexes.append((keys, options))
        return str(options.get("name", "fake-index"))


class FakeCountriesCollection(FakeVisaApplicationsCollection):
    def find(self, _query: dict[str, object]) -> "FakeCountriesCollection":
        return self

    async def to_list(self, length: int | None = None) -> list[dict[str, object]]:
        assert length is None
        return []

    async def bulk_write(self, _operations: object, **_options: object) -> object:
        return type("BulkWriteResult", (), {"upserted_count": 0})()


class FakeDatabase:
    def __init__(self) -> None:
        self.users = FakeUsersCollection()
        self.user_sessions = FakeUserSessionsCollection()
        self.password_reset_tokens = FakePasswordResetTokensCollection()
        self.visa_types = FakeVisaTypesCollection()
        self.visa_applications = FakeVisaApplicationsCollection()
        self.countries = FakeCountriesCollection()
        self.visa_requirements = FakeVisaTypesCollection()

    def __getitem__(self, collection_name: str) -> object:
        if collection_name == "users":
            return self.users
        if collection_name == "user_sessions":
            return self.user_sessions
        if collection_name == "password_reset_tokens":
            return self.password_reset_tokens
        if collection_name == "visatypes":
            return self.visa_types
        if collection_name == "visaapplications":
            return self.visa_applications
        if collection_name == "countries":
            return self.countries
        if collection_name == "visarequirements":
            return self.visa_requirements
        raise AssertionError(f"Unexpected collection: {collection_name}")


class FakeMongoClient:
    def __init__(self) -> None:
        self.database = FakeDatabase()
        self.closed = False
        self.admin = self

    def get_database(self, _database_name: str) -> FakeDatabase:
        return self.database

    async def command(self, _command: str) -> dict[str, int]:
        return {"ok": 1}

    async def close(self) -> None:
        self.closed = True


@pytest.fixture
def auth_client(monkeypatch) -> Iterator[tuple[TestClient, FakeDatabase]]:
    mongo_client = FakeMongoClient()
    test_settings = replace(settings, jwt_secret=TEST_JWT_SECRET)
    main.rate_limiter.clear()
    monkeypatch.setattr(main, "create_mongo_client", lambda: mongo_client)
    monkeypatch.setattr(auth_api, "settings", test_settings)
    monkeypatch.setattr(auth_dependencies, "settings", test_settings)
    with TestClient(main.app) as client:
        yield client, mongo_client.database
    assert mongo_client.closed


def _enable_reset_email(monkeypatch) -> None:
    monkeypatch.setattr(
        auth_api,
        "settings",
        replace(
            auth_api.settings,
            app_public_url="https://agency.example.test",
            password_reset_token_ttl_minutes=20,
            email_provider="smtp",
            smtp_host="smtp.example.test",
            smtp_port=587,
            smtp_username="smtp-user",
            smtp_password="smtp-password",
            smtp_from_email="no-reply@example.test",
            smtp_from_name="Global Eagle",
            smtp_starttls=True,
            smtp_ssl=False,
            smtp_timeout_seconds=10,
        ),
    )


def _active_user(
    database: FakeDatabase,
    *,
    user_id: object = "staff-1",
    email: str = "staff@example.test",
    role: str = "STAFF",
    password: str = "OriginalPassword123",
) -> dict[str, object]:
    user: dict[str, object] = {
        "_id": user_id,
        "name": "Test User",
        "email": email,
        "password": bcrypt.hashpw(
            password.encode("utf-8"), bcrypt.gensalt()
        ).decode("ascii"),
        "role": role,
        "status": "ACTIVE",
    }
    database.users.documents.append(user)
    return user


def _extract_reset_token(reset_url: str) -> str:
    return parse_qs(urlsplit(reset_url).fragment)["token"][0]


@pytest.mark.parametrize(
    ("role", "email"),
    [
        ("ADMIN", "active-admin@example.test"),
        ("STAFF", "active-staff@example.test"),
    ],
)
def test_login_creates_matching_active_session_and_accepts_heartbeat(
    auth_client: tuple[TestClient, FakeDatabase],
    role: str,
    email: str,
) -> None:
    client, database = auth_client
    password = bcrypt.hashpw(b"Password123", bcrypt.gensalt()).decode("ascii")
    user = {
        "_id": f"{role.lower()}-session",
        "name": f"Active {role}",
        "email": email,
        "password": password,
        "role": role,
        "status": "ACTIVE",
        "isActive": True,
    }
    database.users.documents.append(user)

    login = client.post(
        "/api/auth/login",
        json={"email": email, "password": "Password123", "sessionId": "browser-a"},
    )

    assert login.status_code == 200
    claims = jwt.decode(
        login.json()["token"], TEST_JWT_SECRET, algorithms=["HS256"]
    )
    assert login.json()["sessionId"] == claims["sid"]
    server_session_id = claims["sid"]
    assert server_session_id
    assert server_session_id != "browser-a"
    session = next(
        item for item in database.user_sessions.documents
        if item["sessionId"] == server_session_id
    )
    assert session["userId"] == user["_id"]
    assert session["logoutAt"] is None
    assert session["status"] == "online"

    heartbeat = client.post(
        "/api/activity/heartbeat",
        json={"sessionId": server_session_id, "lastActivityAt": datetime.now(timezone.utc).isoformat()},
        headers={"Authorization": f"Bearer {login.json()['token']}"},
    )
    assert heartbeat.status_code == 200
    assert heartbeat.json()["status"] in {"online", "idle"}


def test_login_ignores_caller_session_id_and_creates_fresh_session(
    auth_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = auth_client
    password = bcrypt.hashpw(b"Password123", bcrypt.gensalt()).decode("ascii")
    user = {
        "_id": "fresh-session-user",
        "email": "fresh-session@example.test",
        "password": password,
        "role": "STAFF",
        "status": "ACTIVE",
        "isActive": True,
    }
    database.users.documents.append(user)

    first = client.post(
        "/api/auth/login",
        json={"email": user["email"], "password": "Password123", "sessionId": "caller-controlled"},
    )
    second = client.post(
        "/api/auth/login",
        json={"email": user["email"], "password": "Password123", "sessionId": "caller-controlled"},
    )
    assert first.status_code == 200
    assert second.status_code == 200

    first_sid = jwt.decode(first.json()["token"], TEST_JWT_SECRET, algorithms=["HS256"])["sid"]
    second_sid = jwt.decode(second.json()["token"], TEST_JWT_SECRET, algorithms=["HS256"])["sid"]
    assert first_sid != "caller-controlled"
    assert second_sid != "caller-controlled"
    assert first_sid != second_sid
    assert {item["sessionId"] for item in database.user_sessions.documents} >= {first_sid, second_sid}


def test_revoked_session_cannot_be_reactivated_by_heartbeat(
    auth_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = auth_client
    password = bcrypt.hashpw(b"Password123", bcrypt.gensalt()).decode("ascii")
    user = {
        "_id": "revoked-session-user",
        "email": "revoked@example.test",
        "password": password,
        "role": "STAFF",
        "status": "ACTIVE",
        "isActive": True,
    }
    database.users.documents.append(user)
    login = client.post(
        "/api/auth/login",
        json={"email": user["email"], "password": "Password123", "sessionId": "revoked-browser"},
    )
    claims = jwt.decode(login.json()["token"], TEST_JWT_SECRET, algorithms=["HS256"])
    server_session_id = claims["sid"]
    session = next(
        item for item in database.user_sessions.documents
        if item["sessionId"] == server_session_id
    )
    session["logoutAt"] = datetime.now(timezone.utc)
    session["status"] = "offline"

    heartbeat = client.post(
        "/api/activity/heartbeat",
        json={"sessionId": server_session_id},
        headers={"Authorization": f"Bearer {login.json()['token']}"},
    )

    assert heartbeat.status_code == 403
    assert heartbeat.json()["message"] == "This login session has been revoked."


def test_revoked_at_is_permanent_without_logout_at(
    auth_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = auth_client
    password = bcrypt.hashpw(b"Password123", bcrypt.gensalt()).decode("ascii")
    user = {
        "_id": "permanent-revoke-user",
        "email": "permanent-revoke@example.test",
        "password": password,
        "role": "STAFF",
        "status": "ACTIVE",
        "isActive": True,
    }
    database.users.documents.append(user)
    login = client.post(
        "/api/auth/login",
        json={"email": user["email"], "password": "Password123"},
    )
    sid = jwt.decode(login.json()["token"], TEST_JWT_SECRET, algorithms=["HS256"])["sid"]
    session = next(item for item in database.user_sessions.documents if item["sessionId"] == sid)
    session["revokedAt"] = datetime.now(timezone.utc)
    session.pop("logoutAt", None)

    heartbeat = client.post(
        "/api/activity/heartbeat",
        json={"sessionId": sid},
        headers={"Authorization": f"Bearer {login.json()['token']}"},
    )
    assert heartbeat.status_code == 403
    assert heartbeat.json()["message"] == "This login session has been revoked."


def test_login_heartbeat_logout_and_revoked_heartbeat(
    auth_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = auth_client
    password = bcrypt.hashpw(b"Password123", bcrypt.gensalt()).decode("ascii")
    user = {
        "_id": "logout-session-user",
        "email": "logout@example.test",
        "password": password,
        "role": "STAFF",
        "status": "ACTIVE",
        "isActive": True,
    }
    database.users.documents.append(user)

    login = client.post(
        "/api/auth/login",
        json={"email": user["email"], "password": "Password123", "sessionId": "tab-a"},
    )
    assert login.status_code == 200
    token = login.json()["token"]
    claims = jwt.decode(token, TEST_JWT_SECRET, algorithms=["HS256"])
    server_session_id = claims["sid"]

    heartbeat = client.post(
        "/api/activity/heartbeat",
        json={"sessionId": server_session_id},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert heartbeat.status_code == 200

    logout = client.post(
        "/api/activity/logout",
        json={"sessionId": server_session_id},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert logout.status_code == 200

    revoked = client.post(
        "/api/activity/heartbeat",
        json={"sessionId": server_session_id},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert revoked.status_code == 403
    assert revoked.json()["message"] == "This login session has been revoked."


def test_multiple_tabs_have_independent_sessions(
    auth_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = auth_client
    password = bcrypt.hashpw(b"Password123", bcrypt.gensalt()).decode("ascii")
    user = {
        "_id": "multi-tab-user",
        "email": "multi-tab@example.test",
        "password": password,
        "role": "STAFF",
        "status": "ACTIVE",
        "isActive": True,
    }
    database.users.documents.append(user)

    tab_a = client.post(
        "/api/auth/login",
        json={"email": user["email"], "password": "Password123", "sessionId": "tab-a"},
    )
    tab_b = client.post(
        "/api/auth/login",
        json={"email": user["email"], "password": "Password123", "sessionId": "tab-b"},
    )
    assert tab_a.status_code == 200
    assert tab_b.status_code == 200
    tab_a_sid = jwt.decode(tab_a.json()["token"], TEST_JWT_SECRET, algorithms=["HS256"])["sid"]
    tab_b_sid = jwt.decode(tab_b.json()["token"], TEST_JWT_SECRET, algorithms=["HS256"])["sid"]
    assert tab_a_sid != tab_b_sid

    logout_a = client.post(
        "/api/activity/logout",
        json={"sessionId": tab_a_sid},
        headers={"Authorization": f"Bearer {tab_a.json()['token']}"},
    )
    assert logout_a.status_code == 200

    heartbeat_b = client.post(
        "/api/activity/heartbeat",
        json={"sessionId": tab_b_sid},
        headers={"Authorization": f"Bearer {tab_b.json()['token']}"},
    )
    assert heartbeat_b.status_code == 200


def test_logout_missing_token_is_rejected(
    auth_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, _database = auth_client
    response = client.post("/api/activity/logout", json={"sessionId": "session-1"})
    assert response.status_code == 401


def test_expired_token_logout_is_idempotent(
    auth_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = auth_client
    user = _active_user(database)
    session_id = "expired-session"
    database.user_sessions.documents.append({
        "userId": user["_id"],
        "sessionId": session_id,
        "logoutAt": None,
        "revokedAt": None,
    })
    expired_token = jwt.encode(
        {
            "id": user["_id"],
            "email": user["email"],
            "role": user["role"],
            "sid": session_id,
            "exp": datetime.now(timezone.utc) - timedelta(seconds=1),
        },
        TEST_JWT_SECRET,
        algorithm="HS256",
    )
    headers = {"Authorization": f"Bearer {expired_token}"}
    first = client.post(
        "/api/activity/logout",
        json={"sessionId": session_id},
        headers=headers,
    )
    second = client.post(
        "/api/activity/logout",
        json={"sessionId": session_id},
        headers=headers,
    )
    assert first.status_code == second.status_code == 200
    assert first.json() == {"loggedOut": True}
    assert second.json() == {"loggedOut": True}


def test_registration_creates_inactive_staff_and_rejects_role_override(
    auth_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = auth_client
    response = client.post(
        "/api/auth/register",
        json={
            "name": "  Test User ",
            "email": " Test@Example.com ",
            "password": "Password123",
        },
    )

    assert response.status_code == 202
    result = response.json()
    assert "administrator must activate" in result["message"]
    assert "token" not in result
    assert "user" not in result
    stored_user = database.users.documents[0]
    assert stored_user["name"] == "Test User"
    assert stored_user["email"] == "test@example.com"
    assert stored_user["role"] == "STAFF"
    assert stored_user["status"] == "INACTIVE"
    assert bcrypt.checkpw(
        b"Password123", str(stored_user["password"]).encode("ascii")
    )
    assert client.post(
        "/api/auth/login",
        json={"email": "test@example.com", "password": "Password123"},
    ).status_code == 403
    stored_user["status"] = "ACTIVE"
    staff_login = client.post(
        "/api/auth/login",
        json={"email": "test@example.com", "password": "Password123"},
    )
    assert staff_login.status_code == 200
    claims = jwt.decode(
        staff_login.json()["token"], TEST_JWT_SECRET, algorithms=["HS256"]
    )
    assert claims["role"] == "STAFF"
    for role in ("ADMIN", "CUSTOMER"):
        attempt = client.post(
            "/api/auth/register",
            json={
                "name": "Role Override",
                "email": f"{role.lower()}@example.com",
                "password": "Password123",
                "role": role,
            },
        )
        assert attempt.status_code == 400
        assert len(database.users.documents) == 1


def test_registration_rejects_missing_fields_and_duplicate_email(
    auth_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, _database = auth_client

    missing = client.post("/api/auth/register", json={"email": "user@example.com"})
    assert missing.status_code == 400
    assert missing.json() == {
        "message": "Name, email, and password are required"
    }

    payload = {
        "name": "Test User",
        "email": "user@example.com",
        "password": "Password123",
    }
    assert client.post("/api/auth/register", json=payload).status_code == 202
    duplicate = client.post(
        "/api/auth/register",
        json={**payload, "email": "USER@example.com"},
    )
    assert duplicate.status_code == 409
    assert duplicate.json() == {"message": "User already exists"}


def test_login_and_current_user_hide_password_hash(
    auth_client: tuple[TestClient, FakeDatabase],
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.INFO, logger=auth_api.__name__)
    client, database = auth_client
    client.post(
        "/api/auth/register",
        json={
            "name": "Test User",
            "email": "user@example.com",
            "password": "Password123",
        },
    )
    pending_user = database.users.documents[0]
    assert pending_user["role"] == "STAFF"
    assert pending_user["status"] == "INACTIVE"
    pending_login = client.post(
        "/api/auth/login",
        json={"email": "user@example.com", "password": "Password123"},
    )
    assert pending_login.status_code == 403
    pending_user["status"] = "ACTIVE"

    incorrect_password = client.post(
        "/api/auth/login",
        json={"email": "user@example.com", "password": "IncorrectPassword"},
    )
    assert incorrect_password.status_code == 401
    assert incorrect_password.json() == {"message": "Invalid credentials"}

    login = client.post(
        "/api/auth/login",
        json={"email": "USER@example.com", "password": "Password123"},
    )
    assert login.status_code == 200
    assert login.json()["message"] == "Login successful"
    assert "Login request received" in caplog.text
    assert "Login rejected: password verification failed" in caplog.text
    assert "Login password verification succeeded" in caplog.text
    assert "Login JWT generation succeeded" in caplog.text
    assert "IncorrectPassword" not in caplog.text
    assert "Password123" not in caplog.text
    assert "user@example.com" not in caplog.text
    token = login.json()["token"]

    current_user = client.get(
        "/api/auth/me", headers={"Authorization": f"Bearer {token}"}
    )
    assert current_user.status_code == 200
    assert current_user.json()["user"]["email"] == "user@example.com"
    assert "password" not in current_user.json()["user"]


def test_authentication_errors_return_401_without_exposing_token_details(
    auth_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, _database = auth_client

    missing = client.get("/api/auth/me")
    assert missing.status_code == 401
    assert missing.json() == {"message": "Authentication required"}

    invalid = client.get(
        "/api/auth/me", headers={"Authorization": "Bearer not-a-token"}
    )
    assert invalid.status_code == 401
    assert invalid.json() == {"message": "Invalid or expired token"}

    expired = jwt.encode(
        {
            "id": "1",
            "email": "user@example.com",
            "role": "STAFF",
            "exp": datetime.now(timezone.utc) - timedelta(minutes=1),
        },
        TEST_JWT_SECRET,
        algorithm="HS256",
    )
    expired_response = client.get(
        "/api/auth/me", headers={"Authorization": f"Bearer {expired}"}
    )
    assert expired_response.status_code == 401

    login = client.post(
        "/api/auth/login",
        json={"email": "missing@example.com", "password": "Password123"},
    )
    assert login.status_code == 401
    assert login.json() == {"message": "Invalid credentials"}

    malformed = client.post("/api/auth/register", json={"email": []})
    assert malformed.status_code == 400
    assert malformed.json() == {"message": "Validation error"}
    not_found = client.get("/api/not-a-route")
    assert not_found.status_code == 404
    assert not_found.json() == {"message": "Resource not found"}


def test_legacy_mongo_user_can_login_case_insensitively_without_hash_leak(
    auth_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = auth_client
    object_id = ObjectId()
    database.users.documents.append(
        {
            "_id": object_id,
            "name": "Legacy Admin",
            "email": "Legacy.Admin@example.com",
            "passwordHash": bcrypt.hashpw(
                b"Password123", bcrypt.gensalt()
            ).decode("ascii"),
            "role": "admin",
        }
    )
    duplicate = client.post(
        "/api/auth/register",
        json={
            "name": "Duplicate User",
            "email": "legacy.admin@example.com",
            "password": "AnotherPassword123",
        },
    )
    assert duplicate.status_code == 409
    assert len(database.users.documents) == 1

    login = client.post(
        "/api/auth/login",
        json={"email": "  LEGACY.ADMIN@EXAMPLE.COM ", "password": "Password123"},
    )
    assert login.status_code == 200
    result = login.json()
    assert result["user"]["_id"] == str(object_id)
    assert result["user"]["role"] == "ADMIN"
    assert "passwordHash" not in result["user"]
    claims = jwt.decode(result["token"], TEST_JWT_SECRET, algorithms=["HS256"])
    assert claims["role"] == "ADMIN"

    profile = client.get(
        "/api/auth/me",
        headers={"Authorization": f"Bearer {result['token']}"},
    )
    assert profile.status_code == 200
    assert profile.json()["user"]["_id"] == str(object_id)
    assert "passwordHash" not in profile.json()["user"]


def test_visa_type_reads_require_auth_and_role_restrictions_remain_enabled(
    auth_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = auth_client
    database.users.documents.extend([
        {"_id": "admin-1", "email": "admin@example.com", "role": "ADMIN", "status": "ACTIVE", "isActive": True},
        {"_id": "staff-1", "email": "staff@example.com", "role": "STAFF", "status": "ACTIVE", "isActive": True},
    ])
    admin_token = auth_api._sign_token(
        {"_id": "admin-1", "email": "admin@example.com", "role": "admin"},
        "admin-test-session",
    )
    staff_token = auth_api._sign_token(
        {"_id": "staff-1", "email": "staff@example.com", "role": "STAFF"},
        "staff-test-session",
    )
    database.user_sessions.documents.extend([
        {"userId": "admin-1", "sessionId": "admin-test-session", "logoutAt": None},
        {"userId": "staff-1", "sessionId": "staff-test-session", "logoutAt": None},
    ])
    customer_token = jwt.encode(
        {
            "id": "legacy-user",
            "email": "legacy@example.com",
            "role": "CUSTOMER",
            "exp": datetime.now(timezone.utc) + timedelta(minutes=5),
        },
        TEST_JWT_SECRET,
        algorithm="HS256",
    )
    invalid_role_token = jwt.encode(
        {
            "id": "unknown-1",
            "email": "unknown@example.com",
            "role": "SUPERUSER",
            "exp": datetime.now(timezone.utc) + timedelta(minutes=5),
        },
        TEST_JWT_SECRET,
        algorithm="HS256",
    )

    assert client.get("/api/visa-types").status_code == 401
    for path, token in (
        ("/api/visa-types", admin_token),
        ("/api/visa-types/", staff_token),
    ):
        response = client.get(path, headers={"Authorization": f"Bearer {token}"})
        assert response.status_code == 200
        assert response.json() == {"visaTypes": [], "count": 0}
    unsupported_role = client.get(
        "/api/visa-types/",
        headers={"Authorization": f"Bearer {customer_token}"},
    )
    assert unsupported_role.status_code == 403

    restricted = client.post(
        "/api/visa-types",
        json={},
        headers={"Authorization": f"Bearer {customer_token}"},
    )
    assert restricted.status_code == 403
    invalid_role = client.get(
        "/api/visa-types",
        headers={"Authorization": f"Bearer {invalid_role_token}"},
    )
    assert invalid_role.status_code == 403


def test_login_rate_limit_matches_express_attempt_limit(
    auth_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, _database = auth_client
    payload = {"email": "missing@example.com", "password": "Password123"}

    responses = [
        client.post("/api/auth/login", json=payload) for _ in range(10)
    ]
    assert all(response.status_code == 401 for response in responses)

    limited = client.post("/api/auth/login", json=payload)
    assert limited.status_code == 429
    assert limited.text == "Too many requests, please try again later."


def test_role_guard_rejects_customer_for_admin_route(
    caplog: pytest.LogCaptureFixture,
) -> None:
    dependency = require_roles("ADMIN")
    caplog.set_level(logging.INFO, logger=auth_dependencies.__name__)

    async def check() -> None:
        await dependency(
            principal={
                "id": "1",
                "email": "user@example.com",
                "role": "CUSTOMER",
            }
        )

    with pytest.raises(APIError, match="Insufficient permissions"):
        asyncio.run(check())
    assert "Role authorization denied for role=CUSTOMER" in caplog.text


def test_inactive_account_is_rejected_without_changing_user_record(
    auth_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = auth_client
    account = {
        "_id": "inactive-admin",
        "email": "inactive@example.com",
        "password": bcrypt.hashpw(b"Password123", bcrypt.gensalt()).decode("ascii"),
        "role": "ADMIN",
        "status": "INACTIVE",
    }
    database.users.documents.append(account.copy())

    response = client.post(
        "/api/auth/login",
        json={"email": "inactive@example.com", "password": "Password123"},
    )

    assert response.status_code == 403
    assert response.json() == {
        "message": "Your account has been deactivated. Please contact your administrator."
    }
    assert database.users.documents == [account]


def test_suspended_account_is_rejected_with_suspension_message(
    auth_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = auth_client
    account = {
        "_id": "suspended-user",
        "email": "suspended@example.com",
        "password": bcrypt.hashpw(b"Password123", bcrypt.gensalt()).decode("ascii"),
        "role": "STAFF",
        "status": "SUSPENDED",
    }
    database.users.documents.append(account.copy())

    response = client.post(
        "/api/auth/login",
        json={"email": "suspended@example.com", "password": "Password123"},
    )

    assert response.status_code == 403
    assert response.json() == {
        "message": "Your account has been suspended. Please contact your administrator."
    }


@pytest.mark.parametrize(
    ("role", "user_id"),
    [
        ("ADMIN", "deactivated-admin"),
        ("STAFF", "deactivated-staff"),
    ],
)
def test_deactivated_account_cannot_use_existing_sid_token(
    auth_client: tuple[TestClient, FakeDatabase],
    role: str,
    user_id: str,
) -> None:
    client, database = auth_client
    password = bcrypt.hashpw(b"Password123", bcrypt.gensalt()).decode("ascii")
    account = {
        "_id": user_id,
        "email": f"{user_id}@example.test",
        "password": password,
        "role": role,
        "status": "ACTIVE",
        "isActive": True,
    }
    database.users.documents.append(account)
    login = client.post(
        "/api/auth/login",
        json={"email": account["email"], "password": "Password123"},
    )
    assert login.status_code == 200
    token = login.json()["token"]

    database.users.documents[-1]["status"] = "INACTIVE"
    database.users.documents[-1]["isActive"] = False

    response = client.get(
        "/api/auth/me",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 403
    assert "deactivated" in response.json()["message"]


def test_disabled_account_token_is_rejected_by_protected_request(
    auth_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = auth_client
    account = {
        "_id": "disabled-user",
        "email": "disabled@example.com",
        "password": bcrypt.hashpw(b"Password123", bcrypt.gensalt()).decode("ascii"),
        "role": "STAFF",
        "status": "ACTIVE",
    }
    database.users.documents.append(account.copy())
    token = auth_api._sign_token(account, "disabled-session")
    database.user_sessions.documents.append({
        "userId": "disabled-user",
        "sessionId": "disabled-session",
        "logoutAt": None,
        "status": "online",
    })

    account["status"] = "INACTIVE"
    database.users.documents[-1]["status"] = "INACTIVE"

    response = client.get(
        "/api/auth/me",
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 403
    assert "deactivated" in response.json()["message"]


def test_login_rejects_an_unsupported_legacy_role(
    auth_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = auth_client
    database.users.documents.append(
        {
            "_id": "legacy-account",
            "email": "legacy@example.com",
            "password": bcrypt.hashpw(
                b"Password123", bcrypt.gensalt()
            ).decode("ascii"),
            "role": "CUSTOMER",
            "status": "ACTIVE",
        }
    )

    response = client.post(
        "/api/auth/login",
        json={"email": "legacy@example.com", "password": "Password123"},
    )

    assert response.status_code == 403
    assert "token" not in response.json()


def test_role_guard_accepts_case_insensitive_admin_and_staff_roles() -> None:
    for role, allowed_roles in (
        ("admin", ("ADMIN",)),
        ("staff", ("ADMIN", "STAFF")),
    ):
        dependency = require_roles(*allowed_roles)
        principal = {
            "id": "1",
            "email": "user@example.com",
            "role": role,
        }
        assert asyncio.run(dependency(principal=principal)) == principal


def test_forgot_password_registered_email_sends_and_stores_hashed_token(
    auth_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
) -> None:
    client, database = auth_client
    _enable_reset_email(monkeypatch)
    user = _active_user(database)
    database.password_reset_tokens.documents.append(
        {
            "_id": "previous",
            "userId": user["_id"],
            "tokenHash": "previous-token-hash",
            "expiresAt": datetime.now(timezone.utc) + timedelta(minutes=10),
        }
    )
    delivered: list[tuple[str, str, int]] = []
    monkeypatch.setattr(
        auth_api,
        "_send_password_reset_email",
        lambda email, url, minutes: delivered.append((email, url, minutes)),
    )

    registered = client.post(
        "/api/auth/forgot-password",
        json={"email": "STAFF@example.test"},
    )
    unregistered = client.post(
        "/api/auth/forgot-password",
        json={"email": "missing@example.test"},
    )

    assert registered.status_code == 202
    assert unregistered.status_code == 404
    assert registered.json()["message"] == auth_api.PASSWORD_RESET_ACCEPTED_MESSAGE
    assert unregistered.json()["message"] == (
        "This email address does not have an account yet. Please register first."
    )
    assert len(delivered) == 1
    assert delivered[0][0] == "staff@example.test"
    assert delivered[0][2] == 20
    assert delivered[0][1].startswith(
        "https://agency.example.test/reset-password#token="
    )

    token = _extract_reset_token(delivered[0][1])
    assert len(database.password_reset_tokens.documents) == 1
    stored_token = database.password_reset_tokens.documents[0]
    assert stored_token["userId"] == user["_id"]
    assert stored_token["tokenHash"] == hashlib.sha256(
        token.encode("ascii")
    ).hexdigest()
    assert token not in repr(stored_token)
    assert stored_token["expiresAt"] > datetime.now(timezone.utc)
    assert any(
        options.get("expireAfterSeconds") == 0
        for _keys, options in database.password_reset_tokens.indexes
    )


def test_forgot_password_missing_smtp_registered_and_unregistered_responses(
    auth_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
) -> None:
    client, database = auth_client
    _active_user(database)
    monkeypatch.setattr(
        auth_api,
        "settings",
        replace(
            auth_api.settings,
            email_provider="smtp",
            smtp_host="",
            smtp_from_email="",
        ),
    )

    registered = client.post(
        "/api/auth/forgot-password",
        json={"email": "staff@example.test"},
    )
    unregistered = client.post(
        "/api/auth/forgot-password",
        json={"email": "missing@example.test"},
    )

    assert registered.status_code == 503
    assert unregistered.status_code == 404
    assert registered.json()["code"] == "email_not_configured"
    assert "not configured" in registered.json()["message"]
    assert unregistered.json()["message"] == (
        "This email address does not have an account yet. Please register first."
    )
    assert database.password_reset_tokens.documents == []


def test_forgot_password_handles_smtp_failure_without_exposing_reset_token(
    auth_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    client, database = auth_client
    _enable_reset_email(monkeypatch)
    _active_user(database)

    def fail_delivery(_email: str, _url: str, _minutes: int) -> None:
        raise smtplib.SMTPException("transport failure")

    monkeypatch.setattr(auth_api, "_send_password_reset_email", fail_delivery)
    response = client.post(
        "/api/auth/forgot-password",
        json={"email": "staff@example.test"},
    )

    assert response.status_code == 503
    assert response.json()["code"] == "email_delivery_failed"
    assert "transport failure" not in response.text
    assert "SMTPException" in caplog.text
    assert len(database.password_reset_tokens.documents) == 1
    assert "token" not in response.json()


def test_smtp_sender_delivers_message_with_configured_transport(monkeypatch) -> None:
    _enable_reset_email(monkeypatch)
    sent: list[object] = []

    class FakeSMTP:
        def __init__(self, host: str, port: int, timeout: float) -> None:
            assert host == "smtp.example.test"
            assert port == 587
            assert timeout == 10

        def __enter__(self) -> "FakeSMTP":
            return self

        def __exit__(self, *_args: object) -> None:
            return None

        def starttls(self, *, context: object) -> None:
            assert context is not None

        def login(self, username: str, password: str) -> None:
            assert username == "smtp-user"
            assert password == "smtp-password"

        def send_message(self, message: object) -> None:
            sent.append(message)

    monkeypatch.setattr(auth_api.smtplib, "SMTP", FakeSMTP)
    auth_api._send_password_reset_email(
        "staff@example.test",
        "https://agency.example.test/reset-password#token=test",
        20,
    )

    assert len(sent) == 1
    message = sent[0]
    assert message["To"] == "staff@example.test"
    plain = message.get_body(preferencelist=("plain",))
    assert plain is not None
    assert "test" in plain.get_content()


def test_smtp_sender_surfaces_provider_failure(monkeypatch) -> None:
    _enable_reset_email(monkeypatch)

    class FakeSMTP:
        def __init__(self, _host: str, _port: int, timeout: float) -> None:
            assert timeout == 10

        def __enter__(self) -> "FakeSMTP":
            return self

        def __exit__(self, *_args: object) -> None:
            return None

        def starttls(self, *, context: object) -> None:
            assert context is not None

        def login(self, _username: str, _password: str) -> None:
            return None

        def send_message(self, _message: object) -> None:
            raise smtplib.SMTPException("provider rejected message")

    monkeypatch.setattr(auth_api.smtplib, "SMTP", FakeSMTP)
    with pytest.raises(smtplib.SMTPException, match="provider rejected message"):
        auth_api._send_password_reset_email(
            "staff@example.test",
            "https://agency.example.test/reset-password#token=test",
            20,
        )


def test_smtp_provider_selection_uses_smtp(monkeypatch) -> None:
    _enable_reset_email(monkeypatch)
    delivered: list[tuple[str, str, int]] = []
    monkeypatch.setattr(
        auth_api,
        "_send_password_reset_email",
        lambda email, url, minutes: delivered.append((email, url, minutes)),
    )

    async def unexpected_resend(*_args: object) -> None:
        raise AssertionError("Resend must not be called")

    monkeypatch.setattr(auth_api, "_send_resend_password_reset_email", unexpected_resend)
    asyncio.run(
        auth_api._deliver_password_reset_email(
            "staff@example.test",
            "https://agency.example.test/reset-password#token=test",
            20,
        )
    )
    assert delivered[0][0] == "staff@example.test"


def test_resend_provider_selection_uses_resend(monkeypatch) -> None:
    _enable_reset_email(monkeypatch)
    monkeypatch.setattr(
        auth_api,
        "settings",
        replace(auth_api.settings, email_provider="resend"),
    )
    delivered: list[tuple[str, str, int]] = []

    async def fake_resend(email: str, url: str, minutes: int) -> None:
        delivered.append((email, url, minutes))

    monkeypatch.setattr(auth_api, "_send_resend_password_reset_email", fake_resend)
    asyncio.run(
        auth_api._deliver_password_reset_email(
            "staff@example.test",
            "https://agency.example.test/reset-password#token=test",
            20,
        )
    )
    assert delivered[0][0] == "staff@example.test"


def test_resend_delivery_success(monkeypatch) -> None:
    _enable_reset_email(monkeypatch)
    monkeypatch.setattr(
        auth_api,
        "settings",
        replace(
            auth_api.settings,
            email_provider="resend",
            resend_api_key="re_test_key",
            email_from="Global Eagle <no-reply@example.test>",
        ),
    )
    posted: list[tuple[str, dict[str, object], dict[str, object]]] = []

    class FakeResponse:
        status_code = 200

    class FakeAsyncClient:
        def __init__(self, *, timeout: object) -> None:
            assert isinstance(timeout, httpx.Timeout)

        async def __aenter__(self) -> "FakeAsyncClient":
            return self

        async def __aexit__(self, *_args: object) -> None:
            return None

        async def post(
            self,
            url: str,
            *,
            headers: dict[str, object],
            json: dict[str, object],
        ) -> FakeResponse:
            posted.append((url, headers, json))
            return FakeResponse()

    monkeypatch.setattr(auth_api.httpx, "AsyncClient", FakeAsyncClient)
    asyncio.run(
        auth_api._send_resend_password_reset_email(
            "staff@example.test",
            "https://agency.example.test/reset-password#token=test",
            20,
        )
    )
    assert posted[0][0] == auth_api.RESEND_API_URL
    assert posted[0][1]["Authorization"] == "Bearer re_test_key"
    assert posted[0][2]["from"] == "Global Eagle <no-reply@example.test>"
    assert posted[0][2]["to"] == ["staff@example.test"]
    assert "test" in posted[0][2]["text"]
    assert "test" in posted[0][2]["html"]


def test_resend_delivery_api_error(monkeypatch) -> None:
    _enable_reset_email(monkeypatch)
    monkeypatch.setattr(
        auth_api,
        "settings",
        replace(
            auth_api.settings,
            email_provider="resend",
            resend_api_key="re_test_key",
            email_from="no-reply@example.test",
        ),
    )

    class FakeResponse:
        status_code = 422

        def json(self) -> dict[str, str]:
            return {"code": "validation_error", "message": "safe detail"}

    class FakeAsyncClient:
        def __init__(self, *, timeout: object) -> None:
            assert isinstance(timeout, httpx.Timeout)

        async def __aenter__(self) -> "FakeAsyncClient":
            return self

        async def __aexit__(self, *_args: object) -> None:
            return None

        async def post(self, *_args: object, **_kwargs: object) -> FakeResponse:
            return FakeResponse()

    monkeypatch.setattr(auth_api.httpx, "AsyncClient", FakeAsyncClient)
    with pytest.raises(auth_api.ResendEmailError) as error:
        asyncio.run(
            auth_api._send_resend_password_reset_email(
                "staff@example.test",
                "https://agency.example.test/reset-password#token=test",
                20,
            )
        )
    assert error.value.status_code == 422
    assert error.value.error_code == "validation_error"


@pytest.mark.parametrize(
    "exception",
    (
        httpx.ReadTimeout("timeout"),
        httpx.NetworkError("network unreachable"),
    ),
)
def test_resend_delivery_timeout_and_network_error(monkeypatch, exception) -> None:
    _enable_reset_email(monkeypatch)
    monkeypatch.setattr(
        auth_api,
        "settings",
        replace(
            auth_api.settings,
            email_provider="resend",
            resend_api_key="re_test_key",
            email_from="no-reply@example.test",
        ),
    )

    class FakeAsyncClient:
        def __init__(self, *, timeout: object) -> None:
            assert isinstance(timeout, httpx.Timeout)

        async def __aenter__(self) -> "FakeAsyncClient":
            return self

        async def __aexit__(self, *_args: object) -> None:
            return None

        async def post(self, *_args: object, **_kwargs: object) -> object:
            raise exception

    monkeypatch.setattr(auth_api.httpx, "AsyncClient", FakeAsyncClient)
    with pytest.raises(httpx.RequestError):
        asyncio.run(
            auth_api._send_resend_password_reset_email(
                "staff@example.test",
                "https://agency.example.test/reset-password#token=test",
                20,
            )
        )


def test_forgot_password_missing_resend_registered_and_unregistered_responses(
    auth_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
) -> None:
    client, database = auth_client
    _active_user(database)
    monkeypatch.setattr(
        auth_api,
        "settings",
        replace(
            auth_api.settings,
            email_provider="resend",
            resend_api_key="",
            email_from="",
        ),
    )
    registered = client.post(
        "/api/auth/forgot-password",
        json={"email": "staff@example.test"},
    )
    unregistered = client.post(
        "/api/auth/forgot-password",
        json={"email": "missing@example.test"},
    )
    assert registered.status_code == 503
    assert unregistered.status_code == 404
    assert registered.json()["code"] == "email_not_configured"
    assert "not configured" in registered.json()["message"]
    assert unregistered.json()["message"] == (
        "This email address does not have an account yet. Please register first."
    )
    assert database.password_reset_tokens.documents == []


@pytest.mark.parametrize(
    ("role", "email"),
    (
        ("ADMIN", "admin@example.test"),
        ("STAFF", "staff@example.test"),
    ),
)
def test_password_reset_changes_only_password_and_invalidates_link(
    auth_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
    role: str,
    email: str,
) -> None:
    client, database = auth_client
    _enable_reset_email(monkeypatch)
    user = _active_user(database, user_id=f"{role.lower()}-1", email=email, role=role)
    delivered: list[tuple[str, str, int]] = []
    monkeypatch.setattr(
        auth_api,
        "_send_password_reset_email",
        lambda address, url, minutes: delivered.append((address, url, minutes)),
    )
    assert (
        client.post("/api/auth/forgot-password", json={"email": email}).status_code
        == 202
    )
    reset_token = _extract_reset_token(delivered[0][1])

    mismatch = client.post(
        "/api/auth/reset-password",
        json={
            "token": reset_token,
            "password": "NewPassword123",
            "confirmPassword": "DifferentPassword123",
        },
    )
    weak_password = client.post(
        "/api/auth/reset-password",
        json={
            "token": reset_token,
            "password": "short",
            "confirmPassword": "short",
        },
    )
    oversized_utf8_password = "é" * 37
    oversized = client.post(
        "/api/auth/reset-password",
        json={
            "token": reset_token,
            "password": oversized_utf8_password,
            "confirmPassword": oversized_utf8_password,
        },
    )
    assert mismatch.status_code == weak_password.status_code == 400
    assert oversized.status_code == 400
    assert mismatch.json()["message"] == "Passwords do not match"
    assert "at least 8 characters" in weak_password.json()["message"]
    assert "usedAt" not in database.password_reset_tokens.documents[0]

    old_login = client.post(
        "/api/auth/login",
        json={"email": email, "password": "OriginalPassword123"},
    )
    assert old_login.status_code == 200
    result = client.post(
        "/api/auth/reset-password",
        json={
            "token": reset_token,
            "password": "NewPassword123",
            "confirmPassword": "NewPassword123",
        },
    )
    assert result.status_code == 200
    assert bcrypt.checkpw(
        b"NewPassword123", str(user["password"]).encode("ascii")
    )
    assert user["role"] == role
    assert user["status"] == "ACTIVE"

    assert (
        client.post(
            "/api/auth/login",
            json={"email": email, "password": "OriginalPassword123"},
        ).status_code
        == 401
    )
    new_login = client.post(
        "/api/auth/login",
        json={"email": email, "password": "NewPassword123"},
    )
    assert new_login.status_code == 200
    assert new_login.json()["user"]["role"] == role

    replay = client.post(
        "/api/auth/reset-password",
        json={
            "token": reset_token,
            "password": "AnotherPassword123",
            "confirmPassword": "AnotherPassword123",
        },
    )
    assert replay.status_code == 400
    assert replay.json()["message"] == auth_api.PASSWORD_RESET_INVALID_MESSAGE


def test_password_reset_rejects_invalid_and_expired_tokens(
    auth_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = auth_client
    user = _active_user(database)
    original_hash = user["password"]
    expired_token = "expired-reset-token"
    database.password_reset_tokens.documents.append(
        {
            "_id": "expired",
            "userId": user["_id"],
            "tokenHash": hashlib.sha256(
                expired_token.encode("ascii")
            ).hexdigest(),
            "expiresAt": datetime.now(timezone.utc) - timedelta(minutes=1),
        }
    )
    for token in ("not-a-valid-token", expired_token):
        response = client.post(
            "/api/auth/reset-password",
            json={
                "token": token,
                "password": "NewPassword123",
                "confirmPassword": "NewPassword123",
            },
        )
        assert response.status_code == 400
        assert response.json()["message"] == auth_api.PASSWORD_RESET_INVALID_MESSAGE

    assert user["password"] == original_hash


def test_password_reset_targets_only_the_mongo_user_id(
    auth_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
) -> None:
    client, database = auth_client
    _enable_reset_email(monkeypatch)
    target = _active_user(
        database,
        user_id=ObjectId(),
        email="admin@example.test",
        role="ADMIN",
    )
    other_user = _active_user(
        database,
        user_id="staff-2",
        email="other@example.test",
        role="STAFF",
    )
    other_password_hash = other_user["password"]
    delivered: list[tuple[str, str, int]] = []
    monkeypatch.setattr(
        auth_api,
        "_send_password_reset_email",
        lambda address, url, minutes: delivered.append((address, url, minutes)),
    )
    client.post(
        "/api/auth/forgot-password",
        json={"email": "admin@example.test"},
    )

    response = client.post(
        "/api/auth/reset-password",
        json={
            "token": _extract_reset_token(delivered[0][1]),
            "password": "NewAdminPassword123",
            "confirmPassword": "NewAdminPassword123",
        },
    )

    assert response.status_code == 200
    assert bcrypt.checkpw(
        b"NewAdminPassword123", str(target["password"]).encode("ascii")
    )
    assert other_user["password"] == other_password_hash
    assert target["role"] == "ADMIN"
    assert other_user["role"] == "STAFF"


def test_password_reset_endpoints_are_rate_limited(
    auth_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
) -> None:
    client, _database = auth_client
    monkeypatch.setattr(
        auth_api,
        "settings",
        replace(
            auth_api.settings,
            smtp_host="",
            smtp_from_email="",
            smtp_username="",
            smtp_password="",
        ),
    )
    request_payload = {"email": "staff@example.test"}
    responses = [
        client.post("/api/auth/forgot-password", json=request_payload)
        for _ in range(5)
    ]
    assert all(response.status_code == 404 for response in responses)
    assert (
        client.post("/api/auth/forgot-password", json=request_payload).status_code
        == 429
    )
    limited = client.post("/api/auth/forgot-password", json=request_payload)
    assert limited.status_code == 429
    assert limited.headers["retry-after"] == "900"
    assert "15 minutes" in limited.json()["message"]

    reset_payload = {
        "token": "invalid",
        "password": "NewPassword123",
        "confirmPassword": "NewPassword123",
    }
    reset_responses = [
        client.post("/api/auth/reset-password", json=reset_payload)
        for _ in range(10)
    ]
    assert all(response.status_code == 400 for response in reset_responses)
    assert client.post("/api/auth/reset-password", json=reset_payload).status_code == 429


def test_forgot_password_cooldown_allows_successful_request(
    auth_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
) -> None:
    client, database = auth_client
    _enable_reset_email(monkeypatch)
    _active_user(database)
    delivered: list[tuple[str, str, int]] = []
    monkeypatch.setattr(
        auth_api,
        "_send_password_reset_email",
        lambda email, url, minutes: delivered.append((email, url, minutes)),
    )
    clock = [1000.0]
    monkeypatch.setattr(rate_limit, "monotonic", lambda: clock[0])
    payload = {"email": "staff@example.test"}

    responses = [
        client.post("/api/auth/forgot-password", json=payload)
        for _ in range(5)
    ]
    assert all(response.status_code == 202 for response in responses)
    assert client.post("/api/auth/forgot-password", json=payload).status_code == 429

    clock[0] += 901
    after_cooldown = client.post("/api/auth/forgot-password", json=payload)
    assert after_cooldown.status_code == 202
    assert len(delivered) == 6


def test_password_reset_index_failure_surfaces_underlying_cause(
    caplog: pytest.LogCaptureFixture,
) -> None:
    class FailingCollection:
        async def create_index(self, *_args: object, **_kwargs: object) -> str:
            return "created"

        async def list_indexes(self) -> object:
            raise OperationFailure(
                "not authorized on visadoc_agency to create index",
                code=13,
                details={"codeName": "Unauthorized"},
            )

    database = {"password_reset_tokens": FailingCollection()}
    with pytest.raises(OperationFailure):
        asyncio.run(main._ensure_password_reset_indexes(database))
    assert "not authorized" in caplog.text
    assert "code=13" in caplog.text
