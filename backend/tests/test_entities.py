from collections.abc import Iterator
import asyncio
from datetime import date, datetime, timedelta, timezone
from io import BytesIO
from pathlib import Path
import tempfile
from types import SimpleNamespace
from typing import Any

import jwt
import joblib
import pytest
from bson import ObjectId
from fastapi.testclient import TestClient
from PIL import Image
from pymongo.errors import DuplicateKeyError, PyMongoError

from backend.app import main
from backend.app.api import (
    bank_statements as bank_statements_api,
    dependencies,
    documents as documents_api,
    document_workflow as document_workflow_api,
    ml as ml_api,
    verification as verification_api,
    verification_reports as verification_reports_api,
)
from backend.app.services.bank_statement_scoring import calculate_bank_statement_score

TEST_JWT_SECRET = "fastapi-entity-test-secret-with-32-bytes"


def test_legacy_ocr_job_response_is_normalized_to_canonical_contract() -> None:
    job = documents_api._parse_ocr_job(
        {
            "job_id": "legacy-job-123",
            "status": "completed",
            "result": {
                "full_text": "Page one text\nPage two text",
                "total_pages": 2,
                "pages": [
                    {
                        "page": 1,
                        "results": [{"text": "Page one text", "confidence": 0.9}],
                    },
                    {
                        "page": 2,
                        "results": [{"text": "Page two text", "confidence": 0.8}],
                    },
                ],
            },
        },
        "job response",
    )

    assert job["id"] == "legacy-job-123"
    assert job["status"] == "OCR_COMPLETED"
    assert job["pagesProcessed"] == 2
    assert job["totalPages"] == 2
    assert job["progressPercent"] == 100
    assert job["result"]["extracted_text"] == "Page one text\nPage two text"
    assert [page["page"] for page in job["result"]["pages"]] == [1, 2]
    assert job["result"]["pages"][0]["text"] == "Page one text"
    assert "fields" not in job["result"]
    assert (
        documents_api._bank_statement_field_score("bank_statement", job["result"])
        is None
    )
    is_valid, total_pages, _ = documents_api._valid_ocr_result(job)
    assert is_valid is True
    assert total_pages == 2


def test_ocr_job_parser_rejects_response_without_a_job_id() -> None:
    with pytest.raises(ValueError, match="missing job ID"):
        documents_api._parse_ocr_job(
            {"status": "queued", "result": None},
            "job response",
        )


@pytest.mark.parametrize(
    "requirement",
    [
        {"code": "national_id"},
        {"code": "National ID Card"},
        {"code": "national_id_card"},
        {"name": "National Id Card"},
        {"name": "Identity Card"},
        {"name": "ID Card"},
    ],
)
def test_document_type_normalizes_national_id_aliases(requirement):
    assert documents_api._document_type(requirement) == "national_id"


def test_document_type_uses_specific_code_for_generic_supporting_category():
    assert documents_api._document_type(
        {
            "documentType": "OTHER_SUPPORTING_DOCUMENTS",
            "code": "marriage_certificate",
        }
    ) == "marriage_certificate"


def test_partial_ocr_pages_are_preserved_but_never_count_as_completed() -> None:
    job = documents_api._parse_ocr_job(
        {
            "job": {
                "id": "partial-job",
                "status": "OCR_PARTIAL",
                "pagesProcessed": 2,
                "totalPages": 2,
                "progressPercent": 100,
                "failedPages": [{"page": 2, "error": "OCR timed out"}],
                "result": {
                    "status": "partial",
                    "fields": {"accountNumber": "123456789"},
                    "pages": [
                        {
                            "page": 1,
                            "text": "Account statement",
                            "method": "embedded_text",
                            "status": "OCR_COMPLETED",
                        },
                        {
                            "page": 2,
                            "text": "",
                            "method": "ocr",
                            "status": "OCR_FAILED",
                            "error": "OCR timed out",
                        },
                    ],
                    "failed_pages": [
                        {"page": 2, "error": "OCR timed out"}
                    ],
                    "metrics": {"page_count": 2, "status": "OCR_PARTIAL"},
                },
                "error": {
                    "code": "OCR_PARTIAL",
                    "message": "OCR failed on page 2",
                },
            }
        },
        "job status",
    )

    assert job["status"] == "OCR_PARTIAL"
    assert job["pagesProcessed"] == 2
    assert job["failedPages"] == [{"page": 2, "error": "OCR timed out"}]
    assert documents_api._valid_ocr_result(
        job,
        require_all_pages_success=False,
    )[0]
    assert not documents_api._valid_ocr_result(job)[0]
    assert documents_api._bank_statement_field_score(
        "bank_statement",
        job["result"],
    ) is None
    partial_document = {
        "ocrStatus": "OCR_PARTIAL",
        "ocrTotalPages": 2,
        "ocrPagesProcessed": 2,
        "ocrProgressPercent": 100,
        "ocrPageNumbers": [1, 2],
    }
    assert not document_workflow_api.has_completed_ocr(partial_document)
    assert (
        document_workflow_api.document_workflow_status(partial_document)
        == "OCR_PARTIAL"
    )


class FakeCursor:
    def __init__(self, documents: list[dict[str, Any]]) -> None:
        self.documents = documents

    def sort(self, key: str, direction: int) -> "FakeCursor":
        self.documents.sort(
            key=lambda document: document.get(key) or "",
            reverse=direction < 0,
        )
        return self

    def limit(self, length: int) -> "FakeCursor":
        self.documents = self.documents[:length]
        return self

    async def to_list(self, length: int | None = None) -> list[dict[str, Any]]:
        documents = self.documents if length is None else self.documents[:length]
        return [document.copy() for document in documents]


class FakeCollection:
    def __init__(self, name: str) -> None:
        self.name = name
        self.documents: list[dict[str, Any]] = []

    def find(
        self,
        _query: dict[str, Any],
        _projection: dict[str, Any] | None = None,
    ) -> FakeCursor:
        if self.name != "verifications" or not (
            "createdAt" in _query or "$or" in _query
        ):
            return FakeCursor(self.documents)
        return FakeCursor(
            [
                document
                for document in self.documents
                if self._matches(document, _query)
            ]
        )

    @staticmethod
    def _matches(document: dict[str, Any], query: dict[str, Any]) -> bool:
        for key, expected in query.items():
            if key == "$or":
                if not any(FakeCollection._matches(document, item) for item in expected):
                    return False
                continue
            actual = document.get(key)
            if isinstance(expected, dict):
                if "$in" in expected and actual not in expected["$in"]:
                    return False
                if "$nin" in expected and actual in expected["$nin"]:
                    return False
                if "$ne" in expected and actual == expected["$ne"]:
                    return False
                if "$exists" in expected and (key in document) != expected["$exists"]:
                    return False
                if "$lte" in expected and (
                    actual is None or actual > expected["$lte"]
                ):
                    return False
            elif actual != expected:
                return False
        return True

    async def find_one(
        self, query: dict[str, Any], projection: dict[str, Any] | None = None
    ) -> dict[str, Any] | None:
        for document in self.documents:
            if self._matches(document, query):
                if projection is not None:
                    result: dict[str, Any] = {}
                    for path, include in projection.items():
                        if not include:
                            continue
                        value: Any = document
                        for part in path.split("."):
                            if not isinstance(value, dict) or part not in value:
                                value = None
                                break
                            value = value[part]
                        if value is None:
                            continue
                        target = result
                        parts = path.split(".")
                        for part in parts[:-1]:
                            target = target.setdefault(part, {})
                        target[parts[-1]] = value
                    if projection.get("_id", 1) and "_id" in document:
                        result["_id"] = document["_id"]
                    return result
                return document.copy()
        return None

    async def find_one_and_update(
        self,
        query: dict[str, Any],
        update: dict[str, Any],
        upsert: bool = False,
        return_document: Any = None,
    ) -> dict[str, Any] | None:
        document = next(
            (item for item in self.documents if self._matches(item, query)),
            None,
        )
        if document is None:
            if not upsert:
                return None
            document = {"_id": query.get("_id")}
            document.update(update.get("$setOnInsert", {}))
            self.documents.append(document)
        for field, increment in update.get("$inc", {}).items():
            document[field] = document.get(field, 0) + increment
        document.update(update.get("$set", {}))
        return document.copy()

    async def insert_one(self, document: dict[str, Any]) -> None:
        unique_fields = {
            "countries": ("isoCode",),
            "customers": ("email", "passportNumber"),
        }.get(self.name, ())
        if any(
            existing.get("_id") == document.get("_id")
            or any(
                document.get(field) is not None
                and existing.get(field) == document.get(field)
                for field in unique_fields
            )
            for existing in self.documents
        ):
            raise DuplicateKeyError("duplicate key")
        self.documents.append(document.copy())

    async def replace_one(
        self,
        query: dict[str, Any],
        replacement: dict[str, Any],
        upsert: bool = False,
    ) -> SimpleNamespace:
        for index, document in enumerate(self.documents):
            if self._matches(document, query):
                self.documents[index] = replacement.copy()
                return SimpleNamespace(matched_count=1)
        if upsert:
            self.documents.append(replacement.copy())
            return SimpleNamespace(
                matched_count=0,
                upserted_id=replacement.get("_id"),
            )
        return SimpleNamespace(matched_count=0)

    async def delete_one(self, query: dict[str, Any]) -> SimpleNamespace:
        for index, document in enumerate(self.documents):
            if self._matches(document, query):
                self.documents.pop(index)
                return SimpleNamespace(deleted_count=1)
        return SimpleNamespace(deleted_count=0)

    async def update_one(
        self, query: dict[str, Any], update: dict[str, Any]
    ) -> SimpleNamespace:
        for document in self.documents:
            if self._matches(document, query):
                document.update(update.get("$set", {}))
                for field in update.get("$unset", {}):
                    document.pop(field, None)
                for field, value in update.get("$push", {}).items():
                    document.setdefault(field, []).append(value)
                return SimpleNamespace(matched_count=1)
        return SimpleNamespace(matched_count=0)


class FakeDatabase:
    def __init__(self) -> None:
        self.collections: dict[str, FakeCollection] = {}

    def __getitem__(self, name: str) -> FakeCollection:
        if name not in self.collections:
            self.collections[name] = FakeCollection(name)
        return self.collections[name]


def test_bank_statement_check_is_saved_when_ocr_job_completes(
    monkeypatch,
    temporary_model_dir: Path,
) -> None:
    class FakeResponse:
        def __init__(self, payload: dict[str, Any]) -> None:
            self.payload = payload

        def raise_for_status(self) -> None:
            pass

        def json(self) -> dict[str, Any]:
            return self.payload

    completed_job = {
        "job": {
            "id": "bank-statement-job",
            "status": "OCR_COMPLETED",
            "progressPercent": 100,
            "pagesProcessed": 1,
            "totalPages": 1,
            "result": {
                "fields": {
                    "bankName": "Example Bank",
                    "accountHolderName": "Sample Applicant",
                    "accountNumber": "123456789",
                    "openingBalance": 1000,
                    "closingBalance": 1200,
                    "currency": "USD",
                },
                "pages": [
                    {
                        "page": 1,
                        "text": "Bank statement",
                        "method": "ocr",
                        "boxes": [],
                    }
                ],
                "metrics": {"page_count": 1},
            },
        }
    }

    class FakeOCRClient:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args) -> None:
            return None

        async def post(self, *_args, **_kwargs) -> FakeResponse:
            return FakeResponse(completed_job)

        async def get(self, *_args, **_kwargs) -> FakeResponse:
            return FakeResponse(completed_job)

    monkeypatch.setattr(
        documents_api,
        "_PRIVATE_DIR",
        temporary_model_dir,
    )
    monkeypatch.setattr(
        documents_api.httpx,
        "AsyncClient",
        lambda **_kwargs: FakeOCRClient(),
    )
    stored_path = temporary_model_dir / "bank-statement.pdf"
    stored_path.write_bytes(b"%PDF-1.7\nsample")
    document = {
        "_id": "bank-document",
        "storagePath": str(stored_path),
        "fileName": "bank-statement.pdf",
        "requirementCode": "bank_statement",
        "applicationId": "application-1",
        "requirementId": "bank-requirement",
        "customerId": "customer-1",
    }
    database = FakeDatabase()
    database["documents"].documents.append(document.copy())
    database["visaapplications"].documents.append(
        {
            "_id": "application-1",
            "customerId": "customer-1",
            "requirementSnapshot": [
                {
                    "requirementId": "bank-requirement",
                    "code": "bank_statement",
                    "weight": 20,
                }
            ],
        }
    )
    database["customers"].documents.append(
        {"_id": "customer-1", "fullName": "Sample Applicant"}
    )

    asyncio.run(documents_api._process_document_ocr(document, database, 1))

    processed = database["documents"].documents[0]
    assert processed["ocrStatus"] == "OCR_COMPLETED"
    assert processed["bankStatementCheckPercent"] == 50
    assert len(processed["bankStatementMissingFields"]) == 6
    assert processed["status"] == "NEEDS_REVIEW"
    assert processed["automatedVerificationStatus"] == "NEEDS_REVIEW"
    assert processed["automatedVerification"]["authenticityVerified"] is False
    assert processed["automatedVerification"]["documentScore"] < 100


def test_passport_upload_does_not_start_ocr_or_persist_extracted_fields(
    monkeypatch,
    temporary_model_dir: Path,
) -> None:
    def unexpected_ocr_client(**_kwargs):
        pytest.fail("Passport evidence must not start OCR")

    monkeypatch.setattr(documents_api, "_PRIVATE_DIR", temporary_model_dir)
    monkeypatch.setattr(
        documents_api.httpx,
        "AsyncClient",
        unexpected_ocr_client,
    )
    stored_path = temporary_model_dir / "passport.jpg"
    stored_path.write_bytes(b"synthetic passport image")
    document = {
        "_id": "passport-document",
        "storagePath": str(stored_path),
        "fileName": "passport.jpg",
        "requirementCode": "passport",
        "applicationId": "application-1",
        "requirementId": "passport-requirement",
        "customerId": "customer-1",
    }
    database = FakeDatabase()
    database["documents"].documents.append(document.copy())

    asyncio.run(documents_api._process_document_ocr(document, database, 1))

    persisted = database["documents"].documents[0]
    assert persisted["status"] == "UPLOADED"
    assert persisted["ocrStatus"] == "NOT_REQUIRED"
    assert persisted["ocrPagesProcessed"] == 0
    assert "extractedFields" not in persisted
    assert "automatedVerification" not in persisted


def test_partial_bank_statement_pages_are_stored_without_a_final_score(
    monkeypatch,
    temporary_model_dir: Path,
) -> None:
    class FakeResponse:
        def raise_for_status(self) -> None:
            pass

        def json(self) -> dict[str, Any]:
            return {
                "job": {
                    "id": "partial-bank-statement-job",
                    "status": "OCR_PARTIAL",
                    "progressPercent": 100,
                    "pagesProcessed": 2,
                    "totalPages": 2,
                    "failedPages": [
                        {"page": 2, "error": "OCR timed out"}
                    ],
                    "message": "OCR partially completed. Failed page(s): 2.",
                    "error": {
                        "code": "OCR_PARTIAL",
                        "message": "OCR partially completed. Failed page(s): 2.",
                    },
                    "result": {
                        "status": "partial",
                        "fields": {
                            "bankName": "Example Bank",
                            "accountHolderName": "Sample Applicant",
                            "accountNumber": "123456789",
                            "openingBalance": 1000,
                            "closingBalance": 1200,
                            "currency": "USD",
                        },
                        "extracted_text": "--- PAGE 1 ---\nBank statement page one",
                        "failed_pages": [
                            {"page": 2, "error": "OCR timed out"}
                        ],
                        "pages": [
                            {
                                "page": 1,
                                "text": "Bank statement page one",
                                "method": "embedded_text",
                                "status": "OCR_COMPLETED",
                            },
                            {
                                "page": 2,
                                "text": "",
                                "method": "ocr",
                                "status": "OCR_FAILED",
                                "error": "OCR timed out",
                            },
                        ],
                        "metrics": {
                            "page_count": 2,
                            "pages_processed": 2,
                            "status": "OCR_PARTIAL",
                        },
                    },
                }
            }

    class FakeOCRClient:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args) -> None:
            return None

        async def post(self, *_args, **_kwargs) -> FakeResponse:
            return FakeResponse()

        async def get(self, *_args, **_kwargs) -> FakeResponse:
            return FakeResponse()

    monkeypatch.setattr(
        documents_api,
        "_PRIVATE_DIR",
        temporary_model_dir,
    )
    monkeypatch.setattr(
        documents_api.httpx,
        "AsyncClient",
        lambda **_kwargs: FakeOCRClient(),
    )
    stored_path = temporary_model_dir / "partial-bank-statement.pdf"
    stored_path.write_bytes(b"%PDF-1.7\nsample")
    document = {
        "_id": "partial-bank-document",
        "storagePath": str(stored_path),
        "fileName": "partial-bank-statement.pdf",
        "requirementCode": "bank_statement",
    }
    database = FakeDatabase()
    database["documents"].documents.append(document.copy())

    asyncio.run(documents_api._process_document_ocr(document, database, 1))

    processed = database["documents"].documents[0]
    assert processed["ocrStatus"] == "OCR_PARTIAL"
    assert processed["workflowStatus"] == "NEEDS_REVIEW"
    assert processed["ocrPagesProcessed"] == 2
    assert processed["ocrTotalPages"] == 2
    assert processed["ocrFailedPages"] == [
        {"page": 2, "error": "OCR timed out"}
    ]
    assert "Bank statement page one" in processed["ocrText"]
    assert processed["bankStatementCheckPercent"] is None
    assert processed["bankStatementMissingFields"] == []


def test_ordinary_document_does_not_start_ocr_that_could_timeout(
    monkeypatch,
    temporary_model_dir: Path,
) -> None:
    class TimeoutOCRClient:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args) -> None:
            return None

        async def post(self, *_args, **_kwargs):
            raise documents_api.httpx.TimeoutException("OCR request timed out")

    monkeypatch.setattr(documents_api, "_PRIVATE_DIR", temporary_model_dir)
    monkeypatch.setattr(
        documents_api.httpx,
        "AsyncClient",
        lambda **_kwargs: TimeoutOCRClient(),
    )
    stored_path = temporary_model_dir / "passport.pdf"
    stored_path.write_bytes(b"%PDF-1.7\nsample")
    document = {
        "_id": "timeout-document",
        "storagePath": str(stored_path),
        "fileName": "passport.pdf",
        "requirementCode": "passport",
        "applicationId": "timeout-application",
    }
    database = FakeDatabase()
    database["documents"].documents.append(document.copy())

    asyncio.run(documents_api._process_document_ocr(document, database, 1))

    processed = database["documents"].documents[0]
    assert processed["ocrStatus"] == "NOT_REQUIRED"
    assert processed["status"] == "UPLOADED"
    assert "ocrError" not in processed
    assert "ocrLeaseOwner" not in processed


def test_active_ocr_lease_prevents_duplicate_document_processing(monkeypatch) -> None:
    async def unexpected_client(**_kwargs):
        pytest.fail("A leased document must not start a second OCR request")

    monkeypatch.setattr(
        documents_api.httpx,
        "AsyncClient",
        unexpected_client,
    )
    document = {
        "_id": "leased-document",
        "ocrLeaseOwner": "active-worker",
        "ocrLeaseExpiresAt": datetime.now(timezone.utc) + timedelta(minutes=5),
    }
    database = FakeDatabase()
    database["documents"].documents.append(document.copy())

    asyncio.run(documents_api._process_document_ocr(document, database, 1))

    assert database["documents"].documents[0]["ocrLeaseOwner"] == "active-worker"


class FakeMongoClient:
    def __init__(self) -> None:
        self.database = FakeDatabase()
        self.admin = SimpleNamespace(command=self._ping)

    async def _ping(self, _command: str) -> dict[str, int]:
        return {"ok": 1}

    def get_database(self, _database_name: str) -> FakeDatabase:
        return self.database

    async def close(self) -> None:
        pass


@pytest.fixture
def entity_client(monkeypatch) -> Iterator[tuple[TestClient, FakeDatabase]]:
    mongo_client = FakeMongoClient()
    mongo_client.database["users"].documents.append(
        {
            "_id": "test-user",
            "name": "Test Auth User",
            "email": "test@example.com",
            "role": "ADMIN",
            "status": "ACTIVE",
            "isActive": True,
        }
    )
    mongo_client.database["user_sessions"].documents.append(
        {
            "userId": "test-user",
            "sessionId": "test-active-session",
            "status": "online",
            "lastHeartbeatAt": datetime.now(timezone.utc),
            "logoutAt": None,
        }
    )
    monkeypatch.setattr(main, "create_mongo_client", lambda: mongo_client)
    monkeypatch.setattr(
        dependencies,
        "settings",
        dependencies.settings.__class__(
            **{
                **dependencies.settings.__dict__,
                "jwt_secret": TEST_JWT_SECRET,
            }
        ),
    )
    with TestClient(main.app) as client:
        yield client, mongo_client.database


@pytest.fixture
def temporary_model_dir() -> Iterator[Path]:
    with tempfile.TemporaryDirectory(
        prefix=".test-model-storage-",
        dir=Path(__file__).resolve().parent,
    ) as directory:
        yield Path(directory)


@pytest.fixture
def temporary_receipt_dir() -> Iterator[Path]:
    with tempfile.TemporaryDirectory(
        prefix=".test-receipts-",
        dir=Path(__file__).resolve().parent,
    ) as directory:
        yield Path(directory)


def _headers(role: str) -> dict[str, str]:
    token = jwt.encode(
        {
            "id": "test-user",
            "email": "test@example.com",
            "role": role,
            "sid": "test-active-session",
            "exp": datetime.now(timezone.utc) + timedelta(minutes=5),
        },
        TEST_JWT_SECRET,
        algorithm="HS256",
    )
    return {"Authorization": f"Bearer {token}"}


