"""Case access checks use synthetic records and never connect to MongoDB."""
from copy import deepcopy
import re
from types import SimpleNamespace

import pytest
from fastapi import Depends, FastAPI
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from backend.app.api import visa_types, verification as verification_api
from backend.app.api.dependencies import get_current_principal, get_mongo_database
from backend.app.core.errors import APIError


class Collection:
    def __init__(self, rows=()):
        self.rows = deepcopy(list(rows))

    @staticmethod
    def matches(row, query):
        return all(
            re.search(value["$regex"], str(row.get(key) or "")) is not None
            if isinstance(value, dict) and "$regex" in value
            else row.get(key) in value["$in"] if isinstance(value, dict) and "$in" in value
            else row.get(key) == value
            for key, value in query.items()
        )

    async def find_one(self, query):
        return next((deepcopy(row) for row in self.rows if self.matches(row, query)), None)

    def find(self, query, projection=None):
        matches = [deepcopy(row) for row in self.rows if self.matches(row, query)]

        class Cursor:
            async def to_list(self, length=None):
                return matches

        return Cursor()

    async def find_one_and_update(
        self, query, update, upsert=False, return_document=None
    ):
        row = next((row for row in self.rows if self.matches(row, query)), None)
        inserted = row is None
        if inserted:
            if not upsert:
                return None
            row = deepcopy(query)
            self.rows.append(row)
        before = deepcopy(row)
        if inserted:
            row.update(deepcopy(update.get("$setOnInsert", {})))
        for key, value in update.get("$inc", {}).items():
            row[key] = row.get(key, 0) + value
        return deepcopy(row if return_document else before)

    async def insert_one(self, row):
        self.rows.append(deepcopy(row))

    async def replace_one(self, query, replacement):
        for index, row in enumerate(self.rows):
            if self.matches(row, query):
                self.rows[index] = deepcopy(replacement)
                return SimpleNamespace(matched_count=1)
        return SimpleNamespace(matched_count=0)

    async def update_one(self, query, update):
        for row in self.rows:
            if self.matches(row, query):
                row.update(deepcopy(update.get("$set", {})))
                return SimpleNamespace(matched_count=1)
        return SimpleNamespace(matched_count=0)


@pytest.fixture
def case_client():
    database = {
        "visaapplications": Collection([
            {"_id": "case-own", "customer": "customer-a", "visaTypeId": "visa-1", "status": "DRAFT"},
            {"_id": "case-other", "customer": "customer-b", "visaTypeId": "visa-1", "status": "DRAFT"},
            {"_id": "case-legacy", "customerId": "customer-a", "visaTypeId": "visa-1", "status": "DRAFT"},
            {"_id": "case-deleted", "customer": "customer-a", "visaTypeId": "visa-1", "deletedAt": "2026-01-01"},
        ]),
        "customers": Collection([
            {"_id": "customer-a", "fullName": "Applicant A"},
            {"_id": "customer-b", "fullName": "Applicant B", "nationality": "USA"},
        ]),
        "visatypes": Collection([{"_id": "visa-1", "name": "Synthetic visa", "visa_type": "FOREIGN_VISA", "active": True}]),
        "visarequirements": Collection([{"_id": "requirement-1", "visaTypeId": "visa-1", "status": "ACTIVE", "required": True, "weight": 100}]),
        "documents": Collection([]),
        "verifications": Collection([]),
        "visaconditionalrequirements": Collection([]),
        "counters": Collection([]),
    }
    principal = {"id": "staff-a", "email": "staff@example.test", "role": "STAFF"}
    app = FastAPI()
    app.include_router(visa_types.applications_router, prefix="/api/applications", dependencies=[Depends(get_current_principal)])
    app.include_router(visa_types.router, prefix="/api/visa-types", dependencies=[Depends(get_current_principal)])
    app.dependency_overrides[get_current_principal] = lambda: principal
    app.dependency_overrides[get_mongo_database] = lambda: database

    @app.exception_handler(APIError)
    async def handle_error(request, error):
        return JSONResponse(status_code=error.status_code, content={"message": error.message})

    with TestClient(app) as client:
        yield client, database, principal


@pytest.mark.parametrize("application_id", ["case-own", "case-legacy"])
def test_staff_can_read_application(case_client, application_id):
    client, _, _ = case_client
    response = client.get(f"/api/applications/{application_id}")
    assert response.status_code == 200
    assert response.json()["application"]["applicant"] == "Applicant A"


def test_staff_can_distinguish_other_case_from_missing_case(case_client):
    client, _, _ = case_client
    other = client.get("/api/applications/case-other")
    missing = client.get("/api/applications/case-missing")
    assert other.status_code == 200
    assert other.json()["application"]["applicant"] == "Applicant B"
    assert missing.status_code == 404
    assert missing.json() == {"message": "Application not found"}


@pytest.mark.parametrize("role", ["ADMIN", "STAFF"])
def test_deleted_case_is_not_readable(case_client, role):
    client, _, principal = case_client
    principal["role"] = role
    assert client.get("/api/applications/case-deleted").status_code == 404


