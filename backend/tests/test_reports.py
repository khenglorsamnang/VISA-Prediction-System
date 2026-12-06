from datetime import datetime

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.app.api import dashboard, reports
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

    async def find_one(self, query):
        identifier = query.get("_id") or query.get("id")
        return next((row for row in self.rows if row.get("_id") == identifier), None)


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


def test_report_statistics_marks_completed_verification_verified_with_bank_statement():
    database = Database()
    database["visaapplications"].rows.append(
        {
            "_id": "application-1",
            "status": "SUBMITTED",
            "hasVerificationResult": True,
            "verificationPercentage": 82.39,
            "completenessScore": 82.39,
        }
    )
    database["documents"].rows.extend(
        [
            {
                "_id": "passport-1",
                "applicationId": "application-1",
                "status": "UPLOADED",
            },
            {
                "_id": "bank-1",
                "applicationId": "application-1",
                "status": "VERIFIED",
                "bankStatementAnalysis": {"financialRequirementStatus": "PASS"},
            },
        ]
    )
    database["verifications"].rows.append(
        {
            "_id": "verification-1",
            "applicationId": "application-1",
            "status": "INSUFFICIENT_DATA",
            "createdAt": "2026-12-05T03:18:40+00:00",
            "results": [
                {
                    "status": "VERIFIED",
                    "documentIds": ["passport-1"],
                    "documentStatuses": [
                        {
                            "documentId": "passport-1",
                            "status": "UPLOADED",
                            "assessmentStatus": "VERIFIED",
                        }
                    ],
                },
                {
                    "status": "PASS",
                    "documentIds": ["bank-1"],
                    "documentStatuses": [
                        {"documentId": "bank-1", "status": "VERIFIED"}
                    ],
                },
                {"status": "MISSING", "documentIds": []},
            ],
        }
    )
    app = FastAPI()
    app.include_router(reports.router, prefix="/api/reports")
    app.dependency_overrides[get_mongo_database] = lambda: database

    with TestClient(app) as client:
        response = client.get("/api/reports/statistics")

    assert response.status_code == 200
    report_application = response.json()["applications"][0]
    assert report_application["reportStatus"] == "verified"
    assert report_application["verificationStatus"] == "VERIFIED"
    assert report_application["score"] == 82.39


def test_dashboard_and_reports_use_the_same_application_verification_status():
    database = Database()
    requirements = [
        {
            "requirementId": f"requirement-{index}",
            "visaTypeId": "visa-1",
            "status": "ACTIVE",
            "code": "bank_statement" if index == 0 else f"document_{index}",
            "documentType": "BANK_STATEMENT" if index == 0 else "OTHER_SUPPORTING_DOCUMENTS",
            "name": f"Requirement {index}",
            "required": True,
            "weight": 5,
        }
        for index in range(8)
    ]
    requirements.extend(
        [
            {
                "requirementId": "missing-required",
                "visaTypeId": "visa-1",
                "status": "ACTIVE",
                "name": "Missing required evidence",
                "required": True,
                "weight": 5,
            },
            {
                "requirementId": "optional-evidence",
                "visaTypeId": "visa-1",
                "status": "ACTIVE",
                "name": "Optional evidence",
                "required": False,
                "weight": 5,
            },
        ]
    )
    database["visaapplications"].rows.append(
        {
            "_id": "application-1",
            "status": "SUBMITTED",
            "visaTypeId": "visa-1",
            "createdAt": datetime(2026, 12, 1),
            "requirementSnapshot": requirements,
            "verificationPercentage": 91.57,
            "completenessScore": 91.57,
            "documentReadiness": 91.57,
        }
    )
    database["documents"].rows.extend(
        [
            {
                "_id": "passport-1",
                "applicationId": "application-1",
                "requirementId": f"requirement-{index}",
                "status": "VERIFIED" if index == 0 else "UPLOADED",
                "ocrStatus": "OCR_COMPLETED" if index == 0 else None,
            }
            for index in range(8)
        ]
    )
    database["visarequirements"].rows.extend(requirements)
    database["verifications"].rows.append(
        {
            "_id": "verification-1",
            "applicationId": "application-1",
            "status": "INSUFFICIENT_DATA",
            "createdAt": "2026-12-05T03:18:40+00:00",
            "results": [
                {
                    "requirementId": f"requirement-{index}",
                    "status": "NEEDS_REVIEW" if index == 0 else "UPLOADED",
                    "documentIds": [f"passport-{index}"],
                    "documentStatuses": [
                        {
                            "documentId": f"passport-{index}",
                            "status": "VERIFIED" if index == 0 else "UPLOADED",
                            **(
                                {"assessmentStatus": "UPLOADED"}
                                if index
                                else {}
                            ),
                        }
                    ],
                }
                for index in range(8)
            ]
            + [
                {
                    "requirementId": "missing-required",
                    "status": "MISSING",
                    "documentIds": [],
                },
                {
                    "requirementId": "optional-evidence",
                    "status": "OPTIONAL",
                    "documentIds": [],
                },
            ],
        }
    )
    app = FastAPI()
    app.include_router(reports.router, prefix="/api/reports")
    app.include_router(dashboard.router, prefix="/api/dashboard")
    app.dependency_overrides[get_mongo_database] = lambda: database

    with TestClient(app) as client:
        report_response = client.get("/api/reports/statistics")
        dashboard_response = client.get("/api/dashboard")
        refreshed_report_response = client.get("/api/reports/statistics")
        refreshed_dashboard_response = client.get("/api/dashboard")

    assert report_response.status_code == 200
    assert dashboard_response.status_code == 200
    assert refreshed_report_response.status_code == 200
    assert refreshed_dashboard_response.status_code == 200
    report_application = report_response.json()["applications"][0]
    dashboard_data = dashboard_response.json()
    dashboard_application = dashboard_data["recentApplications"][0]
    assert report_application["verificationStatus"] == "VERIFIED"
    assert dashboard_application["verificationStatus"] == "VERIFIED"
    assert (
        refreshed_report_response.json()["applications"][0]["verificationStatus"]
        == "VERIFIED"
    )
    assert (
        refreshed_dashboard_response.json()["recentApplications"][0][
            "verificationStatus"
        ]
        == "VERIFIED"
    )
    assert report_application["score"] == 91.57
    assert dashboard_data["metrics"]["verifiedApplications"] == 1
    assert dashboard_data["metrics"]["approvedApplications"] == 0
