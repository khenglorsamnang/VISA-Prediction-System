from datetime import datetime

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.app.api import reports
from backend.app.api.dependencies import get_mongo_database


class Cursor:
    def __init__(self, rows):
        self.rows = rows

    async def to_list(self, length=None):
        return self.rows


class Collection:
    def __init__(self, rows=None):
        self.rows = rows or []

    def find(self, _query):
        return Cursor(self.rows)


class Database(dict):
    def __missing__(self, name):
        self[name] = Collection()
        return self[name]


def test_report_statistics_handles_mixed_timezone_document_dates():
    database = Database()
    database["visaapplications"].rows.append(
        {"_id": "application-1", "createdAt": datetime(2026, 12, 1)}
    )
    database["documents"].rows.append(
        {
            "_id": "document-1",
            "applicationId": "application-1",
            "status": "VERIFIED",
            "reviewedAt": "2026-12-05T03:18:38+00:00",
            "updatedAt": datetime(2026, 12, 5, 3, 18, 40),
        }
    )
    app = FastAPI()
    app.include_router(reports.router, prefix="/api/reports")
    app.dependency_overrides[get_mongo_database] = lambda: database

    with TestClient(app) as client:
        response = client.get("/api/reports/statistics")

    assert response.status_code == 200
    application = response.json()["applications"][0]
    assert application["reportDate"] == "2026-12-05T03:18:40+00:00"


def test_report_statistics_handles_null_automated_verification():
    database = Database()
    database["visaapplications"].rows.append({"_id": "application-1"})
    database["documents"].rows.append(
        {
            "_id": "document-1",
            "applicationId": "application-1",
            "automatedVerification": None,
        }
    )
    app = FastAPI()
    app.include_router(reports.router, prefix="/api/reports")
    app.dependency_overrides[get_mongo_database] = lambda: database

    with TestClient(app) as client:
        response = client.get("/api/reports/statistics")

    assert response.status_code == 200
    assert response.json()["applications"][0]["reportStatus"] == "pending"
