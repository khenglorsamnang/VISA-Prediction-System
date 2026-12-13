from backend.app.services.document_metrics import summarize_documents


def _completed_document(**values):
    return {
        "status": "VERIFIED",
        "ocrStatus": "OCR_COMPLETED",
        "ocrTotalPages": 2,
        "ocrPagesProcessed": 2,
        "ocrProgressPercent": 100,
        "ocrPageNumbers": [1, 2],
        **values,
    }


def test_document_metrics_exclude_unsubmitted_optional_requirements_from_score():
    summary = summarize_documents(
        [
            {"requirementId": "passport", "name": "Passport", "required": True, "weight": 60},
            {
                "requirementId": "bank",
                "name": "Bank statement",
                "code": "bank_statement",
                "required": True,
                "weight": 40,
            },
            {"requirementId": "photo", "name": "Photo", "required": False, "weight": 10},
        ],
        [
            _completed_document(
                _id="passport-file",
                requirementId="passport",
                awardedPoints=45,
            ),
            {
                "_id": "unread-file",
                "requirementId": "bank",
                "status": "PENDING",
                "ocrStatus": "OCR_FAILED",
                "ocrTotalPages": 3,
                "ocrPagesProcessed": 1,
            },
        ],
    )

    assert summary["totalDocuments"] == 2
    assert summary["ocrCompletedDocuments"] == 0
    assert summary["verifiedDocuments"] == 0
    assert summary["failedDocuments"] == 1
    assert summary["verificationPercentage"] == 0
    assert summary["totalAvailablePoints"] == 100
    assert summary["verifiedPoints"] == 60
    assert summary["documentReadiness"] == 60
    assert summary["missingRequiredDocuments"] == []
    assert summary["ocrProgress"] == {
        "pagesProcessed": 1,
        "totalPages": 3,
        "percentage": 33.33,
    }


def test_non_applicable_conditional_documents_do_not_add_score_or_missing_gates():
    requirements = [
        {
            "requirementId": requirement_id,
            "name": requirement_name,
            "required": True,
            "weight": 25,
        }
        for requirement_id, requirement_name in (
            ("passport", "Passport"),
            ("photo", "Photo 4x6"),
            ("national-id", "National ID Card"),
            ("marriage", "Marriage Certificate"),
            ("travel-history", "Previous Travel Evidence"),
        )
    ]
    documents = [
        _completed_document(
            _id=f"{item['requirementId']}-file",
            requirementId=item["requirementId"],
            awardedPoints=25,
        )
        for item in requirements
    ]

    summary = summarize_documents(
        requirements,
        documents,
        not_applicable_requirement_ids={"marriage", "travel-history"},
    )

    assert [
        item["requirementId"] for item in summary["requirementScores"]
    ] == ["passport", "photo", "national-id"]
    assert summary["totalRequiredDocuments"] == 3
    assert summary["maximumPoints"] == 75
    assert summary["earnedPoints"] == 75
    assert summary["missingRequiredDocuments"] == []


def test_document_metrics_score_uploaded_ordinary_evidence_without_ocr():
    summary = summarize_documents(
        [
            {"requirementId": "passport", "required": True, "weight": 100},
        ],
        [
            {
                "_id": "unread-passport",
                "requirementId": "passport",
                "status": "VERIFIED",
                "ocrStatus": "OCR_COMPLETED",
                "ocrTotalPages": 2,
                "ocrPagesProcessed": 1,
                "ocrProgressPercent": 50,
                "ocrPageNumbers": [1],
            },
            {
                "_id": "replaced-passport",
                "requirementId": "passport",
                "status": "REPLACED",
                "ocrStatus": "OCR_FAILED",
            },
        ],
    )

    assert summary["totalDocuments"] == 1
    assert summary["verifiedDocuments"] == 0
    assert summary["verificationPercentage"] == 0
    assert summary["uploadedRequiredDocuments"] == 1
    assert summary["documentReadiness"] == 100


def test_photo_upload_earns_configured_points_without_being_content_verified():
    summary = summarize_documents(
        [
            {
                "requirementId": "photo",
                "code": "photo",
                "name": "Applicant photo",
                "required": True,
                "weight": 10,
            }
        ],
        [
            {
                "_id": "photo-file",
                "requirementId": "photo",
                "requirementCode": "photo",
                "status": "VERIFIED",
                "ocrStatus": "OCR_FAILED",
                "awardedPoints": 10,
            }
        ],
    )
    assert summary["verifiedDocuments"] == 0
    assert summary["verifiedRequiredDocuments"] == 0
    assert summary["uploadedRequiredDocuments"] == 1
    assert summary["verificationPercentage"] == 0
    assert summary["failedDocuments"] == 0
    assert summary["earnedPoints"] == 10
    assert summary["documentAssessmentScore"] == 100


