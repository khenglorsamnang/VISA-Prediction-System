import pytest

from backend.app.services.application_verification_status import (
    application_verification_status,
)
from backend.app.services.document_metrics import summarize_documents


@pytest.mark.parametrize(
    ("documents", "latest_verification", "expected"),
    [
        (
            [{"_id": "passport", "status": "UPLOADED"}],
            {
                "status": "INSUFFICIENT_DATA",
                "results": [
                    {
                        "status": "VERIFIED",
                        "documentIds": ["passport"],
                        "documentStatuses": [
                            {
                                "documentId": "passport",
                                "status": "UPLOADED",
                                "assessmentStatus": "VERIFIED",
                            }
                        ],
                    },
                    {"status": "MISSING", "documentIds": []},
                ],
            },
            "VERIFIED",
        ),
        (
            [{"_id": "passport", "status": "VERIFIED"}],
            None,
            "VERIFIED",
        ),
        (
            [{"_id": "passport", "status": "PENDING"}],
            {
                "results": [
                    {"status": "VERIFIED", "documentIds": ["passport"]}
                ]
            },
            "PENDING",
        ),
        (
            [{"_id": "bank", "status": "NEEDS_REVIEW"}],
            None,
            "NEEDS_REVIEW",
        ),
        (
            [{"_id": "bank", "status": "UPLOADED"}],
            {
                "results": [
                    {"status": "NEEDS_REVIEW", "documentIds": ["bank"]}
                ]
            },
            "NEEDS_REVIEW",
        ),
        (
            [{"_id": "passport", "status": "REJECTED"}],
            None,
            "REJECTED",
        ),
        (
            [{"_id": "passport", "status": "UPLOADED"}],
            {
                "results": [
                    {"status": "REJECTED", "documentIds": ["passport"]}
                ]
            },
            "REJECTED",
        ),
        ([], None, "PENDING"),
    ],
)
def test_application_status_uses_uploaded_document_results(
    documents, latest_verification, expected
):
    status = application_verification_status(
        {"status": "SUBMITTED"},
        documents,
        latest_verification,
    )

    assert status == expected


def test_application_status_ignores_missing_optional_and_inactive_document_rows():
    status = application_verification_status(
        {"status": "SUBMITTED"},
        [
            {"_id": "verified", "status": "VERIFIED"},
            {"_id": "missing", "status": "MISSING"},
            {"_id": "optional", "status": "OPTIONAL"},
            {"_id": "replaced", "status": "REPLACED"},
        ],
    )

    assert status == "VERIFIED"


def test_application_status_does_not_promote_verified_to_approved():
    status = application_verification_status(
        {"status": "SUBMITTED"},
        [{"_id": "passport", "status": "VERIFIED"}],
    )

    assert status == "VERIFIED"


def test_three_verified_uploads_can_be_verified_while_two_required_documents_are_missing():
    requirements = [
        {"requirementId": f"req-{index}", "required": True, "points": 10}
        for index in range(5)
    ]
    documents = [
        {
            "_id": f"doc-{index}",
            "requirementId": f"req-{index}",
            "status": "VERIFIED",
        }
        for index in range(3)
    ]
    documents.append(
        {
            "_id": "missing-row-req-3",
            "requirementId": "req-3",
            "status": "MISSING",
        }
    )

    assert application_verification_status(
        {"status": "SUBMITTED", "requirementSnapshot": requirements},
        documents,
        requirements=requirements,
    ) == "VERIFIED"
    assessment = summarize_documents(requirements, documents)
    assert assessment["documentAssessmentScore"] == 60
    assert assessment["missingRequiredDocuments"] == [
        {"requirementId": "req-3", "name": "Required document"},
        {"requirementId": "req-4", "name": "Required document"},
    ]


def test_one_pending_upload_keeps_application_pending_even_when_others_are_verified():
    requirements = [
        {"requirementId": f"req-{index}", "required": True}
        for index in range(5)
    ]
    documents = [
        {
            "_id": f"doc-{index}",
            "requirementId": f"req-{index}",
            "status": "PENDING" if index == 1 else "VERIFIED",
        }
        for index in range(5)
    ]

    assert application_verification_status(
        {"status": "SUBMITTED", "requirementSnapshot": requirements},
        documents,
        requirements=requirements,
    ) == "PENDING"


def test_no_uploaded_documents_are_not_verified():
    assert application_verification_status(
        {"status": "SUBMITTED"},
        [
            {"_id": f"missing-{index}", "status": "MISSING"}
            for index in range(8)
        ],
    ) == "PENDING"


def test_submitted_upload_without_a_persisted_verification_result_stays_pending():
    assert application_verification_status(
        {"status": "SUBMITTED"},
        [{"_id": "doc-1", "status": "UPLOADED"}],
    ) == "PENDING"


def test_document_updated_at_does_not_invalidate_verification_result():
    status = application_verification_status(
        {"status": "SUBMITTED"},
        [
            {
                "_id": "passport",
                "status": "UPLOADED",
                "updatedAt": "2026-12-06T00:00:00+00:00",
            }
        ],
        {
            "createdAt": "2026-12-05T00:00:00+00:00",
            "results": [
                {"status": "VERIFIED", "documentIds": ["passport"]}
            ],
        },
    )

    assert status == "VERIFIED"


def test_uploaded_documents_can_be_verified_even_when_required_documents_are_missing():
    requirements = [
        {
            "requirementId": f"requirement-{index}",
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
                "name": "Missing required evidence",
                "required": True,
                "weight": 5,
            },
            {
                "requirementId": "optional-evidence",
                "name": "Optional evidence",
                "required": False,
                "weight": 5,
            },
        ]
    )
    documents = [
        {
            "_id": f"document-{index}",
            "applicationId": "application-1",
            "requirementId": f"requirement-{index}",
            "status": "VERIFIED",
            "updatedAt": "2026-12-06T00:01:00+00:00",
        }
        for index in range(8)
    ]
    results = [
        {
            "requirementId": f"requirement-{index}",
                    "status": "VERIFIED",
            "documentIds": [f"document-{index}"],
            "documentStatuses": [
                {
                    "documentId": f"document-{index}",
                            "status": "VERIFIED",
                }
            ],
        }
        for index in range(8)
    ]
    results.extend(
        [
            {
                "requirementId": "missing-required",
                "status": "MISSING",
                "documentIds": [],
                "documentStatuses": [],
            },
            {
                "requirementId": "optional-evidence",
                "status": "OPTIONAL",
                "documentIds": [],
                "documentStatuses": [],
            },
        ]
    )

    status = application_verification_status(
        {
            "_id": "application-1",
            "status": "SUBMITTED",
            "requirementSnapshot": requirements,
        },
        documents,
        {
            "createdAt": "2026-12-05T00:00:00+00:00",
            "status": "INSUFFICIENT_DATA",
            "applicationVerificationStatus": "NEEDS_REVIEW",
            "results": results,
        },
        requirements,
    )

    assert len(documents) == 8
    assert status == "VERIFIED"
    scoring = summarize_documents(requirements, documents)
    scores_by_requirement = {
        score["requirementId"]: score for score in scoring["requirementScores"]
    }
    assert scores_by_requirement["missing-required"]["earnedPoints"] == 0
    assert scores_by_requirement["missing-required"]["configuredPoints"] == 5
    assert scores_by_requirement["optional-evidence"]["countedInTotal"] is False