@pytest.mark.parametrize("role", ["ADMIN", "STAFF"])
def test_internal_roles_can_read_other_cases(case_client, role):
    client, _, principal = case_client
    principal["role"] = role
    response = client.get("/api/applications/case-other")
    assert response.status_code == 200
    assert response.json()["application"]["applicant"] == "Applicant B"


@pytest.mark.parametrize("path", ["/api/applications", "/api/applications/", "/api/visa-types/applications"])
def test_case_list_aliases_list_all_cases_with_optional_applicant_filter(case_client, path):
    client, _, _ = case_client
    response = client.get(path)
    assert response.status_code == 200
    assert {row["_id"] for row in response.json()["applications"]} == {
        "case-own", "case-other", "case-legacy"
    }
    filtered = client.get(path, params={"customerId": "customer-b"})
    assert {row["_id"] for row in filtered.json()["applications"]} == {"case-other"}


@pytest.mark.parametrize("path", ["/api/applications", "/api/applications/", "/api/visa-types/applications"])
def test_unassigned_role_cannot_create_case_through_any_alias(case_client, path):
    client, database, principal = case_client
    principal["role"] = "UNASSIGNED"
    before = deepcopy(database["visaapplications"].rows)
    response = client.post(path, json={"customerId": "customer-b", "visaTypeId": "visa-1"})
    assert response.status_code == 403
    assert database["visaapplications"].rows == before


@pytest.mark.parametrize("application_id", ["case-own", "case-other"])
def test_unassigned_role_cannot_change_case_status_or_dates(case_client, application_id):
    client, database, principal = case_client
    principal["role"] = "UNASSIGNED"
    before = deepcopy(database["visaapplications"].rows)
    response = client.put(f"/api/applications/{application_id}", json={"status": "FINAL_PASS", "travelStartDate": "2026-12-01"})
    assert response.status_code == 403
    assert database["visaapplications"].rows == before


@pytest.mark.parametrize("role", ["ADMIN", "STAFF"])
@pytest.mark.parametrize("path", ["/api/applications", "/api/visa-types/applications"])
def test_internal_roles_can_create_and_update_cases(
    case_client, role, path, monkeypatch
):
    client, database, principal = case_client
    principal["role"] = role
    queued_jobs = []

    async def record_job(application_id, _database, _principal):
        queued_jobs.append(application_id)

    monkeypatch.setattr(
        verification_api,
        "process_submitted_application_verification",
        record_job,
        raising=False,
    )
    database["visatypes"].rows[0]["applicantFieldConfiguration"] = [
        {
            "key": "employment_type",
            "label": "Employment type",
            "inputType": "text",
            "visible": True,
            "required": False,
        }
    ]
    created = client.post(
        path,
        json={
            "customerId": "customer-b",
            "visaTypeId": "visa-1",
            "travelPurpose": "Family visit",
            "applicantFieldValues": {"employment_type": "Employee"},
            "applicableRequirementIds": ["requirement-1"],
        },
    )
    assert created.status_code == 201, created.text
    application_id = created.json()["application"]["_id"]
    assert created.json()["application"]["travelPurpose"] == "Family visit"
    assert created.json()["application"]["applicantFieldValues"] == {
        "employment_type": "Employee"
    }
    assert created.json()["application"]["applicableRequirementIds"] == [
        "requirement-1"
    ]
    submitted_without_documents = client.put(
        f"/api/applications/{application_id}",
        json={"status": "SUBMITTED"},
    )
    assert submitted_without_documents.status_code == 200
    assert submitted_without_documents.json()["application"]["status"] == "SUBMITTED"
    assert (
        submitted_without_documents.json()["application"]["verificationJobStatus"]
        == "QUEUED"
    )
    assert queued_jobs == [application_id]
    assert database["visaapplications"].rows[-1]["status"] == "SUBMITTED"
    database["documents"].rows.append(
        {
            "_id": "uploaded-requirement-1",
            "applicationId": application_id,
            "requirementId": "requirement-1",
            "status": "UPLOADED",
        }
    )
    updated = client.put(
        f"/api/applications/{application_id}",
        json={
            "status": "SUBMITTED",
            "travelPurpose": "Business meeting",
            "applicantFieldValues": {"employment_type": "Company owner"},
        },
    )
    assert updated.status_code == 200
    assert updated.json()["application"]["_id"] == application_id
    assert updated.json()["application"]["status"] == "SUBMITTED"
    assert updated.json()["application"]["travelPurpose"] == "Business meeting"
    assert updated.json()["application"]["applicantFieldValues"] == {
        "employment_type": "Company owner"
    }
    assert updated.json()["application"]["verificationStatus"] == "OCR_PROCESSING"
    assert updated.json()["application"]["verificationJobStatus"] == "QUEUED"
    assert queued_jobs == [application_id]

    duplicate_submit = client.put(
        f"/api/applications/{application_id}",
        json={"status": "SUBMITTED"},
    )
    assert duplicate_submit.status_code == 200
    assert queued_jobs == [application_id]


@pytest.mark.parametrize("role", ["ADMIN", "STAFF"])
def test_deleted_case_cannot_be_updated(case_client, role):
    client, database, principal = case_client
    principal["role"] = role
    before = deepcopy(database["visaapplications"].rows)
    assert client.put("/api/applications/case-deleted", json={"status": "DRAFT"}).status_code == 404
    assert database["visaapplications"].rows == before