def test_submission_completeness_does_not_imply_document_or_requirement_verification():
    requirements = [
        {"requirementId": "passport", "name": "Passport", "required": True, "weight": 25},
        {"requirementId": "photo", "name": "Photo", "code": "photo", "required": True, "weight": 25},
        {"requirementId": "national-id", "name": "National ID", "required": True, "weight": 25},
        {"requirementId": "bank", "name": "Bank Statement", "code": "bank_statement", "required": True, "weight": 25},
    ]
    documents = [
        {
            "_id": "passport-file",
            "requirementId": "passport",
            "status": "INSUFFICIENT_DATA",
            "ocrStatus": "OCR_COMPLETED",
        },
        {
            "_id": "photo-file",
            "requirementId": "photo",
            "requirementCode": "photo",
            "status": "VERIFIED",
            "ocrStatus": "OCR_FAILED",
        },
        _completed_document(
            _id="national-id-file",
            requirementId="national-id",
            status="VERIFIED",
        ),
        _completed_document(
            _id="bank-file",
            requirementId="bank",
            status="NEEDS_REVIEW",
        ),
    ]

    summary = summarize_documents(requirements, documents)

    assert summary["submittedRequiredDocuments"] == 4
    assert summary["submissionCompleteness"] == 100
    assert summary["uploadedRequiredDocuments"] == 4
    assert summary["verifiedRequiredDocuments"] == 0
    assert summary["verificationPercentage"] == 0
    assert summary["status"] == "NEEDS_REVIEW"
    assert summary["earnedPoints"] == 75
    statuses = {item["requirementId"]: item["status"] for item in summary["requirementScores"]}
    assert statuses["passport"] == "UPLOADED"
    assert statuses["photo"] == "UPLOADED"
    assert statuses["bank"] == "NEEDS_REVIEW"


def test_ocr_document_count_is_separate_from_fully_processed_page_count():
    requirements = [
        {
            "requirementId": f"document-{index}",
            "name": f"Document {index}",
            "code": "bank_statement" if index in {0, 1, 3} else "passport",
            "required": True,
        }
        for index in range(4)
    ]
    documents = [
        _completed_document(
            _id=f"file-{index}",
            requirementId=f"document-{index}",
            ocrTotalPages=2,
            ocrPagesProcessed=2,
            ocrPageNumbers=[1, 2],
        )
        for index in range(3)
    ]
    documents.append(
        {
            "_id": "file-partial",
            "requirementId": "document-3",
            "status": "NEEDS_REVIEW",
            "ocrStatus": "OCR_PARTIAL",
            "ocrTotalPages": 2,
            "ocrPagesProcessed": 2,
            "ocrProgressPercent": 100,
            "ocrPageNumbers": [1, 2],
            "ocrWarnings": ["Account activity table header was not recognized on page 5."],
        }
    )

    summary = summarize_documents(requirements, documents)

    assert summary["ocrCompletedDocuments"] == 2
    assert summary["totalDocuments"] == 4
    assert summary["ocrProgress"] == {
        "pagesProcessed": 6,
        "totalPages": 6,
        "percentage": 100,
    }


def test_ordinary_uploads_earn_configured_points_without_ocr_and_missing_required_is_zero():
    summary = summarize_documents(
        [
            {
                "requirementId": "passport",
                "name": "Passport",
                "required": True,
                "maximumEarnedPoints": 30,
            },
            {
                "requirementId": "national-id",
                "name": "National ID",
                "required": True,
                "maximumEarnedPoints": 20,
            },
            {
                "requirementId": "marriage",
                "name": "Marriage Certificate",
                "required": False,
                "maximumEarnedPoints": 10,
            },
        ],
        [
            {
                "_id": "passport-file",
                "requirementId": "passport",
                "status": "UPLOADED",
                "ocrStatus": "NOT_REQUIRED",
                "extractedFields": {},
            },
        ],
    )

    scores = {
        item["requirementId"]: item
        for item in summary["requirementScores"]
    }
    assert scores["passport"]["configuredPoints"] == 30
    assert scores["passport"]["earnedPoints"] == 30
    assert scores["national-id"]["earnedPoints"] == 0
    assert scores["marriage"]["countedInTotal"] is False
    assert summary["maximumPoints"] == 50
    assert summary["earnedPoints"] == 30
    assert summary["documentAssessmentScore"] == 60
    assert summary["submissionCompleteness"] == 50
    assert [item["requirementId"] for item in summary["missingRequiredDocuments"]] == [
        "national-id"
    ]


def test_published_fixed_requirements_score_uploaded_ordinary_evidence_without_ocr():
    from backend.app.services.evidence_scoring import calculate_evidence_assessment

    requirements = [
        {
            "requirementId": "passport-slot",
            "code": "passport",
            "name": "Passport",
            "required": True,
            "scoringMode": "FIXED",
            "minimumEarnedPoints": "0",
            "maximumEarnedPoints": "35",
        },
        {
            "requirementId": "optional-family-slot",
            "code": "family_book",
            "name": "Family Book",
            "required": False,
            "scoringMode": "FIXED",
            "minimumEarnedPoints": "0",
            "maximumEarnedPoints": "15",
        },
    ]
    result = calculate_evidence_assessment(
        requirements,
        [
            {
                "_id": "uploaded-passport",
                "requirementId": "passport-slot",
                "status": "UPLOADED",
                "ocrStatus": "NOT_REQUIRED",
                "extractedFields": {},
            }
        ],
        policy={"id": "published-policy", "version": 1},
        application={},
    )

    assert result["earnedPoints"] == 35
    assert result["maximumPoints"] == 35
    assert result["submissionCompleteness"] == 100
    assert result["missingRequiredDocuments"] == []
    assert result["gates"] == []