def test_applicant_profile_photos_are_stored_and_retrieved_per_customer(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    applicant_ids = ["photo-applicant-one", "photo-applicant-two"]
    database["customers"].documents.extend(
        {"_id": applicant_id, "fullName": applicant_id}
        for applicant_id in applicant_ids
    )
    headers = _headers("STAFF")

    missing_response = client.get(
        f"/api/customers/{applicant_ids[0]}/photo",
        headers=headers,
    )
    assert missing_response.status_code == 404

    uploaded_photos = []
    for applicant_id, color in zip(
        applicant_ids,
        [(220, 30, 40), (20, 70, 220)],
    ):
        image_buffer = BytesIO()
        Image.new("RGB", (4, 4), color).save(image_buffer, format="PNG")
        upload_response = client.post(
            f"/api/customers/{applicant_id}/photo",
            files={
                "file": (
                    "profile.png",
                    image_buffer.getvalue(),
                    "image/png",
                )
            },
            headers=headers,
        )
        assert upload_response.status_code == 200
        assert upload_response.json()["hasPhoto"] is True
        uploaded_photos.append(
            client.get(
                f"/api/customers/{applicant_id}/photo",
                headers=headers,
            )
        )

    assert all(response.status_code == 200 for response in uploaded_photos)
    assert all(
        response.headers["content-type"] == "image/jpeg"
        for response in uploaded_photos
    )
    assert uploaded_photos[0].content != uploaded_photos[1].content
    assert all(customer["hasPhoto"] for customer in database["customers"].documents)


def test_country_routes_enforce_admin_and_preserve_use_restrictions(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    payload = {"name": "  Japan ", "isoCode": "jp", "nationality": "jpn"}

    denied = client.post(
        "/api/countries", json=payload, headers=_headers("STAFF")
    )
    assert denied.status_code == 403

    created = client.post("/api/countries", json=payload, headers=_headers("ADMIN"))
    assert created.status_code == 201
    country = created.json()["country"]
    assert country["name"] == "Japan"
    assert country["isoCode"] == "JP"
    assert country["nationality"] == "JPN"
    assert country["active"] is True

    duplicate = client.post(
        "/api/countries",
        json={"name": "Japan Duplicate", "isoCode": "JP"},
        headers=_headers("ADMIN"),
    )
    assert duplicate.status_code == 409

    database["visatypes"].documents.append(
        {"_id": ObjectId(), "countryId": ObjectId(country["_id"])}
    )
    deleted = client.delete(
        f"/api/countries/{country['_id']}", headers=_headers("ADMIN")
    )
    assert deleted.status_code == 200
    assert deleted.json()["message"] == "Country is in use and has been deactivated"
    assert database["countries"].documents[0]["active"] is False


def test_customer_routes_validate_duplicates_updates_and_references(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    headers = _headers("STAFF")
    invalid = client.post(
        "/api/customers",
        json={"fullName": "Test", "email": "not-an-email"},
        headers=headers,
    )
    assert invalid.status_code == 400
    assert invalid.json() == {"message": "Customer email address is invalid"}

    created = client.post(
        "/api/customers",
        json={
            "fullName": "Test Customer",
            "email": "test@example.com",
            "passportNumber": "P123456",
        },
        headers=headers,
    )
    assert created.status_code == 201
    customer = created.json()["customer"]
    assert customer["email"] == "test@example.com"

    duplicate = client.post(
        "/api/customers",
        json={"fullName": "Duplicate", "email": " TEST@example.com "},
        headers=headers,
    )
    assert duplicate.status_code == 409

    updated = client.put(
        f"/api/customers/{customer['_id']}",
        json={"fullName": "Updated Customer"},
        headers=headers,
    )
    assert updated.status_code == 200
    assert updated.json()["customer"]["fullName"] == "Updated Customer"

    database["visaapplications"].documents.append(
        {"_id": "app-1", "customer": customer["_id"]}
    )
    retained = client.delete(
        f"/api/customers/{customer['_id']}", headers=headers
    )
    assert retained.status_code == 409
    assert database["customers"].documents


def test_customer_boolean_profile_values_are_normalized_and_validated(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    headers = _headers("STAFF")

    created = client.post(
        "/api/customers",
        json={
            "fullName": "Boolean Customer",
            "passportNumber": "BOOL123",
            "hasOverstayHistory": "false",
            "proofOfTiesToCambodia": "TRUE",
        },
        headers=headers,
    )

    assert created.status_code == 201
    assert created.json()["customer"]["hasOverstayHistory"] is False
    assert created.json()["customer"]["proofOfTiesToCambodia"] is True
    assert database["customers"].documents[0]["hasOverstayHistory"] is False

    invalid = client.put(
        f"/api/customers/{created.json()['customer']['_id']}",
        json={"hasOverstayHistory": "sometimes"},
        headers=headers,
    )
    assert invalid.status_code == 400
    assert invalid.json()["message"] == "hasOverstayHistory must be true or false"


def test_business_routes_register_static_application_path_before_id_route(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client

    unauthorized = client.get("/api/visa-types/applications")
    assert unauthorized.status_code == 401

    visa_type_id = ObjectId()
    database["visatypes"].documents.append(
        {"_id": visa_type_id, "name": "Test visa", "active": True}
    )
    visa_type = client.get(
        f"/api/visa-types/{visa_type_id}",
        headers=_headers("STAFF"),
    )
    assert visa_type.status_code == 200
    assert visa_type.json()["visaType"]["_id"] == str(visa_type_id)

    customer_visa_type = client.get(
        f"/api/visa-types/{visa_type_id}",
        headers=_headers("STAFF"),
    )
    assert customer_visa_type.status_code == 200

    denied_update = client.put(
        f"/api/visa-types/{visa_type_id}",
        json={"name": "Unauthorized change"},
        headers=_headers("STAFF"),
    )
    assert denied_update.status_code == 403
    assert database["visatypes"].documents[0]["name"] == "Test visa"

    applications = client.get(
        "/api/visa-types/applications",
        headers=_headers("STAFF"),
    )
    assert applications.status_code == 200
    assert applications.json() == {"applications": [], "count": 0}

    requirements = client.get(
        "/api/requirements?includeArchived=true",
        headers=_headers("STAFF"),
    )
    assert requirements.status_code == 200
    assert requirements.json()["count"] == 0


def test_visa_type_create_and_update_preserve_the_previewed_code(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, _database = entity_client
    headers = _headers("ADMIN")
    country_response = client.post(
        "/api/countries",
        json={"name": "Australia", "isoCode": "AU", "nationality": "AUS"},
        headers=headers,
    )
    assert country_response.status_code == 201
    country_id = country_response.json()["country"]["_id"]
    visa_codes = [
        "VISA-AU1 TOU (TS) | DIS-DIS-3M|E|KHM",
        "VISA-AU1|TOU|KHM",
        "VISA-TOURIST-001|KHM",
    ]
    visa_code = visa_codes[0]
    payload = {
        "name": "Australia Tourist Visa",
        "visa_type": "FOREIGN_VISA",
        "countryId": country_id,
        "category": "Tourist",
        "entryType": "Single",
        "validity": "90 Days",
        "allowedStayDays": 15,
        "visaFormat": "E",
        "visaClass": "E",
        "applicantNationality": "KHM",
        "destination": "Australia",
        "visaTypeCode": f"  {visa_code}  ",
    }

    created = client.post("/api/visa-types", json=payload, headers=headers)
    assert created.status_code == 201
    visa_id = created.json()["visaType"]["_id"]
    assert created.json()["visaType"]["visaTypeCode"] == visa_code
    assert str(created.json()["visaType"]["countryId"]) == country_id
    assert created.json()["visaType"]["visa_type"] == "FOREIGN_VISA"
    assert created.json()["visaType"]["destination"] == "Australia"
    assert created.json()["visaType"]["category"] == "Tourist"
    assert created.json()["visaType"]["visaFormat"] == "E"
    retrieved = client.get(f"/api/visa-types/{visa_id}", headers=headers)
    assert retrieved.status_code == 200
    assert retrieved.json()["visaType"]["visaTypeCode"] == visa_code
    assert retrieved.json()["visaType"]["destination"] == "Australia"
    assert retrieved.json()["visaType"]["category"] == "Tourist"
    assert retrieved.json()["visaType"]["visaFormat"] == "E"
    searched = client.get(
        "/api/visa-types",
        params={"search": "DIS-DIS-3M|E|KHM"},
        headers=headers,
    )
    assert [visa["visaTypeCode"] for visa in searched.json()["visaTypes"]] == [
        visa_code
    ]

    mismatched_country = client.post(
        "/api/countries",
        json={"name": "United States", "isoCode": "US", "nationality": "USA"},
        headers=headers,
    ).json()["country"]
    rejected_mismatch = client.post(
        "/api/visa-types",
        json={
            **payload,
            "name": "Mismatched Country Visa",
            "visaTypeCode": "VISA-US",
        },
        headers=headers,
    )
    assert rejected_mismatch.status_code == 400
    assert "identifies US" in rejected_mismatch.json()["message"]
    rejected_edit = client.put(
        f"/api/visa-types/{visa_id}",
        json={"countryId": country_id, "visaTypeCode": "VISA-US"},
        headers=headers,
    )
    assert rejected_edit.status_code == 400

    duplicate_create = client.post(
        "/api/visa-types",
        json={**payload, "visaTypeCode": visa_code.lower()},
        headers=headers,
    )
    assert duplicate_create.status_code == 409

    other_payload = {
        **payload,
        "visa_type": "KHMER_VISA",
        "visaTypeCode": visa_codes[1],
    }
    other = client.post("/api/visa-types", json=other_payload, headers=headers)
    assert other.status_code == 201
    assert other.json()["visaType"]["visaTypeCode"] == visa_codes[1]
    assert other.json()["visaType"]["visa_type"] == "KHMER_VISA"
    third_payload = {
        **payload,
        "name": "Australia Tourist Code",
        "visaTypeCode": visa_codes[2],
    }
    third = client.post(
        "/api/visa-types", json=third_payload, headers=headers
    )
    assert third.status_code == 201
    assert third.json()["visaType"]["visaTypeCode"] == visa_codes[2]
    assert (
        client.get(
            "/api/visa-types",
            params={"search": "TOURIST-001|KHM"},
            headers=headers,
        )
        .json()["visaTypes"][0]["visaTypeCode"]
        == visa_codes[2]
    )
    filtered = client.get(
        "/api/visa-types",
        params={"visa_type": "KHMER_VISA"},
        headers=headers,
    )
    assert [visa["_id"] for visa in filtered.json()["visaTypes"]] == [
        other.json()["visaType"]["_id"]
    ]
    foreign_filtered = client.get(
        "/api/visa-types",
        params={"visa_type": "FOREIGN_VISA"},
        headers=headers,
    )
    assert [
        visa["_id"] for visa in foreign_filtered.json()["visaTypes"]
    ] == [visa_id, third.json()["visaType"]["_id"]]
    all_types = client.get("/api/visa-types", headers=headers).json()["visaTypes"]
    assert {visa["visa_type"] for visa in all_types} == {
        "FOREIGN_VISA",
        "KHMER_VISA",
    }
    assert {visa["visaTypeCode"] for visa in all_types} == set(visa_codes)

    long_code = f"VISA-{'X' * 101}"
    long_code_response = client.post(
        "/api/visa-types",
        json={
            **payload,
            "name": "Long Custom Code Visa",
            "visaTypeCode": long_code,
        },
        headers=headers,
    )
    assert long_code_response.status_code == 201
    assert (
        client.get(
            f"/api/visa-types/{long_code_response.json()['visaType']['_id']}",
            headers=headers,
        ).json()["visaType"]["visaTypeCode"]
        == long_code
    )
    duplicate_code = client.put(
        f"/api/visa-types/{visa_id}",
        json={**payload, "visaTypeCode": other_payload["visaTypeCode"]},
        headers=headers,
    )
    assert duplicate_code.status_code == 409

    updated_code = "visa-au1 tou (ts) | dis-dis-3m|e|khm"
    updated = client.put(
        f"/api/visa-types/{visa_id}",
        json={**payload, "visaTypeCode": updated_code},
        headers=headers,
    )
    assert updated.status_code == 200
    assert updated.json()["visaType"]["visaTypeCode"] == updated_code
    assert updated.json()["visaType"]["visa_type"] == "FOREIGN_VISA"

    thailand = client.post(
        "/api/countries",
        json={"name": "Thailand", "isoCode": "TH", "nationality": "THA"},
        headers=headers,
    ).json()["country"]
    country_updated = client.put(
        f"/api/visa-types/{visa_id}",
        json={"countryId": thailand["_id"]},
        headers=headers,
    )
    assert country_updated.status_code == 400
    assert "identifies AU" in country_updated.json()["message"]
    invalid_type = client.put(
        f"/api/visa-types/{visa_id}",
        json={"visa_type": "DOMESTIC_VISA"},
        headers=headers,
    )
    assert invalid_type.status_code == 400
    empty_code = client.put(
        f"/api/visa-types/{visa_id}",
        json={"visaTypeCode": " \t "},
        headers=headers,
    )
    assert empty_code.status_code == 400
    assert empty_code.json()["message"] == "VISA code is required"

    missing_type = client.post(
        "/api/visa-types",
        json={key: value for key, value in payload.items() if key != "visa_type"},
        headers=headers,
    )
    assert missing_type.status_code == 400


def test_pipe_visa_configuration_round_trips_create_and_edit(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, _database = entity_client
    headers = _headers("ADMIN")
    country = client.post(
        "/api/countries",
        json={"name": "Uzbekistan", "isoCode": "UZ", "nationality": "UZB"},
        headers=headers,
    ).json()["country"]
    payload = {
        "name": "Uzbekistan Tourist Visa",
        "visa_type": "KHMER_VISA",
        "countryId": country["_id"],
        "category": "Tourist",
        "entryType": "Multiple",
        "allowedStayType": "FIXED",
        "durationType": "FIXED",
        "validity": "90 Days",
        "validityDays": 90,
        "allowedStayDays": 30,
        "visaFormat": "E",
        "visaClass": "E",
        "applicantNationality": "KHM",
        "visaTypeCode": "VISA-UZ | TOU | MUL-V90-30D | E | KHM",
    }

    invalid_duration_type = client.post(
        "/api/visa-types",
        json={**payload, "durationType": "UNKNOWN"},
        headers=headers,
    )
    assert invalid_duration_type.status_code == 400
    invalid_stay_type = client.post(
        "/api/visa-types",
        json={**payload, "allowedStayType": "UNKNOWN"},
        headers=headers,
    )
    assert invalid_stay_type.status_code == 400

    created = client.post("/api/visa-types", json=payload, headers=headers)
    assert created.status_code == 201
    visa_id = created.json()["visaType"]["_id"]
    assert created.json()["visaType"]["category"] == "Tourist"
    assert created.json()["visaType"]["entryType"] == "Multiple"
    assert created.json()["visaType"]["allowedStayType"] == "FIXED"
    assert created.json()["visaType"]["durationType"] == "FIXED"
    assert created.json()["visaType"]["validity"] == "90 Days"
    assert created.json()["visaType"]["allowedStayDays"] == 30
    assert created.json()["visaType"]["visaFormat"] == "E"
    assert created.json()["visaType"]["applicantNationality"] == "KHM"

    updated_payload = {
        **payload,
        "entryType": "Single",
        "allowedStayDays": 15,
        "visaFormat": "S",
        "visaClass": "S",
        "visaTypeCode": "VISA-UZ | TOU | SIN-V90-15D | S | KHM",
    }
    updated = client.put(
        f"/api/visa-types/{visa_id}",
        json=updated_payload,
        headers=headers,
    )
    assert updated.status_code == 200
    reloaded = client.get(f"/api/visa-types/{visa_id}", headers=headers)
    assert reloaded.status_code == 200
    saved = reloaded.json()["visaType"]
    assert saved["category"] == "Tourist"
    assert saved["entryType"] == "Single"
    assert saved["validity"] == "90 Days"
    assert saved["allowedStayDays"] == 15
    assert saved["visaFormat"] == "S"
    assert saved["applicantNationality"] == "KHM"
    assert saved["visaTypeCode"] == (
        "VISA-UZ | TOU | SIN-V90D-15D | S | KHM"
    )

    discretionary_payload = {
        **payload,
        "entryType": "Double",
        "allowedStayType": "FIXED",
        "durationType": "DISCRETIONARY",
        "validity": "As determined by Embassy",
        "validityDays": None,
        "allowedStayDays": 30,
        "visaTypeCode": "VISA-UZ | TOU | DOU-DIS-30D | E | KHM",
    }
    discretionary_update = client.put(
        f"/api/visa-types/{visa_id}",
        json=discretionary_payload,
        headers=headers,
    )
    assert discretionary_update.status_code == 200
    discretionary_reload = client.get(
        f"/api/visa-types/{visa_id}",
        headers=headers,
    )
    assert discretionary_reload.status_code == 200
    discretionary_saved = discretionary_reload.json()["visaType"]
    assert discretionary_saved["entryType"] == "Double"
    assert discretionary_saved["allowedStayType"] == "FIXED"
    assert discretionary_saved["durationType"] == "DISCRETIONARY"
    assert discretionary_saved["validity"] == "As determined by Embassy"
    assert discretionary_saved["validityDays"] is None
    assert discretionary_saved["allowedStayDays"] == 30
    assert (
        discretionary_saved["visaTypeCode"]
        == discretionary_payload["visaTypeCode"]
    )

    all_discretionary_payload = {
        **discretionary_payload,
        "entryType": "As determined by Embassy",
        "allowedStayType": "DISCRETIONARY",
        "allowedStayDays": None,
        "visaTypeCode": "VISA-UZ | TOU | DIS-DIS-DIS | E | KHM",
    }
    all_discretionary_update = client.put(
        f"/api/visa-types/{visa_id}",
        json=all_discretionary_payload,
        headers=headers,
    )
    assert all_discretionary_update.status_code == 200
    all_discretionary_reload = client.get(
        f"/api/visa-types/{visa_id}",
        headers=headers,
    )
    assert all_discretionary_reload.status_code == 200
    all_discretionary_saved = all_discretionary_reload.json()["visaType"]
    assert all_discretionary_saved["entryType"] == "As determined by Embassy"
    assert all_discretionary_saved["allowedStayType"] == "DISCRETIONARY"
    assert all_discretionary_saved["allowedStayDays"] is None
    assert (
        all_discretionary_saved["visaTypeCode"]
        == all_discretionary_payload["visaTypeCode"]
    )


def test_flexible_visa_code_separators_round_trip_create_and_edit(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, _database = entity_client
    headers = _headers("ADMIN")
    country = client.post(
        "/api/countries",
        json={"name": "Hong Kong", "isoCode": "HK", "nationality": "HKG"},
        headers=headers,
    ).json()["country"]
    codes = [
        "VISA-HK / TOU / SIN / V90D / 30D / E / KHM",
        "VISA-HK, TOU, SIN, V90D, 30D, E, KHM",
        "VISA-HK; TOU; SIN; V90D; 30D; E; KHM",
        "VISA-HK TOU SIN V90D 30D E KHM",
        "VISA-HK|TOU|SIN-V90D-30D|E|KHM",
        "VISA-HK-TOU-SIN-V90D-30D-E-KHM",
    ]
    canonical = "VISA-HK | TOU | SIN-V90D-30D | E | KHM"
    payload = {
        "name": "Hong Kong Tourist Visa",
        "visa_type": "FOREIGN_VISA",
        "countryId": country["_id"],
        "destination": country["name"],
        "category": "Tourist",
        "entryType": "Single",
        "durationType": "FIXED",
        "validity": "90 Days",
        "validityDays": 90,
        "allowedStayType": "FIXED",
        "allowedStayDays": 30,
        "visaFormat": "E",
        "visaClass": "E",
        "applicantNationality": "KHM",
        "visaTypeCode": codes[0],
    }

    created = client.post("/api/visa-types", json=payload, headers=headers)
    assert created.status_code == 201
    visa_id = created.json()["visaType"]["_id"]
    assert created.json()["visaType"]["visaTypeCode"] == canonical

    for code in codes[1:]:
        updated = client.put(
            f"/api/visa-types/{visa_id}",
            json={"visaTypeCode": code},
            headers=headers,
        )
        assert updated.status_code == 200
        assert updated.json()["visaType"]["visaTypeCode"] == canonical
        reloaded = client.get(f"/api/visa-types/{visa_id}", headers=headers)
        assert reloaded.status_code == 200
        assert reloaded.json()["visaType"]["visaTypeCode"] == canonical

    invalid = client.put(
        f"/api/visa-types/{visa_id}",
        json={
            "visaTypeCode": "VISA-HK / TOU / BAD / V90D / 30D / E / KHM",
        },
        headers=headers,
    )
    assert invalid.status_code == 400
    assert "entryType segment" in invalid.json()["message"]


def test_365_day_visa_code_passes_save_validation_and_is_canonicalized(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, _database = entity_client
    headers = _headers("ADMIN")
    country = client.post(
        "/api/countries",
        json={"name": "China", "isoCode": "CN", "nationality": "CHN"},
        headers=headers,
    ).json()["country"]
    requirements = [
        {
            "name": "Applicant Photo",
            "code": "applicant_photo",
            "category": "personal",
            "required": True,
            "acceptedFormats": ["jpg", "jpeg", "png"],
            "maxFileSize": 5_000_000,
            "status": "ACTIVE",
            "weight": 100,
            "displayOrder": 0,
        }
    ]
    payload = {
        "name": "China Tourist Visa",
        "visa_type": "FOREIGN_VISA",
        "countryId": country["_id"],
        "destination": "China",
        "category": "Tourist",
        "entryType": "Multiple",
        "durationType": "FIXED",
        "validity": "1 Year",
        "validityDays": 365,
        "allowedStayType": "DISCRETIONARY",
        "visaFormat": "S",
        "visaClass": "S",
        "applicantNationality": "KHM",
        "visaTypeCode": "VISA-CN | TOU | MUL-V365D-DIS | S | KHM",
        "requirements": requirements,
    }

    created = client.post(
        "/api/visa-types/with-requirements",
        json=payload,
        headers=headers,
    )
    assert created.status_code == 201
    visa_id = created.json()["visaType"]["_id"]
    canonical = "VISA-CN | TOU | MUL-V1Y-DIS | S | KHM"
    assert created.json()["visaType"]["visaTypeCode"] == canonical
    assert created.json()["visaType"]["validity"] == "1 Year"
    assert created.json()["visaType"]["validityDays"] == 365

    updated = client.put(
        f"/api/visa-types/{visa_id}",
        json={
            "visaTypeCode": "visa-cn/tou/mul/v365 days/dis/s/khm",
        },
        headers=headers,
    )
    assert updated.status_code == 200
    assert updated.json()["visaType"]["visaTypeCode"] == canonical

    invalid = client.put(
        f"/api/visa-types/{visa_id}",
        json={"visaTypeCode": "VISA-CN | TOU | MUL-V12M-DIS | S | KHM"},
        headers=headers,
    )
    assert invalid.status_code == 400
    assert "V1Y" in invalid.json()["message"]


def test_spaced_business_subcode_passes_visa_save_validation(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, _database = entity_client
    headers = _headers("ADMIN")
    country = client.post(
        "/api/countries",
        json={"name": "Cambodia", "isoCode": "KH", "nationality": "KHM"},
        headers=headers,
    ).json()["country"]
    requirements = [
        {
            "name": "Applicant Photo",
            "code": "applicant_photo",
            "category": "personal",
            "required": True,
            "acceptedFormats": ["jpg", "jpeg", "png"],
            "maxFileSize": 5_000_000,
            "status": "ACTIVE",
            "weight": 100,
            "displayOrder": 0,
        }
    ]
    payload = {
        "name": "Cambodia Business Visa",
        "visa_type": "FOREIGN_VISA",
        "countryId": country["_id"],
        "destination": "Cambodia",
        "category": "Business",
        "entryType": "Single",
        "durationType": "FIXED",
        "validity": "90 Days",
        "validityDays": 90,
        "allowedStayType": "FIXED",
        "allowedStayDays": 30,
        "visaFormat": "E",
        "visaClass": "E",
        "applicantNationality": "FOR",
        "visaTypeCode": "VISA-KH | BUS (E) | SIN-V90D-30D | E | FOR",
        "requirements": requirements,
    }

    created = client.post(
        "/api/visa-types/with-requirements",
        json=payload,
        headers=headers,
    )
    assert created.status_code == 201
    visa_id = created.json()["visaType"]["_id"]
    canonical = "VISA-KH | BUS (E) | SIN-V90D-30D | E | FOR"
    assert created.json()["visaType"]["visaTypeCode"] == canonical

    updated = client.put(
        f"/api/visa-types/{visa_id}",
        json={
            "visaTypeCode": "visa-kh / bus / (E) / sin-v90d-30d / e / for",
        },
        headers=headers,
    )
    assert updated.status_code == 200
    assert updated.json()["visaType"]["visaTypeCode"] == canonical

    malformed = client.put(
        f"/api/visa-types/{visa_id}",
        json={
            "visaTypeCode": (
                "VISA-KH | BUS (E) | SIN-V90D-30D | E | FOR | EXTRA"
            ),
        },
        headers=headers,
    )
    assert malformed.status_code == 400
    assert "codeFormat segment" in malformed.json()["message"]


def test_custom_purpose_subcode_round_trips_create_reload_and_edit(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, _database = entity_client
    headers = _headers("ADMIN")
    country = client.post(
        "/api/countries",
        json={"name": "Australia", "isoCode": "AU", "nationality": "AUS"},
        headers=headers,
    ).json()["country"]
    requirements = [
        {
            "name": "Applicant Photo",
            "code": "applicant_photo",
            "category": "personal",
            "required": True,
            "acceptedFormats": ["jpg", "jpeg", "png"],
            "maxFileSize": 5_000_000,
            "status": "ACTIVE",
            "weight": 100,
            "displayOrder": 0,
        }
    ]
    payload = {
        "name": "Australia Tourist Visa",
        "visa_type": "FOREIGN_VISA",
        "countryId": country["_id"],
        "category": "Tourist",
        "entryType": "Single",
        "durationType": "FIXED",
        "validity": "90 Days",
        "validityDays": 90,
        "allowedStayType": "FIXED",
        "allowedStayDays": 60,
        "visaFormat": "E",
        "visaClass": "E",
        "applicantNationality": "FOR",
        "visaTypeCode": "VISA-AU | TOU (TS) | SIN-V90D-60D | E | FOR",
        "requirements": requirements,
    }

    created = client.post(
        "/api/visa-types/with-requirements",
        json=payload,
        headers=headers,
    )
    assert created.status_code == 201
    visa_id = created.json()["visaType"]["_id"]
    canonical = "VISA-AU | TOU (TS) | SIN-V90D-60D | E | FOR"
    assert created.json()["visaType"]["category"] == "Tourist"
    assert created.json()["visaType"]["visaTypeCode"] == canonical

    reloaded = client.get(f"/api/visa-types/{visa_id}", headers=headers)
    assert reloaded.status_code == 200
    assert reloaded.json()["visaType"]["visaTypeCode"] == canonical

    updated = client.put(
        f"/api/visa-types/{visa_id}/requirements",
        json={
            "name": payload["name"],
            "countryId": country["_id"],
            "category": payload["category"],
            "visaTypeCode": "VISA-AU | TOU (BUS7) | SIN-V90D-60D | E | FOR",
            "requirements": requirements,
        },
        headers=headers,
    )
    assert updated.status_code == 200
    assert updated.json()["visaType"]["visaTypeCode"] == (
        "VISA-AU | TOU (BUS7) | SIN-V90D-60D | E | FOR"
    )
    assert updated.json()["requirements"][0]["weight"] == 100

    edited_reload = client.get(f"/api/visa-types/{visa_id}", headers=headers)
    assert edited_reload.status_code == 200
    assert edited_reload.json()["visaType"]["category"] == "Tourist"
    assert edited_reload.json()["visaType"]["visaTypeCode"] == (
        "VISA-AU | TOU (BUS7) | SIN-V90D-60D | E | FOR"
    )


@pytest.mark.parametrize(
    ("country_name", "iso_code", "nationality"),
    [
        ("India", "IN", "IND"),
        ("Indonesia", "ID", "IDN"),
    ],
)
def test_india_and_indonesia_foreign_visa_save_and_reload(
    entity_client: tuple[TestClient, FakeDatabase],
    country_name: str,
    iso_code: str,
    nationality: str,
) -> None:
    client, _database = entity_client
    headers = _headers("ADMIN")
    country_response = client.post(
        "/api/countries",
        json={
            "name": country_name,
            "isoCode": iso_code,
            "nationality": nationality,
            "flag": iso_code,
        },
        headers=headers,
    )
    assert country_response.status_code == 201
    country = country_response.json()["country"]
    visa_code = f"VISA-{iso_code} | TOU | SIN-V90D-30D | E | FOR"
    payload = {
        "name": f"{country_name} Tourist Visa",
        "visa_type": "FOREIGN_VISA",
        "countryId": country["_id"],
        "category": "Tourist",
        "entryType": "Single",
        "durationType": "FIXED",
        "validity": "90 Days",
        "validityDays": 90,
        "allowedStayType": "FIXED",
        "allowedStayDays": 30,
        "allowedStayMonths": None,
        "visaFormat": "E",
        "visaClass": "E",
        "applicantNationality": "FOR",
        "visaTypeCode": visa_code,
    }

    created = client.post("/api/visa-types", json=payload, headers=headers)
    assert created.status_code == 201, created.json()
    visa_id = created.json()["visaType"]["_id"]
    reloaded = client.get(f"/api/visa-types/{visa_id}", headers=headers)

    assert reloaded.status_code == 200
    saved = reloaded.json()["visaType"]
    assert saved["countryId"] == country["_id"]
    assert saved["destination"] == country_name
    assert saved["visaTypeCode"] == visa_code
    assert saved["allowedStayValue"] == 30
    assert saved["allowedStayUnit"] == "D"
    assert saved["allowedStayCode"] == "30D"


def test_visa_year_duration_and_month_stay_round_trip(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, _database = entity_client
    headers = _headers("ADMIN")
    country_response = client.post(
        "/api/countries",
        json={"name": "United Kingdom", "isoCode": "GB", "nationality": "GBR"},
        headers=headers,
    )
    assert country_response.status_code == 201
    country = country_response.json()["country"]
    payload = {
        "name": "United Kingdom Tourist Visa",
        "visa_type": "KHMER_VISA",
        "countryId": country["_id"],
        "category": "Tourist",
        "entryType": "Multiple",
        "durationType": "FIXED",
        "validity": "10 Years",
        "validityDays": 3650,
        "allowedStayType": "FIXED",
        "allowedStayDays": None,
        "allowedStayMonths": 6,
        "visaFormat": "E",
        "visaClass": "E",
        "applicantNationality": "KHM",
        "visaTypeCode": "VISA-UK | TOU | MUL - V10Y - 6M | E | KHM",
    }

    legacy_payload = {
        key: value for key, value in payload.items() if key != "visaTypeCode"
    }
    invalid_month_stay = client.post(
        "/api/visa-types",
        json={**legacy_payload, "allowedStayMonths": 0},
        headers=headers,
    )
    assert invalid_month_stay.status_code == 400
    invalid_negative_month_stay = client.post(
        "/api/visa-types",
        json={**legacy_payload, "allowedStayMonths": -1},
        headers=headers,
    )
    assert invalid_negative_month_stay.status_code == 400
    assert (
        invalid_negative_month_stay.json()["message"]
        == "allowedStayMonths must be a positive integer"
    )

    created = client.post("/api/visa-types", json=payload, headers=headers)
    assert created.status_code == 201
    visa_id = created.json()["visaType"]["_id"]
    created_saved = created.json()["visaType"]
    assert created_saved["validity"] == "10 Years"
    assert created_saved["validityDays"] == 3650
    assert created_saved["allowedStayDays"] is None
    assert created_saved["allowedStayMonths"] == 6

    edited_payload = {
        **payload,
        "validity": "5 Years",
        "validityDays": 1825,
        "allowedStayMonths": 3,
        "visaTypeCode": "VISA-UK | TOU | MUL-V5Y-3M | S | KHM",
        "visaFormat": "S",
        "visaClass": "S",
    }
    edited = client.put(
        f"/api/visa-types/{visa_id}",
        json=edited_payload,
        headers=headers,
    )
    assert edited.status_code == 200
    reloaded = client.get(f"/api/visa-types/{visa_id}", headers=headers)
    assert reloaded.status_code == 200
    saved = reloaded.json()["visaType"]
    assert saved["validity"] == "5 Years"
    assert saved["validityDays"] == 1825
    assert saved["allowedStayDays"] is None
    assert saved["allowedStayMonths"] == 3
    assert saved["visaFormat"] == "S"
    assert saved["visaTypeCode"] == edited_payload["visaTypeCode"]

    for months in (1, 2):
        month_code = f"VISA-UK | TOU | MUL-V10Y-{months}M | E | KHM"
        month_payload = {
            **payload,
            "name": f"United Kingdom Tourist Visa {months}M",
            "allowedStayMonths": months,
            "visaTypeCode": month_code,
        }
        month_created = client.post(
            "/api/visa-types",
            json=month_payload,
            headers=headers,
        )
        assert month_created.status_code == 201
        month_id = month_created.json()["visaType"]["_id"]
        month_reloaded = client.get(
            f"/api/visa-types/{month_id}",
            headers=headers,
        )
        assert month_reloaded.status_code == 200
        assert month_reloaded.json()["visaType"]["allowedStayMonths"] == months
        assert month_reloaded.json()["visaType"]["allowedStayDays"] is None


def test_dynamic_allowed_stays_save_and_reload_with_structured_values(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, _database = entity_client
    headers = _headers("ADMIN")
    country_response = client.post(
        "/api/countries",
        json={"name": "Myanmar", "isoCode": "MM", "nationality": "MMR"},
        headers=headers,
    )
    assert country_response.status_code == 201
    country = country_response.json()["country"]
    cases = [
        ("28D", 28, "D"),
        ("45D", 45, "D"),
        ("365D", 365, "D"),
        ("8M", 8, "M"),
        ("12M", 12, "M"),
        ("2Y", 2, "Y"),
        ("10Y", 10, "Y"),
        ("DIS", None, "EMBASSY_DETERMINED"),
    ]

    for stay_code, expected_value, expected_unit in cases:
        payload = {
            "name": f"Myanmar Tourist Visa {stay_code}",
            "visa_type": "FOREIGN_VISA",
            "countryId": country["_id"],
            "category": "Tourist",
            "entryType": "As determined by Embassy",
            "durationType": "DISCRETIONARY",
            "validity": "As determined by Embassy",
            "validityDays": None,
            "allowedStayType": "FIXED",
            "allowedStayDays": None,
            "allowedStayMonths": None,
            "visaFormat": "E",
            "visaClass": "E",
            "applicantNationality": "FOR",
            "visaTypeCode": (
                f"VISA-MM | TOU | DIS-DIS-{stay_code} | E | FOR"
            ),
        }
        created = client.post("/api/visa-types", json=payload, headers=headers)
        assert created.status_code == 201, created.json()
        visa_id = created.json()["visaType"]["_id"]
        reloaded = client.get(f"/api/visa-types/{visa_id}", headers=headers)
        assert reloaded.status_code == 200
        saved = reloaded.json()["visaType"]
        assert saved["visaTypeCode"] == payload["visaTypeCode"]
        assert saved["allowedStayValue"] == expected_value
        assert saved["allowedStayUnit"] == expected_unit
        assert saved["allowedStayCode"] == stay_code
        assert saved["allowedStayDays"] == (
            expected_value if expected_unit == "D" else None
        )
        assert saved["allowedStayMonths"] is None
        assert saved["allowedStayType"] == (
            "DISCRETIONARY"
            if expected_unit == "EMBASSY_DETERMINED"
            else "FIXED"
        )

    legacy_month_payload = {
        "name": "Myanmar Legacy 8 Month Visa",
        "visa_type": "FOREIGN_VISA",
        "countryId": country["_id"],
        "category": "Tourist",
        "entryType": "Multiple",
        "durationType": "FIXED",
        "validity": "90 Days",
        "validityDays": 90,
        "allowedStayType": "FIXED",
        "allowedStayDays": None,
        "allowedStayMonths": 8,
        "visaFormat": "E",
        "visaClass": "E",
        "applicantNationality": "FOR",
    }
    legacy_month = client.post(
        "/api/visa-types",
        json=legacy_month_payload,
        headers=headers,
    )
    assert legacy_month.status_code == 201, legacy_month.json()
    legacy_month_saved = legacy_month.json()["visaType"]
    assert legacy_month_saved["allowedStayMonths"] == 8
    assert legacy_month_saved["allowedStayValue"] == 8
    assert legacy_month_saved["allowedStayUnit"] == "M"
    assert legacy_month_saved["allowedStayCode"] == "8M"


def test_legacy_cambodia_day_stay_save_preserves_requirements_and_china_code(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    headers = _headers("ADMIN")
    cambodia = client.post(
        "/api/countries",
        json={"name": "Cambodia", "isoCode": "KH", "nationality": "KHM"},
        headers=headers,
    ).json()["country"]
    requirements = [
        {
            "name": "Passport",
            "code": "passport",
            "category": "personal",
            "required": True,
            "acceptedFormats": ["pdf"],
            "maxFileSize": 10_000_000,
            "status": "ACTIVE",
            "weight": 0,
            "displayOrder": 0,
        },
        {
            "name": "Photo",
            "code": "photo",
            "category": "personal",
            "required": True,
            "acceptedFormats": ["jpg", "jpeg", "png"],
            "maxFileSize": 10_000_000,
            "status": "ACTIVE",
            "weight": 0,
            "displayOrder": 1,
        },
        {
            "name": "Bank Statement",
            "code": "bank_statement",
            "documentType": "BANK_STATEMENT",
            "category": "personal",
            "documentConfiguration": {"minimumBalanceUsd": 1},
            "maxFiles": 2,
            "required": True,
            "acceptedFormats": ["pdf"],
            "maxFileSize": 10_000_000,
            "status": "ACTIVE",
            "weight": 45,
            "displayOrder": 2,
        },
        {
            "name": "Other Document",
            "code": "other_document",
            "category": "other",
            "required": True,
            "acceptedFormats": ["pdf"],
            "maxFileSize": 10_000_000,
            "status": "ACTIVE",
            "weight": 0,
            "displayOrder": 3,
        },
    ]
    code = "VISA-KH-TOU-T-SIN-V90D-30D-E-FOR"
    payload = {
        "name": "Cambodia Tourist Visa",
        "visa_type": "FOREIGN_VISA",
        "countryId": cambodia["_id"],
        "category": "Tourist",
        "entryType": "Single",
        "durationType": "FIXED",
        "validity": "90 Days",
        "validityDays": 90,
        "allowedStayType": "FIXED",
        "allowedStayDays": 30,
        "allowedStayMonths": None,
        "visaFormat": "E",
        "visaClass": "E",
        "applicantNationality": "FOR",
        "visaTypeCode": code,
        "requirements": requirements,
    }

    created = client.post(
        "/api/visa-types/with-requirements",
        json=payload,
        headers=headers,
    )
    assert created.status_code == 201
    visa_id = created.json()["visaType"]["_id"]

    stored_visa = next(
        visa
        for visa in database["visatypes"].documents
        if str(visa["_id"]) == visa_id
    )
    stored_visa["allowedStayDays"] = None
    stored_visa["allowedStayMonths"] = 30

    edited = client.put(
        f"/api/visa-types/{visa_id}/requirements",
        json=payload,
        headers=headers,
    )
    assert edited.status_code == 200
    reloaded = client.get(f"/api/visa-types/{visa_id}", headers=headers)
    assert reloaded.status_code == 200
    saved_visa = reloaded.json()["visaType"]
    assert saved_visa["visaTypeCode"] == code
    assert str(saved_visa["countryId"]) == cambodia["_id"]
    assert saved_visa["allowedStayDays"] == 30
    assert saved_visa["allowedStayMonths"] is None

    saved_requirements = client.get(
        "/api/requirements",
        params={"visaTypeId": visa_id, "includeArchived": "true"},
        headers=headers,
    )
    assert saved_requirements.status_code == 200
    saved_documents = {
        item["name"]: item for item in saved_requirements.json()["requirements"]
    }
    assert set(saved_documents) == {item["name"] for item in requirements}
    for requirement in requirements:
        saved = saved_documents[requirement["name"]]
        assert saved["category"] == requirement["category"]
        assert saved["weight"] == requirement["weight"]
        assert saved["status"] == requirement["status"]
        assert saved["required"] == requirement["required"]
        assert set(saved.get("acceptedFormats", [])) == set(
            requirement["acceptedFormats"]
        )
        assert saved.get("maxFileSize") == requirement["maxFileSize"]
        assert saved.get("applicabilityConditions", {}) == requirement.get(
            "applicabilityConditions", {}
        )

    china = client.post(
        "/api/countries",
        json={"name": "China", "isoCode": "CN", "nationality": "CHN"},
        headers=headers,
    ).json()["country"]
    china_payload = {
        **{
            key: value
            for key, value in payload.items()
            if key != "requirements"
        },
        "name": "China Tourist Visa",
        "visa_type": "KHMER_VISA",
        "countryId": china["_id"],
        "visaTypeCode": "VISA-CN | TOU | SIN-V90D-30D | S | KHM",
        "visaFormat": "S",
        "visaClass": "S",
        "applicantNationality": "KHM",
    }
    china_created = client.post(
        "/api/visa-types",
        json=china_payload,
        headers=headers,
    )
    assert china_created.status_code == 201
    china_id = china_created.json()["visaType"]["_id"]
    china_reloaded = client.get(f"/api/visa-types/{china_id}", headers=headers)
    assert china_reloaded.status_code == 200
    saved_china = china_reloaded.json()["visaType"]
    assert saved_china["visaTypeCode"] == china_payload["visaTypeCode"]
    assert str(saved_china["countryId"]) == china["_id"]
    assert saved_china["allowedStayDays"] == 30
    assert saved_china["allowedStayMonths"] is None


def test_available_visa_programs_include_codes_country_and_active_requirements(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    headers = _headers("ADMIN")
    japan_id = ObjectId()
    thailand_id = ObjectId()
    foreign_id = ObjectId()
    khmer_id = ObjectId()
    inactive_id = ObjectId()
    legacy_id = ObjectId()
    database["countries"].documents.extend(
        [
            {"_id": japan_id, "name": "Japan", "isoCode": "JP"},
            {"_id": thailand_id, "name": "Thailand", "isoCode": "TH"},
        ]
    )
    database["visatypes"].documents.extend(
        [
            {
                "_id": foreign_id,
                "name": "Japan Tourist",
                "visaTypeCode": "VISA-JP-TOU",
                "visa_type": "FOREIGN_VISA",
                "countryId": japan_id,
                "countryCode": "JP",
                "destination": "Japan",
                "category": "Tourist",
                "additionalNotes": "Short stay visitor program",
                "active": True,
            },
            {
                "_id": khmer_id,
                "name": "Thailand Work",
                "visa_code": "VISA-TH-WORK",
                "visa_type": "KHMER_VISA",
                "countryId": thailand_id,
                "category": "Work",
                "active": True,
            },
            {
                "_id": inactive_id,
                "name": "Inactive program",
                "visaTypeCode": "VISA-TH-OLD",
                "visa_type": "FOREIGN_VISA",
                "countryId": thailand_id,
                "status": "INACTIVE",
            },
            {
                "_id": legacy_id,
                "name": "Unclassified legacy",
                "visaTypeCode": "VISA-JP-LEGACY",
                "countryId": japan_id,
                "active": True,
            },
        ]
    )
    database["visarequirements"].documents.extend(
        [
            {
                "_id": ObjectId(),
                "visaTypeId": foreign_id,
                "name": "Passport",
                "status": "ACTIVE",
                "weight": 100,
            },
            {
                "_id": ObjectId(),
                "visaTypeId": foreign_id,
                "name": "Archived proof",
                "status": "ARCHIVED",
                "weight": 0,
            },
        ]
    )

    response = client.get(
        "/api/visa-types/types",
        params={"active": "true"},
        headers=headers,
    )
    assert response.status_code == 200
    programs = {item["_id"]: item for item in response.json()["visaTypes"]}
    assert set(programs) == {str(foreign_id), str(khmer_id), str(legacy_id)}
    japan = programs[str(foreign_id)]
    assert japan["visa_code"] == "VISA-JP-TOU"
    assert japan["country"] == "Japan"
    assert japan["country_code"] == "JP"
    assert japan["visa_type"] == "FOREIGN_VISA"
    assert japan["travel_purpose"] == "Tourist"
    assert japan["visa_description"] == "Short stay visitor program"
    assert japan["status"] == "ACTIVE"
    assert [item["name"] for item in japan["requirements"]] == ["Passport"]
    assert programs[str(khmer_id)]["country"] == "Thailand"
    assert programs[str(khmer_id)]["country_code"] == "TH"
    assert programs[str(khmer_id)]["visaTypeCode"] == "VISA-TH-WORK"
    assert programs[str(legacy_id)]["visa_type"] is None

    inactive = client.get(
        "/api/visa-types/types",
        params={"active": "false"},
        headers=headers,
    )
    assert [item["_id"] for item in inactive.json()["visaTypes"]] == [
        str(inactive_id)
    ]


def test_available_visa_program_list_handles_empty_and_database_error(
    entity_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
) -> None:
    client, database = entity_client
    headers = _headers("ADMIN")
    empty = client.get(
        "/api/visa-types/types",
        params={"active": "true"},
        headers=headers,
    )
    assert empty.status_code == 200
    assert empty.json() == {"visaTypes": [], "count": 0}

    def unavailable(_query):
        raise PyMongoError("simulated VISA program database failure")

    monkeypatch.setattr(database["visatypes"], "find", unavailable)
    failed = client.get(
        "/api/visa-types/types",
        params={"active": "true"},
        headers=headers,
    )
    assert failed.status_code == 503
    assert "unavailable" in failed.json()["message"].casefold()


def test_new_applications_require_program_classification_to_match_nationality(
    entity_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
) -> None:
    from backend.app.api import visa_types as visa_types_api

    sequence = iter(range(1, 4))

    async def next_application_id(_database, year):
        return f"APP-{year}-{next(sequence):06d}"

    monkeypatch.setattr(
        visa_types_api, "generate_application_id", next_application_id
    )
    client, database = entity_client
    headers = _headers("ADMIN")
    cambodian_id = "cambodian-applicant"
    foreign_id = "foreign-applicant"
    inactive_id = ObjectId()
    database["customers"].documents.extend(
        [
            {"_id": cambodian_id, "fullName": "Cambodian Applicant", "nationality": "KHM"},
            {"_id": foreign_id, "fullName": "Foreign Applicant", "nationality": "United States"},
            {"_id": "unknown-nationality", "fullName": "Unknown Applicant"},
        ]
    )
    foreign_visa_id = ObjectId()
    khmer_visa_id = ObjectId()
    database["visatypes"].documents.extend(
        [
            {
                "_id": foreign_visa_id,
                "visaTypeCode": "VISA-KH-FOREIGN",
                "visa_type": "FOREIGN_VISA",
                "countryId": "KH",
                "active": True,
            },
            {
                "_id": khmer_visa_id,
                "visaTypeCode": "VISA-JP-KHMER",
                "visa_type": "KHMER_VISA",
                "countryId": "JP",
                "active": True,
            },
            {
                "_id": inactive_id,
                "visaTypeCode": "VISA-TH-INACTIVE",
                "visa_type": "FOREIGN_VISA",
                "countryId": "TH",
                "active": False,
            },
        ]
    )
    database["visarequirements"].documents.extend(
        [
            {
                "_id": ObjectId(),
                "visaTypeId": visa_id,
                "name": "Passport",
                "status": "ACTIVE",
                "required": True,
                "weight": 100,
            }
            for visa_id in (foreign_visa_id, khmer_visa_id)
        ]
    )

    mismatch = client.post(
        "/api/visa-types/applications",
        headers=headers,
        json={
            "customer": cambodian_id,
            "visaType": str(foreign_visa_id),
            "countryId": "KH",
        },
    )
    assert mismatch.status_code == 409
    assert "nationality" in mismatch.json()["message"]

    khmer_application = client.post(
        "/api/visa-types/applications",
        headers=headers,
        json={
            "customer": cambodian_id,
            "visaType": str(khmer_visa_id),
            "countryId": "JP",
        },
    )
    assert khmer_application.status_code == 201
    assert khmer_application.json()["application"]["visa_type"] == "KHMER_VISA"
    assert khmer_application.json()["application"]["visaTypeCode"] == "VISA-JP-KHMER"

    wrong_country = client.post(
        "/api/visa-types/applications",
        headers=headers,
        json={
            "customer": foreign_id,
            "visaType": str(foreign_visa_id),
            "countryId": "TH",
        },
    )
    assert wrong_country.status_code == 409
    assert "country" in wrong_country.json()["message"].casefold()

    foreign_application = client.post(
        "/api/visa-types/applications",
        headers=headers,
        json={
            "customer": foreign_id,
            "visaType": str(foreign_visa_id),
            "countryId": "KH",
        },
    )
    assert foreign_application.status_code == 201
    assert foreign_application.json()["application"]["visa_type"] == "FOREIGN_VISA"
    assert foreign_application.json()["application"]["visaTypeCode"] == "VISA-KH-FOREIGN"
    inactive_application = client.post(
        "/api/visa-types/applications",
        headers=headers,
        json={
            "customer": foreign_id,
            "visaType": str(inactive_id),
            "countryId": "TH",
        },
    )
    assert inactive_application.status_code == 404
    missing_nationality = client.post(
        "/api/visa-types/applications",
        headers=headers,
        json={
            "customer": "unknown-nationality",
            "visaType": str(foreign_visa_id),
            "countryId": "KH",
        },
    )
    assert missing_nationality.status_code == 400


def test_china_visa_gender_is_required_saved_retrieved_and_editable(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    headers = _headers("ADMIN")
    customer_id = "china-gender-applicant"
    visa_type_id = ObjectId()
    database["customers"].documents.append(
        {
            "_id": customer_id,
            "fullName": "China VISA Applicant",
            "nationality": "USA",
        }
    )
    database["visatypes"].documents.append(
        {
            "_id": visa_type_id,
            "visaTypeCode": "VISA-CN-TOU-001",
            "visa_type": "FOREIGN_VISA",
            "countryId": "CN",
            "active": True,
            "requirementsConfigurationVersion": 0,
            "applicantFieldConfiguration": [],
        }
    )
    database["visarequirements"].documents.append(
        {
            "_id": ObjectId(),
            "visaTypeId": visa_type_id,
            "name": "Passport",
            "status": "ACTIVE",
            "required": True,
            "weight": 100,
        }
    )
    payload = {
        "customer": customer_id,
        "visaType": str(visa_type_id),
        "countryId": "CN",
    }

    missing_gender = client.post(
        "/api/visa-types/applications",
        json=payload,
        headers=headers,
    )
    assert missing_gender.status_code == 400
    assert "Gender is required" in missing_gender.json()["message"]

    invalid_gender = client.post(
        "/api/visa-types/applications",
        json={**payload, "gender": "other"},
        headers=headers,
    )
    assert invalid_gender.status_code == 400

    missing_female_context = client.post(
        "/api/visa-types/applications",
        json={**payload, "gender": "female"},
        headers=headers,
    )
    assert missing_female_context.status_code == 400
    assert "Complete the applicant information" in missing_female_context.json()[
        "message"
    ]

    created_applications = {}
    for gender in ("male", "female"):
        gender_payload = {"gender": gender}
        if gender == "female":
            gender_payload["applicantContext"] = {
                "gender": gender,
                "maritalStatus": "single",
                "previousTravelHistory": "no",
            }
        response = client.post(
            "/api/visa-types/applications",
            json={**payload, **gender_payload},
            headers=headers,
        )
        assert response.status_code == 201
        application = response.json()["application"]
        assert application["gender"] == gender
        created_applications[gender] = application

    male_application = created_applications["male"]
    retrieved = client.get(
        f"/api/applications/{male_application['_id']}",
        headers=headers,
    )
    assert retrieved.status_code == 200
    assert retrieved.json()["application"]["gender"] == "male"

    updated = client.put(
        f"/api/applications/{male_application['_id']}",
        json={
            "gender": "female",
            "applicantContext": {
                "gender": "female",
                "maritalStatus": "single",
                "previousTravelHistory": "no",
            },
        },
        headers=headers,
    )
    assert updated.status_code == 200
    assert updated.json()["application"]["gender"] == "female"

    saved_record = next(
        application
        for application in database["visaapplications"].documents
        if application["_id"] == male_application["_id"]
    )
    saved_record.pop("gender")
    blocked_submission = client.put(
        f"/api/applications/{male_application['_id']}",
        json={"status": "SUBMITTED"},
        headers=headers,
    )
    assert blocked_submission.status_code == 400
    assert "Gender is required" in blocked_submission.json()["message"]

    cleared_gender = client.put(
        f"/api/applications/{male_application['_id']}",
        json={"gender": ""},
        headers=headers,
    )
    assert cleared_gender.status_code == 400


def test_legacy_visa_types_require_manual_classification_before_application_use(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    headers = _headers("ADMIN")
    country = client.post(
        "/api/countries",
        json={"name": "Japan", "isoCode": "JP", "nationality": "JPN"},
        headers=headers,
    ).json()["country"]
    legacy_id = ObjectId()
    database["visatypes"].documents.append(
        {
            "_id": legacy_id,
            "name": "Legacy Japan visa",
            "visaTypeCode": "VISA-JP-LEGACY",
            "countryId": country["_id"],
            "active": True,
        }
    )
    database["customers"].documents.append(
        {"_id": "legacy-applicant", "fullName": "Legacy Applicant"}
    )

    legacy = client.get(
        f"/api/visa-types/{legacy_id}",
        headers=headers,
    )
    assert legacy.status_code == 200
    assert legacy.json()["visaType"]["visa_type"] is None
    directory = client.get("/api/visa-types", headers=headers).json()["visaTypes"]
    assert next(item for item in directory if item["_id"] == str(legacy_id))[
        "visa_type"
    ] is None
    assert str(legacy_id) not in {
        item["_id"]
        for item in client.get(
            "/api/visa-types",
            params={"visa_type": "FOREIGN_VISA"},
            headers=headers,
        ).json()["visaTypes"]
    }

    blocked = client.post(
        "/api/visa-types/applications",
        headers=headers,
        json={
            "customerId": "legacy-applicant",
            "visaTypeId": str(legacy_id),
        },
    )
    assert blocked.status_code == 409
    assert "classified" in blocked.json()["message"]

    classified = client.put(
        f"/api/visa-types/{legacy_id}",
        headers=headers,
        json={"visa_type": "KHMER_VISA"},
    )
    assert classified.status_code == 200
    assert classified.json()["visaType"]["visa_type"] == "KHMER_VISA"
    khmer_filtered = client.get(
        "/api/visa-types",
        params={"visa_type": "KHMER_VISA"},
        headers=headers,
    )
    assert str(legacy_id) in {
        item["_id"] for item in khmer_filtered.json()["visaTypes"]
    }
    mismatched_type = client.post(
        "/api/visa-types/applications",
        headers=headers,
        json={
            "customerId": "legacy-applicant",
            "visaTypeId": str(legacy_id),
            "visa_type": "FOREIGN_VISA",
        },
    )
    assert mismatched_type.status_code == 409
    assert "does not match" in mismatched_type.json()["message"]


def test_visa_type_and_requirements_save_together_or_roll_back(
    entity_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
) -> None:
    client, database = entity_client
    headers = _headers("ADMIN")
    country = client.post(
        "/api/countries",
        json={"name": "Australia", "isoCode": "AU", "nationality": "AUS"},
        headers=headers,
    ).json()["country"]
    payload = {
        "name": "Australia Tourist Visa",
        "visa_type": "FOREIGN_VISA",
        "countryId": country["_id"],
        "visaTypeCode": "  VISA-AU1 TOU (TS) | DIS-DIS-3M|E|KHM  ",
        "category": "Tourist",
        "requirements": [
            {
                "name": "Applicant Photo",
                "code": "applicant_photo",
                "category": "personal",
                "required": True,
                "acceptedFormats": ["jpg", "jpeg", "png"],
                "maxFileSize": 5_000_000,
                "status": "ACTIVE",
                "weight": 100,
                "displayOrder": 0,
            },
            {
                "name": "Travel Itinerary",
                "code": "travel_itinerary",
                "category": "other",
                "required": False,
                "acceptedFormats": ["pdf", "jpg", "jpeg", "png"],
                "maxFileSize": 10_000_000,
                "status": "INACTIVE",
                "weight": 10,
                "displayOrder": 1,
            },
            {
                "name": "Employment Certificate",
                "code": "employment_certificate",
                "documentType": "EMPLOYMENT_CERTIFICATE",
                "category": "employment",
                "employmentSubcategory": "employee",
                "required": True,
                "acceptedFormats": ["pdf"],
                "maxFileSize": 10_000_000,
                "status": "ACTIVE",
                "weight": 0,
                "displayOrder": 2,
            },
            {
                "name": "Bank Statement",
                "code": "bank_statement",
                "documentType": "BANK_STATEMENT",
                "category": "personal",
                "documentConfiguration": {"minimumBalanceUsd": 1},
                "maxFiles": 2,
                "required": True,
                "acceptedFormats": ["pdf"],
                "maxFileSize": 10_000_000,
                "status": "ACTIVE",
                "weight": 0,
                "displayOrder": 3,
            },
        ],
    }

    requirements = database["visarequirements"]
    insert_requirement = requirements.insert_one

    mismatched_country = client.post(
        "/api/countries",
        json={"name": "Japan", "isoCode": "JP", "nationality": "JPN"},
        headers=headers,
    ).json()["country"]
    rejected_mismatch = client.post(
        "/api/visa-types/with-requirements",
        json={**payload, "countryId": mismatched_country["_id"]},
        headers=headers,
    )
    assert rejected_mismatch.status_code == 400
    assert "identifies AU" in rejected_mismatch.json()["message"]

    empty_code = client.post(
        "/api/visa-types/with-requirements",
        json={
            **payload,
            "visaTypeCode": "  ",
        },
        headers=headers,
    )
    assert empty_code.status_code == 400
    assert empty_code.json()["message"] == "VISA code is required"
    assert database["visatypes"].documents == []

    invalid_formats = {
        **payload,
        "requirements": [
            {**payload["requirements"][0], "acceptedFormats": ["pdf", "jpg", "jpeg", "png"]},
            payload["requirements"][1],
            payload["requirements"][2],
            payload["requirements"][3],
        ],
    }
    rejected = client.post(
        "/api/visa-types/with-requirements",
        json=invalid_formats,
        headers=headers,
    )
    assert rejected.status_code == 400
    assert rejected.json()["failedRequirement"] == "Applicant Photo"
    assert "JPG, JPEG, and PNG only" in rejected.json()["message"]
    assert database["visatypes"].documents == []

    async def fail_on_itinerary(document):
        if document.get("name") == "Travel Itinerary":
            raise RuntimeError("simulated storage failure")
        await insert_requirement(document)

    with monkeypatch.context() as patch:
        patch.setattr(requirements, "insert_one", fail_on_itinerary)
        failed = client.post(
            "/api/visa-types/with-requirements",
            json=payload,
            headers=headers,
        )

    assert failed.status_code == 503
    assert failed.json()["failedRequirement"] == "Travel Itinerary"
    assert "simulated storage failure" in failed.json()["message"]
    assert database["visatypes"].documents == []
    assert database["visarequirements"].documents == []
    assert database["requirementversions"].documents == []

    saved = client.post(
        "/api/visa-types/with-requirements",
        json=payload,
        headers=headers,
    )
    assert saved.status_code == 201
    assert (
        saved.json()["visaType"]["visaTypeCode"]
        == "VISA-AU1 TOU (TS) | DIS-DIS-3M|E|KHM"
    )
    assert str(saved.json()["visaType"]["countryId"]) == country["_id"]
    duplicate_saved = client.post(
        "/api/visa-types/with-requirements",
        json=payload,
        headers=headers,
    )
    assert duplicate_saved.status_code == 409
    saved_visa_id = saved.json()["visaType"]["_id"]
    edit_code = "VISA-AU1|TOU|KHM"
    edit_payload = {**payload, "visaTypeCode": edit_code}
    rejected_edit = client.put(
        f"/api/visa-types/{saved_visa_id}/requirements",
        json={**edit_payload, "countryId": mismatched_country["_id"]},
        headers=headers,
    )
    assert rejected_edit.status_code == 400
    assert "identifies AU" in rejected_edit.json()["message"]
    updated_saved = client.put(
        f"/api/visa-types/{saved_visa_id}/requirements",
        json=edit_payload,
        headers=headers,
    )
    assert updated_saved.status_code == 200
    assert updated_saved.json()["visaType"]["visaTypeCode"] == edit_code
    assert saved.json()["visaType"]["visa_type"] == "FOREIGN_VISA"
    saved_requirements = saved.json()["requirements"]
    assert len(saved_requirements) == 4
    assert set(saved_requirements[0]["acceptedFormats"]) == {"jpg", "jpeg", "png"}
    assert saved_requirements[0]["weight"] == 100
    assert saved_requirements[0]["category"] == "personal"
    assert set(saved_requirements[1]["acceptedFormats"]) == {"pdf", "jpg", "jpeg", "png"}
    assert saved_requirements[1]["required"] is False
    assert saved_requirements[1]["maxFileSize"] == 10_000_000
    assert saved_requirements[1]["status"] == "INACTIVE"
    assert saved_requirements[1]["category"] == "other"
    assert saved_requirements[2]["category"] == "employment"
    assert saved_requirements[2]["employmentSubcategory"] == "employee"
    assert saved_requirements[3]["maxFiles"] == 2
    assert saved_requirements[0]["visa_type"] == "FOREIGN_VISA"
    configured_requirements = client.get(
        "/api/requirements",
        params={
            "visaTypeId": saved_visa_id,
            "countryId": country["_id"],
            "includeArchived": "true",
        },
        headers=headers,
    )
    assert configured_requirements.status_code == 200
    assert [
        (item["category"], item.get("employmentSubcategory"))
        for item in configured_requirements.json()["requirements"]
    ] == [
        ("personal", None),
        ("other", None),
        ("employment", "employee"),
        ("personal", None),
    ]
    other_country_requirements = client.get(
        "/api/requirements",
        params={"visaTypeId": saved_visa_id, "countryId": "other-country"},
        headers=headers,
    )
    assert other_country_requirements.json()["requirements"] == []


def test_duplicating_visa_type_copies_thresholds_to_independent_requirements(
    entity_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
) -> None:
    client, database = entity_client
    headers = _headers("ADMIN")
    requirement_collection = database["visarequirements"]
    monkeypatch.setattr(
        requirement_collection,
        "find",
        lambda query: FakeCursor(
            [
                requirement
                for requirement in requirement_collection.documents
                if FakeCollection._matches(requirement, query)
            ]
        ),
    )
    country = client.post(
        "/api/countries",
        json={"name": "Japan", "isoCode": "JP", "nationality": "JPN"},
        headers=headers,
    ).json()["country"]
    source_response = client.post(
        "/api/visa-types/with-requirements",
        headers=headers,
        json={
            "name": "Japan Tourist Visa",
            "visa_type": "FOREIGN_VISA",
            "countryId": country["_id"],
            "visaTypeCode": "VISA-JP-TOU-SIN-V90D-15D-S-KHM",
            "category": "Tourist",
            "requirements": [
                {
                    "name": "Bank Statement",
                    "code": "bank_statement",
                    "documentType": "BANK_STATEMENT",
                    "documentConfiguration": {
                        "minimumStatementPeriodMonths": 1,
                        "minimumBalanceUsd": 1000,
                        "moneyInThresholdUsd": 2000,
                        "moneyOutThresholdUsd": 1000,
                        "lowBalanceThresholdUsd": 500,
                        "currency": "USD",
                    },
                    "required": True,
                    "acceptedFormats": ["pdf"],
                    "maxFileSize": 10_000_000,
                    "status": "ACTIVE",
                    "weight": 30,
                    "displayOrder": 0,
                }
            ],
        },
    )
    assert source_response.status_code == 201
    source_visa = source_response.json()["visaType"]
    source_requirement = source_response.json()["requirements"][0]
    assert "minimumStatementPeriodMonths" not in source_requirement["documentConfiguration"]

    duplicated = client.post(
        f"/api/visa-types/{source_visa['_id']}/duplicate",
        headers=headers,
    )
    assert duplicated.status_code == 201
    duplicate_visa = duplicated.json()["visaType"]
    assert duplicate_visa["visaTypeCode"] != source_visa["visaTypeCode"]
    assert duplicate_visa["active"] is False
    assert duplicate_visa["requirementsConfigurationVersion"] == 1

    duplicate_requirements_response = client.get(
        "/api/requirements",
        params={"visaTypeId": duplicate_visa["_id"]},
        headers=headers,
    )
    assert duplicate_requirements_response.status_code == 200
    duplicate_requirement = duplicate_requirements_response.json()["requirements"][0]
    assert duplicate_requirement["_id"] != source_requirement["_id"]
    assert duplicate_requirement["visaTypeId"] == duplicate_visa["_id"]
    assert duplicate_requirement["documentConfiguration"] == source_requirement[
        "documentConfiguration"
    ]

    edited_configuration = {
        "minimumStatementPeriodMonths": 1,
        "minimumBalanceUsd": 1000,
        "moneyInThresholdUsd": 3500,
        "moneyOutThresholdUsd": 1750,
        "lowBalanceThresholdUsd": 250,
        "currency": "USD",
    }
    edit_payload = {
        key: value
        for key, value in duplicate_requirement.items()
        if key not in {"_id", "visaTypeId", "visaTypeCode", "countryName"}
    }
    edit_payload["requirementId"] = duplicate_requirement["_id"]
    edit_payload["documentConfiguration"] = edited_configuration
    updated = client.put(
        f"/api/visa-types/{duplicate_visa['_id']}/requirements",
        headers=headers,
        json={
            **{
                key: duplicate_visa[key]
                for key in ("name", "countryId", "visaTypeCode", "category")
            },
            "requirements": [edit_payload],
        },
    )
    assert updated.status_code == 200, updated.json()
    assert updated.json()["requirements"][0]["documentConfiguration"] == (
        {
            key: value
            for key, value in edited_configuration.items()
            if key != "minimumStatementPeriodMonths"
        }
    )

    source_reload = client.get(
        "/api/requirements",
        params={"visaTypeId": source_visa["_id"]},
        headers=headers,
    )
    assert source_reload.json()["requirements"][0]["documentConfiguration"] == (
        source_requirement["documentConfiguration"]
    )
    assert duplicate_visa["_id"] != source_visa["_id"]
    assert any(
        str(version["visaTypeId"]) == duplicate_visa["_id"]
        and version["current"]["documentConfiguration"] == source_requirement[
            "documentConfiguration"
        ]
        for version in database["requirementversions"].documents
    )


def test_requirement_versions_preserve_application_snapshot_until_admin_recalculation(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    headers = _headers("ADMIN")
    database["visatypes"].documents.append(
        {
            "_id": "requirements-visa",
            "name": "Visitor",
            "visa_type": "FOREIGN_VISA",
            "active": True,
            "requirementsConfigurationVersion": 0,
        }
    )
    database["customers"].documents.append(
        {
            "_id": "requirements-customer",
            "fullName": "Snapshot Applicant",
            "nationality": "USA",
        }
    )

    created = client.post(
        "/api/requirements",
        headers=headers,
        json={
            "visaTypeId": "requirements-visa",
            "name": "Passport",
            "code": "passport",
            "weight": 50,
            "category": "personal",
            "required": True,
            "acceptedFormats": ["pdf", "jpg", "jpeg", "png"],
        },
    )
    assert created.status_code == 201
    requirement_id = created.json()["requirement"]["_id"]
    assert created.json()["requirement"]["configurationVersion"] == 1
    assert created.json()["requirement"]["category"] == "personal"

    duplicate_name = client.post(
        "/api/requirements",
        headers=headers,
        json={
            "visaTypeId": "requirements-visa",
            "name": "Passport",
            "code": "travel_document",
            "weight": 10,
        },
    )
    duplicate_code = client.post(
        "/api/requirements",
        headers=headers,
        json={
            "visaTypeId": "requirements-visa",
            "name": "Travel document",
            "code": "passport",
            "weight": 10,
        },
    )
    assert duplicate_name.status_code == 409
    assert duplicate_code.status_code == 409

    application_response = client.post(
        "/api/visa-types/applications",
        headers=headers,
        json={
            "customerId": "requirements-customer",
            "visaTypeId": "requirements-visa",
            "visa_type": "FOREIGN_VISA",
        },
    )
    assert application_response.status_code == 201
    application = application_response.json()["application"]
    application_id = application["_id"]
    assert application["requirementSnapshot"][0]["weight"] == 50
    assert application["requirementsConfigurationVersion"] == 1
    assert application["visa_type"] == "FOREIGN_VISA"

    database["documents"].documents.append(
        {
            "_id": "requirements-passport",
            "applicationId": application_id,
            "requirementId": requirement_id,
            "status": "VERIFIED",
            "ocrStatus": "success",
        }
    )
    changed = client.put(
        f"/api/requirements/{requirement_id}",
        headers=headers,
        json={"weight": 60, "category": "personal"},
    )
    assert changed.status_code == 200
    assert changed.json()["requirement"]["configurationVersion"] == 2
    assert changed.json()["requirement"]["category"] == "personal"
    assert database["visaapplications"].documents[0]["requirementSnapshot"][0][
        "weight"
    ] == 50

    history = client.get(
        f"/api/requirements/{requirement_id}/history",
        headers=headers,
    )
    assert history.status_code == 200
    versions = history.json()["history"]
    assert [item["action"] for item in reversed(versions)] == ["CREATE", "UPDATE"]
    assert versions[0]["adminId"] == "test-user"
    assert versions[0]["previous"]["weight"] == 50
    assert versions[0]["current"]["weight"] == 60

    blocked = client.post(
        f"/api/requirements/applications/{application_id}/recalculate",
        headers=_headers("STAFF"),
        json={"reason": "Recalculate updated requirements"},
    )
    assert blocked.status_code == 403
    recalculated = client.post(
        f"/api/requirements/applications/{application_id}/recalculate",
        headers=headers,
        json={"reason": "Recalculate updated requirements"},
    )
    assert recalculated.status_code == 200
    updated = database["visaapplications"].documents[0]
    assert updated["requirementSnapshot"][0]["weight"] == 60
    assert updated["requirementsConfigurationVersion"] == 2
    assert updated["maximumPoints"] == 60
    assert updated["earnedPoints"] == 60
    audit = updated["requirementRecalculationHistory"][0]
    assert audit["reviewedBy"] == "test-user"
    assert audit["previousRequirementSnapshot"][0]["weight"] == 50
    assert audit["requirementSnapshot"][0]["weight"] == 60


def test_verification_report_exposes_saved_bank_period_configuration(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    application_id = "saved-bank-period-application"
    database["visatypes"].documents.append(
        {"_id": "saved-bank-period-visa", "name": "Visitor", "active": True}
    )
    database["visaapplications"].documents.append(
        {
            "_id": application_id,
            "visaTypeId": "saved-bank-period-visa",
            "customerId": "saved-bank-period-customer",
            "requirementSnapshot": [
                {
                    "requirementId": "saved-bank-period-requirement",
                    "name": "Bank Statement",
                    "code": "bank_statement",
                    "documentType": "BANK_STATEMENT",
                    "documentConfiguration": {
                        "minimumStatementPeriodMonths": 1,
                        "minimumBalanceUsd": 1000,
                    },
                    "configurationVersion": 3,
                    "required": True,
                    "weight": 20,
                }
            ],
        }
    )
    database["customers"].documents.append(
        {"_id": "saved-bank-period-customer", "fullName": "Snapshot Applicant"}
    )

    response = client.get(
        f"/api/verification/results/{application_id}",
        headers=_headers("STAFF"),
    )

    assert response.status_code == 200, response.text
    requirement = response.json()["requirements"][0]
    assert requirement["documentType"] == "BANK_STATEMENT"
    assert requirement["documentConfiguration"] == {
        "minimumStatementPeriodMonths": 1,
        "minimumBalanceUsd": 1000,
    }
    assert requirement["configurationVersion"] == 3


def test_verification_results_group_only_standard_bank_statement_files(
    entity_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
) -> None:
    client, database = entity_client
    application_id = "bank-statement-group-application"
    requirement_snapshot = [
        {
            "requirementId": "bank-statement-requirement",
            "name": "Bank Statement 3 Months",
            "code": "bankStatement",
            "documentType": "BANK_STATEMENT",
            "required": True,
            "weight": 45,
        },
        {
            "requirementId": "fixed-deposit-requirement",
            "name": "Bank 3 Month Fixed Deposit",
            "code": "fixed_deposit",
            "documentType": "FIXED_DEPOSIT",
            "required": True,
            "weight": 45,
        },
    ]
    database["visatypes"].documents.append(
        {"_id": "bank-group-visa", "name": "Visitor", "active": True}
    )
    database["visaapplications"].documents.append(
        {
            "_id": application_id,
            "visaTypeId": "bank-group-visa",
            "customerId": "bank-group-customer",
            "requirementSnapshot": requirement_snapshot,
        }
    )
    database["customers"].documents.append(
        {"_id": "bank-group-customer", "fullName": "Ratha Kong"}
    )

    async def skip_document_refresh(*_args, **_kwargs) -> None:
        return None

    monkeypatch.setattr(
        documents_api, "_persist_initial_bank_statement_analysis", skip_document_refresh
    )
    monkeypatch.setattr(
        documents_api,
        "_persist_bank_statement_requirement_validation",
        skip_document_refresh,
    )

    shared_fields = {
        "accountHolderName": "Ratha Kong",
        "accountNumber": "123456789",
        "bankName": "Example Bank",
        "currency": "USD",
        "statementStartDate": "2026-01-01",
        "statementEndDate": "2026-03-31",
        "openingBalance": 4000,
        "closingBalance": 5000,
        "transactionHistory": [
            {
                "date": "2026-03-01",
                "description": "Salary payment",
                "amount": 2000,
                "type": "credit",
                "balance": 5000,
                "referenceNumber": "RATHA-TX-1",
            }
        ],
    }
    bank_files = [
        (
            "bank-file-1",
            "Ratha Kong - Bank Statement 3 Months.pdf",
            shared_fields,
        ),
        (
            "bank-file-2",
            "Kom Dalin - Bank Statement 3 Months.pdf",
            shared_fields,
        ),
        (
            "bank-file-3",
            "Pin Pitou Sopheak Neath - Bank Statement This Month.pdf",
            {
                **shared_fields,
                "accountHolderName": "Pin Pitou Sopheak Neath",
                "accountNumber": "987654321",
                "statementStartDate": "2026-03-01",
                "transactionHistory": [
                    {
                        "date": "2026-03-15",
                        "description": "Business payment",
                        "amount": 1500,
                        "type": "credit",
                        "balance": 6000,
                        "referenceNumber": "PIN-TX-1",
                    }
                ],
            },
        ),
    ]
    database["documents"].documents.extend(
        [
            {
                "_id": document_id,
                "applicationId": application_id,
                "requirementId": "bank-statement-requirement",
                "status": (
                    "VERIFIED" if document_id == "bank-file-3" else "NEEDS_REVIEW"
                ),
                "fileName": file_name,
                "ocrStatus": "OCR_COMPLETED",
                "ocrTotalPages": 1,
                "ocrPagesProcessed": 1,
                "ocrProgressPercent": 100,
                "ocrPageNumbers": [1],
                "ocrText": f"Original OCR text for {file_name}",
                "extractedFields": dict(fields),
                "bankStatementAnalysis": {
                    "manualReviewRequired": True,
                    "transactionSourceReviews": [
                        {
                            "status": (
                                "CONFIRMED"
                                if document_id == "bank-file-3"
                                else "UNVERIFIED"
                            ),
                            "reviewHistory": [
                                {
                                    "action": "mark_unverified",
                                    "reviewer": (
                                        "staff-3"
                                        if document_id == "bank-file-3"
                                        else "staff-1"
                                    ),
                                }
                            ],
                        }
                    ],
                },
                "manualReviewHistory": [
                    {
                        "status": (
                            "VERIFIED" if document_id == "bank-file-3" else "NEEDS_REVIEW"
                        ),
                        "reviewerId": (
                            "staff-3" if document_id == "bank-file-3" else "staff-1"
                        ),
                    }
                ],
            }
            for document_id, file_name, fields in bank_files
        ]
    )
    database["documents"].documents.append(
        {
            "_id": "fixed-deposit-file",
            "applicationId": application_id,
            "requirementId": "fixed-deposit-requirement",
            "status": "NEEDS_REVIEW",
            "fileName": "Bank 3 Month Fixed Deposit.pdf",
            "ocrStatus": "OCR_COMPLETED",
            "ocrTotalPages": 1,
            "ocrPagesProcessed": 1,
            "ocrProgressPercent": 100,
            "ocrPageNumbers": [1],
            "extractedFields": dict(shared_fields),
        }
    )

    response = client.get(
        f"/api/verification/results/{application_id}",
        headers=_headers("STAFF"),
    )

    assert response.status_code == 200, response.text
    result = response.json()
    groups = result["summary"]["bankStatementGroups"]
    assert len(groups) == 1
    assert groups[0]["requirementId"] == "bank-statement-requirement"
    assert groups[0]["documentIds"] == ["bank-file-1", "bank-file-2", "bank-file-3"]
    assert groups[0]["status"] == "NEEDS_REVIEW"
    assert groups[0]["compatible"] is False
    assert groups[0]["transactionCount"] == 3
    assert groups[0]["computedBankScore"]["maximum"] == 45
    assert groups[0]["computedBankScore"]["available"] is False
    assert [item["fileName"] for item in result["documents"][:2]] == [
        "Ratha Kong - Bank Statement 3 Months.pdf",
        "Kom Dalin - Bank Statement 3 Months.pdf",
    ]
    assert result["documents"][2]["fileName"] == (
        "Pin Pitou Sopheak Neath - Bank Statement This Month.pdf"
    )
    assert result["documents"][0]["ocrStatus"] == "OCR_COMPLETED"
    assert result["documents"][0]["status"] == "NEEDS_REVIEW"
    assert result["documents"][2]["status"] == "VERIFIED"
    assert result["documents"][2]["extractedFields"]["accountHolderName"] == (
        "Pin Pitou Sopheak Neath"
    )
    assert result["documents"][0]["extractedText"] == (
        "Original OCR text for Ratha Kong - Bank Statement 3 Months.pdf"
    )
    assert result["documents"][0]["manualReviewHistory"][0]["reviewerId"] == "staff-1"
    assert result["documents"][0]["bankStatementAnalysis"][
        "transactionSourceReviews"
    ][0]["reviewHistory"][0]["reviewer"] == "staff-1"
    assert result["documents"][2]["bankStatementAnalysis"][
        "transactionSourceReviews"
    ][0]["status"] == "CONFIRMED"
    assert result["documents"][2]["manualReviewHistory"][0]["reviewerId"] == "staff-3"


@pytest.mark.parametrize("application_status", ["DRAFT", "SUBMITTED"])
def test_application_list_shows_metrics_only_after_verification(
    entity_client: tuple[TestClient, FakeDatabase],
    application_status: str,
) -> None:
    client, database = entity_client
    database["customers"].documents.append(
        {"_id": "metrics-customer", "fullName": "Metrics Applicant"}
    )
    database["visatypes"].documents.append(
        {
            "_id": "metrics-visa",
            "name": "Visitor",
            "destination": "Japan",
            "visaTypeCode": "VISA-JP-TOU-SIN-V90D-15D-S-KHM",
        }
    )
    database["visaapplications"].documents.append(
        {
            "_id": "metrics-application",
            "customer": "metrics-customer",
            "visaTypeId": "metrics-visa",
            "status": application_status,
            "createdAt": datetime.now(timezone.utc),
            "requirementSnapshot": [
                {
                    "requirementId": "passport",
                    "name": "Passport",
                    "required": True,
                    "weight": 100,
                },
                {
                    "requirementId": "bank",
                    "name": "Bank statement",
                    "code": "bank_statement",
                    "required": True,
                    "weight": 60,
                },
            ],
        }
    )
    database["documents"].documents.extend(
        [
            {
                "_id": "verified-passport",
                "applicationId": "metrics-application",
                "requirementId": "passport",
                "status": "VERIFIED",
                "awardedPoints": 60,
                "ocrStatus": "OCR_COMPLETED",
                "ocrTotalPages": 1,
                "ocrPagesProcessed": 1,
                "ocrProgressPercent": 100,
                "ocrPageNumbers": [1],
            },
            {
                "_id": "pending-bank",
                "applicationId": "metrics-application",
                "requirementId": "bank",
                "status": "PENDING",
                "ocrStatus": "OCR_COMPLETED",
                "ocrTotalPages": 2,
                "ocrPagesProcessed": 2,
                "ocrProgressPercent": 100,
                "ocrPageNumbers": [1, 2],
            },
        ]
    )

    response = client.get(
        "/api/visa-types/applications",
        headers=_headers("STAFF"),
    )

    assert response.status_code == 200
    application = response.json()["applications"][0]
    assert application["hasVerificationResult"] is False
    assert "documentReadiness" not in application
    assert "verificationPercentage" not in application

    verification = client.post(
        "/api/verification/run",
        json={"applicationId": "metrics-application"},
        headers=_headers("STAFF"),
    )
    assert verification.status_code == 200

    updated_response = client.get(
        "/api/visa-types/applications",
        headers=_headers("STAFF"),
    )
    updated_application = updated_response.json()["applications"][0]
    assert updated_application["hasVerificationResult"] is True
    assert updated_application["documentReadiness"] == 62.5
    assert updated_application["verificationPercentage"] == 0
    if application_status == "SUBMITTED":
        assert verification.json()["verification"]["applicationVerificationStatus"] == "PENDING"
        assert updated_application["verificationStatus"] == "PENDING"
        assert updated_application["verificationJobStatus"] == "COMPLETED"
    else:
        assert "verificationStatus" not in updated_application
    assert "provisionalStatus" not in updated_application
    dashboard = client.get("/api/dashboard", headers=_headers("STAFF"))
    assert dashboard.status_code == 200
    assert dashboard.json()["recentApplications"][0]["visaTypeCode"] == (
        "VISA-JP-TOU-SIN-V90D-15D-S-KHM"
    )
    trend = dashboard.json()["analytics"]["applicationTrend"]
    assert len(trend) == 30
    assert sum(day["total"] for day in trend) == 1


def test_missing_required_document_deducts_points_without_blocking_uploaded_verification(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    application_id = "verified-with-missing-required"
    database["visaapplications"].documents.append(
        {
            "_id": application_id,
            "customer": "test-user",
            "status": "SUBMITTED",
            "requirementSnapshot": [
                {
                    "requirementId": f"requirement-{index}",
                    "name": f"Requirement {index}",
                    "required": True,
                    "weight": 10,
                }
                for index in range(8)
            ],
        }
    )
    database["documents"].documents.extend(
        [
            {
                "_id": f"verified-document-{index}",
                "applicationId": application_id,
                "requirementId": f"requirement-{index}",
                "status": "VERIFIED",
                "ocrStatus": "NOT_REQUIRED",
            }
            for index in range(5)
        ]
    )

    response = client.post(
        "/api/verification/run",
        json={"applicationId": application_id},
        headers=_headers("STAFF"),
    )

    assert response.status_code == 200
    verification = response.json()["verification"]
    saved_application = database["visaapplications"].documents[0]
    assert verification["applicationVerificationStatus"] == "VERIFIED"
    assert saved_application["verificationStatus"] == "VERIFIED"
    assert verification["earnedPoints"] == 50
    assert verification["maximumPoints"] == 80
    assert verification["status"] == "INSUFFICIENT_DATA"
    assert len(verification["requirementScores"]) == 8
    assert sum(
        item["status"] == "VERIFIED"
        for item in verification["requirementScores"]
    ) == 5
    assert sum(
        item["status"] == "MISSING"
        for item in verification["requirementScores"]
    ) == 3
    missing_scores = [
        item
        for item in verification["requirementScores"]
        if item["status"] == "MISSING"
    ]
    assert all(item["earnedPoints"] == 0 for item in missing_scores)
    assert all(item["configuredPoints"] == 10 for item in missing_scores)
    assessment = client.get(
        f"/api/verification/results/{application_id}",
        headers=_headers("STAFF"),
    )
    assert assessment.status_code == 200, assessment.text
    assert (
        assessment.json()["summary"]["applicationVerificationStatus"]
        == "VERIFIED"
    )
    assert assessment.json()["summary"]["documentReadiness"] == (
        verification["documentReadiness"]
    )
    assert assessment.json()["summary"]["documentReadiness"] == 62.5
    assert assessment.json()["summary"]["uploadedDocuments"] == 5
    assert assessment.json()["summary"]["verifiedOrdinaryDocuments"] == 5


def test_deleted_applications_are_hidden_from_list_without_deleting_records(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    collection = database["visaapplications"]
    collection.documents.extend(
        [
            {"_id": "active-app", "status": "DRAFT"},
            {"_id": "deleted-app", "status": "DRAFT"},
        ]
    )
    database["documents"].documents.extend(
        [
            {
                "_id": "active-verified",
                "applicationId": "active-app",
                "status": "VERIFIED",
            },
            {
                "_id": "active-pending",
                "applicationId": "active-app",
                "status": "PENDING",
            },
            {
                "_id": "active-rejected",
                "applicationId": "active-app",
                "status": "REJECTED",
            },
            {
                "_id": "deleted-app-pending",
                "applicationId": "deleted-app",
                "status": "PENDING",
            },
            {
                "_id": "removed-document",
                "applicationId": "active-app",
                "status": "DELETED",
            },
        ]
    )
    deleted = client.delete(
        "/api/visa-types/applications/deleted-app",
        headers=_headers("ADMIN"),
    )

    response = client.get(
        "/api/visa-types/applications",
        headers=_headers("STAFF"),
    )
    dashboard = client.get(
        "/api/dashboard",
        headers=_headers("STAFF"),
    )

    assert response.status_code == 200
    assert [item["_id"] for item in response.json()["applications"]] == [
        "active-app"
    ]
    assert dashboard.status_code == 200
    assert dashboard.json()["metrics"]["totalVisaApplications"] == 1
    assert dashboard.json()["metrics"]["verifiedDocuments"] == 1
    assert dashboard.json()["metrics"]["pendingDocuments"] == 1
    assert dashboard.json()["metrics"]["rejectedDocuments"] == 1
    assert dashboard.json()["metrics"]["failedDocuments"] == 0
    assert [
        item["_id"] for item in dashboard.json()["recentApplications"]
    ] == ["active-app"]
    assert len(collection.documents) == 2
    deleted_record = next(
        item for item in collection.documents if item["_id"] == "deleted-app"
    )
    assert deleted.status_code == 200
    assert deleted_record["status"] == "CANCELLED"
    assert deleted_record["deletedAt"] is not None


def test_dashboard_resolves_customer_id_and_visa_details_from_live_records(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    database["customers"].documents.append(
        {"_id": "dashboard-customer", "fullName": "Real Applicant"}
    )
    database["visatypes"].documents.append(
        {
            "_id": "dashboard-visa",
            "name": "Tourist Visa",
            "visaTypeCode": "VISA-TOURIST",
        }
    )
    database["visaapplications"].documents.append(
        {
            "_id": "dashboard-application",
            "customerId": "dashboard-customer",
            "visaTypeId": "dashboard-visa",
            "status": "DRAFT",
        }
    )

    response = client.get("/api/dashboard", headers=_headers("STAFF"))

    assert response.status_code == 200
    application = response.json()["recentApplications"][0]
    assert application["applicant"] == "Real Applicant"
    assert application["visaTypeName"] == "Tourist Visa"
    assert application["visaTypeCode"] == "VISA-TOURIST"


def test_dashboard_bank_score_uses_canonical_computed_score_not_awarded_points(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    application_id = "dashboard-bank-score-application"
    components = {
        "ending_balance": {"points": 7.88, "maximum": 22.5, "available": True},
        "starting_balance": {"points": 6.66, "maximum": 6.75, "available": True},
        "transaction_history": {"points": 8.75, "maximum": 9.0, "available": True},
        "transaction_period": {"points": 6.75, "maximum": 6.75, "available": True},
    }
    bank_score = calculate_bank_statement_score(components)
    bank_score["points"] = 0
    database["visaapplications"].documents.append(
        {
            "_id": application_id,
            "status": "UNDER_VERIFICATION",
            "requirementSnapshot": [
                {
                    "requirementId": "dashboard-bank-requirement",
                    "code": "bank_statement",
                    "name": "Bank Statement",
                    "weight": 45,
                }
            ],
        }
    )
    database["documents"].documents.append(
        {
            "_id": "dashboard-bank-document",
            "applicationId": application_id,
            "requirementId": "dashboard-bank-requirement",
            "requirementCode": "bank_statement",
            "status": "VERIFIED",
            "awardedPoints": 0,
            "bankStatementAnalysis": {
                "financialRequirementStatus": "PASS",
                "bankStatementScore": bank_score,
            },
        }
    )

    response = client.get("/api/dashboard", headers=_headers("STAFF"))

    assert response.status_code == 200
    score = response.json()["recentApplications"][0]["documentVerification"][0][
        "score"
    ]
    assert score == {"points": 30.04, "maximum": 45}


def test_admin_user_list_returns_real_accounts_without_password_fields(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    database["users"].documents.extend(
        [
            {
                "_id": "admin-user",
                "name": "Real Admin",
                "email": "admin@example.test",
                "role": "ADMIN",
                "password": "hashed-secret",
            },
            {
                "_id": "staff-user",
                "name": "Real Staff",
                "email": "staff@example.test",
                "role": "STAFF",
                "passwordHash": "hashed-secret",
            },
        ]
    )

    response = client.get("/api/users", headers=_headers("ADMIN"))

    assert response.status_code == 200
    users = response.json()["users"]
    assert [user["name"] for user in users] == [
        "Test Auth User",
        "Real Admin",
        "Real Staff",
    ]
    assert all("password" not in user for user in users)
    assert all("passwordHash" not in user for user in users)


def test_verification_honors_justified_conditional_exceptions(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    database["visaapplications"].documents.append(
        {
            "_id": "application-1",
            "requirementSnapshot": [
                {
                    "requirementId": "required-1",
                    "name": "Passport",
                    "required": True,
                    "conditional": False,
                    "weight": 70,
                },
                {
                    "requirementId": "conditional-1",
                    "name": "Employment letter",
                    "required": True,
                    "conditional": True,
                    "weight": 30,
                },
            ],
        }
    )
    database["documents"].documents.append(
        {
            "_id": "document-1",
            "applicationId": "application-1",
            "requirementId": "required-1",
            "status": "VERIFIED",
            "ocrStatus": "success",
            "awardedPoints": 70,
        }
    )

    response = client.post(
        "/api/verification/run",
        json={
            "applicationId": "application-1",
            "notApplicableRequirements": {
                "conditional-1": "Applicant is currently unemployed"
            },
        },
        headers=_headers("STAFF"),
    )

    assert response.status_code == 200
    verification = response.json()["verification"]
    assert verification["status"] == "READY_FOR_STAFF_REVIEW"
    assert verification["completenessScore"] == 100
    assert verification["totalPoints"] == 70
    assert verification["earnedPoints"] == 70
    exception = next(
        item
        for item in verification["results"]
        if item["requirementId"] == "conditional-1"
    )
    assert exception["status"] == "NOT_APPLICABLE"
    assert exception["explanationEn"] == "Applicant is currently unemployed"


def test_verification_scores_ordinary_documents_by_upload_presence(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    database["visaapplications"].documents.append(
        {
            "_id": "application-1",
            "requirementSnapshot": [
                {
                    "requirementId": "passport",
                    "name": "Passport",
                    "required": True,
                    "weight": 60,
                },
                {
                    "requirementId": "income-letter",
                    "name": "Income letter",
                    "required": True,
                    "weight": 40,
                },
            ],
        }
    )
    database["documents"].documents.extend(
        [
            {
                "_id": "passport-document",
                "applicationId": "application-1",
                "requirementId": "passport",
                "status": "VERIFIED",
                "ocrStatus": "success",
                "awardedPoints": 60,
            },
            {
                "_id": "statement-document",
                "applicationId": "application-1",
                "requirementId": "income-letter",
                "status": "PENDING",
                "ocrStatus": "manual_review",
            },
        ]
    )

    first_response = client.post(
        "/api/verification/run",
        json={"applicationId": "application-1"},
        headers=_headers("STAFF"),
    )
    assert first_response.status_code == 200
    first_verification = first_response.json()["verification"]
    assert first_verification["completenessScore"] == 100
    assert first_verification["totalPoints"] == 100
    assert first_verification["earnedPoints"] == 100
    assert first_verification["status"] == "READY_FOR_STAFF_REVIEW"
    assert first_verification["verificationMethod"] == "REQUIREMENT_COMPLETENESS"
    assert "provisionalStatus" not in first_verification
    assert database["visaapplications"].documents[0]["completenessScore"] == 100

    database["documents"].documents[1]["status"] = "VERIFIED"
    database["documents"].documents[1]["awardedPoints"] = 40
    second_response = client.post(
        "/api/verification/run",
        json={"applicationId": "application-1"},
        headers=_headers("STAFF"),
    )

    assert second_response.status_code == 200
    second_verification = second_response.json()["verification"]
    assert second_verification["completenessScore"] == 100
    assert second_verification["totalPoints"] == 100
    assert second_verification["earnedPoints"] == 100
    assert second_verification["status"] == "READY_FOR_STAFF_REVIEW"
    assert database["visaapplications"].documents[0]["completenessScore"] == 100
    assert second_verification["verificationPercentage"] == 0
    assert len(database["verifications"].documents) == 2


def test_submitted_ordinary_requirements_persist_upload_assessment_statuses(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    application = {
        "_id": "submission-status-application",
        "status": "DRAFT",
        "customer": "customer-1",
        "requirementSnapshot": [
            {
                "requirementId": "passport-slot",
                "code": "passport",
                "name": "Passport",
                "required": True,
                "weight": 40,
            },
            {
                "requirementId": "future-slot",
                "code": "future_configured_evidence",
                "name": "Future configured evidence",
                "required": True,
                "weight": 30,
            },
            {
                "requirementId": "optional-slot",
                "code": "optional_evidence",
                "name": "Optional evidence",
                "required": False,
                "weight": 10,
            },
            {
                "requirementId": "applicant-bound-slot",
                "code": "applicant_bound_evidence",
                "name": "Applicant-bound evidence",
                "applicantId": "applicant-one",
                "required": True,
                "weight": 20,
            },
        ],
    }
    database["visaapplications"].documents.append(application)
    database["documents"].documents.append(
        {
            "_id": "submitted-passport",
            "applicationId": application["_id"],
            "customerId": "customer-1",
            "requirementId": "passport-slot",
            "requirementCode": "passport",
            "fileName": "passport-copy.pdf",
            "status": "UPLOADED",
            "ocrStatus": "NOT_REQUIRED",
        }
    )
    database["documents"].documents.append(
        {
            "_id": "other-applicant-document",
            "applicationId": application["_id"],
            "customerId": "customer-1",
            "applicantId": "applicant-two",
            "requirementId": "applicant-bound-slot",
            "requirementCode": "applicant_bound_evidence",
            "fileName": "other-applicant.pdf",
            "status": "UPLOADED",
            "ocrStatus": "NOT_REQUIRED",
        }
    )

    before_submit = client.post(
        "/api/verification/run",
        json={"applicationId": application["_id"]},
        headers=_headers("STAFF"),
    )

    assert before_submit.status_code == 200, before_submit.text
    before_scores = {
        item["requirementId"]: item
        for item in before_submit.json()["verification"]["requirementScores"]
    }
    assert before_scores["passport-slot"]["status"] == "UPLOADED"

    application["status"] = "SUBMITTED"
    submitted = client.post(
        "/api/verification/run",
        json={"applicationId": application["_id"]},
        headers=_headers("STAFF"),
    )

    assert submitted.status_code == 200, submitted.text
    verification = submitted.json()["verification"]
    scores = {
        item["requirementId"]: item for item in verification["requirementScores"]
    }
    checks = {
        item["requirementId"]: item for item in verification["results"]
    }
    assert scores["passport-slot"]["status"] == "VERIFIED"
    assert scores["passport-slot"]["earnedPoints"] == 40
    assert scores["future-slot"]["status"] == "MISSING"
    assert scores["future-slot"]["earnedPoints"] == 0
    assert scores["optional-slot"]["status"] == "OPTIONAL"
    assert scores["optional-slot"]["earnedPoints"] == 0
    assert scores["applicant-bound-slot"]["status"] == "MISSING"
    assert scores["applicant-bound-slot"]["earnedPoints"] == 0
    assert scores["applicant-bound-slot"]["documentIds"] == []
    assert checks["passport-slot"]["status"] == "VERIFIED"
    assert checks["future-slot"]["status"] == "MISSING"
    assert checks["optional-slot"]["status"] == "OPTIONAL"
    assert checks["applicant-bound-slot"]["status"] == "MISSING"
    assert checks["applicant-bound-slot"]["documentIds"] == []
    assert verification["verifiedOrdinaryDocuments"] == 1
    assert verification["totalOrdinaryRequirements"] == 4

    stored = database["verifications"].documents[-1]
    stored_scores = {
        item["requirementId"]: item for item in stored["requirementScores"]
    }
    assert stored_scores["passport-slot"]["status"] == "VERIFIED"
    assert stored_scores["passport-slot"]["earnedPoints"] == 40

    results = client.get(
        f"/api/verification/results/{application['_id']}",
        headers=_headers("STAFF"),
    )
    assert results.status_code == 200, results.text
    result_scores = {
        item["requirementId"]: item
        for item in results.json()["summary"]["requirementScores"]
    }
    assert result_scores["passport-slot"]["status"] == "VERIFIED"
    result_document = next(
        item
        for item in results.json()["documents"]
        if item["documentId"] == "submitted-passport"
    )
    assert result_document["verificationStatus"] == "VERIFIED"
    other_applicant_document = next(
        item
        for item in results.json()["documents"]
        if item["documentId"] == "other-applicant-document"
    )
    assert other_applicant_document["verificationStatus"] == "UPLOADED"


def test_unselected_employment_requirements_do_not_block_or_reduce_readiness(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    database["visaapplications"].documents.append(
        {
            "_id": "employment-selection-application",
            "customer": "test-user",
            "applicableRequirementIds": ["passport", "employee-letter"],
            "requirementSnapshot": [
                {
                    "requirementId": "passport",
                    "name": "Passport",
                    "required": True,
                    "weight": 40,
                },
                {
                    "requirementId": "employee-letter",
                    "name": "Employment Letter",
                    "required": True,
                    "weight": 60,
                    "category": "employment",
                    "employmentSubcategory": "employee",
                },
                {
                    "requirementId": "business-registration",
                    "name": "Business Registration",
                    "required": True,
                    "weight": 30,
                    "category": "employment",
                    "employmentSubcategory": "businessOwner",
                },
            ],
        }
    )
    database["documents"].documents.extend(
        [
            {
                "_id": "selected-passport",
                "applicationId": "employment-selection-application",
                "requirementId": "passport",
                "status": "VERIFIED",
                "ocrStatus": "OCR_COMPLETED",
                "ocrPagesProcessed": 1,
                "ocrTotalPages": 1,
                "ocrProgressPercent": 100,
                "ocrPageNumbers": [1],
            },
            {
                "_id": "selected-employment-letter",
                "applicationId": "employment-selection-application",
                "requirementId": "employee-letter",
                "status": "VERIFIED",
                "ocrStatus": "OCR_COMPLETED",
                "ocrPagesProcessed": 1,
                "ocrTotalPages": 1,
                "ocrProgressPercent": 100,
                "ocrPageNumbers": [1],
            },
            {
                "_id": "hidden-business-registration",
                "applicationId": "employment-selection-application",
                "requirementId": "business-registration",
                "status": "PROCESSING",
                "ocrStatus": "OCR_PROCESSING",
            },
        ]
    )

    response = client.post(
        "/api/verification/run",
        json={"applicationId": "employment-selection-application"},
        headers=_headers("STAFF"),
    )

    assert response.status_code == 200, response.json()
    verification = response.json()["verification"]
    assert all(
        item["requirementId"] != "business-registration"
        for item in verification["results"]
    )
    assert verification["totalPoints"] == 100
    assert verification["earnedPoints"] == 100
    assert verification["completenessScore"] == 100
    assert verification["status"] == "READY_FOR_STAFF_REVIEW"


def test_optional_bank_statement_does_not_block_verification_when_missing_or_processing(
    entity_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
) -> None:
    client, database = entity_client
    document_collection = database["documents"]
    monkeypatch.setattr(
        document_collection,
        "find",
        lambda query: FakeCursor(
            [
                document
                for document in document_collection.documents
                if FakeCollection._matches(document, query)
            ]
        ),
    )
    database["visaapplications"].documents.append(
        {
            "_id": "optional-bank-application",
            "requirementSnapshot": [
                {
                    "requirementId": "optional-bank",
                    "name": "Bank Statement",
                    "code": "bank_statement",
                    "documentType": "BANK_STATEMENT",
                    "documentConfiguration": {
                        "minimumStatementPeriodMonths": 3,
                        "minimumBalanceUsd": 4000,
                    },
                    "required": False,
                    "weight": 0,
                },
                {
                    "requirementId": "optional-fixed-deposit",
                    "name": "Fixed Deposit",
                    "code": "fixed_deposit",
                    "documentType": "FIXED_DEPOSIT",
                    "documentConfiguration": {"minimumDepositAmountUsd": 4000},
                    "required": False,
                    "weight": 0,
                },
            ],
        }
    )

    missing_response = client.post(
        "/api/verification/run",
        json={"applicationId": "optional-bank-application"},
        headers=_headers("STAFF"),
    )
    assert missing_response.status_code == 200
    missing_verification = missing_response.json()["verification"]
    assert missing_verification["status"] == "READY_FOR_STAFF_REVIEW"
    optional_bank_check = next(
        result
        for result in missing_verification["results"]
        if result["requirementId"] == "optional-bank"
    )
    optional_deposit_check = next(
        result
        for result in missing_verification["results"]
        if result["requirementId"] == "optional-fixed-deposit"
    )
    assert optional_bank_check["status"] == "NOT_APPLICABLE"
    assert optional_bank_check["bankFinancialRequirementStatus"] is None
    assert optional_deposit_check["status"] == "OPTIONAL"

    database["documents"].documents.append(
        {
            "_id": "optional-bank-processing",
            "applicationId": "optional-bank-application",
            "requirementId": "optional-bank",
            "status": "PROCESSING",
            "ocrStatus": "OCR_PROCESSING",
        }
    )
    processing_response = client.post(
        "/api/verification/run",
        json={"applicationId": "optional-bank-application"},
        headers=_headers("STAFF"),
    )
    assert processing_response.status_code == 200
    assert (
        processing_response.json()["verification"]["status"]
        == "READY_FOR_STAFF_REVIEW"
    ), processing_response.json()["verification"]

    database["visaapplications"].documents.append(
        {
            "_id": "japan-independent-requirement-application",
            "requirementSnapshot": [
                {
                    "requirementId": "required-japan-bank",
                    "name": "Bank Statement",
                    "code": "bank_statement",
                    "documentType": "BANK_STATEMENT",
                    "documentConfiguration": {
                        "minimumStatementPeriodMonths": 3,
                        "minimumBalanceUsd": 4000,
                    },
                    "required": True,
                    "weight": 40,
                },
                {
                    "requirementId": "optional-japan-deposit",
                    "name": "Fixed Deposit",
                    "code": "fixed_deposit",
                    "documentType": "FIXED_DEPOSIT",
                    "documentConfiguration": {"minimumDepositAmountUsd": 4000},
                    "required": False,
                    "weight": 0,
                },
            ],
        }
    )
    japan_response = client.post(
        "/api/verification/run",
        json={"applicationId": "japan-independent-requirement-application"},
        headers=_headers("STAFF"),
    )
    assert japan_response.status_code == 200
    japan_results = japan_response.json()["verification"]["results"]
    assert japan_response.json()["verification"]["status"] != "READY_FOR_STAFF_REVIEW"
    assert next(
        item for item in japan_results if item["requirementId"] == "required-japan-bank"
    )["status"] == "INSUFFICIENT_DATA"
    assert next(
        item
        for item in japan_results
        if item["requirementId"] == "optional-japan-deposit"
    )["status"] == "OPTIONAL"
    database["documents"].documents.append(
        {
            "_id": "japan-bank-evidence",
            "applicationId": "japan-independent-requirement-application",
            "requirementId": "required-japan-bank",
            "requirementCode": "bank_statement",
            "status": "VERIFIED",
            "ocrStatus": "OCR_COMPLETED",
            "ocrTotalPages": 1,
            "ocrPagesProcessed": 1,
            "ocrProgressPercent": 100,
            "ocrPageNumbers": [1],
            "bankStatementAnalysis": {
                "financialRequirementStatus": "BELOW_MINIMUM",
                "statementPeriod": {
                    "startDate": "2026-01-01",
                    "endDate": "2026-03-31",
                    "completeThreeMonths": True,
                },
                "monthlyBalanceChecks": [
                    {
                        "month": "2026-03",
                        "closingBalance": 4000,
                        "currency": "USD",
                        "status": "AVAILABLE",
                    }
                ],
                "minimumBalanceAssessment": {
                    "balance": 4000,
                    "currency": "USD",
                    "minimum": 4000,
                },
            },
        }
    )
    japan_complete_response = client.post(
        "/api/verification/run",
        json={"applicationId": "japan-independent-requirement-application"},
        headers=_headers("STAFF"),
    )
    assert japan_complete_response.status_code == 200, japan_complete_response.json()
    japan_complete = japan_complete_response.json()["verification"]
    assert japan_complete["status"] == "READY_FOR_STAFF_REVIEW"
    assert next(
        item
        for item in japan_complete["results"]
        if item["requirementId"] == "required-japan-bank"
    )["bankFinancialRequirementStatus"] == "PASS"
    assert next(
        item
        for item in japan_complete["results"]
        if item["requirementId"] == "optional-japan-deposit"
    )["status"] == "OPTIONAL"


def test_verification_uses_saved_one_month_requirement_when_bank_score_is_unavailable(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    application_id = "custom-one-month-application"
    requirement_id = "custom-bank-requirement"
    document_id = "custom-bank-document"
    database["visaapplications"].documents.append(
        {
            "_id": application_id,
            "customer": "test-user",
            "visaTypeId": "custom-visa-type",
            "visaTypeCode": "VISA-CUSTOM-TOURIST",
            "requirementsConfigurationVersion": 7,
            "requirementSnapshot": [
                {
                    "requirementId": requirement_id,
                    "name": "Custom financial evidence",
                    "code": "custom_bank_statement",
                    "documentType": "BANK_STATEMENT",
                    "documentConfiguration": {
                        "minimumStatementPeriodMonths": 1,
                        "minimumBalanceUsd": 1000,
                    },
                    "required": True,
                    "weight": 40,
                }
            ],
        }
    )
    database["visarequirements"].documents.append(
        {
            "_id": "newer-live-bank-requirement",
            "visaTypeId": "custom-visa-type",
            "name": "Custom financial evidence",
            "code": "custom_bank_statement",
            "documentType": "BANK_STATEMENT",
            "documentConfiguration": {
                "minimumStatementPeriodMonths": 3,
                "minimumBalanceUsd": 4000,
            },
            "required": True,
            "status": "ACTIVE",
        }
    )
    database["documents"].documents.append(
        {
            "_id": document_id,
            "applicationId": application_id,
            "requirementId": requirement_id,
            "requirementCode": "custom_bank_statement",
            "fileName": "statement.pdf",
            "status": "VERIFIED",
            "ocrStatus": "OCR_COMPLETED",
            "ocrTotalPages": 1,
            "ocrPagesProcessed": 1,
            "ocrProgressPercent": 100,
            "ocrPageNumbers": [1],
            "bankStatementAnalysis": {
                "financialRequirementStatus": "INSUFFICIENT_DATA",
                "statementPeriod": {
                    "startDate": "2026-08-01",
                    "endDate": "2026-08-27",
                    "completeThreeMonths": False,
                    "status": "INSUFFICIENT_DATA",
                },
                "monthlyBalanceChecks": [
                    {
                        "month": "2026-08",
                        "closingBalance": 1500,
                        "currency": "USD",
                        "status": "AVAILABLE",
                    }
                ],
                "minimumBalanceAssessment": {
                    "balance": 1500,
                    "currency": "USD",
                    "minimum": 1000,
                },
                "bankStatementScore": {
                    "available": False,
                    "assessment": "INSUFFICIENT_DATA",
                    "points": None,
                    "maximum": 45,
                },
            },
        }
    )

    response = client.post(
        "/api/verification/run",
        json={"applicationId": application_id},
        headers=_headers("STAFF"),
    )

    assert response.status_code == 200, response.json()
    verification = response.json()["verification"]
    bank_check = next(
        item
        for item in verification["results"]
        if item["requirementId"] == requirement_id
    )
    period_check = bank_check["bankStatementRequirementChecks"][0]
    assert period_check["documentId"] == document_id
    assert period_check["status"] == "PASS"
    assert period_check["balanceStatus"] == "PASS"
    assert period_check["minimumBalanceUsd"] == 1000
    assert "periodStatus" not in period_check
    assert "minimumStatementPeriodMonths" not in period_check
    assert bank_check["bankFinancialRequirementStatus"] == "PASS"
    assert bank_check["documentStatuses"] == [
        {
            "documentId": document_id,
            "status": "VERIFIED",
            "ocrStatus": "OCR_COMPLETED",
        }
    ]
    score = bank_check["bankStatements"][0]["analysis"]["bankStatementScore"]
    assert score["available"] is False
    assert score["points"] is None


def test_document_configuration_isolated_by_visa_code_and_snapshotted(
    entity_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
) -> None:
    client, database = entity_client
    admin_headers = _headers("ADMIN")
    staff_headers = _headers("STAFF")
    requirement_collection = database["visarequirements"]
    monkeypatch.setattr(
        requirement_collection,
        "find",
        lambda query: FakeCursor(
            [
                requirement
                for requirement in requirement_collection.documents
                if FakeCollection._matches(requirement, query)
            ]
        ),
    )

    def create_country(name: str, iso_code: str) -> str:
        response = client.post(
            "/api/countries",
            json={
                "name": name,
                "isoCode": iso_code,
                "nationality": "KHM",
            },
            headers=admin_headers,
        )
        assert response.status_code == 201
        return response.json()["country"]["_id"]

    def bank_requirement(
        name: str,
        months: int,
        balance: int,
        *,
        required: bool = True,
        weight: int = 40,
    ) -> dict:
        return {
            "name": name,
            "code": name.lower().replace(" ", "_"),
            "documentType": "BANK_STATEMENT",
            "documentConfiguration": {
                "minimumStatementPeriodMonths": months,
                "minimumBalanceUsd": balance,
            },
            "required": required,
            "acceptedFormats": ["pdf"],
            "maxFileSize": 10_000_000,
            "status": "ACTIVE",
            "weight": weight,
            "displayOrder": 0,
        }

    def save_program(
        country_id: str,
        code: str,
        requirements: list[dict],
        applicant_fields: list[dict] | None = None,
    ) -> dict:
        response = client.post(
            "/api/visa-types/with-requirements",
            json={
                "name": f"{code} visa",
                "visa_type": "FOREIGN_VISA",
                "countryId": country_id,
                "visaTypeCode": code,
                "category": "Tourist",
                "requirements": requirements,
                "applicantFieldConfiguration": applicant_fields or [],
            },
            headers=admin_headers,
        )
        assert response.status_code == 201
        return response.json()

    hk_country_id = create_country("Hong Kong", "HK")
    jp_country_id = create_country("Japan", "JP")
    custom_country_id = create_country("Korea", "KR")
    hk_input_code = "VISA-HK-TOU-SIN-V90D-15D-VS-KHM"
    hk_code = "VISA-HK | TOU | SIN-V90D-15D | S | KHM"
    jp_code = "VISA-JP | TOU | SIN-V90D-15D | S | KHM"
    custom_code = "VISA-KR-CUSTOM-DOCUMENTS"
    hk_applicant_fields = [
        {
            "key": "visit_reason",
            "label": "Visit reason",
            "inputType": "select",
            "options": ["Tourism", "Family"],
            "required": True,
            "visible": True,
        }
    ]
    jp_applicant_fields = [
        {
            "key": "employer_name",
            "label": "Employer name",
            "inputType": "text",
            "validation": {"minLength": 2, "maxLength": 80},
            "required": True,
            "visible": True,
        }
    ]

    hk_bank_requirement = bank_requirement("Bank Statement", 1, 1000)
    hk_bank_requirement["documentConfiguration"].update(
        {
            "moneyInThresholdUsd": 2000,
            "moneyOutThresholdUsd": 1000,
            "lowBalanceThresholdUsd": 1000,
            "currency": "USD",
        }
    )
    hk = save_program(
        hk_country_id,
        hk_input_code,
        [hk_bank_requirement],
        hk_applicant_fields,
    )
    jp_fixed_deposit = {
        "name": "Fixed Deposit",
        "code": "fixed_deposit",
        "documentType": "FIXED_DEPOSIT",
        "documentConfiguration": {"minimumDepositAmountUsd": 4000},
        "required": False,
        "acceptedFormats": ["pdf"],
        "maxFileSize": 10_000_000,
        "status": "ACTIVE",
        "weight": 0,
        "displayOrder": 1,
    }
    jp_bank_requirement = bank_requirement("Bank Statement", 3, 4000)
    jp_bank_requirement["documentConfiguration"].update(
        {
            "moneyInThresholdUsd": 2500,
            "moneyOutThresholdUsd": 1500,
            "lowBalanceThresholdUsd": 500,
            "currency": "USD",
        }
    )
    jp = save_program(
        jp_country_id,
        jp_code,
        [
            jp_bank_requirement,
            jp_fixed_deposit,
        ],
        jp_applicant_fields,
    )
    custom = save_program(
        custom_country_id,
        custom_code,
        [bank_requirement("Financial Evidence", 2, 2500)],
    )

    for saved, expected in (
        (
            hk,
            {
                "minimumBalanceUsd": 1000,
                "moneyInThresholdUsd": 2000,
                "moneyOutThresholdUsd": 1000,
                "lowBalanceThresholdUsd": 1000,
                "currency": "USD",
            },
        ),
        (
            jp,
            {
                "minimumBalanceUsd": 4000,
                "moneyInThresholdUsd": 2500,
                "moneyOutThresholdUsd": 1500,
                "lowBalanceThresholdUsd": 500,
                "currency": "USD",
            },
        ),
        (custom, {"minimumBalanceUsd": 2500}),
    ):
        visa_id = saved["visaType"]["_id"]
        loaded = client.get(
            "/api/requirements",
            params={"visaTypeId": visa_id},
            headers=admin_headers,
        )
        assert loaded.status_code == 200
        bank = next(
            requirement
            for requirement in loaded.json()["requirements"]
            if requirement["documentType"] == "BANK_STATEMENT"
        )
        assert bank["visaTypeCode"] == saved["visaType"]["visaTypeCode"]
        assert bank["documentConfiguration"] == expected
        assert loaded.json()["requirementsConfigurationVersion"] == (
            saved["visaType"]["requirementsConfigurationVersion"]
        )
        expected_fields = (
            hk_applicant_fields
            if saved is hk
            else jp_applicant_fields
            if saved is jp
            else []
        )
        assert loaded.json()["applicantFieldConfiguration"] == expected_fields

    jp_id = jp["visaType"]["_id"]
    updated_hk = client.put(
        f"/api/visa-types/{hk['visaType']['_id']}/requirements",
        json={
            "name": hk["visaType"]["name"],
            "countryId": hk_country_id,
            "visaTypeCode": hk_input_code,
            "category": "Tourist",
            "requirements": [hk_bank_requirement],
        },
        headers=admin_headers,
    )
    assert updated_hk.status_code == 200
    reload_hk = client.get(
        "/api/requirements",
        params={"visaTypeId": hk["visaType"]["_id"]},
        headers=admin_headers,
    )
    assert reload_hk.json()["requirements"][0]["documentConfiguration"] == {
        "minimumBalanceUsd": 1000,
        "moneyInThresholdUsd": 2000,
        "moneyOutThresholdUsd": 1000,
        "lowBalanceThresholdUsd": 1000,
        "currency": "USD",
    }

    database["customers"].documents.append(
        {
            "_id": "configuration-customer",
            "fullName": "Snapshot Applicant",
            "nationality": "USA",
        }
    )
    jp_rows = [
        requirement
        for requirement in requirement_collection.documents
        if str(requirement.get("visaTypeId")) == jp_id
    ]
    assert len(jp_rows) == 2, [
        (str(requirement.get("visaTypeId")), jp_id)
        for requirement in requirement_collection.documents
    ]
    applications_by_code = {}
    for saved in (hk, jp, custom):
        code = saved["visaType"]["visaTypeCode"]
        current_visa = client.get(
            f"/api/visa-types/{saved['visaType']['_id']}",
            headers=admin_headers,
        )
        assert current_visa.status_code == 200
        configuration_version = current_visa.json()["visaType"][
            "requirementsConfigurationVersion"
        ]
        field_values = (
            {"visit_reason": "Tourism"}
            if code == hk_code
            else {"employer_name": "Acme Corporation"}
            if code == jp_code
            else {}
        )
        if code == jp_code:
            invalid_application = client.post(
                "/api/visa-types/applications",
                json={
                    "customerId": "configuration-customer",
                    "visaTypeId": saved["visaType"]["_id"],
                    "requirementsConfigurationVersion": configuration_version,
                    "applicantFieldValues": {},
                },
                headers=staff_headers,
            )
            assert invalid_application.status_code == 400
            assert "Employer name is required" in invalid_application.json()["message"]
            short_value_application = client.post(
                "/api/visa-types/applications",
                json={
                    "customerId": "configuration-customer",
                    "visaTypeId": saved["visaType"]["_id"],
                    "requirementsConfigurationVersion": configuration_version,
                    "applicantFieldValues": {"employer_name": "A"},
                },
                headers=staff_headers,
            )
            assert short_value_application.status_code == 400
            assert "at least 2 characters" in short_value_application.json()["message"]
        created_application = client.post(
            "/api/visa-types/applications",
            json={
                "customerId": "configuration-customer",
                "visaTypeId": saved["visaType"]["_id"],
                "requirementsConfigurationVersion": configuration_version,
                "applicantFieldValues": field_values,
            },
            headers=staff_headers,
        )
        assert created_application.status_code == 201, created_application.json()
        application = created_application.json()["application"]
        assert application["visaTypeCode"] == code
        assert application["visaTypeId"] == saved["visaType"]["_id"]
        expected_fields = (
            hk_applicant_fields
            if code == hk_code
            else jp_applicant_fields
            if code == jp_code
            else []
        )
        assert application["applicantFieldSnapshot"] == expected_fields
        assert application["applicantFieldValues"] == field_values
        applications_by_code[code] = application
        bank_snapshot = next(
            item
            for item in application["requirementSnapshot"]
            if item["documentType"] == "BANK_STATEMENT"
        )
        expected_bank_configuration = {
            "minimumBalanceUsd": (
                1000 if code == hk_code else 4000 if code == jp_code else 2500
            ),
        }
        if code == hk_code:
            expected_bank_configuration.update(
                {
                    "moneyInThresholdUsd": 2000,
                    "moneyOutThresholdUsd": 1000,
                    "lowBalanceThresholdUsd": 1000,
                    "currency": "USD",
                }
            )
        elif code == jp_code:
            expected_bank_configuration.update(
                {
                    "moneyInThresholdUsd": 2500,
                    "moneyOutThresholdUsd": 1500,
                    "lowBalanceThresholdUsd": 500,
                    "currency": "USD",
                }
            )
        assert bank_snapshot["documentConfiguration"] == expected_bank_configuration

    application = applications_by_code[jp_code]
    application_snapshot = application["requirementSnapshot"]
    saved_application = next(
        row
        for row in database["visaapplications"].documents
        if row["_id"] == application["_id"]
    )
    assert saved_application["requirementSnapshot"][0]["documentConfiguration"] == {
        "minimumBalanceUsd": 4000,
        "moneyInThresholdUsd": 2500,
        "moneyOutThresholdUsd": 1500,
        "lowBalanceThresholdUsd": 500,
        "currency": "USD",
    }
    assert saved_application["applicantFieldSnapshot"] == jp_applicant_fields
    assert saved_application["applicantFieldValues"] == {
        "employer_name": "Acme Corporation"
    }
    assert application_snapshot[1]["required"] is False
    assert application_snapshot[1]["documentConfiguration"] == {
        "minimumDepositAmountUsd": 4000
    }
    fixed_deposit = next(
        requirement
        for requirement in client.get(
            "/api/requirements",
            params={"visaTypeId": jp_id},
            headers=admin_headers,
        ).json()["requirements"]
        if requirement["documentType"] == "FIXED_DEPOSIT"
    )
    assert fixed_deposit["required"] is False
    assert fixed_deposit["documentConfiguration"] == {
        "minimumDepositAmountUsd": 4000
    }

    updated_jp_bank_requirement = bank_requirement("Bank Statement", 4, 4500)
    updated_jp_bank_requirement["documentConfiguration"].update(
        {
            "moneyInThresholdUsd": 3000,
            "moneyOutThresholdUsd": 2000,
            "lowBalanceThresholdUsd": 750,
            "currency": "USD",
        }
    )
    updated_payload = {
        "name": jp["visaType"]["name"],
        "countryId": jp_country_id,
        "visaTypeCode": jp_code,
        "category": "Tourist",
        "applicantFieldConfiguration": [
            {
                **jp_applicant_fields[0],
                "label": "Current employer",
            }
        ],
        "requirements": [
            updated_jp_bank_requirement,
            jp_fixed_deposit,
        ],
    }
    updated = client.put(
        f"/api/visa-types/{jp_id}/requirements",
        json=updated_payload,
        headers=admin_headers,
    )
    assert updated.status_code == 200
    reload_jp = client.get(
        "/api/requirements",
        params={"visaTypeId": jp_id},
        headers=admin_headers,
    )
    updated_bank = next(
        item
        for item in reload_jp.json()["requirements"]
        if item["documentType"] == "BANK_STATEMENT"
    )
    assert updated_bank["documentConfiguration"] == {
        "minimumBalanceUsd": 4500,
        "moneyInThresholdUsd": 3000,
        "moneyOutThresholdUsd": 2000,
        "lowBalanceThresholdUsd": 750,
        "currency": "USD",
    }
    reload_hk_after_jp_update = client.get(
        "/api/requirements",
        params={"visaTypeId": hk["visaType"]["_id"]},
        headers=admin_headers,
    )
    hk_bank_after_jp_update = next(
        item
        for item in reload_hk_after_jp_update.json()["requirements"]
        if item["documentType"] == "BANK_STATEMENT"
    )
    assert hk_bank_after_jp_update["documentConfiguration"] == {
        "minimumBalanceUsd": 1000,
        "moneyInThresholdUsd": 2000,
        "moneyOutThresholdUsd": 1000,
        "lowBalanceThresholdUsd": 1000,
        "currency": "USD",
    }
    assert reload_jp.json()["applicantFieldConfiguration"][0]["label"] == (
        "Current employer"
    )
    assert application["applicantFieldSnapshot"] == jp_applicant_fields
    old_application_bank_snapshot = next(
        item
        for item in application["requirementSnapshot"]
        if item["documentType"] == "BANK_STATEMENT"
    )
    assert old_application_bank_snapshot["documentConfiguration"] == {
        "minimumBalanceUsd": 4000,
        "moneyInThresholdUsd": 2500,
        "moneyOutThresholdUsd": 1500,
        "lowBalanceThresholdUsd": 500,
        "currency": "USD",
    }
    stale_version_application = client.post(
        "/api/visa-types/applications",
        json={
            "customerId": "configuration-customer",
            "visaTypeId": jp_id,
            "requirementsConfigurationVersion": application[
                "requirementsConfigurationVersion"
            ],
            "applicantFieldValues": {"employer_name": "Acme Corporation"},
        },
        headers=staff_headers,
    )
    assert stale_version_application.status_code == 409
    assert stale_version_application.json()["requirementsChanged"] is True
    current_version_application = client.post(
        "/api/visa-types/applications",
        json={
            "customerId": "configuration-customer",
            "visaTypeId": jp_id,
            "requirementsConfigurationVersion": reload_jp.json()[
                "requirementsConfigurationVersion"
            ],
            "applicantFieldValues": {"employer_name": "Acme Corporation"},
        },
        headers=staff_headers,
    )
    assert current_version_application.status_code == 201
    current_bank_snapshot = next(
        item
        for item in current_version_application.json()["application"][
            "requirementSnapshot"
        ]
        if item["documentType"] == "BANK_STATEMENT"
    )
    assert current_bank_snapshot["documentConfiguration"] == {
        "minimumBalanceUsd": 4500,
        "moneyInThresholdUsd": 3000,
        "moneyOutThresholdUsd": 2000,
        "lowBalanceThresholdUsd": 750,
        "currency": "USD",
    }
    assert application_snapshot[0]["documentConfiguration"] == {
        "minimumBalanceUsd": 4000,
        "moneyInThresholdUsd": 2500,
        "moneyOutThresholdUsd": 1500,
        "lowBalanceThresholdUsd": 500,
        "currency": "USD",
    }
    assert hk["requirements"][0]["weight"] == 40
    assert jp["requirements"][1]["weight"] == 0


def test_legacy_ordinary_verification_statuses_do_not_gate_submission_scoring(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    database["visaapplications"].documents.append(
        {
            "_id": "application-pending",
            "customer": "test-user",
            "completenessScore": 0,
            "requirementSnapshot": [
                {
                    "requirementId": "passport",
                    "name": "Passport",
                    "required": True,
                    "weight": 60,
                },
                {
                    "requirementId": "photo",
                    "name": "Applicant photo",
                    "required": True,
                    "weight": 40,
                },
            ],
        }
    )
    database["documents"].documents.extend(
        [
            {
                "_id": "pending-passport",
                "applicationId": "application-pending",
                "requirementId": "passport",
                "status": "PENDING",
                "ocrStatus": "success",
            },
            {
                "_id": "pending-photo",
                "applicationId": "application-pending",
                "requirementId": "photo",
                "status": "PENDING",
                "ocrStatus": "manual_review",
            },
        ]
    )

    response = client.post(
        "/api/verification/run",
        json={"applicationId": "application-pending"},
        headers=_headers("STAFF"),
    )

    assert response.status_code == 200
    verification = response.json()["verification"]
    assert verification["status"] == "READY_FOR_STAFF_REVIEW"
    assert verification["completenessScore"] == 100
    assert verification["verificationPercentage"] == 0
    assert all(result["status"] == "UPLOADED" for result in verification["results"])
    assert database["visaapplications"].documents[0]["completenessScore"] == 100
    assert "provisionalStatus" not in database["visaapplications"].documents[0]
    assert all(
        document["status"] == "PENDING"
        for document in database["documents"].documents
    )


def test_legacy_ordinary_rejection_does_not_run_content_verification(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    database["visaapplications"].documents.append(
        {
            "_id": "application-1",
            "requirementSnapshot": [
                {
                    "requirementId": "passport",
                    "name": "Passport",
                    "required": True,
                    "weight": 100,
                }
            ],
        }
    )
    database["documents"].documents.append(
        {
            "_id": "rejected-passport",
            "applicationId": "application-1",
            "requirementId": "passport",
            "status": "REJECTED",
            "ocrStatus": "success",
        }
    )

    response = client.post(
        "/api/verification/run",
        json={"applicationId": "application-1"},
        headers=_headers("STAFF"),
    )

    assert response.status_code == 200
    verification = response.json()["verification"]
    assert verification["status"] == "READY_FOR_STAFF_REVIEW"
    assert verification["results"][0]["status"] == "UPLOADED"


def test_verification_is_blocked_until_all_ocr_pages_are_complete(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    database["visaapplications"].documents.append(
        {
            "_id": "application-ocr",
            "requirementSnapshot": [
                {
                    "requirementId": "bank",
                    "name": "Bank Statement",
                    "code": "bank_statement",
                    "required": True,
                    "weight": 100,
                }
            ],
        }
    )
    document = {
        "_id": "passport-ocr",
        "applicationId": "application-ocr",
        "requirementId": "bank",
        "requirementCode": "bank_statement",
        "fileName": "passport.pdf",
        "status": "PENDING",
        "workflowStatus": "OCR_PROCESSING",
        "ocrStatus": "OCR_PROCESSING",
        "ocrPagesProcessed": 2,
        "ocrTotalPages": 3,
        "ocrProgressPercent": 67,
    }
    database["documents"].documents.append(document)

    processing = client.post(
        "/api/verification/run",
        json={"applicationId": "application-ocr"},
        headers=_headers("STAFF"),
    )
    assert processing.status_code == 409
    assert "passport.pdf" in processing.json()["message"]
    assert not database["verifications"].documents

    document.update(
        {
            "workflowStatus": "OCR_COMPLETED",
            "ocrStatus": "OCR_COMPLETED",
            "ocrPagesProcessed": 2,
            "ocrPageNumbers": [1, 2, 3],
            "ocrProgressPercent": 100,
        }
    )
    incomplete = client.post(
        "/api/verification/run",
        json={"applicationId": "application-ocr"},
        headers=_headers("STAFF"),
    )
    assert incomplete.status_code == 409
    assert not database["verifications"].documents

    document["ocrPagesProcessed"] = 3
    completed = client.post(
        "/api/verification/run",
        json={"applicationId": "application-ocr"},
        headers=_headers("STAFF"),
    )
    assert completed.status_code == 200


@pytest.mark.parametrize(
    ("filename", "content", "mime_type"),
    [
        ("passport.png", b"\x89PNG\r\n\x1a\nimage", "image/png"),
        ("passport.pdf", b"%PDF-1.7\nfile", "application/pdf"),
    ],
)
def test_ordinary_document_upload_does_not_start_ocr(
    entity_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
    temporary_model_dir: Path,
    filename: str,
    content: bytes,
    mime_type: str,
) -> None:
    client, database = entity_client
    application = {
        "_id": "application-upload",
        "customer": "test-user",
        "visaTypeId": "visa-type",
        "verificationMetricsCurrent": True,
        "ordinaryRequirementAssessmentCurrent": True,
        "documentReadiness": 100,
        "verificationPercentage": 100,
    }
    requirement = {
        "_id": "passport-requirement",
        "visaTypeId": "visa-type",
        "code": "passport",
        "acceptedFormats": ["png", "pdf"],
        "maxFileSize": 10 * 1024 * 1024,
        "allowMultiple": False,
    }
    database["visaapplications"].documents.append(application)
    database["visarequirements"].documents.append(requirement)
    monkeypatch.setattr(
        documents_api, "_PRIVATE_DIR", temporary_model_dir
    )
    scheduled: list[str] = []
    monkeypatch.setattr(
        documents_api,
        "_schedule_document_ocr",
        lambda document, *_args: scheduled.append(document["_id"]) or True,
    )

    response = client.post(
        "/api/documents/upload",
        data={
            "applicationId": "application-upload",
            "requirementId": "passport-requirement",
        },
        files={"file": (filename, content, mime_type)},
        headers=_headers("STAFF"),
    )

    assert response.status_code == 201
    document = response.json()["document"]
    assert document["workflowStatus"] == "UPLOADED"
    assert document["ocrStatus"] == "NOT_REQUIRED"
    assert document["status"] == "UPLOADED"
    assert document["ocrConfidence"] is None
    assert response.json()["ocr"]["confidence"] is None
    assert document["ocrProgressPercent"] == 0
    assert scheduled == []
    assert Path(document["fileName"]).name == filename
    reopened_documents = client.get(
        "/api/documents",
        params={"applicationId": "application-upload"},
        headers=_headers("STAFF"),
    )
    assert reopened_documents.status_code == 200
    assert reopened_documents.json()["documents"][0]["_id"] == document["_id"]
    preview = client.get(
        f"/api/documents/{document['_id']}/content",
        headers=_headers("STAFF"),
    )
    assert preview.status_code == 200
    assert preview.content == content
    stored_document = database["documents"].documents[0]
    stored_application = database["visaapplications"].documents[0]
    assert stored_application["verificationMetricsCurrent"] is False
    current_application = next(
        item
        for item in database["visaapplications"].documents
        if item["_id"] == "application-upload"
    )
    assert current_application["ordinaryRequirementAssessmentCurrent"] is False
    stored_document.update(
        {
            "workflowStatus": "OCR_PROCESSING",
            "ocrStatus": "OCR_PROCESSING",
            "ocrPagesProcessed": 2,
            "ocrTotalPages": 5,
            "ocrProgressPercent": 40,
        }
    )
    progress = client.get(
        f"/api/documents/{document['_id']}/processing",
        headers=_headers("STAFF"),
    )
    assert progress.status_code == 200
    assert progress.json()["pagesProcessed"] == 2
    assert progress.json()["totalPages"] == 5
    assert progress.json()["progressPercent"] == 40

    failed_replacement = client.post(
        "/api/documents/upload",
        data={
            "applicationId": "application-upload",
            "requirementId": "passport-requirement",
            "replaceDocumentId": document["_id"],
        },
        files={"file": ("invalid.txt", b"invalid", "text/plain")},
        headers=_headers("STAFF"),
    )
    assert failed_replacement.status_code == 400
    replacement_response = client.post(
        "/api/documents/upload",
        data={
            "applicationId": "application-upload",
            "requirementId": "passport-requirement",
            "replaceDocumentId": document["_id"],
        },
        files={"file": (filename, content, mime_type)},
        headers=_headers("STAFF"),
    )
    assert replacement_response.status_code == 201
    replacement = replacement_response.json()["document"]
    original_document = next(
        item
        for item in database["documents"].documents
        if item["_id"] == document["_id"]
    )
    replacement_document = next(
        item
        for item in database["documents"].documents
        if item["_id"] == replacement["_id"]
    )
    assert original_document["status"] == "REPLACED"
    assert replacement["_id"] != document["_id"]

    stored_application["ordinaryRequirementAssessmentCurrent"] = True
    removed = client.delete(
        f"/api/documents/{replacement['_id']}",
        headers=_headers("STAFF"),
    )
    assert removed.status_code == 200
    assert next(
        item
        for item in database["documents"].documents
        if item["_id"] == replacement["_id"]
    )["status"] == "DELETED"
    current_application = next(
        item
        for item in database["visaapplications"].documents
        if item["_id"] == "application-upload"
    )
    assert current_application["ordinaryRequirementAssessmentCurrent"] is False
    assert not Path(replacement_document["storagePath"]).exists()


@pytest.mark.parametrize(
    ("requirement_code", "filename", "content", "mime_type"),
    [
        ("passport", "passport.pdf", b"%PDF-1.7\nfile", "application/pdf"),
        ("photo", "photo.png", b"\x89PNG\r\n\x1a\nimage", "image/png"),
    ],
)
def test_deferred_upload_saves_only_without_ocr_or_scoring(
    entity_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
    temporary_model_dir: Path,
    requirement_code: str,
    filename: str,
    content: bytes,
    mime_type: str,
) -> None:
    client, database = entity_client
    application = {
        "_id": "application-deferred-upload",
        "customer": "test-user",
        "visaTypeId": "visa-type",
        "verificationMetricsCurrent": True,
        "documentReadiness": 83,
    }
    requirement = {
        "_id": "deferred-requirement",
        "visaTypeId": "visa-type",
        "code": requirement_code,
        "acceptedFormats": [filename.rsplit(".", 1)[-1]],
        "maxFileSize": 10 * 1024 * 1024,
        "allowMultiple": False,
    }
    database["visaapplications"].documents.append(application)
    database["visarequirements"].documents.append(requirement)
    monkeypatch.setattr(documents_api, "_PRIVATE_DIR", temporary_model_dir)
    scheduled: list[str] = []
    photo_checks: list[str] = []
    score_refreshes: list[str] = []
    monkeypatch.setattr(
        documents_api,
        "_schedule_document_ocr",
        lambda document, _database, _attempt: scheduled.append(document["_id"])
        or True,
    )

    async def verify_photo(document, *_args, **_kwargs):
        photo_checks.append(document["_id"])

    async def refresh_score(_database, target_application):
        score_refreshes.append(str(target_application["_id"]))

    monkeypatch.setattr(
        documents_api, "_run_automated_document_verification", verify_photo
    )
    monkeypatch.setattr(documents_api, "_refresh_application_score", refresh_score)

    response = client.post(
        "/api/documents/upload",
        data={
            "applicationId": application["_id"],
            "requirementId": requirement["_id"],
            "deferProcessing": "true",
        },
        files={"file": (filename, content, mime_type)},
        headers=_headers("STAFF"),
    )

    assert response.status_code == 201
    saved = response.json()["document"]
    assert saved["status"] == "UPLOADED"
    assert saved["workflowStatus"] == "UPLOADED"
    assert saved["ocrStatus"] == "NOT_REQUIRED"
    assert saved["extractedFields"] == {}
    assert saved["ocrProgressPercent"] == 0
    assert scheduled == []
    assert photo_checks == []
    assert score_refreshes == []
    stored_document = database["documents"].documents[0]
    assert Path(stored_document["storagePath"]).read_bytes() == content


def test_submitted_verification_does_not_process_ordinary_document_contents(
    monkeypatch,
) -> None:
    database = FakeDatabase()
    application = {
        "_id": "submitted-application",
        "status": "SUBMITTED",
        "verificationJobStatus": "QUEUED",
        "requirementSnapshot": [
            {"requirementId": "passport-requirement", "required": True}
        ],
        "applicableRequirementIds": ["passport-requirement"],
    }
    document = {
        "_id": "submitted-passport",
        "applicationId": application["_id"],
        "requirementId": "passport-requirement",
        "requirementCode": "passport",
        "status": "UPLOADED",
        "ocrStatus": "NOT_REQUIRED",
        "storagePath": "retained-original.pdf",
    }
    database["visaapplications"].documents.append(application)
    database["documents"].documents.append(document)
    task_registry = {}
    verification_calls = []
    monkeypatch.setattr(verification_api, "_OCR_TASKS", task_registry)

    def schedule_ocr(*_args):
        raise AssertionError("Ordinary documents must not be sent for OCR")

    async def verify_application(*_args):
        verification_calls.append(True)
        return SimpleNamespace(
            status_code=200,
            body=b'{"verification":{"status":"READY_FOR_STAFF_REVIEW"}}',
        )

    monkeypatch.setattr(verification_api, "_schedule_document_ocr", schedule_ocr)
    monkeypatch.setattr(verification_api, "run_verification", verify_application)

    asyncio.run(
        verification_api.process_submitted_application_verification(
            application["_id"], database, {"id": "staff-user", "role": "STAFF"}
        )
    )

    saved_application = database["visaapplications"].documents[0]
    saved_document = database["documents"].documents[0]
    assert saved_application["verificationStatus"] == "READY_FOR_STAFF_REVIEW"
    assert saved_application["verificationJobStatus"] == "COMPLETED"
    assert saved_document["storagePath"] == "retained-original.pdf"
    assert saved_document["status"] == "UPLOADED"
    assert saved_document["ocrStatus"] == "NOT_REQUIRED"
    assert verification_calls == [True]

def test_application_verification_status_returns_lightweight_payload(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client

    application_id = "lightweight-status-application"
    database["visaapplications"].documents.append(
        {
            "_id": application_id,
            "status": "DRAFT",
            "verificationStatus": "VERIFYING",
            "verificationJobStatus": "PROCESSING",
            "verificationProgress": {
                "stage": "OCR",
                "completedDocuments": 2,
                "totalDocuments": 5,
                "percent": 40,
            },
            "verificationError": None,
        }
    )

    response = client.get(
        f"/api/verification/status/{application_id}",
        headers=_headers("STAFF"),
    )

    assert response.status_code == 200
    assert response.json() == {
        "verificationStatus": "VERIFYING",
        "verificationJobStatus": "PROCESSING",
        "verificationProgress": {
            "stage": "OCR",
            "completedDocuments": 2,
            "totalDocuments": 5,
            "percent": 40,
        },
        "verificationError": None,
    }


def test_application_verification_status_returns_404_for_missing_application(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, _database = entity_client

    response = client.get(
        "/api/verification/status/nonexistent-application",
        headers=_headers("STAFF"),
    )

    assert response.status_code == 404
def test_automatic_review_verification_does_not_queue_duplicate_jobs(
    entity_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
) -> None:
    client, database = entity_client
    application = {
        "_id": "draft-review-application",
        "customer": "test-user",
        "status": "DRAFT",
    }
    database["visaapplications"].documents.append(application)
    queued: list[str] = []

    async def process_review(application_id, _database, _principal, **_kwargs):
        queued.append(application_id)

    monkeypatch.setattr(
        verification_api, "process_application_review_verification", process_review
    )
    headers = _headers("STAFF")

    first = client.post(
        "/api/verification/auto",
        json={"applicationId": application["_id"]},
        headers=headers,
    )
    application["verificationJobStatus"] = "COMPLETED"
    application["verificationStatus"] = "NEEDS_REVIEW"
    second = client.post(
        "/api/verification/auto",
        json={"applicationId": application["_id"]},
        headers=headers,
    )
    application["travelPurpose"] = "Business travel"
    third = client.post(
        "/api/verification/auto",
        json={"applicationId": application["_id"]},
        headers=headers,
    )

    assert first.status_code == 202
    assert second.status_code == 202
    assert third.status_code == 202
    assert first.json()["verificationJobStatus"] == "QUEUED"
    assert second.json()["verificationJobStatus"] == "COMPLETED"
    assert third.json()["verificationJobStatus"] == "QUEUED"
    assert queued == [application["_id"], application["_id"]]


def test_submission_preserves_completed_needs_review_without_requeueing(
    entity_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
) -> None:
    client, database = entity_client
    application = {
        "_id": "reviewed-needs-review",
        "customer": "test-user",
        "status": "DRAFT",
        "verificationStatus": "NEEDS_REVIEW",
        "verificationJobStatus": "COMPLETED",
        "requirementSnapshot": [],
        "applicableRequirementIds": [],
        "applicantFieldSnapshot": [],
    }
    database["visaapplications"].documents.append(application)
    queued: list[str] = []

    async def process_submission(application_id, *_args, **_kwargs):
        queued.append(application_id)

    monkeypatch.setattr(
        verification_api,
        "process_submitted_application_verification",
        process_submission,
    )

    response = client.put(
        f"/api/applications/{application['_id']}",
        json={"status": "SUBMITTED"},
        headers=_headers("STAFF"),
    )

    assert response.status_code == 200
    submitted = response.json()["application"]
    assert submitted["status"] == "SUBMITTED"
    assert submitted["verificationStatus"] == "NEEDS_REVIEW"
    assert submitted["verificationJobStatus"] == "COMPLETED"
    assert queued == []


def test_review_verification_does_not_schedule_ocr_for_ordinary_documents(
    monkeypatch,
) -> None:
    database = FakeDatabase()
    application = {
        "_id": "draft-review-ocr-failure",
        "status": "DRAFT",
        "verificationJobStatus": "QUEUED",
        "requirementSnapshot": [],
    }
    document = {
        "_id": "review-ocr-failure-document",
        "applicationId": application["_id"],
        "fileName": "passport.pdf",
        "storagePath": "original-private-file.pdf",
        "requirementCode": "passport",
        "status": "UPLOADED",
        "ocrStatus": "NOT_REQUIRED",
    }
    database["visaapplications"].documents.append(application)
    database["documents"].documents.append(document)
    verification_calls: list[bool] = []

    async def verify_application(*_args):
        verification_calls.append(True)
        return SimpleNamespace(
            status_code=200,
            body=b'{"verification":{"status":"NEEDS_REVIEW"}}',
        )

    monkeypatch.setattr(verification_api, "_OCR_TASKS", {})
    scheduled: list[str] = []

    def schedule_ocr(document, *_args):
        scheduled.append(document["_id"])
        return False

    monkeypatch.setattr(verification_api, "_schedule_document_ocr", schedule_ocr)
    monkeypatch.setattr(verification_api, "run_verification", verify_application)

    asyncio.run(
        verification_api.process_application_review_verification(
            application["_id"], database, {"id": "test-user", "role": "STAFF"}
        )
    )

    saved_application = database["visaapplications"].documents[0]
    saved_document = database["documents"].documents[0]
    assert saved_application["status"] == "DRAFT"
    assert saved_application["verificationStatus"] == "NEEDS_REVIEW"
    assert saved_application["verificationJobStatus"] == "COMPLETED"
    assert saved_document["ocrStatus"] == "NOT_REQUIRED"
    assert saved_document["storagePath"] == "original-private-file.pdf"
    assert verification_calls == [True]
    assert scheduled == []


def test_additional_document_upload_is_application_scoped_without_a_requirement(
    entity_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
    temporary_model_dir: Path,
) -> None:
    client, database = entity_client
    database["visaapplications"].documents.append(
        {
            "_id": "application-additional-upload",
            "customer": "test-user",
            "visaTypeId": "visa-type",
        }
    )
    scheduled_documents = []
    monkeypatch.setattr(documents_api, "_PRIVATE_DIR", temporary_model_dir)
    monkeypatch.setattr(
        documents_api,
        "_schedule_document_ocr",
        lambda document, _database, _attempt: scheduled_documents.append(document)
        or True,
    )

    response = client.post(
        "/api/documents/upload",
        data={
            "applicationId": "application-additional-upload",
            "additionalDocumentName": "Company Profile",
            "employmentType": "company",
        },
        files={
            "file": (
                "company-profile.pdf",
                b"%PDF-1.7\nadditional document",
                "application/pdf",
            )
        },
        headers=_headers("STAFF"),
    )

    assert response.status_code == 201, response.text
    document = response.json()["document"]
    assert document["applicationId"] == "application-additional-upload"
    assert document["requirementId"] == ""
    assert document["requirementCode"] == "other_supporting_document"
    assert (
        documents_api._document_type({"code": document["requirementCode"]})
        == "other"
    )
    assert document["requirementMaximumPoints"] == 0
    assert document["isAdditionalDocument"] is True
    assert document["additionalDocumentName"] == "Company Profile"
    assert document["employmentType"] == "company"
    assert document["fileName"] == "company-profile.pdf"
    assert document["ocrStatus"] == "NOT_REQUIRED"
    assert database["visarequirements"].documents == []
    assert scheduled_documents == []


def test_additional_document_metadata_is_preserved_in_verification_results() -> None:
    result = verification_reports_api._public_document_result(
        {
            "_id": "additional-document-report",
            "applicationId": "application-additional-upload",
            "requirementId": "",
            "requirementCode": "other_supporting_document",
            "fileName": "company-profile.pdf",
            "isAdditionalDocument": True,
            "additionalDocumentName": "Company Profile",
            "employmentType": "company",
            "status": "PROCESSING",
            "ocrStatus": "OCR_PENDING",
        },
        [],
    )

    assert result["isAdditionalDocument"] is True
    assert result["additionalDocumentName"] == "Company Profile"
    assert result["employmentType"] == "company"
    assert result["requirementId"] == ""
    assert result["assignedPoints"] == 0
    assert result["awardedPoints"] == 0


@pytest.mark.parametrize(
    "requirement_code",
    [
        "passport",
        "national_id",
        "employment_letter",
        "salary_slip",
        "leave_letter",
        "patent",
        "business_registration",
        "marriage_certificate",
        "family_book",
        "birth_certificate",
        "other_supporting_document",
        "photo",
        "future_configured_evidence",
    ],
)
def test_ordinary_document_upload_never_starts_ocr_or_content_verification(
    entity_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
    temporary_model_dir: Path,
    requirement_code: str,
) -> None:
    client, database = entity_client
    application = {
        "_id": f"application-{requirement_code}",
        "customer": "test-user",
        "visaTypeId": "visa-type",
    }
    requirement = {
        "_id": f"requirement-{requirement_code}",
        "visaTypeId": "visa-type",
        "code": requirement_code,
        "acceptedFormats": ["png"],
        "maxFileSize": 1024 * 1024,
    }
    database["visaapplications"].documents.append(application)
    database["visarequirements"].documents.append(requirement)
    monkeypatch.setattr(documents_api, "_PRIVATE_DIR", temporary_model_dir)
    scheduled: list[str] = []
    content_checks: list[str] = []
    monkeypatch.setattr(
        documents_api,
        "_schedule_document_ocr",
        lambda document, *_args: scheduled.append(document["_id"]) or True,
    )

    async def verify_content(document, *_args, **_kwargs):
        content_checks.append(document["_id"])

    monkeypatch.setattr(
        documents_api, "_run_automated_document_verification", verify_content
    )
    response = client.post(
        "/api/documents/upload",
        data={
            "applicationId": application["_id"],
            "requirementId": requirement["_id"],
        },
        files={
            "file": (
                f"{requirement_code}.png",
                b"\x89PNG\r\n\x1a\nsynthetic evidence",
                "image/png",
            )
        },
        headers=_headers("STAFF"),
    )

    assert response.status_code == 201, response.text
    document = response.json()["document"]
    assert document["status"] == "UPLOADED"
    assert document["workflowStatus"] == "UPLOADED"
    assert document["ocrStatus"] == "NOT_REQUIRED"
    assert document["extractedFields"] == {}
    assert scheduled == []
    assert content_checks == []


def test_generic_ocr_endpoint_rejects_ordinary_documents_but_keeps_bank_ocr(
    entity_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
) -> None:
    client, _database = entity_client
    calls: list[str] = []

    async def run_ocr(_content, _filename, requirement_code):
        calls.append(requirement_code)
        return {"fields": {}, "status": "completed"}

    monkeypatch.setattr(documents_api, "_run_ocr", run_ocr)
    headers = _headers("STAFF")

    ordinary = client.post(
        "/api/documents/ocr",
        data={"requirement_code": "future_configured_evidence"},
        files={"file": ("evidence.pdf", b"%PDF-1.7\nsynthetic", "application/pdf")},
        headers=headers,
    )
    bank_statement = client.post(
        "/api/documents/ocr",
        data={"requirement_code": "bank_statement"},
        files={"file": ("statement.pdf", b"%PDF-1.7\nsynthetic", "application/pdf")},
        headers=headers,
    )

    assert ordinary.status_code == 409
    assert bank_statement.status_code == 200
    assert calls == ["bank_statement"]


def test_bank_statement_upload_still_starts_ocr(
    entity_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
    temporary_model_dir: Path,
) -> None:
    client, database = entity_client
    application = {
        "_id": "application-bank-ocr",
        "customer": "test-user",
        "visaTypeId": "visa-type",
    }
    requirement = {
        "_id": "requirement-bank-ocr",
        "visaTypeId": "visa-type",
        "code": "bank_statement",
        "documentType": "BANK_STATEMENT",
        "acceptedFormats": ["pdf"],
        "maxFileSize": 1024 * 1024,
        "maxFiles": 3,
    }
    database["visaapplications"].documents.append(application)
    database["visarequirements"].documents.append(requirement)
    monkeypatch.setattr(documents_api, "_PRIVATE_DIR", temporary_model_dir)
    scheduled: list[str] = []
    monkeypatch.setattr(
        documents_api,
        "_schedule_document_ocr",
        lambda document, *_args: scheduled.append(document["_id"]) or True,
    )

    response = client.post(
        "/api/documents/upload",
        data={
            "applicationId": application["_id"],
            "requirementId": requirement["_id"],
        },
        files={
            "file": (
                "statement.pdf",
                b"%PDF-1.7\nsynthetic statement",
                "application/pdf",
            )
        },
        headers=_headers("STAFF"),
    )

    assert response.status_code == 201, response.text
    assert response.json()["document"]["ocrStatus"] == "OCR_PENDING"
    assert scheduled == [response.json()["document"]["_id"]]


def test_ordinary_document_retry_endpoints_do_not_run_ocr_or_content_checks(
    entity_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
) -> None:
    client, database = entity_client
    database["documents"].documents.extend(
        [
            {
                "_id": "retry-passport-ocr",
                "applicationId": "retry-application",
                "customerId": "test-user",
                "requirementCode": "passport",
                "status": "FAILED",
                "workflowStatus": "OCR_FAILED",
                "ocrStatus": "OCR_FAILED",
                "ocrAttempt": 1,
            },
            {
                "_id": "retry-passport-verification",
                "applicationId": "retry-application",
                "customerId": "test-user",
                "requirementCode": "passport",
                "status": "UPLOADED",
                "workflowStatus": "UPLOADED",
                "ocrStatus": "OCR_COMPLETED",
                "extractedFields": {"surname": "SYNTHETIC"},
            },
        ]
    )
    scheduled: list[str] = []
    content_checks: list[str] = []
    monkeypatch.setattr(
        documents_api,
        "_schedule_document_ocr",
        lambda document, *_args: scheduled.append(document["_id"]) or True,
    )

    async def verify_content(document, *_args, **_kwargs):
        content_checks.append(document["_id"])

    monkeypatch.setattr(
        documents_api, "_run_automated_document_verification", verify_content
    )
    ocr_retry = client.post(
        "/api/documents/retry-passport-ocr/ocr/retry",
        headers=_headers("STAFF"),
    )
    verification_retry = client.post(
        "/api/documents/retry-passport-verification/verification/retry",
        headers=_headers("STAFF"),
    )

    assert ocr_retry.status_code == 409
    assert verification_retry.status_code == 409
    assert scheduled == []
    assert content_checks == []


def test_application_review_does_not_schedule_ocr_for_ordinary_documents(
    monkeypatch,
) -> None:
    database = FakeDatabase()
    application = {
        "_id": "evidence-only-review",
        "status": "SUBMITTED",
        "verificationJobStatus": "QUEUED",
        "requirementSnapshot": [
            {
                "requirementId": "passport-requirement",
                "code": "passport",
                "required": True,
            },
        ],
        "applicableRequirementIds": ["passport-requirement"],
    }
    document = {
        "_id": "evidence-only-passport",
        "applicationId": application["_id"],
        "requirementId": "passport-requirement",
        "requirementCode": "passport",
        "status": "UPLOADED",
        "ocrStatus": "NOT_REQUIRED",
    }
    database["visaapplications"].documents.append(application)
    database["documents"].documents.append(document)
    scheduled: list[str] = []
    verification_calls: list[bool] = []

    def schedule_ocr(document, *_args):
        scheduled.append(document["_id"])
        return False

    async def verify_application(*_args):
        verification_calls.append(True)
        return SimpleNamespace(
            status_code=200,
            body=b'{"verification":{"status":"READY_FOR_STAFF_REVIEW"}}',
        )

    monkeypatch.setattr(verification_api, "_OCR_TASKS", {})
    monkeypatch.setattr(verification_api, "_schedule_document_ocr", schedule_ocr)
    monkeypatch.setattr(verification_api, "run_verification", verify_application)
    asyncio.run(
        verification_api.process_submitted_application_verification(
            application["_id"],
            database,
            {"id": "staff-user", "role": "STAFF"},
        )
    )

    assert scheduled == []
    assert verification_calls == [True]
    assert database["documents"].documents[0]["ocrStatus"] == "NOT_REQUIRED"


def test_additional_document_upload_rejects_an_unknown_employment_type(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    database["visaapplications"].documents.append(
        {
            "_id": "application-invalid-additional-upload",
            "customer": "test-user",
            "visaTypeId": "visa-type",
        }
    )

    response = client.post(
        "/api/documents/upload",
        data={
            "applicationId": "application-invalid-additional-upload",
            "additionalDocumentName": "Company Profile",
            "employmentType": "company-owner",
        },
        files={
            "file": (
                "company-profile.pdf",
                b"%PDF-1.7\nadditional document",
                "application/pdf",
            )
        },
        headers=_headers("STAFF"),
    )

    assert response.status_code == 400
    assert response.json()["message"] == (
        "A valid employment type is required for additional documents"
    )
    assert database["documents"].documents == []


def test_bank_statement_requirement_accepts_up_to_three_files(
    entity_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
    temporary_model_dir: Path,
) -> None:
    client, database = entity_client
    database["visaapplications"].documents.append(
        {
            "_id": "application-bank-uploads",
            "customer": "test-user",
            "visaTypeId": "visa-type",
        }
    )
    database["visarequirements"].documents.append(
        {
            "_id": "bank-requirement",
            "visaTypeId": "visa-type",
            "name": "Bank Statement",
            "documentType": "BANK_STATEMENT",
            "acceptedFormats": ["pdf"],
            "maxFileSize": 10 * 1024 * 1024,
            "allowMultiple": False,
        }
    )
    monkeypatch.setattr(documents_api, "_PRIVATE_DIR", temporary_model_dir)
    monkeypatch.setattr(
        documents_api,
        "_schedule_document_ocr",
        lambda _document, _database, _attempt: True,
    )

    responses = [
        client.post(
            "/api/documents/upload",
            data={
                "applicationId": "application-bank-uploads",
                "requirementId": "bank-requirement",
            },
            files={"file": (f"statement-{index}.pdf", b"%PDF-1.7\nstatement", "application/pdf")},
            headers=_headers("STAFF"),
        )
        for index in range(1, 5)
    ]

    assert [response.status_code for response in responses] == [
        201,
        201,
        201,
        409,
    ]
    assert "maximum of 3" in responses[-1].json()["message"]

    database["documents"].documents.clear()
    database["visaapplications"].documents.append(
        {
            "_id": "application-bank-uploads-limited",
            "customer": "test-user",
            "visaTypeId": "visa-type",
        }
    )
    database["visarequirements"].documents.append(
        {
            "_id": "bank-requirement-limited",
            "visaTypeId": "visa-type",
            "name": "Limited Bank Statement",
            "documentType": "BANK_STATEMENT",
            "acceptedFormats": ["pdf"],
            "maxFileSize": 10 * 1024 * 1024,
            "maxFiles": 2,
            "status": "ACTIVE",
        }
    )
    limited_responses = [
        client.post(
            "/api/documents/upload",
            data={
                "applicationId": "application-bank-uploads-limited",
                "requirementId": "bank-requirement-limited",
            },
            files={"file": (f"limited-{index}.pdf", b"%PDF-1.7\nstatement", "application/pdf")},
            headers=_headers("STAFF"),
        )
        for index in range(1, 4)
    ]
    assert [response.status_code for response in limited_responses] == [
        201,
        201,
        409,
    ], [response.json() for response in limited_responses]
    assert "maximum of 2" in limited_responses[-1].json()["message"]


def test_photo_upload_is_saved_without_content_verification(
    entity_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
    temporary_model_dir: Path,
) -> None:
    client, database = entity_client
    application = {
        "_id": "application-photo-upload",
        "customer": "test-user",
        "visaTypeId": "visa-type",
    }
    requirement = {
        "_id": "photo-requirement",
        "visaTypeId": "visa-type",
        "code": "applicant_photo",
        "name": "Photo",
        "acceptedFormats": ["png"],
        "maxFileSize": 10 * 1024 * 1024,
        "allowMultiple": False,
    }
    database["visaapplications"].documents.append(application)
    database["visarequirements"].documents.append(requirement)
    monkeypatch.setattr(documents_api, "_PRIVATE_DIR", temporary_model_dir)
    scheduled = []
    monkeypatch.setattr(
        documents_api,
        "_schedule_document_ocr",
        lambda *_args: scheduled.append(True) or True,
    )

    content_checks = []

    async def verify_photo(*_args, **_kwargs):
        content_checks.append(True)

    monkeypatch.setattr(
        documents_api, "_run_automated_document_verification", verify_photo
    )
    response = client.post(
        "/api/documents/upload",
        data={
            "applicationId": "application-photo-upload",
            "requirementId": "photo-requirement",
        },
        files={"file": ("photo.png", b"\x89PNG\r\n\x1a\nphoto", "image/png")},
        headers=_headers("STAFF"),
    )

    assert response.status_code == 201
    document = response.json()["document"]
    assert document["requirementCode"] == "photo"
    assert document["ocrStatus"] == "NOT_REQUIRED"
    assert document["status"] == "UPLOADED"
    assert scheduled == []
    assert content_checks == []
    assert documents_api._document_type({"code": "applicant_photo"}) == "photo"


def test_retrying_photo_does_not_run_ocr_or_content_verification(
    entity_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
) -> None:
    client, database = entity_client
    database["documents"].documents.append(
        {
            "_id": "failed-photo",
            "applicationId": "application-photo",
            "customerId": "test-user",
            "requirementId": "photo-requirement",
            "requirementCode": "applicant_photo",
            "status": "FAILED",
            "workflowStatus": "OCR_FAILED",
            "ocrStatus": "OCR_FAILED",
            "ocrAttempt": 1,
        }
    )
    scheduled = []
    monkeypatch.setattr(
        documents_api,
        "_schedule_document_ocr",
        lambda *_args: scheduled.append(True) or True,
    )
    content_checks = []

    async def verify_photo(*_args, **_kwargs):
        content_checks.append(True)

    monkeypatch.setattr(
        documents_api, "_run_automated_document_verification", verify_photo
    )
    response = client.post(
        "/api/documents/failed-photo/ocr/retry",
        headers=_headers("STAFF"),
    )

    assert response.status_code == 409
    assert scheduled == []
    assert content_checks == []


def test_verification_rejects_a_duplicate_in_progress_request(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    database["visaapplications"].documents.append(
        {
            "_id": "application-running",
            "verificationInProgress": True,
            "requirementSnapshot": [],
        }
    )

    response = client.post(
        "/api/verification/run",
        json={"applicationId": "application-running"},
        headers=_headers("STAFF"),
    )

    assert response.status_code == 409
    assert response.json()["message"] == "Verification is already in progress"
    assert not database["verifications"].documents


def test_ocr_retry_clears_stale_results_and_returns_to_processing(
    entity_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
) -> None:
    client, database = entity_client
    document = {
        "_id": "retry-document",
        "applicationId": "retry-application",
        "customerId": "test-user",
        "requirementCode": "bank_statement",
        "status": "FAILED",
        "workflowStatus": "FAILED",
        "ocrStatus": "OCR_FAILED",
        "ocrAttempt": 1,
        "extractedFields": {"fullName": "Old OCR text"},
        "automatedVerification": {"status": "FAILED"},
        "automatedVerificationStatus": "FAILED",
        "bankStatementAnalysis": {"financialRequirementStatus": "FAIL"},
        "rejectionReason": "Previous OCR attempt failed",
        "awardedPoints": 0,
    }
    database["documents"].documents.append(document)
    monkeypatch.setattr(
        documents_api,
        "_schedule_document_ocr",
        lambda _document, _database, _attempt: True,
    )

    response = client.post(
        "/api/documents/retry-document/ocr/retry",
        headers=_headers("STAFF"),
    )

    assert response.status_code == 200
    retried = response.json()["document"]
    assert retried["status"] == "PROCESSING"
    assert retried["ocrStatus"] == "OCR_PENDING"
    assert retried["extractedFields"] == {}
    assert retried["automatedVerification"] is None
    assert retried["bankStatementAnalysis"] is None
    assert retried["rejectionReason"] == ""


def test_manual_document_review_requires_a_reason_and_records_overrides(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    document = {
        "_id": "document-review",
        "applicationId": "application-review",
        "customerId": "test-user",
        "requirementCode": "bank_statement",
        "status": "PENDING",
        "ocrStatus": "OCR_PROCESSING",
        "ocrPagesProcessed": 0,
        "ocrTotalPages": 2,
    }
    database["documents"].documents.append(document)
    blocked_ocr = client.patch(
        "/api/documents/document-review/review",
        json={
            "status": "VERIFIED",
            "reason": "The original document is not available",
        },
        headers=_headers("STAFF"),
    )
    assert blocked_ocr.status_code == 409
    assert "complete OCR evidence" in blocked_ocr.json()["message"]

    document.update(
        {
            "ocrStatus": "OCR_COMPLETED",
            "ocrPagesProcessed": 2,
            "ocrTotalPages": 2,
            "ocrPageNumbers": [1, 2],
            "ocrProgressPercent": 100,
        }
    )
    manual_review = client.patch(
        "/api/documents/document-review/review",
        json={
            "status": "REJECTED",
            "rejectionReason": "Supporting evidence is inconsistent",
        },
        headers=_headers("STAFF"),
    )
    assert manual_review.status_code == 200
    assert document["status"] == "REJECTED"
    assert document["manualReviewHistory"][0]["actorRole"] == "STAFF"
    assert document["manualReviewHistory"][0]["reason"] == (
        "Supporting evidence is inconsistent"
    )

    database["verifications"].documents.append(
        {
            "_id": "verification-review",
            "applicationId": "application-review",
            "results": [{"documentIds": ["document-review"]}],
        }
    )
    manual_override = client.patch(
        "/api/documents/document-review/review",
        json={
            "status": "VERIFIED",
            "reason": "Additional original evidence confirmed",
        },
        headers=_headers("STAFF"),
    )
    assert manual_override.status_code == 200
    assert document["status"] == "VERIFIED"
    assert len(document["manualReviewHistory"]) == 2


def test_source_review_report_reload_keeps_last_finalized_bank_score(
    entity_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
) -> None:
    client, database = entity_client
    application_id = "score-application"
    document_id = "DOC-7D04FFD1525F"
    requirement = {
        "_id": "score-bank",
        "requirementId": "score-bank",
        "visaTypeId": "score-visa",
        "name": "Bank statement",
        "code": "bank_statement",
        "status": "ACTIVE",
        "required": True,
        "weight": 45,
    }
    database["visaapplications"].documents.append(
        {
            "_id": application_id,
            "customer": "test-user",
            "visaType": "score-visa",
            "applicationNumber": "VD-SCORE",
            "requirementSnapshot": [requirement],
        }
    )
    database["customers"].documents.append(
        {"_id": "test-user", "fullName": "Test Applicant"}
    )
    database["visatypes"].documents.append(
        {"_id": "score-visa", "name": "Visitor", "destination": "Australia"}
    )
    database["visarequirements"].documents.append(requirement)
    transactions = [
        {
            "date": "2026-03-20",
            "description": f"Wire transfer {index}",
            "amount": 2000,
            "type": "credit",
            "direction": "credit",
            "currency": "USD",
            "balance": 6000 + index,
            "page": 2,
            "referenceNumber": f"WIRE-{index}",
        }
        for index in range(40)
    ]
    fields = {
        "currency": "USD",
        "statementStartDate": "2026-01-01",
        "statementEndDate": "2026-03-31",
        "transactionHistory": transactions,
    }

    def score_with_configured_source_penalty(_fields, **kwargs):
        source_reviews = kwargs.get("transaction_source_reviews") or {}
        configured_penalty = float(
            kwargs["config"]["unverified_source_penalty_points"]
        )
        penalty = (
            configured_penalty
            if source_reviews.get("0", {}).get("status") == "UNVERIFIED"
            else 0
        )
        components = {
            "ending_balance": {"points": 7.88, "maximum": 22.5, "available": True},
            "starting_balance": {"points": 6.66, "maximum": 6.75, "available": True},
            "transaction_history": {
                "points": 8.75 - penalty,
                "maximum": 9.0,
                "available": True,
            },
            "transaction_period": {"points": 6.75, "maximum": 6.75, "available": True},
        }
        score = calculate_bank_statement_score(components)
        score.update(
            {
                "totalPenaltyPoints": penalty,
                "transactionReviewRequirements": {
                    "unverifiedSourcePenaltyPoints": configured_penalty,
                    "maximumBankScore": 45,
                },
                "transactionReviews": [
                    {
                        "transactionIndex": index,
                        "requiresStaffReview": True,
                        "status": (
                            "UNVERIFIED"
                            if index == 0 and penalty
                            else "PENDING_REVIEW"
                        ),
                        "amount": transaction["amount"],
                        "currency": "USD",
                        "amountUsd": 2000,
                        "exchangeRateToUsd": 1,
                        "staffReviewThresholdUsd": 1000,
                        "reference": transaction["referenceNumber"],
                        "sourceEvidence": "Statement transaction row",
                        "evidenceReferences": [],
                        "transactionFlags": [
                            {
                                "flagType": "MONEY_IN_THRESHOLD",
                                "componentKey": "transaction_history",
                            }
                        ],
                    }
                    for index, transaction in enumerate(transactions)
                ],
            }
        )
        return {
            "transactions": transactions,
            "bankStatementScore": score,
            "financialRequirementStatus": "PASS",
            "reconciliation": {"status": "RECONCILED"},
        }

    monkeypatch.setattr(
        bank_statements_api, "score_bank_statement", score_with_configured_source_penalty
    )

    async def skip_aba_invalidation(*_args, **_kwargs):
        return None

    monkeypatch.setattr(bank_statements_api, "_invalidate_aba_case", skip_aba_invalidation)
    pre_review_analysis = score_with_configured_source_penalty(
        fields,
        config={"unverified_source_penalty_points": 0.5},
    )
    database["documents"].documents.append(
        {
            "_id": document_id,
            "applicationId": application_id,
            "requirementId": "score-bank",
            "requirementCode": "bank_statement",
            "status": "NEEDS_REVIEW",
            "ocrStatus": "OCR_COMPLETED",
            "extractedFields": fields,
            "bankStatementAnalysis": pre_review_analysis,
        }
    )

    saved = client.post(
        f"/api/bank-statements/documents/{document_id}/transactions/0/source-review",
        headers=_headers("STAFF"),
        json={"action": "SOURCE_UNVERIFIED", "sourceCategory": "UNKNOWN"},
    )
    assert saved.status_code == 200, saved.text
    assert "bankStatementAnalysis" not in saved.json()
    assert saved.json()["transactionReview"]["status"] == "UNVERIFIED"
    assert saved.json()["transactionReview"]["sourceDeduction"]["points"] == 0
    assert saved.json()["sourceReviewRecalculationStatus"] == "NOT_FINALIZED"
    persisted_document = next(
        item
        for item in database["documents"].documents
        if item["_id"] == document_id
    )
    assert persisted_document["bankStatementAnalysis"] == pre_review_analysis

    database["verifications"].documents.append(
        {
            "_id": "old-score-assessment",
            "applicationId": application_id,
            "createdAt": "2026-11-20T12:00:00Z",
            "results": [
                {
                    "bankStatements": [
                        {
                            "documentId": document_id,
                            "analysis": pre_review_analysis,
                        }
                    ]
                }
            ],
        }
    )
    reloaded = client.get(
        f"/api/verification/results/{application_id}",
        headers=_headers("STAFF"),
    )
    assert reloaded.status_code == 200, reloaded.text
    assert reloaded.headers["cache-control"] == "no-store"
    report_score = next(
        item
        for item in reloaded.json()["summary"]["bankStatementScore"]
        if item["documentId"] == document_id
    )
    report_document = next(
        item
        for item in reloaded.json()["documents"]
        if item["documentId"] == document_id
    )
    detailed_score = report_document["bankStatementAnalysis"]
    history = next(
        item
        for item in detailed_score["computedBankScore"]["components"]
        if item["key"] == "transaction_history"
    )
    displayed_categories = {
        item["key"]: item["points"]
        for item in detailed_score["computedBankScore"]["components"]
    }

    assert report_score["computedBankScore"]["points"] == 30.04
    assert report_score["requirementContribution"]["points"] == 30.04
    assert report_score["computedBankScore"]["maximum"] == 45
    assert report_score["score"]["points"] == report_score["computedBankScore"]["points"]
    assert (
        report_score["bankDiagnosticScore"]["points"]
        == report_score["computedBankScore"]["points"]
    )
    assert displayed_categories == {
        "ending_balance": 7.88,
        "starting_balance": 6.66,
        "transaction_history": 8.75,
        "transaction_period": 6.75,
    }
    assert history["points"] == 8.75
    assert sum(displayed_categories.values()) == 30.04
    assert detailed_score["bankStatementScore"]["points"] == 30.04
    assert detailed_score["computedBankScore"]["points"] == 30.04
    assert detailed_score["requirementContribution"]["points"] == 30.04
    assert detailed_score["bankStatementScore"]["pendingTransactionReviews"] == 40
    assert detailed_score["confirmedBankScore"]["status"] == "NOT_YET_CONFIRMED"
    assert detailed_score["staffReviewStatus"] == "PENDING_REVIEW"
    assert detailed_score["documentReviewStatus"] == "PENDING_REVIEW"
    assert detailed_score["authenticityStatus"] == "NOT_VERIFIED"


def test_saved_bank_requirement_validation_is_persisted_and_returned(
    entity_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
) -> None:
    client, database = entity_client
    visa_code = "VISA-HK-TOU-SIN-V90D-15D-VS-KHM"
    requirement = {
        "requirementId": "bank-requirement",
        "code": "bank_statement",
        "documentType": "BANK_STATEMENT",
        "name": "Bank statement",
        "required": True,
        "weight": 60,
        "documentConfiguration": {
            "minimumStatementPeriodMonths": 1,
            "minimumBalanceUsd": 1000,
            "moneyInThresholdUsd": 2000,
            "moneyOutThresholdUsd": 1000,
            "lowBalanceThresholdUsd": 1000,
            "currency": "USD",
        },
    }
    database["visaapplications"].documents.append(
        {
            "_id": "bank-case",
            "customer": "test-user",
            "visaTypeId": "hk-visa",
            "visaTypeCode": visa_code,
            "requirementSnapshot": [requirement],
            "status": "DRAFT",
        }
    )
    database["visatypes"].documents.append(
        {"_id": "hk-visa", "visaTypeCode": visa_code, "name": "Hong Kong"}
    )
    database["documents"].documents.append(
        {
            "_id": "bank-document",
            "applicationId": "bank-case",
            "requirementId": "bank-requirement",
            "requirementCode": "bank_statement",
            "documentReference": "DOC-C004B09A6C0B",
            "fileName": "statement.pdf",
            "status": "NEEDS_REVIEW",
            "ocrStatus": "OCR_COMPLETED",
            "ocrTotalPages": 5,
            "ocrPagesProcessed": 5,
            "ocrProgressPercent": 100,
            "ocrPageNumbers": [1, 2, 3, 4, 5],
            "extractedFields": {
                "statementStartDate": "2026-08-01",
                "statementEndDate": "2026-08-27",
                "closingBalance": 21125.60,
                "currency": "USD",
            },
            "bankStatementAnalysis": {
                "statementPeriod": {
                    "startDate": "2026-08-01",
                    "endDate": "2026-08-27",
                },
                "monthlyBalanceChecks": [],
            },
        }
    )

    async def keep_analysis(*_args, **_kwargs):
        return None

    monkeypatch.setattr(
        documents_api, "_persist_initial_bank_statement_analysis", keep_analysis
    )
    response = client.get(
        "/api/verification/results/bank-case", headers=_headers("STAFF")
    )

    assert response.status_code == 200, response.text
    result_document = response.json()["documents"][0]
    validation = result_document["bankStatementRequirementValidation"]
    assert validation["status"] == "PASS"
    assert validation["balanceStatus"] == "PASS"
    assert "periodStatus" not in validation
    assert "minimumStatementPeriodMonths" not in validation
    assert validation["applicationId"] == "bank-case"
    assert validation["documentReference"] == "DOC-C004B09A6C0B"
    assert result_document["status"] == "NEEDS_REVIEW"
    saved = next(
        item
        for item in database["documents"].documents
        if item["_id"] == "bank-document"
    )
    persisted_validation = saved["bankStatementRequirementValidation"]
    assert persisted_validation["applicationId"] == validation["applicationId"]
    assert persisted_validation["documentReference"] == validation["documentReference"]
    assert persisted_validation["configurationFingerprint"] == validation[
        "configurationFingerprint"
    ]
    saved_application = next(
        item
        for item in database["visaapplications"].documents
        if item["_id"] == "bank-case"
    )
    assert (
        saved_application["requirementSnapshot"][0]["documentConfiguration"][
            "minimumStatementPeriodMonths"
        ]
        == 1
    )


def test_results_reconcile_stale_finalized_bank_statement_status(
    entity_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
) -> None:
    client, database = entity_client
    bank_requirement = {
        "requirementId": "bank-requirement",
        "code": "bank_statement",
        "documentType": "BANK_STATEMENT",
        "name": "Bank_statement",
        "required": True,
        "maximumEarnedPoints": 45,
        "weight": 45,
        "acceptedFormats": ["pdf"],
    }
    passport_requirement = {
        "requirementId": "passport-requirement",
        "code": "passport",
        "name": "Passport",
        "required": True,
        "maximumEarnedPoints": 5,
        "weight": 5,
    }
    database["visaapplications"].documents.append(
        {
            "_id": "stale-bank-case",
            "customer": "test-user",
            "visaTypeId": "stale-bank-visa",
            "status": "SUBMITTED",
            "requirementSnapshot": [bank_requirement, passport_requirement],
            "ordinaryRequirementAssessmentCurrent": True,
        }
    )
    database["customers"].documents.append(
        {"_id": "test-user", "fullName": "SUY MENGLY"}
    )
    database["visatypes"].documents.append(
        {"_id": "stale-bank-visa", "name": "Japan Tourist Visa"}
    )
    database["documents"].documents.append(
        {
            "_id": "stale-bank-document",
            "applicationId": "stale-bank-case",
            "requirementId": "bank-requirement",
            "requirementCode": "bank_statement",
            "fileName": "Kom Dalin - Bank Statement 3 Months.pdf",
            "mimeType": "application/pdf",
            "status": "NEEDS_REVIEW",
            "workflowStatus": "NEEDS_REVIEW",
            "ocrStatus": "OCR_COMPLETED",
            "ocrTotalPages": 1,
            "ocrPagesProcessed": 1,
            "ocrProgressPercent": 100,
            "ocrPageNumbers": [1],
            "extractedFields": {
                "accountHolderName": "KOM DALIN",
                "statementStartDate": "2026-01-01",
                "statementEndDate": "2026-03-31",
            },
            "staffReviewStatus": "CONFIRMED",
            "documentReviewStatus": "CONFIRMED",
            "financialEvidenceStatus": "VERIFIED",
            "abaStatementAnalysis": {
                "analysisRevision": "verified-revision",
                "reviewStatus": "VERIFIED",
                "reconciliationStatus": "RECONCILED",
                "statementStrengthScore": 5.5,
                "score": {"provisional": False},
                "reviewBlockers": [],
                "staffReviewStatus": "CONFIRMED",
                "documentReviewStatus": "CONFIRMED",
                "financialEvidenceStatus": "VERIFIED",
            },
            "bankStatementAnalysis": {
                "financialRequirementStatus": "PASS",
                "bankStatementScore": {
                    "available": True,
                    "points": 42.5,
                    "maximum": 45,
                    "components": {
                        "ending_balance": {
                            "available": True,
                            "points": 22.5,
                            "maximum": 22.5,
                        },
                        "starting_balance": {
                            "available": True,
                            "points": 6.75,
                            "maximum": 6.75,
                        },
                        "transaction_history": {
                            "available": True,
                            "points": 6.5,
                            "maximum": 9,
                        },
                        "transaction_period": {
                            "available": True,
                            "points": 6.75,
                            "maximum": 6.75,
                        },
                    },
                },
            },
            "automatedVerification": {
                "status": "NEEDS_REVIEW",
                "baseStatus": "VERIFIED",
                "checks": [{"code": "BANK_INTERNAL", "status": "PASSED"}],
                "crossDocumentChecks": [
                    {
                        "code": "CROSS_PASSPORT_MISSING",
                        "status": "NEEDS_REVIEW",
                        "reason": "The passport requirement is missing.",
                    }
                ],
                "reasons": ["The passport requirement is missing."],
            },
        }
    )

    async def keep_analysis(*_args, **_kwargs):
        return None

    monkeypatch.setattr(
        documents_api, "_persist_initial_bank_statement_analysis", keep_analysis
    )
    response = client.get(
        "/api/verification/results/stale-bank-case",
        headers=_headers("STAFF"),
    )

    assert response.status_code == 200, response.text
    body = response.json()
    bank_document = body["documents"][0]
    assert bank_document["status"] == "VERIFIED"
    assert bank_document["awardedPoints"] == 42.5
    bank_score = next(
        item
        for item in body["summary"]["requirementScores"]
        if item["requirementId"] == "bank-requirement"
    )
    assert bank_score["earnedPoints"] == 42.5
    assert body["summary"]["earnedPoints"] == 42.5
    assert body["summary"]["maximumPoints"] == 50
    assert body["summary"]["status"] == "NEEDS_REVIEW"
    saved = next(
        item
        for item in database["documents"].documents
        if item["_id"] == "stale-bank-document"
    )
    assert saved["status"] == "VERIFIED"
    assert saved["automatedVerification"]["status"] == "NEEDS_REVIEW"


def test_profile_assessment_returns_persisted_bank_requirement_validation(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    requirement = {
        "requirementId": "profile-bank",
        "code": "bank_statement",
        "documentType": "BANK_STATEMENT",
        "name": "Bank statement",
        "required": True,
        "scoringMode": "FIXED",
        "maximumEarnedPoints": "60",
        "minimumEarnedPoints": "0",
        "weight": 60,
        "documentConfiguration": {
            "minimumStatementPeriodMonths": 1,
            "minimumBalanceUsd": 1000,
            "moneyInThresholdUsd": 2000,
            "moneyOutThresholdUsd": 1000,
            "lowBalanceThresholdUsd": 1000,
            "currency": "USD",
        },
    }
    snapshot = {
        "id": "profile-bank-v1",
        "status": "PUBLISHED",
        "scoringVersion": "evidence-v3",
        "version": "1",
        "name": "Bank validation profile",
        "visaTypeId": "hk-visa",
        "countryId": "HK",
        "timezone": "Asia/Phnom_Penh",
        "requirements": [requirement],
    }
    application = {
        "_id": "profile-bank-case",
        "customer": "test-user",
        "visaTypeId": "hk-visa",
        "visaTypeCode": "VISA-HK-TOU-SIN-V90D-15D-VS-KHM",
        "policyVersionId": snapshot["id"],
        "evidencePolicySnapshot": snapshot,
        "requirementSnapshot": [requirement],
        "status": "DRAFT",
    }
    document = {
        "_id": "profile-bank-document",
        "applicationId": application["_id"],
        "requirementId": "profile-bank",
        "requirementCode": "bank_statement",
        "documentReference": "DOC-C004B09A6C0B",
        "fileName": "statement.pdf",
        "status": "NEEDS_REVIEW",
        "ocrStatus": "OCR_COMPLETED",
        "ocrTotalPages": 5,
        "ocrPagesProcessed": 5,
        "ocrProgressPercent": 100,
        "ocrPageNumbers": [1, 2, 3, 4, 5],
        "extractedFields": {
            "statementStartDate": "2026-08-01",
            "statementEndDate": "2026-08-27",
            "closingBalance": 21125.60,
            "currency": "USD",
        },
        "bankStatementAnalysis": {
            "statementPeriod": {
                "startDate": "2026-08-01",
                "endDate": "2026-08-27",
            },
            "monthlyBalanceChecks": [],
        },
    }
    database["visaapplications"].documents.append(application)
    database["documents"].documents.append(document)

    assessed = client.post(
        "/api/verification/run",
        json={"applicationId": application["_id"]},
        headers=_headers("STAFF"),
    )

    assert assessed.status_code == 200, assessed.text
    verification = assessed.json()["verification"]
    assert verification["results"], verification
    assert verification["results"][0]["bankStatementRequirementChecks"], verification
    check = verification["results"][0]["bankStatementRequirementChecks"][0]
    assert check["status"] == "PASS"
    assert check["balanceStatus"] == "PASS"
    assert "periodStatus" not in check
    assert "minimumStatementPeriodMonths" not in check
    assert check["applicationId"] == application["_id"]
    assert check["documentId"] == document["_id"]
    assert check["documentReference"] == "DOC-C004B09A6C0B"
    assert verification["results"][0]["bankStatements"][0]["documentId"] == (
        document["_id"]
    )
    saved_validation = database["documents"].documents[0][
        "bankStatementRequirementValidation"
    ]
    assert saved_validation["applicationId"] == check["applicationId"]
    assert saved_validation["documentId"] == check["documentId"]
    assert saved_validation["status"] == check["status"]
    assert saved_validation["configurationFingerprint"] == check[
        "configurationFingerprint"
    ]
    assert database["documents"].documents[0]["status"] == "NEEDS_REVIEW"

    refreshed = client.get(
        "/api/verification/results/profile-bank-case",
        headers=_headers("STAFF"),
    )
    assert refreshed.status_code == 200, refreshed.text
    returned_validation = refreshed.json()["documents"][0][
        "bankStatementRequirementValidation"
    ]
    assert returned_validation["status"] == "PASS"
    assert returned_validation["applicationId"] == application["_id"]
    assert returned_validation["documentId"] == document["_id"]
    returned_at = datetime.fromisoformat(
        returned_validation["evaluatedAt"].replace("Z", "+00:00")
    )
    assessed_at = datetime.fromisoformat(check["evaluatedAt"].replace("Z", "+00:00"))
    assert abs((returned_at - assessed_at).total_seconds()) < 0.001


def test_staff_can_read_verification_results_and_passports_are_masked(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    database["visaapplications"].documents.append(
        {
            "_id": "report-application",
            "customer": "test-user",
            "visaType": "report-visa",
            "applicationNumber": "VD-REPORT",
            "requirementSnapshot": [
                {
                    "requirementId": "passport",
                    "name": "Passport",
                    "required": True,
                    "weight": 100,
                }
            ],
        }
    )
    database["customers"].documents.append(
        {
            "_id": "test-user",
            "fullName": "Test Applicant",
            "passportNumber": "AB1234567",
            "nationality": "Cambodian",
            "hasPhoto": True,
        }
    )
    database["visatypes"].documents.append(
        {"_id": "report-visa", "name": "Visitor", "destination": "Australia"}
    )

    response = client.get(
        "/api/verification/results/report-application",
        headers=_headers("STAFF"),
    )

    assert response.status_code == 200
    assert response.json()["applicant"]["passportNumber"] == "*****4567"
    assert response.json()["applicantPhotoDocument"] is None
    assert response.json()["summary"]["verificationPercentage"] == 0
    assert response.json()["prediction"]["status"] == "UNAVAILABLE"

    database["customers"].documents.append(
        {
            "_id": "second-test-user",
            "fullName": "Second Applicant",
            "passportNumber": "CD7654321",
            "nationality": "Thai",
            "hasPhoto": True,
        }
    )
    database["visaapplications"].documents.append(
        {
            "_id": "second-report-application",
            "customer": "second-test-user",
            "visaType": "report-visa",
            "applicationNumber": "VD-SECOND",
            "requirementSnapshot": [
                {
                    "requirementId": "passport",
                    "name": "Passport",
                    "required": True,
                    "weight": 100,
                }
            ],
        }
    )
    second_response = client.get(
        "/api/verification/results/second-report-application",
        headers=_headers("STAFF"),
    )
    assert second_response.status_code == 200
    assert second_response.json()["applicantPhotoDocument"] is None

    database["documents"].documents.append(
        {
            "_id": "report-passport",
            "applicationId": "report-application",
            "requirementId": "passport",
            "status": "PENDING",
            "ocrStatus": "OCR_PARTIAL",
            "ocrTotalPages": 8,
            "ocrPagesProcessed": 8,
            "ocrProgressPercent": 100,
            "ocrPageNumbers": list(range(1, 9)),
            "ocrMessage": "Some extracted evidence requires review.",
            "ocrFailedPages": [5],
        }
    )
    database["verifications"].documents.append(
        {
            "_id": "report-automated-check",
            "applicationId": "report-application",
            "verificationMethod": "OCR_COMPLETENESS",
            "verificationPercentage": 100,
            "documentReadiness": 100,
        }
    )
    checked = client.get(
        "/api/verification/results/report-application",
        headers=_headers("STAFF"),
    )
    assert checked.status_code == 200
    assert checked.json()["summary"]["verificationPercentage"] == 0
    assert checked.json()["summary"]["submissionCompleteness"] == 100
    assert checked.json()["summary"]["documentReadiness"] == 100
    result_document = checked.json()["documents"][0]
    assert result_document["ocrCompleted"] is False
    assert result_document["ocrStatus"] == "OCR_PARTIAL"
    assert result_document["pagesProcessed"] == result_document["totalPages"] == 8
    assert result_document["ocrMessage"] == "Some extracted evidence requires review."
    assert result_document["ocrFailedPages"] == [5]
    assert "staffVerificationPercentage" not in checked.json()["summary"]
    assert "staffDocumentReadiness" not in checked.json()["summary"]

    database["visaapplications"].documents[0]["customer"] = "another-customer"
    other_owner = client.get(
        "/api/verification/results/report-application",
        headers=_headers("STAFF"),
    )
    assert other_owner.status_code == 200


def test_verification_results_resolve_photo_documents_by_requirement_and_application(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    requirement_snapshot = [
        {
            "requirementId": "passport-requirement",
            "code": "passport",
            "name": "Passport",
            "documentType": "PASSPORT",
            "required": True,
            "weight": 100,
        },
        {
            "requirementId": "photo-requirement",
            "code": "applicant-photo",
            "name": "Applicant Photo",
            "documentType": "PHOTO",
            "required": True,
            "weight": 0,
        },
    ]
    database["visatypes"].documents.append(
        {"_id": "photo-report-visa", "name": "Visitor", "destination": "Japan"}
    )
    database["customers"].documents.extend(
        [
            {"_id": "photo-customer-one", "fullName": "Photo Applicant One"},
            {"_id": "photo-customer-two", "fullName": "Photo Applicant Two"},
        ]
    )
    database["visaapplications"].documents.extend(
        [
            {
                "_id": "photo-application-one",
                "customer": "photo-customer-one",
                "visaType": "photo-report-visa",
                "requirementSnapshot": requirement_snapshot,
            },
            {
                "_id": "photo-application-two",
                "customer": "photo-customer-two",
                "visaType": "photo-report-visa",
                "requirementSnapshot": requirement_snapshot,
            },
        ]
    )
    database["documents"].documents.extend(
        [
            {
                "_id": "passport-named-photo",
                "applicationId": "photo-application-one",
                "requirementId": "passport-requirement",
                "fileName": "Photo.jpg",
                "mimeType": "image/jpeg",
                "status": "UPLOADED",
            },
            {
                "_id": "photo-document-one",
                "applicationId": "photo-application-one",
                "requirementId": "photo-requirement",
                "fileName": "portrait-one.jpg",
                "mimeType": "image/jpeg",
                "status": "UPLOADED",
                "uploadDate": datetime(2026, 12, 1, tzinfo=timezone.utc),
            },
            {
                "_id": "photo-document-one-pdf",
                "applicationId": "photo-application-one",
                "requirementId": "photo-requirement",
                "fileName": "portrait-one.pdf",
                "mimeType": "application/pdf",
                "status": "UPLOADED",
                "uploadDate": datetime(2026, 12, 2, tzinfo=timezone.utc),
            },
            {
                "_id": "photo-document-two",
                "applicationId": "photo-application-two",
                "requirementId": "photo-requirement",
                "fileName": "portrait-two.png",
                "mimeType": "image/png",
                "status": "UPLOADED",
            },
        ]
    )
    headers = _headers("STAFF")

    first_response = client.get(
        "/api/verification/results/photo-application-one",
        headers=headers,
    )
    second_response = client.get(
        "/api/verification/results/photo-application-two",
        headers=headers,
    )

    assert first_response.status_code == 200
    assert first_response.json()["applicantPhotoDocument"] == {
        "documentId": "photo-document-one",
        "requirementId": "photo-requirement",
        "mimeType": "image/jpeg",
        "contentUrl": "/documents/photo-document-one/content",
    }
    assert second_response.status_code == 200
    assert second_response.json()["applicantPhotoDocument"] == {
        "documentId": "photo-document-two",
        "requirementId": "photo-requirement",
        "mimeType": "image/png",
        "contentUrl": "/documents/photo-document-two/content",
    }

    database["documents"].documents[1]["status"] = "DELETED"
    removed_photo_response = client.get(
        "/api/verification/results/photo-application-one",
        headers=headers,
    )
    assert removed_photo_response.status_code == 200
    assert removed_photo_response.json()["applicantPhotoDocument"] is None


def test_stale_ordinary_ocr_state_does_not_block_prediction_or_finalization(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    database["visaapplications"].documents.append(
        {
            "_id": "pending-application",
            "customer": "test-user",
            "requirementSnapshot": [
                {
                    "requirementId": "passport",
                    "name": "Passport",
                    "code": "passport",
                    "required": True,
                    "weight": 100,
                }
            ],
        }
    )
    database["documents"].documents.append(
        {
            "_id": "pending-document",
            "applicationId": "pending-application",
            "requirementId": "passport",
            "requirementCode": "passport",
            "status": "PENDING",
            "ocrStatus": "OCR_PROCESSING",
            "ocrPagesProcessed": 1,
            "ocrTotalPages": 2,
        }
    )

    prediction = client.post(
        "/api/verification/pending-application/predict",
        headers=_headers("STAFF"),
    )
    finalization = client.post(
        "/api/verification/pending-application/finalize",
        json={"status": "VERIFIED"},
        headers=_headers("STAFF"),
    )

    assert prediction.status_code == 200
    assert prediction.json()["prediction"]["status"] == "UNAVAILABLE"
    assert finalization.status_code == 409
    assert "OCR" not in finalization.json()["message"]


def test_finalization_generates_one_receipt_and_public_qr_verifies_it(
    entity_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
    temporary_receipt_dir: Path,
) -> None:
    client, database = entity_client
    monkeypatch.setattr(
        verification_reports_api, "_RECEIPT_DIR", temporary_receipt_dir
    )
    bank_score_requirement_maxima: list[float] = []

    def capture_bank_score_assessment(
        document: dict[str, Any],
        analysis: dict[str, Any],
        customer: dict[str, Any],
        *,
        requirement_maximum: float,
    ) -> dict[str, Any]:
        bank_score_requirement_maxima.append(requirement_maximum)
        return {}

    monkeypatch.setattr(
        verification_reports_api,
        "calculate_bank_score_assessment",
        capture_bank_score_assessment,
    )
    database["visaapplications"].documents.append(
        {
            "_id": "final-application",
            "customer": "test-user",
            "visaType": "final-visa",
            "applicationNumber": "VD-FINAL",
            "requirementSnapshot": [
                {
                    "requirementId": "passport",
                    "name": "Passport",
                    "required": True,
                    "weight": 100,
                },
                {
                    "requirementId": "bank-statement",
                    "requirementCode": "BANK_STATEMENT",
                    "name": "Bank Statement",
                    "required": False,
                    "maximumEarnedPoints": 30,
                },
            ],
            "predictionStatus": "UNAVAILABLE",
        }
    )
    database["customers"].documents.append(
        {"_id": "test-user", "fullName": "អ្នកសាកល្បង"}
    )
    database["visatypes"].documents.append(
        {"_id": "final-visa", "name": "Visitor", "destination": "Japan"}
    )
    database["documents"].documents.append(
        {
            "_id": "final-passport",
            "applicationId": "final-application",
            "requirementId": "passport",
            "fileName": "passport.png",
            "mimeType": "image/png",
            "status": "VERIFIED",
            "ocrStatus": "OCR_COMPLETED",
            "ocrPagesProcessed": 1,
            "ocrTotalPages": 1,
            "ocrProgressPercent": 100,
            "ocrPageNumbers": [1],
            "awardedPoints": 100,
        }
    )
    database["documents"].documents.append(
        {
            "_id": "final-bank-statement",
            "applicationId": "final-application",
            "requirementId": "bank-statement",
            "requirementCode": "BANK_STATEMENT",
            "fileName": "statement.pdf",
            "mimeType": "application/pdf",
            "status": "VERIFIED",
            "ocrStatus": "OCR_COMPLETED",
            "ocrPagesProcessed": 1,
            "ocrTotalPages": 1,
            "ocrProgressPercent": 100,
            "ocrPageNumbers": [1],
        }
    )
    database["verifications"].documents.append(
        {
            "_id": "final-run",
            "applicationId": "final-application",
            "results": [
                {
                    "requirementId": "bank-statement",
                    "status": "VERIFIED",
                    "bankStatements": [
                        {
                            "documentId": "final-bank-statement",
                            "analysis": {
                                "bankStatementScore": {"points": 25, "maximum": 30}
                            },
                        }
                    ],
                }
            ],
        }
    )

    finalized = client.post(
        "/api/verification/final-application/finalize",
        json={"status": "VERIFIED", "comments": "Reviewed"},
        headers=_headers("STAFF"),
    )
    receipt_number = finalized.json()["receiptNumber"]
    repeated = client.post(
        "/api/verification/final-application/finalize",
        json={"status": "VERIFIED", "comments": "Reviewed"},
        headers=_headers("STAFF"),
    )
    token = database["visaapplications"].documents[0]["receiptVerificationToken"]
    verified = client.get(f"/api/verification/receipts/verify/{token}")

    assert finalized.status_code == 200
    assert bank_score_requirement_maxima == [30.0, 30.0]
    assert (temporary_receipt_dir / f"{receipt_number}.pdf").is_file()
    assert repeated.status_code == 200
    assert repeated.json()["receiptNumber"] == receipt_number
    assert verified.status_code == 200
    assert verified.json()["valid"] is True
    assert verified.json()["receiptNumber"] == receipt_number


def test_ml_training_is_admin_only_and_document_listing_requires_authentication(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, _database = entity_client

    unauthorized_documents = client.get("/api/documents")
    assert unauthorized_documents.status_code == 401
    status = client.get("/api/ml/model-status", headers=_headers("STAFF"))
    assert status.status_code == 200
    assert status.json()["prediction_available"] is False

    unavailable_prediction = client.post(
        "/api/ml/predict",
        json={"model_type": "visa", "features": {}},
        headers=_headers("STAFF"),
    )
    assert unavailable_prediction.status_code == 400
    assert "application_id" in unavailable_prediction.json()["message"]

    denied_training = client.post(
        "/api/ml/train",
        data={
            "model_type": "visa",
            "verified_outcomes": "true",
            "privacy_reviewed": "true",
            "source_description": "Authorized historical decisions",
            "label_mapping": '{"APPROVED":"APPROVED","REJECTED":"REJECTED"}',
        },
        files={"file": ("dataset.csv", b"group_id,visa_outcome\n", "text/csv")},
        headers=_headers("STAFF"),
    )
    assert denied_training.status_code == 403


def test_ml_status_metrics_and_rules_encode_nested_database_values(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    object_id = ObjectId()
    nested_object_id = ObjectId()
    trained_at = datetime(2026, 11, 12, 19, 0, tzinfo=timezone.utc)
    record = {
        "_id": object_id,
        "model_version": "visa-test-version",
        "model_type": "visa",
        "model_status": "trained_pending_independent_review",
        "row_count": 500,
        "trained_at": trained_at,
        "approved_at": None,
        "metrics": {
            "accuracy": 0.91,
            "confusion_matrix": [[120, 5], [8, 117]],
            "details": {
                "evaluated_date": date(2026, 11, 12),
                "legacy_reference": nested_object_id,
                "optional_note": None,
            },
        },
    }
    database["ml_model_versions"].documents.append(record)
    database["ml_active_models"].documents.append(
        {"_id": "visa", "model_version": "visa-test-version"}
    )
    headers = _headers("STAFF")

    status_response = client.get("/api/ml/model-status", headers=headers)
    metrics_response = client.get("/api/ml/metrics", headers=headers)
    rules_response = client.get("/api/rules", headers=headers)

    assert status_response.status_code == 200
    assert metrics_response.status_code == 200
    assert rules_response.status_code == 200
    status_model = status_response.json()["models"]["visa"]["latest"]
    metric_model = metrics_response.json()["models"][0]
    for model in (status_model, metric_model):
        assert model["trained_at"] == trained_at.isoformat()
        assert model["approved_at"] is None
        assert model["metrics"]["accuracy"] == 0.91
        assert model["metrics"]["confusion_matrix"] == [[120, 5], [8, 117]]
        assert model["metrics"]["details"] == {
            "evaluated_date": "2026-11-12",
            "legacy_reference": str(nested_object_id),
            "optional_note": None,
        }
    assert rules_response.json()["rules"]
    assert database["ml_model_versions"].documents[0]["_id"] is object_id
    assert database["ml_model_versions"].documents[0]["metrics"]["details"][
        "legacy_reference"
    ] is nested_object_id


def test_ml_template_download_and_dataset_preflight_accept_application_ids(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, _database = entity_client
    headers = _headers("ADMIN")
    template = client.get("/api/ml/dataset-template", headers=headers)

    assert template.status_code == 200
    assert "attachment" in template.headers["content-disposition"]
    assert "application_id" in template.text.splitlines()[0]

    rows = ["Application ID,Visa Status,Travel History Count"]
    for index in range(500):
        label = "Visa Granted" if index % 2 == 0 else "Visa Refused"
        rows.append(f"application-{index},{label},{index % 5}")
    response = client.post(
        "/api/ml/validate-dataset",
        data={
            "model_type": "visa",
            "label_mapping": '{"APPROVED":"APPROVED","REJECTED":"REJECTED"}',
        },
        files={"file": ("historical.csv", "\n".join(rows).encode(), "text/csv")},
        headers=headers,
    )

    assert response.status_code == 200
    report = response.json()
    assert report["validation_status"] == "valid"
    assert report["ready_to_train"] is True
    assert report["total_records"] == 500
    assert report["valid_records"] == 500
    assert report["invalid_record_count"] == 0
    assert report["approved_count"] == 250
    assert report["rejected_count"] == 250
    assert report["group_id_source_columns"] == ["application_id"]
    assert report["feature_columns"] == ["travel_history_count"]
    assert report["group_counts"] == {"APPROVED": 250, "REJECTED": 250}


def test_ml_preflight_enforces_minimum_500_valid_rows_even_if_env_is_lower(
    entity_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
) -> None:
    client, _database = entity_client
    monkeypatch.setenv("ML_MINIMUM_TRAINING_ROWS", "1")
    monkeypatch.setenv("ML_MINIMUM_PER_CLASS", "1")
    rows = ["group_id,visa_outcome,travel_history_count"]
    for index in range(499):
        label = "APPROVED" if index % 2 == 0 else "REJECTED"
        rows.append(f"group-{index},{label},{index % 5}")

    response = client.post(
        "/api/ml/validate-dataset",
        data={
            "model_type": "visa",
            "label_mapping": '{"APPROVED":"APPROVED","REJECTED":"REJECTED"}',
        },
        files={"file": ("historical.csv", "\n".join(rows).encode(), "text/csv")},
        headers=_headers("ADMIN"),
    )

    assert response.status_code == 200
    report = response.json()
    assert report["valid_records"] == 499
    assert report["validation_status"] == "insufficient_data"
    assert any("at least 500 are required" in message for message in report["messages"])


def test_ml_train_returns_validation_report_for_missing_visa_outcome(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, _database = entity_client
    response = client.post(
        "/api/ml/train",
        data={
            "model_type": "visa",
            "algorithm": "lightgbm",
            "verified_outcomes": "true",
            "privacy_reviewed": "true",
            "source_description": "Authorized historical visa outcomes",
            "label_mapping": '{"APPROVED":"APPROVED","REJECTED":"REJECTED"}',
        },
        files={
            "file": (
                "missing-outcome.csv",
                b"application_id,travel_history_count\napp-1,2\n",
                "text/csv",
            )
        },
        headers=_headers("ADMIN"),
    )

    assert response.status_code == 409
    assert "visa_outcome" in response.json()["message"]
    assert response.json()["validation_report"]["missing_columns"] == [
        "visa_outcome"
    ]


def _store_test_model(
    database: FakeDatabase,
    model_dir,
    version: str,
    status: str,
) -> dict[str, Any]:
    artifact_dir = model_dir / "visa"
    artifact_dir.mkdir(parents=True, exist_ok=True)
    artifact_path = artifact_dir / f"{version}.joblib"
    joblib.dump(
        {
            "model_type": "visa",
            "model_version": version,
            "pipeline": {"loaded": True},
        },
        artifact_path,
    )
    record = {
        "_id": version,
        "model_version": version,
        "model_type": "visa",
        "model_status": status,
        "validation_passed": True,
        "artifact_path": str(artifact_path.resolve()),
        "artifact_sha256": ml_api._sha256_file(artifact_path),
        "metrics": {"accuracy": 0.8},
        "row_count": 500,
        "trained_by": "test-user",
        "approved_by": "test-user",
        "approved_at": datetime.now(timezone.utc),
        "validation_report": "Reviewed the model metrics and grouped validation results.",
    }
    database["ml_model_versions"].documents.append(record)
    return record


def test_one_admin_can_train_review_approve_activate_and_rollback(
    entity_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
    temporary_model_dir: Path,
) -> None:
    client, database = entity_client
    monkeypatch.setattr(ml_api, "_MODEL_DIR", temporary_model_dir)
    previous = _store_test_model(
        database, temporary_model_dir, "visa-previous", "ACTIVE"
    )
    database["ml_active_models"].documents.append(
        {"_id": "visa", "model_version": previous["model_version"]}
    )

    rows = ["application_id,visa_outcome,travel_history_count"]
    for index in range(500):
        outcome = "APPROVED" if index % 2 == 0 else "REJECTED"
        rows.append(f"application-{index},{outcome},{index % 5}")
    training = client.post(
        "/api/ml/train",
        data={
            "model_type": "visa",
            "algorithm": "random_forest",
            "verified_outcomes": "true",
            "privacy_reviewed": "true",
            "source_description": "Authorized historical visa outcomes",
            "label_mapping": '{"APPROVED":"APPROVED","REJECTED":"REJECTED"}',
        },
        files={"file": ("historical.csv", "\n".join(rows).encode(), "text/csv")},
        headers=_headers("ADMIN"),
    )

    assert training.status_code == 201
    candidate = training.json()["model"]
    version = candidate["model_version"]
    assert candidate["model_status"] == "PENDING_REVIEW"
    assert candidate["trained_by"] == "test-user"
    assert candidate["artifact_sha256"]

    review = client.post(
        f"/api/ml/models/{version}/review",
        json={
            "validation_report": "Reviewed grouped metrics, class balance, and the authorized data source.",
            "review_comment": "Checked the validation results and documented limitations.",
        },
        headers=_headers("ADMIN"),
    )
    assert review.status_code == 200
    assert review.json()["model_status"] == "UNDER_REVIEW"
    assert review.json()["review_type"] == "Admin Self-Review"

    approval = client.post(
        f"/api/ml/models/{version}/approve",
        json={"approval_comment": "Approved after reviewing the holdout results."},
        headers=_headers("ADMIN"),
    )
    assert approval.status_code == 200
    assert approval.json()["model_status"] == "APPROVED"

    unconfirmed = client.post(
        f"/api/ml/models/{version}/activate",
        json={"activation_comment": "Activate the reviewed candidate."},
        headers=_headers("ADMIN"),
    )
    assert unconfirmed.status_code == 400
    assert database["ml_active_models"].documents[0]["model_version"] == "visa-previous"

    activation = client.post(
        f"/api/ml/models/{version}/activate",
        json={
            "activation_confirmation": True,
            "activation_comment": "Activate the reviewed candidate.",
        },
        headers=_headers("ADMIN"),
    )
    assert activation.status_code == 200
    assert activation.json()["model_status"] == "ACTIVE"
    assert database["ml_active_models"].documents[0]["model_version"] == version
    assert previous["model_status"] == "ROLLED_BACK"
    previous_after_activation = next(
        item
        for item in database["ml_model_versions"].documents
        if item["model_version"] == "visa-previous"
    )
    assert previous_after_activation["model_status"] == "ROLLED_BACK"

    rollback = client.post(
        "/api/ml/models/visa-previous/rollback",
        json={
            "rollback_confirmation": True,
            "rollback_comment": "Restore the prior approved production model.",
        },
        headers=_headers("ADMIN"),
    )
    assert rollback.status_code == 200
    assert rollback.json()["model_version"] == "visa-previous"
    assert database["ml_active_models"].documents[0]["model_version"] == "visa-previous"

    actions = [item["action"] for item in database["ml_business_audit"].documents]
    assert "model_review_started" in actions
    assert "model_approved" in actions
    assert "model_activated" in actions
    assert "model_rolled_back" in actions
    review_audit = next(
        item
        for item in database["ml_business_audit"].documents
        if item["action"] == "model_review_started"
    )
    assert review_audit["trained_by"] == review_audit["reviewed_by"] == "test-user"


def test_admin_model_actions_are_denied_to_staff(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, _database = entity_client
    headers = _headers("STAFF")
    actions = (
        ("review", {"validation_report": "A complete report with enough detail.", "review_comment": "Reviewed all reported checks."}),
        ("approve", {"approval_comment": "Approved after reviewing the report."}),
        ("reject", {"rejection_comment": "Rejected after reviewing the report."}),
        ("activate", {"activation_confirmation": True, "activation_comment": "Activate the approved candidate."}),
        ("rollback", {"rollback_confirmation": True, "rollback_comment": "Restore the previous approved model."}),
    )

    for action, payload in actions:
        response = client.post(
            f"/api/ml/models/visa-not-found/{action}",
            json=payload,
            headers=headers,
        )
        assert response.status_code == 403


def test_failed_model_validation_or_checksum_does_not_replace_active_model(
    entity_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
    temporary_model_dir: Path,
) -> None:
    client, database = entity_client
    monkeypatch.setattr(ml_api, "_MODEL_DIR", temporary_model_dir)
    candidate = _store_test_model(
        database, temporary_model_dir, "visa-candidate", "APPROVED"
    )
    candidate.update(
        {
            "validation_passed": False,
            "reviewed_by": "test-user",
            "approved_by": "test-user",
        }
    )
    database["ml_active_models"].documents.append(
        {"_id": "visa", "model_version": "visa-current"}
    )
    payload = {
        "activation_confirmation": True,
        "activation_comment": "Activate the reviewed candidate.",
    }

    invalid_validation = client.post(
        "/api/ml/models/visa-candidate/activate",
        json=payload,
        headers=_headers("ADMIN"),
    )
    assert invalid_validation.status_code == 409
    assert database["ml_active_models"].documents[0]["model_version"] == "visa-current"

    candidate["validation_passed"] = True
    candidate["artifact_sha256"] = "0" * 64
    invalid_checksum = client.post(
        "/api/ml/models/visa-candidate/activate",
        json=payload,
        headers=_headers("ADMIN"),
    )
    assert invalid_checksum.status_code == 409
    assert database["ml_active_models"].documents[0]["model_version"] == "visa-current"

    artifact_path = Path(candidate["artifact_path"])
    joblib.dump(
        {
            "model_type": "visa",
            "model_version": "visa-another-version",
            "pipeline": {"loaded": True},
        },
        artifact_path,
    )
    candidate["artifact_sha256"] = ml_api._sha256_file(artifact_path)
    version_mismatch = client.post(
        "/api/ml/models/visa-candidate/activate",
        json=payload,
        headers=_headers("ADMIN"),
    )
    assert version_mismatch.status_code == 409
    assert database["ml_active_models"].documents[0]["model_version"] == "visa-current"

    artifact_path.write_bytes(b"not a serialized model")
    candidate["artifact_sha256"] = ml_api._sha256_file(artifact_path)
    unloadable_artifact = client.post(
        "/api/ml/models/visa-candidate/activate",
        json=payload,
        headers=_headers("ADMIN"),
    )
    assert unloadable_artifact.status_code == 409
    assert database["ml_active_models"].documents[0]["model_version"] == "visa-current"


def test_rejected_model_cannot_be_activated(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    version = "visa-rejected"
    database["ml_model_versions"].documents.append(
        {
            "_id": version,
            "model_version": version,
            "model_type": "visa",
            "model_status": "PENDING_REVIEW",
            "validation_passed": True,
            "trained_by": "test-user",
            "metrics": {"accuracy": 0.8},
            "row_count": 500,
        }
    )
    rejection = client.post(
        f"/api/ml/models/{version}/reject",
        json={"rejection_comment": "Rejected because review found a material issue."},
        headers=_headers("ADMIN"),
    )
    assert rejection.status_code == 200
    assert rejection.json()["model_status"] == "REJECTED"

    activation = client.post(
        f"/api/ml/models/{version}/activate",
        json={
            "activation_confirmation": True,
            "activation_comment": "Activate the reviewed candidate.",
        },
        headers=_headers("ADMIN"),
    )
    assert activation.status_code == 409
    assert database["ml_model_versions"].documents[0]["model_status"] == "REJECTED"


def test_failed_active_pointer_write_preserves_current_model(
    entity_client: tuple[TestClient, FakeDatabase],
    monkeypatch,
    temporary_model_dir: Path,
) -> None:
    client, database = entity_client
    monkeypatch.setattr(ml_api, "_MODEL_DIR", temporary_model_dir)
    current = _store_test_model(
        database, temporary_model_dir, "visa-current", "ACTIVE"
    )
    candidate = _store_test_model(
        database, temporary_model_dir, "visa-approved", "APPROVED"
    )
    candidate.update(
        {
            "reviewed_by": "test-user",
            "approved_by": "test-user",
        }
    )

    class FailingActiveCollection(FakeCollection):
        async def update_one(
            self, query: dict[str, Any], update: dict[str, Any]
        ) -> SimpleNamespace:
            raise PyMongoError("simulated active-pointer write failure")

    active_collection = FailingActiveCollection("ml_active_models")
    active_collection.documents.append(
        {"_id": "visa", "model_version": current["model_version"]}
    )
    database.collections["ml_active_models"] = active_collection

    response = client.post(
        "/api/ml/models/visa-approved/activate",
        json={
            "activation_confirmation": True,
            "activation_comment": "Activate the reviewed candidate.",
        },
        headers=_headers("ADMIN"),
    )

    assert response.status_code == 503
    assert active_collection.documents[0]["model_version"] == "visa-current"
    assert candidate["model_status"] == "APPROVED"
    assert current["model_status"] == "ACTIVE"


def test_staff_can_run_verification_and_read_history_for_all_applications(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    database["visaapplications"].documents.extend(
        [
            {"_id": "owned-application", "customer": "test-user"},
            {"_id": "other-application", "customer": "another-customer"},
        ]
    )
    database["verifications"].documents.extend(
        [
            {"_id": "owned-verification", "applicationId": "owned-application"},
            {"_id": "other-verification", "applicationId": "other-application"},
        ]
    )

    reviewed = client.post(
        "/api/verification/run",
        json={"applicationId": "other-application"},
        headers=_headers("STAFF"),
    )
    history = client.get(
        "/api/verification",
        headers=_headers("STAFF"),
    )

    assert reviewed.status_code == 200
    assert history.status_code == 200
    history_ids = {item["_id"] for item in history.json()["verifications"]}
    assert {"owned-verification", "other-verification"} <= history_ids


def test_conditional_document_requirements_filter_snapshots_and_submission(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    admin_headers = _headers("ADMIN")
    staff_headers = _headers("STAFF")
    country_response = client.post(
        "/api/countries",
        json={"name": "Japan", "isoCode": "JP", "nationality": "KHM"},
        headers=admin_headers,
    )
    assert country_response.status_code == 201
    country_id = country_response.json()["country"]["_id"]
    database["customers"].documents.append(
        {
            "_id": "condition-applicant",
            "fullName": "Conditional Applicant",
            "nationality": "USA",
            "dateOfBirth": "2000-06-15",
        }
    )

    requirements = [
        {
            "name": "Passport",
            "code": "passport",
            "required": True,
            "weight": 20,
            "status": "ACTIVE",
            "acceptedFormats": ["pdf"],
            "maxFileSize": 10_000_000,
            "applicabilityConditions": {},
        },
        {
            "name": "Marriage Certificate",
            "code": "marriage_certificate",
            "required": True,
            "weight": 20,
            "status": "ACTIVE",
            "acceptedFormats": ["pdf"],
            "maxFileSize": 10_000_000,
            "applicabilityConditions": {"maritalStatus": "married"},
        },
        {
            "name": "Travel History Evidence",
            "code": "travel_history",
            "required": True,
            "weight": 20,
            "status": "ACTIVE",
            "acceptedFormats": ["pdf"],
            "maxFileSize": 10_000_000,
            "applicabilityConditions": {"previousTravelHistory": "yes"},
        },
        {
            "name": "Age and Gender Evidence",
            "code": "age_gender_evidence",
            "required": False,
            "weight": 10,
            "status": "ACTIVE",
            "acceptedFormats": ["pdf"],
            "maxFileSize": 10_000_000,
            "applicabilityConditions": {
                "gender": "female",
                "minAge": 25,
                "maxAge": 40,
            },
        },
    ]
    visa_response = client.post(
        "/api/visa-types/with-requirements",
        json={
            "name": "Japan Tourist Visa",
            "visa_type": "FOREIGN_VISA",
            "countryId": country_id,
            "visaTypeCode": "VISA-JP-CONDITIONAL",
            "category": "Tourist",
            "requirements": requirements,
            "applicantFieldConfiguration": [],
        },
        headers=admin_headers,
    )
    assert visa_response.status_code == 201, visa_response.json()
    visa = visa_response.json()["visaType"]
    loaded = client.get(
        "/api/requirements",
        params={"visaTypeId": visa["_id"]},
        headers=admin_headers,
    )
    assert loaded.status_code == 200
    loaded_by_code = {
        item["code"]: item for item in loaded.json()["requirements"]
    }
    male_checklist = client.get(
        "/api/requirements",
        params={
            "visaTypeId": visa["_id"],
            "applicantGender": "male",
            "applicantAge": 26,
            "maritalStatus": "single",
            "previousTravelHistory": "no",
        },
        headers=staff_headers,
    )
    assert male_checklist.status_code == 200
    assert [
        item["code"] for item in male_checklist.json()["applicableRequirements"]
    ] == ["passport"]

    female_checklist = client.get(
        "/api/requirements",
        params={
            "visaTypeId": visa["_id"],
            "applicantGender": "female",
            "applicantAge": 26,
            "maritalStatus": "married",
            "previousTravelHistory": "no",
        },
        headers=staff_headers,
    )
    assert female_checklist.status_code == 200
    assert {
        item["code"]
        for item in female_checklist.json()["applicableRequirements"]
    } == {"passport", "marriage_certificate", "age_gender_evidence"}
    outside_age_checklist = client.get(
        "/api/requirements",
        params={
            "visaTypeId": visa["_id"],
            "applicantGender": "female",
            "applicantAge": 31,
            "maritalStatus": "married",
            "previousTravelHistory": "no",
        },
        headers=staff_headers,
    )
    assert outside_age_checklist.status_code == 200
    assert {
        item["code"]
        for item in outside_age_checklist.json()["applicableRequirements"]
    } == {"passport", "marriage_certificate"}

    application_response = client.post(
        "/api/visa-types/applications",
        json={
            "customerId": "condition-applicant",
            "visaTypeId": visa["_id"],
            "requirementsConfigurationVersion": loaded.json()[
                "requirementsConfigurationVersion"
            ],
            "applicantContext": {
                "gender": "female",
                "maritalStatus": "married",
                "previousTravelHistory": "no",
            },
            "applicableRequirementIds": [
                loaded_by_code["passport"]["_id"],
                loaded_by_code["marriage_certificate"]["_id"],
                loaded_by_code["age_gender_evidence"]["_id"],
            ],
        },
        headers=staff_headers,
    )

    assert application_response.status_code == 201, application_response.json()
    application = application_response.json()["application"]
    assert set(application["applicableRequirementIds"]) == {
        loaded_by_code["passport"]["_id"],
        loaded_by_code["marriage_certificate"]["_id"],
        loaded_by_code["age_gender_evidence"]["_id"],
    }
    snapshot_by_code = {
        item["code"]: item for item in application["requirementSnapshot"]
    }
    assert snapshot_by_code["age_gender_evidence"]["applicabilityConditions"] == {
        "gender": "female",
        "minAge": 25,
        "maxAge": 40,
    }
    assert application["applicantContext"]["age"] == 26

    invalid_selection = client.post(
        "/api/visa-types/applications",
        json={
            "customerId": "condition-applicant",
            "visaTypeId": visa["_id"],
            "applicantContext": {
                "gender": "female",
                "maritalStatus": "married",
                "previousTravelHistory": "no",
            },
            "applicableRequirementIds": [
                loaded_by_code["passport"]["_id"],
                loaded_by_code["travel_history"]["_id"],
            ],
        },
        headers=staff_headers,
    )
    assert invalid_selection.status_code == 400
    assert "conditions are not met" in invalid_selection.json()["message"]

    submit_with_missing_applicable_documents = client.put(
        f"/api/applications/{application['_id']}",
        json={"status": "SUBMITTED"},
        headers=staff_headers,
    )
    assert submit_with_missing_applicable_documents.status_code == 200
    submitted_application = submit_with_missing_applicable_documents.json()[
        "application"
    ]
    assert submitted_application["status"] == "SUBMITTED"
    assert {
        item["name"] for item in submitted_application["missingRequiredDocuments"]
    } == {"Passport", "Marriage Certificate"}
    assert {
        item["requirementId"] for item in submitted_application["missingRequiredDocuments"]
    } == {
        loaded_by_code["passport"]["_id"],
        loaded_by_code["marriage_certificate"]["_id"],
    }
    assert sum(
        item["points"] for item in submitted_application["missingRequiredDocuments"]
    ) == 40
    assert submitted_application["earnedPoints"] == 0
    assert submitted_application["maximumPoints"] == 40

    non_applicable_upload = client.post(
        "/api/documents/upload",
        data={
            "applicationId": application["_id"],
            "requirementId": loaded_by_code["travel_history"]["_id"],
        },
        files={"file": ("travel-history.pdf", b"%PDF-1.4\n", "application/pdf")},
        headers=staff_headers,
    )
    assert non_applicable_upload.status_code == 409
    assert "does not apply" in non_applicable_upload.json()["message"]

    database["documents"].documents.extend(
        [
            {
                "_id": "applicable-passport-upload",
                "applicationId": application["_id"],
                "requirementId": loaded_by_code["passport"]["_id"],
                "status": "UPLOADED",
            },
            {
                "_id": "applicable-marriage-upload",
                "applicationId": application["_id"],
                "requirementId": loaded_by_code["marriage_certificate"]["_id"],
                "status": "UPLOADED",
            },
        ]
    )
    submit_without_non_applicable_or_optional_documents = client.put(
        f"/api/applications/{application['_id']}",
        json={"status": "SUBMITTED"},
        headers=staff_headers,
    )
    assert submit_without_non_applicable_or_optional_documents.status_code == 200
    completed_application = submit_without_non_applicable_or_optional_documents.json()[
        "application"
    ]
    assert completed_application["missingRequiredDocuments"] == []
    assert completed_application["earnedPoints"] == 40
    assert completed_application["maximumPoints"] == 40


def test_requirements_api_projects_saved_conditional_rules_into_china_checklist(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    visa_id = ObjectId()
    database["visatypes"].documents.append(
        {
            "_id": visa_id,
            "visaTypeCode": "VISA-CN-TOU",
            "visa_type": "KHMER_VISA",
            "countryId": "CN",
            "active": True,
            "requirementsConfigurationVersion": 1,
            "applicantFieldConfiguration": [],
        }
    )
    base_documents = ["Passport", "Photo 4x6", "National ID Card"]
    for order, name in enumerate(base_documents):
        database["visarequirements"].documents.append(
            {
                "_id": ObjectId(),
                "visaTypeId": visa_id,
                "countryId": "CN",
                "name": name,
                "code": name.lower().replace(" ", "_"),
                "category": "personal",
                "required": True,
                "status": "ACTIVE",
                "displayOrder": order,
                "applicabilityConditions": {},
            }
        )

    rule_conditions = [
        (
            "Female support",
            {"gender": "female"},
            "Female Supporting Document",
            "other",
        ),
        (
            "Marriage certificate",
            {"gender": "female", "maritalStatus": "married"},
            "Marriage Certificate",
            "family",
        ),
        (
            "Travel history evidence",
            {"gender": "female", "previousTravelHistory": "yes"},
            "Previous Travel Evidence",
            "other",
        ),
        (
            "Age restricted evidence",
            {"gender": "female", "minAge": 25, "maxAge": 35},
            "Age-specific Evidence",
            "other",
        ),
    ]
    for name, conditions, document_name, category in rule_conditions:
        created = client.post(
            "/api/conditional-requirements",
            headers=_headers("ADMIN"),
            json={
                "visaTypeId": str(visa_id),
                "name": name,
                "enabled": True,
                "conditions": conditions,
                "documentRequirement": {
                    "name": document_name,
                    "code": document_name.lower().replace(" ", "_"),
                    "category": category,
                    "required": True,
                    "weight": 0,
                },
            },
        )
        assert created.status_code == 201, created.json()

    def checklist(gender, marital_status, travel_history, age):
        response = client.get(
            "/api/requirements",
            headers=_headers("STAFF"),
            params={
                "visaTypeId": str(visa_id),
                "countryId": "CN",
                "applicantGender": gender,
                "applicantAge": age,
                "maritalStatus": marital_status,
                "previousTravelHistory": travel_history,
            },
        )
        assert response.status_code == 200, response.json()
        return response.json()

    male = checklist("male", "", "", 30)
    assert len(male["requirements"]) == 7
    assert [item["name"] for item in male["applicableRequirements"]] == base_documents

    single_no_history = checklist("female", "single", "no", 30)
    assert {item["name"] for item in single_no_history["applicableRequirements"]} == {
        *base_documents,
        "Female Supporting Document",
        "Age-specific Evidence",
    }
    assert "Marriage Certificate" not in {
        item["name"] for item in single_no_history["applicableRequirements"]
    }
    assert "Previous Travel Evidence" not in {
        item["name"] for item in single_no_history["applicableRequirements"]
    }

    married_with_history = checklist("female", "married", "yes", 30)
    assert {item["name"] for item in married_with_history["applicableRequirements"]} == {
        *base_documents,
        "Female Supporting Document",
        "Marriage Certificate",
        "Previous Travel Evidence",
        "Age-specific Evidence",
    }
    outside_age_range = checklist("female", "single", "no", 36)
    assert "Age-specific Evidence" not in {
        item["name"] for item in outside_age_range["applicableRequirements"]
    }


def test_visa_cn_saved_management_conditions_filter_exactly_like_step3(
    entity_client: tuple[TestClient, FakeDatabase],
) -> None:
    client, database = entity_client
    china_visa_id = ObjectId()
    other_visa_id = ObjectId()
    code = "VISA-CN | TOU | SIN-V90D-30D | S | KHM"
    database["visatypes"].documents.extend(
        [
            {
                "_id": china_visa_id,
                "visaTypeCode": code,
                "visa_type": "KHMER_VISA",
                "countryId": "CN",
                "active": True,
            },
            {
                "_id": other_visa_id,
                "visaTypeCode": "VISA-JP-TEST",
                "visa_type": "KHMER_VISA",
                "countryId": "JP",
                "active": True,
            },
        ]
    )
    configured = [
        ("Passport", "personal", {}, True, {}),
        ("Photo 4x6", "personal", {}, True, {}),
        ("National ID Card", "personal", {}, True, {}),
        (
            "Marriage Certificate",
            "family",
            {
                "gender": "female",
                "minAge": "18",
                "maxAge": "30",
                "maritalStatus": "married",
            },
            True,
            {},
        ),
        (
            "Bank statement",
            "personal",
            {
                "gender": "female",
                "minAge": "18",
                "maxAge": "30",
                "maritalStatus": "single",
                "previousTravelHistory": "no",
            },
            True,
            {
                "minimumBalanceUsd": 20_000,
                "moneyInThresholdUsd": 1_000,
                "moneyOutThresholdUsd": 1_000,
                "lowBalanceThresholdUsd": 20_000,
            },
        ),
        (
            "Deposit",
            "personal",
            {
                "gender": "female",
                "minAge": "18",
                "maxAge": "30",
                "maritalStatus": "single",
                "previousTravelHistory": "no",
            },
            True,
            {},
        ),
        (
            "Inactive female document",
            "other",
            {"gender": "female"},
            False,
            {},
        ),
    ]
    china_requirements = []
    for index, (name, category, conditions, required, configuration) in enumerate(
        configured
    ):
        requirement = {
            "_id": ObjectId(),
            "visaTypeId": china_visa_id,
            "countryId": "CN",
            "name": name,
            "code": f"cn_{index}",
            "category": category,
            "required": required,
            "status": "ACTIVE" if name != "Inactive female document" else "INACTIVE",
            "displayOrder": index,
            "weight": 0,
            "applicabilityConditions": conditions,
        }
        if configuration:
            requirement["documentConfiguration"] = configuration
            requirement["maxFiles"] = 3
        china_requirements.append(requirement)
    database["visarequirements"].documents.extend(china_requirements)
    database["visarequirements"].documents.append(
        {
            "_id": ObjectId(),
            "visaTypeId": other_visa_id,
            "countryId": "JP",
            "name": "Other country requirement",
            "code": "jp_only",
            "category": "personal",
            "required": True,
            "status": "ACTIVE",
            "applicabilityConditions": {},
        }
    )

    def checklist(gender, marital_status, travel_history, age):
        response = client.get(
            "/api/requirements",
            headers=_headers("STAFF"),
            params={
                "visaTypeId": str(china_visa_id),
                "countryId": "CN",
                "applicantGender": gender,
                "applicantAge": age,
                "maritalStatus": marital_status,
                "previousTravelHistory": travel_history,
            },
        )
        assert response.status_code == 200, response.json()
        return response.json()

    base = ["Passport", "Photo 4x6", "National ID Card"]
    single_yes = checklist("female", "single", "yes", 25)
    assert [item["name"] for item in single_yes["requirements"]] == [
        "Passport",
        "Photo 4x6",
        "National ID Card",
        "Marriage Certificate",
        "Bank statement",
        "Deposit",
    ]
    assert [item["name"] for item in single_yes["applicableRequirements"]] == base

    single_no = checklist("female", "single", "no", 25)
    assert {item["name"] for item in single_no["applicableRequirements"]} == {
        *base,
        "Bank statement",
        "Deposit",
    }
    bank = next(
        item for item in single_no["requirements"] if item["name"] == "Bank statement"
    )
    assert bank["maxFiles"] == 3
    assert bank["documentConfiguration"] == {
        "minimumBalanceUsd": 20_000,
        "moneyInThresholdUsd": 1_000,
        "moneyOutThresholdUsd": 1_000,
        "lowBalanceThresholdUsd": 20_000,
    }

    married_yes = checklist("female", "married", "yes", 25)
    married_no = checklist("female", "married", "no", 25)
    assert {item["name"] for item in married_yes["applicableRequirements"]} == {
        *base,
        "Marriage Certificate",
    }
    assert {item["name"] for item in married_no["applicableRequirements"]} == {
        *base,
        "Marriage Certificate",
    }

    assert [item["name"] for item in checklist("male", "single", "yes", 17)["applicableRequirements"]] == base
    assert [item["name"] for item in checklist("male", "single", "yes", 31)["applicableRequirements"]] == base
    assert [item["name"] for item in checklist("female", "married", "yes", 18)["applicableRequirements"]] == [*base, "Marriage Certificate"]
    assert [item["name"] for item in checklist("female", "single", "no", 30)["applicableRequirements"]] == [*base, "Bank statement", "Deposit"]
    assert [item["name"] for item in checklist("female", "single", "no", 17)["applicableRequirements"]] == base
    assert [item["name"] for item in checklist("female", "married", "yes", 31)["applicableRequirements"]] == base

    wrong_visa = client.get(
        "/api/requirements",
        headers=_headers("STAFF"),
        params={"visaTypeId": str(other_visa_id), "countryId": "JP"},
    )
    assert [item["name"] for item in wrong_visa.json()["requirements"]] == [
        "Other country requirement"
    ]
