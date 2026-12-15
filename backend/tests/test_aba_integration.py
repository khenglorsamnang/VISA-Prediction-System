"""Synthetic integration tests; no real applicants or private PDFs are loaded."""
import asyncio
import json
from copy import deepcopy
from datetime import date, timedelta
from decimal import Decimal
from types import SimpleNamespace

import fitz
import pytest
from fastapi import BackgroundTasks, FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from backend.app.api import (
    bank_statements as banks,
    dashboard as dashboard_api,
    documents as docs,
    visa_types as visa_types_api,
)
from backend.app.api.dependencies import get_current_principal, get_mongo_database
from backend.app.core.errors import APIError
from backend.app.services.aba_integration import (
    aba_to_legacy_ocr, analysis_from_statement, analyze_aba_pdf, apply_correction,
    normalized_bank_quality, reviewed_analysis,
)
from backend.app.services.bank_statement_scoring import analyze_bank_statement
from backend.app.services.assessment_context import (
    bank_statement_analysis_input_fingerprint,
    bank_statement_scoring_context,
)
from backend.app.services.business_rules import DEFAULT_RULE_POLICY
from .aba_pdf_fixture import example_pdf


def nested(record, key):
    for name in key.split('.'):
        if not isinstance(record, dict) or name not in record:
            return None
        record = record[name]
    return record


def set_nested(record, key, value):
    target = record
    parts = key.split(".")
    for name in parts[:-1]:
        target = target.setdefault(name, {})
    target[parts[-1]] = value


def evaluate_expression(expression, record, variables=None):
    variables = variables or {}
    if isinstance(expression, str):
        if expression.startswith("$$"):
            variable, _, path = expression[2:].partition(".")
            return nested(variables.get(variable), path) if path else variables.get(variable)
        if expression.startswith("$"):
            return nested(record, expression[1:])
        return expression
    if isinstance(expression, list):
        return [evaluate_expression(item, record, variables) for item in expression]
    if isinstance(expression, dict):
        if "$ifNull" in expression:
            return next(
                (
                    value
                    for value in (
                        evaluate_expression(item, record, variables)
                        for item in expression["$ifNull"]
                    )
                    if value is not None
                ),
                None,
            )
        if "$eq" in expression:
            left, right = expression["$eq"]
            return evaluate_expression(left, record, variables) == evaluate_expression(
                right, record, variables
            )
        if "$type" in expression:
            value = evaluate_expression(expression["$type"], record, variables)
            if isinstance(value, dict):
                return "object"
            if isinstance(value, list):
                return "array"
            return "missing" if value is None else type(value).__name__
        if "$filter" in expression:
            spec = expression["$filter"]
            values = evaluate_expression(spec["input"], record, variables) or []
            return [
                item
                for item in values
                if evaluate_expression(
                    spec["cond"],
                    record,
                    {**variables, spec["as"]: item},
                )
            ]
        if "$arrayElemAt" in expression:
            values, index = (
                evaluate_expression(item, record, variables)
                for item in expression["$arrayElemAt"]
            )
            return values[index] if values and -len(values) <= index < len(values) else None
        return {
            key: evaluate_expression(value, record, variables)
            for key, value in expression.items()
        }
    return expression


class Collection:
    def __init__(self): self.rows = []; self.updates = []
    def matches(self, row, query):
        for key, wanted in query.items():
            if key == '$or':
                if not any(self.matches(row, branch) for branch in wanted): return False
                continue
            if key == '$and':
                if not all(self.matches(row, branch) for branch in wanted): return False
                continue
            actual = nested(row, key)
            if isinstance(wanted, dict):
                for operator, value in wanted.items():
                    if operator == '$in' and actual not in value: return False
                    if operator == '$nin' and actual in value: return False
                    if operator == '$ne' and actual == value: return False
                    if operator == '$exists' and (actual is not None) != value: return False
                    if operator == '$lte' and (actual is None or actual > value): return False
            elif actual != wanted: return False
        return True
    def find(self, query, projection=None):
        async def to_list(length=None): return deepcopy([r for r in self.rows if self.matches(r, query)])
        return SimpleNamespace(to_list=to_list)
    async def find_one(self, query, projection=None):
        row = next((r for r in self.rows if self.matches(r, query)), None)
        if row is None:
            return None
        if projection is None:
            return deepcopy(row)
        result = {}
        for key, specification in projection.items():
            if specification in (0, False):
                continue
            if (
                isinstance(specification, dict)
                and "$elemMatch" in specification
                and "." in key
            ):
                raise RuntimeError(
                    "Cannot use $elemMatch projection on a nested field (31275)"
                )
            value = nested(row, key)
            if isinstance(specification, dict) and "$elemMatch" in specification:
                value = [
                    item
                    for item in value or []
                    if self.matches(item, specification["$elemMatch"])
                ][:1]
            elif isinstance(specification, dict) and "$slice" in specification:
                offset, limit = specification["$slice"]
                value = (value or [])[offset : offset + limit]
            if value is not None:
                set_nested(result, key, deepcopy(value))
        if projection.get("_id", 1) != 0 and "_id" in row:
            result["_id"] = deepcopy(row["_id"])
        return result
    async def aggregate(self, pipeline):
        query = next(stage["$match"] for stage in pipeline if "$match" in stage)
        projection = next(stage["$project"] for stage in pipeline if "$project" in stage)
        rows = [row for row in self.rows if self.matches(row, query)]
        results = []
        for row in rows:
            result = {}
            for key, expression in projection.items():
                value = (
                    nested(row, key)
                    if expression == 1
                    else evaluate_expression(expression, row)
                )
                if value is not None:
                    set_nested(result, key, deepcopy(value))
            if projection.get("_id", 1) != 0 and "_id" in row:
                result["_id"] = deepcopy(row["_id"])
            results.append(result)

        async def to_list(length=None):
            return results if length is None else results[:length]

        return SimpleNamespace(to_list=to_list)
    async def insert_one(self, row): self.rows.append(deepcopy(row))
    async def replace_one(self, query, replacement):
        for index, row in enumerate(self.rows):
            if self.matches(row, query): self.rows[index] = deepcopy(replacement); return SimpleNamespace(matched_count=1)
        return SimpleNamespace(matched_count=0)
    async def update_one(self, query, changes):
        self.updates.append(deepcopy(changes))
        for row in self.rows:
            if not self.matches(row, query): continue
            for key, value in changes.get('$set', {}).items():
                target = row
                parts = key.split('.')
                for part in parts[:-1]: target = target.setdefault(part, {})
                target[parts[-1]] = deepcopy(value)
            for key in changes.get('$unset', {}): row.pop(key, None)
            for key, value in changes.get('$push', {}).items(): row.setdefault(key, []).append(deepcopy(value))
            for key, value in changes.get('$inc', {}).items():
                current = nested(row, key) or 0
                set_nested(row, key, current + value)
            return SimpleNamespace(matched_count=1)
        return SimpleNamespace(matched_count=0)


class Database(dict):
    def __missing__(self, key): self[key] = Collection(); return self[key]


@pytest.fixture
def context(monkeypatch, tmp_path):
    db = Database(); scheduled = []
    requirement = {'_id':'bank','requirementId':'bank','visaTypeId':'visa','name':'Bank statement','code':'bank_statement',
        'status':'ACTIVE','required':True,'requiredForFinalAssessment':True,'weight':100,'scoringMode':'DYNAMIC',
        'minimumEarnedPoints':'0','maximumEarnedPoints':'100','qualityScorer':'ABA_STATEMENT_V1',
        'qualityScorerVersion':'1.0','mappingVersion':'bank-linear-1-to-10-v1',
        'acceptedFormats':['pdf'],'allowMultiple':False,'maxFileSize':10*1024*1024}
    snapshot={'id':'policy-1','version':'1','scoringVersion':'evidence-v3','requirements':[deepcopy(requirement)]}
    application={'_id':'application','visaTypeId':'visa','customer':'owner','requirementSnapshot':[deepcopy(requirement)],
        'evidencePolicySnapshot':snapshot,'policyVersionId':'policy-1','scoringVersion':'evidence-v3',
        'predictionStatus':'COMPLETED','approvalProbability':.8}
    db['visarequirements'].rows.append(deepcopy(requirement));db['visaapplications'].rows.append(application)
    monkeypatch.setattr(banks,'_PRIVATE_DIR',tmp_path);monkeypatch.setattr(docs,'_PRIVATE_DIR',tmp_path)
    monkeypatch.setattr(docs,'_schedule_document_ocr',lambda document,database,attempt: scheduled.append((deepcopy(document),attempt)) or True)
    def forbid_external(*args,**kwargs): raise AssertionError('Native ABA document must not call external OCR')
    monkeypatch.setattr(docs.httpx,'AsyncClient',forbid_external)
    app=FastAPI();app.include_router(banks.router,prefix='/api/bank-statements');app.include_router(docs.router,prefix='/api/documents')
    app.dependency_overrides[get_mongo_database]=lambda:db
    async def principal(request:Request):
        token=request.headers.get('authorization','')
        if not token.startswith('Bearer '):raise APIError(401,'Authentication required')
        role=token[7:]
        if role not in {'STAFF','ADMIN'}:raise APIError(403,'Insufficient permissions')
        return {'id':'reviewer','email':'synthetic@example.test','role':role}
    app.dependency_overrides[get_current_principal]=principal
    @app.exception_handler(APIError)
    async def error(_request,error): return JSONResponse(status_code=error.status_code,content={'message':error.message})
    with TestClient(app) as client:
        yield SimpleNamespace(client=client,db=db,scheduled=scheduled,tmp=tmp_path,headers={'Authorization':'Bearer STAFF'})
    docs._PDF_PASSWORDS.clear()


def upload_and_process(c, raw=None, password=None):
    raw=raw or example_pdf(rows=[])
    data={'applicationId':'application','requirementId':'bank'}
    if password is not None:data['pdfPassword']=password
    response=c.client.post('/api/documents/upload',headers=c.headers,data=data,files={'file':('Synthetic.pdf',raw,'application/pdf')})
    assert response.status_code==201,response.text
    document_id=response.json()['document']['_id']
    document,attempt=c.scheduled[-1]
    asyncio.run(docs._process_document_ocr(document,c.db,attempt))
    document=asyncio.run(c.db['documents'].find_one({'_id':document_id}))
    return document


def test_unrecognized_table_header_is_page_referenced_review_evidence_not_fraud():
    result = analysis_from_statement(
        {
            "start": "2026-01-01",
            "end": "2026-01-31",
            "opening": 100000,
            "ending": 100000,
            "reported_in": 0,
            "reported_out": 0,
            "currency": "USD",
            "transactions": [],
            "extraction_issues": [
                {
                    "code": "table_header",
                    "message": "Account activity table header was not recognized on this page.",
                    "page": 5,
                }
            ],
        },
        source={"sha256": "synthetic", "filename": "synthetic.pdf"},
    )

    blocker = next(
        item for item in result["reviewBlockers"] if item["code"] == "table_header"
    )
    assert blocker["page"] == 5
    assert result["extractionStatus"] == "NEEDS_REVIEW"
    assert result["authenticityStatus"] == "NOT_VERIFIED"
    assert result["reconciliationStatus"] == "RECONCILED"
    assert result["financialEvidenceStatus"] == "NEEDS_REVIEW"
    assert result["score"]["value"] is None


def test_staff_column_mapping_resolves_only_the_page_header_issue_with_audit():
    analysis = analysis_from_statement(
        {
            "start": "2026-01-01",
            "end": "2026-01-31",
            "opening": 600000,
            "ending": 500000,
            "reported_in": 200000,
            "reported_out": 300000,
            "currency": "USD",
            "transactions": [
                {
                    "id": 1,
                    "date": "2026-01-02",
                    "description": "Synthetic transfer",
                    "money_in": 300000,
                    "money_out": 200000,
                    "balance": 100000,
                    "raw_amounts": [500000, 200000, 300000],
                    "page": 5,
                    "bbox": [1, 1, 10, 10],
                    "method": "Text",
                    "uncertain": False,
                }
            ],
            "extraction_issues": [
                {
                    "code": "table_header",
                    "message": "Account activity table header was not recognized on this page.",
                    "page": 5,
                }
            ],
        },
        source={"sha256": "synthetic", "filename": "synthetic.pdf"},
    )
    original_revision = analysis["analysisRevision"]

    corrected = apply_correction(
        analysis,
        {
            "analysisRevision": original_revision,
            "field": "column_mapping",
            "page": 5,
            "value": {"money_in": 1, "money_out": 2, "balance": 0},
            "reason": "Confirmed column order against the original statement page.",
        },
        "staff-1",
    )

    transaction = corrected["statement"]["transactions"][0]
    assert transaction["money_in"] == 200000
    assert transaction["money_out"] == 300000
    assert transaction["balance"] == 500000
    assert corrected["statement"]["column_mappings"]["5"] == {
        "money_in": 1,
        "money_out": 2,
        "balance": 0,
    }
    assert not any(item["code"] == "table_header" for item in corrected["reviewBlockers"])
    assert corrected["audit"][-1]["type"] == "TRANSACTION_COLUMN_MAPPING"
    assert corrected["audit"][-1]["actorId"] == "staff-1"
    assert corrected["audit"][-1]["reason"].startswith("Confirmed column order")
    assert analysis["analysisRevision"] == original_revision
    assert analysis["statement"]["transactions"][0]["money_in"] == 300000


def final_page_summary_pdf():
    doc=fitz.open()
    start=date(2026,1,1);end=date(2026,3,31)
    for number in range(2):
        page=doc.new_page(width=595,height=842)
        def text(x,y,value,size=9):page.insert_text((x,y),value,fontsize=size)
        if number==0:
            text(50,40,'ABA BANK',18);text(310,40,'ACCOUNT STATEMENT',16)
            text(310,62,f'For period: {start:%b %d, %Y} - {end:%b %d, %Y}')
            text(300,130,'Account Holder Name');text(430,130,'SYNTHETIC SPONSOR')
            text(300,150,'Account No.');text(430,150,'000000001')
            text(300,170,'Account Currency');text(430,170,'USD')
            text(300,230,'Opening Balance');text(430,230,'0.00 USD')
            table=345
        else:
            table=70
            text(50,200,'Ending Balance');text(430,200,'0.00 USD')
            text(50,220,'Total Money In');text(430,220,'0.00 USD')
            text(50,240,'Total Money Out');text(430,240,'0.00 USD')
            text(50,260,'Total 0.00 USD')
        for x,label in [(50,'Date'),(120,'Transaction Details'),(330,'Money In'),(400,'Money Out'),(510,'Balance')]:
            text(x,table,label)
        text(50,815,'Advanced Bank of Asia Ltd. - Synthetic fixture')
        text(510,815,f'Page {number+1}')
    data=doc.tobytes();doc.close()
    return data


def test_bank_statement_upload_uses_50mb_limit(context, monkeypatch):
    c=context
    assert docs.BANK_STATEMENT_MAX_FILE_SIZE == 50 * 1024 * 1024
    monkeypatch.setattr(docs, 'BANK_STATEMENT_MAX_FILE_SIZE', 64)
    response=c.client.post(
        '/api/documents/upload',
        headers=c.headers,
        data={'applicationId':'application','requirementId':'bank'},
        files={'file':('Synthetic.pdf',b'%PDF-1.7\n' + b'x' * 64,'application/pdf')},
    )
    assert response.status_code == 413


def test_source_review_changes_only_the_selected_statement_document(context, monkeypatch):
    c = context
    fields = {
        "bankName": "Synthetic Bank",
        "accountHolderName": "Kom Dalin",
        "accountNumber": "000000001",
        "currency": "USD",
        "statementStartDate": "2026-03-01",
        "statementEndDate": "2026-03-31",
        "openingBalance": 5000,
        "closingBalance": 7500,
        "deposits": 2500,
        "withdrawals": 0,
        "averageBalance": 6000,
        "transactionHistory": [
            {
                "date": "2026-03-10",
                "description": "Salary payment",
                "amount": 2500,
                "type": "credit",
                "balance": 7500,
                "referenceNumber": "KOM-TX-1",
            }
        ],
    }
    other_fields = {
        **fields,
        "accountHolderName": "Ratha Kong",
        "accountNumber": "000000002",
        "closingBalance": 8000,
        "transactionHistory": [
            {
                **fields["transactionHistory"][0],
                "description": "Different account payment",
                "referenceNumber": "RATHA-TX-1",
            }
        ],
    }
    other_review = {"status": "PENDING_REVIEW", "reviewerId": "reviewer-2"}
    other_analysis = analyze_bank_statement(
        other_fields,
        transaction_source_reviews={"0": other_review},
        document_id="ratha-bank-document",
    )
    c.db["documents"].rows.extend(
        [
            {
                "_id": "kom-bank-document",
                "applicationId": "application",
                "requirementCode": "bank_statement",
                "status": "NEEDS_REVIEW",
                "ocrStatus": "OCR_COMPLETED",
                "extractedFields": fields,
                "bankStatementAnalysis": analyze_bank_statement(fields),
                "transactionSourceReviews": {},
            },
            {
                "_id": "ratha-bank-document",
                "applicationId": "application",
                "requirementCode": "bank_statement",
                "status": "NEEDS_REVIEW",
                "ocrStatus": "OCR_COMPLETED",
                "extractedFields": other_fields,
                "bankStatementAnalysis": other_analysis,
                "transactionSourceReviews": {"0": other_review},
            },
        ]
    )
    async def no_invalidate(*_args, **_kwargs):
        return None

    monkeypatch.setattr(banks, "_invalidate_aba_case", no_invalidate)

    response = c.client.post(
        "/api/bank-statements/documents/kom-bank-document/transactions/0/source-review",
        headers=c.headers,
        json={
            "action": "CONFIRM_SOURCE",
            "sourceCategory": "SALARY",
            "notes": "Employer payment matched.",
        },
    )

    assert response.status_code == 200, response.text
    saved_kom = asyncio.run(
        c.db["documents"].find_one({"_id": "kom-bank-document"})
    )
    saved_ratha = asyncio.run(
        c.db["documents"].find_one({"_id": "ratha-bank-document"})
    )
    assert saved_kom["transactionSourceReviews"]["0"]["status"] == "CONFIRMED"
    assert len(saved_kom["transactionSourceReviewAudit"]) == 1
    assert saved_ratha["transactionSourceReviews"] == {"0": other_review}
    assert saved_ratha["bankStatementAnalysis"] == other_analysis
    assert "transactionSourceReviewAudit" not in saved_ratha


def test_source_review_result_does_not_recalculate_current_saved_analysis(
    context, monkeypatch
):
    c = context
    fields = {
        "bankName": "Synthetic Bank",
        "accountHolderName": "Kom Dalin",
        "accountNumber": "000000001",
        "currency": "USD",
        "statementStartDate": "2026-03-01",
        "statementEndDate": "2026-03-31",
        "openingBalance": 5000,
        "closingBalance": 7500,
        "deposits": 2500,
        "withdrawals": 0,
        "averageBalance": 6000,
        "transactionHistory": [
            {
                "date": "2026-03-10",
                "description": "Salary payment",
                "amount": 2500,
                "type": "credit",
                "balance": 7500,
                "referenceNumber": "KOM-TX-1",
            }
        ],
    }
    document = {
        "_id": "source-review-cache-doc",
        "applicationId": "application",
        "requirementCode": "bank_statement",
        "status": "NEEDS_REVIEW",
        "ocrStatus": "OCR_COMPLETED",
        "extractedFields": fields,
        "transactionSourceReviews": {},
    }
    analysis = analyze_bank_statement(fields, document_id=document["_id"])
    analysis["bankAnalysisInputFingerprint"] = (
        bank_statement_analysis_input_fingerprint(document)
    )
    analysis["visaRequirementConfigurationFingerprint"] = (
        bank_statement_scoring_context(
            c.db["visaapplications"].rows[0], document
        )["configurationFingerprint"]
    )
    document["bankStatementAnalysis"] = analysis
    c.db["documents"].rows.append(document)
    async def no_invalidate(*_args, **_kwargs):
        return None

    monkeypatch.setattr(banks, "_invalidate_aba_case", no_invalidate)
    original_score_bank_statement = banks.score_bank_statement
    scoring_calls = []

    def count_scoring_calls(*args, **kwargs):
        scoring_calls.append(None)
        return original_score_bank_statement(*args, **kwargs)

    monkeypatch.setattr(banks, "score_bank_statement", count_scoring_calls)

    response = c.client.post(
        "/api/bank-statements/documents/source-review-cache-doc/transactions/0/source-review-result",
        headers=c.headers,
        json={"result": "CONFIRMED"},
    )

    assert response.status_code == 200, response.text
    assert scoring_calls == []
    assert response.json()["transactionReview"]["status"] == "CONFIRMED"
    assert "bankStatementAnalysis" not in response.json()
    saved = asyncio.run(
        c.db["documents"].find_one({"_id": "source-review-cache-doc"})
    )
    assert (
        saved["bankStatementAnalysis"]["bankStatementScore"]["transactionReviews"][
            0
        ]["status"]
        == "PENDING_REVIEW"
    )


def test_source_review_saves_decisions_idempotently_without_recalculating(context):
    c = context
    fields = {
        "bankName": "Synthetic Bank",
        "accountHolderName": "Kom Dalin",
        "accountNumber": "000000001",
        "currency": "USD",
        "statementStartDate": "2026-03-01",
        "statementEndDate": "2026-03-31",
        "openingBalance": 5000,
        "closingBalance": 7500,
        "deposits": 5000,
        "withdrawals": 0,
        "averageBalance": 6000,
        "transactionHistory": [
            {
                "date": "2026-03-10",
                "description": f"Synthetic payment {index}",
                "amount": 2500,
                "type": "credit",
                "balance": 7500 + index,
                "referenceNumber": f"KOM-TX-{index}",
            }
            for index in range(2)
        ],
    }
    document = {
        "_id": "fast-source-review-doc",
        "applicationId": "application",
        "requirementCode": "bank_statement",
        "status": "NEEDS_REVIEW",
        "ocrStatus": "OCR_COMPLETED",
        "extractedFields": fields,
        "abaStatementAnalysis": {"analysisRevision": "synthetic"},
        "transactionSourceReviews": {},
    }
    analysis = analyze_bank_statement(fields, document_id=document["_id"])
    document["bankStatementAnalysis"] = analysis
    c.db["documents"].rows.append(deepcopy(document))

    baseline_points = analysis["bankStatementScore"]["points"]
    application_before = asyncio.run(
        c.db["visaapplications"].find_one({"_id": "application"})
    )
    assert baseline_points <= 45

    confirmed = c.client.patch(
        "/api/bank-statements/documents/fast-source-review-doc/transactions/0/source-review-result",
        headers=c.headers,
        json={"result": "CONFIRMED"},
    )
    assert confirmed.status_code == 200, confirmed.text
    confirmed_payload = confirmed.json()
    assert confirmed_payload["transactionReview"]["transactionIndex"] == 0
    assert confirmed_payload["transactionReview"]["status"] == "CONFIRMED"
    assert confirmed_payload["sourceReviewProgress"]["remaining"] == 1
    assert confirmed_payload["transactionReview"]["sourceDeduction"]["points"] == 0
    assert confirmed_payload["sourceReviewRecalculationStatus"] == "NOT_FINALIZED"
    assert "bankStatementAnalysis" not in confirmed_payload
    after_confirm = asyncio.run(
        c.db["documents"].find_one({"_id": "fast-source-review-doc"})
    )
    assert after_confirm["transactionSourceReviews"]["0"]["status"] == "CONFIRMED"
    assert "1" not in after_confirm["transactionSourceReviews"]
    assert after_confirm["bankStatementAnalysis"]["bankStatementScore"]["points"] == baseline_points

    unverified = c.client.patch(
        "/api/bank-statements/documents/fast-source-review-doc/transactions/0/source-review-result",
        headers=c.headers,
        json={"result": "UNVERIFIED"},
    )
    assert unverified.status_code == 200, unverified.text
    unverified_payload = unverified.json()
    assert unverified_payload["transactionReview"]["sourceDeduction"]["points"] == 0
    assert "bankStatementAnalysis" not in unverified_payload
    assert unverified_payload["sourceReviewRecalculationStatus"] == "NOT_FINALIZED"
    after_unverified = asyncio.run(
        c.db["documents"].find_one({"_id": "fast-source-review-doc"})
    )
    assert after_unverified["bankStatementAnalysis"]["bankStatementScore"]["points"] == baseline_points

    duplicate = c.client.patch(
        "/api/bank-statements/documents/fast-source-review-doc/transactions/0/source-review-result",
        headers=c.headers,
        json={"result": "UNVERIFIED"},
    )
    assert duplicate.status_code == 200, duplicate.text
    assert duplicate.json()["transactionReview"]["status"] == "UNVERIFIED"
    assert "bankStatementAnalysis" not in duplicate.json()

    second_unverified = c.client.patch(
        "/api/bank-statements/documents/fast-source-review-doc/transactions/1/source-review-result",
        headers=c.headers,
        json={"result": "UNVERIFIED"},
    )
    assert second_unverified.status_code == 200, second_unverified.text
    assert second_unverified.json()["transactionReview"]["status"] == "UNVERIFIED"
    assert second_unverified.json()["sourceReviewProgress"]["remaining"] == 0

    confirmed_again = c.client.patch(
        "/api/bank-statements/documents/fast-source-review-doc/transactions/0/source-review-result",
        headers=c.headers,
        json={"result": "CONFIRMED"},
    )
    assert confirmed_again.status_code == 200, confirmed_again.text
    assert confirmed_again.json()["transactionReview"]["status"] == "CONFIRMED"

    pending = c.client.patch(
        "/api/bank-statements/documents/fast-source-review-doc/transactions/1/source-review-result",
        headers=c.headers,
        json={"result": "PENDING_REVIEW"},
    )
    assert pending.status_code == 200, pending.text
    assert pending.json()["transactionReview"]["sourceDeduction"]["points"] == 0
    assert "bankStatementAnalysis" not in pending.json()

    saved = asyncio.run(
        c.db["documents"].find_one({"_id": "fast-source-review-doc"})
    )
    assert saved["transactionSourceReviews"]["0"]["status"] == "CONFIRMED"
    assert saved["transactionSourceReviews"]["1"]["status"] == "PENDING_REVIEW"
    assert saved["transactionSourceReviews"]["0"]["reviewerId"] == "reviewer"
    assert saved["transactionSourceReviews"]["0"]["reviewedAt"]
    assert len(saved["transactionSourceReviews"]["0"]["decisionHistory"]) == 3
    assert saved["bankStatementAnalysis"]["bankStatementScore"]["points"] == baseline_points
    assert "computedBankScore" not in saved["bankStatementAnalysis"]
    assert saved["transactionSourceReviewRevision"] == 5
    assert [event["transactionIndex"] for event in saved["transactionSourceReviewAudit"]] == [0, 0, 1, 0, 1]
    application = asyncio.run(
        c.db["visaapplications"].find_one({"_id": "application"})
    )
    assert application["predictionStatus"] == application_before["predictionStatus"]
    assert application.get("evidenceAssessment") == application_before.get("evidenceAssessment")

    refreshed = c.client.get(
        "/api/bank-statements/documents/fast-source-review-doc/aba",
        headers=c.headers,
    )
    assert refreshed.status_code == 200, refreshed.text
    refreshed_payload = refreshed.json()
    assert refreshed_payload["sourceReviewRecalculationStatus"] == "NOT_FINALIZED"
    assert refreshed_payload["bankStatementScoreRevision"] == 0
    assert refreshed_payload["transactionSourceReviewRevision"] == 5
    refreshed_analysis = refreshed_payload["bankStatementAnalysis"]
    refreshed_reviews = refreshed_analysis[
        "bankStatementScore"
    ]["transactionReviews"]
    assert [item["status"] for item in refreshed_reviews] == [
        "CONFIRMED",
        "PENDING_REVIEW",
    ]
    assert refreshed_analysis["bankStatementScore"]["points"] == baseline_points


@pytest.mark.parametrize(
    ("result", "expected_penalty"),
    [("CONFIRMED", 0), ("UNVERIFIED", 0.5)],
)
def test_source_review_result_endpoint_saves_without_score_recalculation(
    context, monkeypatch, result, expected_penalty
):
    c = context
    fields = {
        "bankName": "Synthetic Bank",
        "accountHolderName": "Kom Dalin",
        "accountNumber": "000000001",
        "currency": "USD",
        "statementStartDate": "2026-03-01",
        "statementEndDate": "2026-03-31",
        "openingBalance": 5000,
        "closingBalance": 7500,
        "deposits": 2500,
        "withdrawals": 0,
        "averageBalance": 6000,
        "transactionHistory": [
            {
                "date": "2026-03-10",
                "description": "Synthetic salary",
                "amount": 2500,
                "type": "credit",
                "balance": 7500,
                "referenceNumber": "FAST-TX-1",
            }
        ],
    }
    document = {
        "_id": "async-source-review-doc",
        "applicationId": "application",
        "requirementCode": "bank_statement",
        "status": "NEEDS_REVIEW",
        "ocrStatus": "OCR_COMPLETED",
        "extractedFields": fields,
        "transactionSourceReviews": {},
    }
    document["bankStatementAnalysis"] = analyze_bank_statement(
        fields, document_id=document["_id"]
    )
    c.db["documents"].rows.append(deepcopy(document))
    scoring_calls = []
    original_score_bank_statement = banks.score_bank_statement

    def track_scoring(*args, **kwargs):
        scoring_calls.append(None)
        return original_score_bank_statement(*args, **kwargs)

    monkeypatch.setattr(banks, "score_bank_statement", track_scoring)

    async def save_decision():
        background_tasks = BackgroundTasks()
        response = await banks.patch_bank_transaction_source_review_result(
            document["_id"],
            0,
            {"result": result},
            background_tasks,
            c.db,
            {"id": "reviewer"},
        )
        return response, background_tasks

    response, background_tasks = asyncio.run(save_decision())
    payload = json.loads(response.body)
    assert response.status_code == 200
    assert payload["transactionReview"]["status"] == result
    assert payload["transactionReview"]["sourceDeduction"]["points"] == 0
    assert (
        payload["transactionReview"]["sourceDeduction"]["requestedPoints"]
        == expected_penalty
    )
    assert "bankStatementAnalysis" not in payload
    assert scoring_calls == []
    assert background_tasks.tasks == []

    saved = asyncio.run(
        c.db["documents"].find_one({"_id": document["_id"]})
    )
    assert saved["transactionSourceReviews"]["0"]["status"] == result
    assert (
        saved["bankStatementAnalysis"]["bankStatementScore"]["totalPenaltyPoints"]
        == 0
    )
    assert saved["bankStatementAnalysis"]["bankStatementScore"]["points"] == (
        document["bankStatementAnalysis"]["bankStatementScore"]["points"]
    )


@pytest.mark.parametrize("result", ["CONFIRMED", "UNVERIFIED"])
def test_source_review_decision_saves_only_until_final_verification(
    context, monkeypatch, result
):
    c = context
    fields = {
        "currency": "USD",
        "statementStartDate": "2026-03-01",
        "statementEndDate": "2026-03-31",
        "openingBalance": 5000,
        "closingBalance": 7500,
        "deposits": 2500,
        "withdrawals": 0,
        "averageBalance": 6000,
        "transactionHistory": [
            {
                "date": "2026-03-10",
                "description": "Synthetic salary",
                "amount": 2500,
                "type": "credit",
                "balance": 7500,
                "referenceNumber": "SAVE-ONLY-TX",
            }
        ],
    }
    document = {
        "_id": f"save-only-{result.lower()}",
        "applicationId": "application",
        "requirementCode": "bank_statement",
        "status": "NEEDS_REVIEW",
        "ocrStatus": "OCR_COMPLETED",
        "extractedFields": fields,
        "abaStatementAnalysis": {"analysisRevision": "synthetic"},
        "transactionSourceReviews": {},
    }
    analysis = analyze_bank_statement(fields, document_id=document["_id"])
    document["bankStatementAnalysis"] = analysis
    c.db["documents"].rows.append(deepcopy(document))
    baseline_points = analysis["bankStatementScore"]["points"]
    score_calls = []
    original_score_bank_statement = banks.score_bank_statement

    def track_scoring(*args, **kwargs):
        score_calls.append(True)
        return original_score_bank_statement(*args, **kwargs)

    monkeypatch.setattr(banks, "score_bank_statement", track_scoring)

    async def save_decision():
        background_tasks = BackgroundTasks()
        response = await banks.patch_bank_transaction_source_review_result(
            document["_id"],
            0,
            {"result": result},
            background_tasks,
            c.db,
            {"id": "reviewer"},
        )
        return response, background_tasks

    response, background_tasks = asyncio.run(save_decision())
    body = json.loads(response.body)
    assert response.status_code == 200
    assert body["transactionReview"]["status"] == result
    assert body["transactionReview"]["sourceDeduction"]["points"] == 0
    assert body["transactionReview"]["sourceDeduction"]["status"] == (
        "PENDING_FINAL_VERIFICATION"
    )
    assert background_tasks.tasks == []
    assert score_calls == []

    saved = asyncio.run(c.db["documents"].find_one({"_id": document["_id"]}))
    assert saved["transactionSourceReviews"]["0"]["status"] == result
    assert len(saved["transactionSourceReviewAudit"]) == 1
    assert saved["bankStatementAnalysis"]["bankStatementScore"]["points"] == (
        baseline_points
    )
    assert saved.get("bankStatementScoreRevision", 0) == 0
    refreshed = c.client.get(
        f"/api/bank-statements/documents/{document['_id']}/aba",
        headers=c.headers,
    )
    assert refreshed.status_code == 200, refreshed.text
    refreshed_body = refreshed.json()
    assert refreshed_body["transactionSourceReviewRevision"] == 1
    assert refreshed_body["bankStatementScoreRevision"] == 0
    assert refreshed_body["bankStatementAnalysis"]["bankStatementScore"]["points"] == (
        baseline_points
    )
    refreshed_review = refreshed_body["bankStatementAnalysis"][
        "bankStatementScore"
    ]["transactionReviews"][0]
    assert refreshed_review["status"] == result
    assert refreshed_review["sourceDeduction"]["points"] == 0
    assert refreshed_review["pendingFinalVerification"] is True
    assert score_calls == []


def test_rapid_source_review_decisions_save_independently_without_recalculation(
    context,
):
    c = context
    fields = {
        "bankName": "Synthetic Bank",
        "accountHolderName": "Kom Dalin",
        "accountNumber": "000000001",
        "currency": "USD",
        "statementStartDate": "2026-03-01",
        "statementEndDate": "2026-03-31",
        "openingBalance": 5000,
        "closingBalance": 10000,
        "deposits": 5000,
        "withdrawals": 0,
        "averageBalance": 7500,
        "transactionHistory": [
            {
                "date": f"2026-03-{index + 10}",
                "description": f"Synthetic salary {index}",
                "amount": 2500,
                "type": "credit",
                "balance": 7500 + index * 2500,
                "referenceNumber": f"RAPID-TX-{index}",
            }
            for index in range(2)
        ],
    }
    document = {
        "_id": "rapid-source-review-doc",
        "applicationId": "application",
        "requirementCode": "bank_statement",
        "status": "NEEDS_REVIEW",
        "ocrStatus": "OCR_COMPLETED",
        "extractedFields": fields,
        "transactionSourceReviews": {},
    }
    document["bankStatementAnalysis"] = analyze_bank_statement(
        fields, document_id=document["_id"]
    )
    baseline_points = document["bankStatementAnalysis"]["bankStatementScore"][
        "points"
    ]
    c.db["documents"].rows.append(deepcopy(document))
    background_tasks = [BackgroundTasks(), BackgroundTasks()]

    async def save_result(index):
        return await banks.patch_bank_transaction_source_review_result(
            document["_id"],
            index,
            {"result": "UNVERIFIED"},
            background_tasks[index],
            c.db,
            {"id": "reviewer"},
        )

    asyncio.run(save_result(0))
    asyncio.run(save_result(1))
    saved = asyncio.run(
        c.db["documents"].find_one({"_id": document["_id"]})
    )
    assert saved["transactionSourceReviewRevision"] == 2
    assert [
        saved["transactionSourceReviews"][str(index)]["status"]
        for index in range(2)
    ] == ["UNVERIFIED", "UNVERIFIED"]
    assert all(not task.tasks for task in background_tasks)
    after_saves = asyncio.run(
        c.db["documents"].find_one({"_id": document["_id"]})
    )
    assert after_saves.get("bankStatementScoreRevision", 0) == 0
    assert (
        after_saves["bankStatementAnalysis"]["bankStatementScore"]["points"]
        == baseline_points
    )


def test_transaction_source_review_persists_audit_without_scoring(context, monkeypatch):
    c = context
    fields = {
        "bankName": "Synthetic Bank",
        "accountHolderName": "SYNTHETIC SPONSOR",
        "accountNumber": "000000001",
        "openingBalance": 4000,
        "closingBalance": 5000,
        "currency": "USD",
        "statementStartDate": "2026-01-01",
        "statementEndDate": "2026-03-31",
        "deposits": 2000,
        "withdrawals": 999.99,
        "averageBalance": 4500,
        "transactionHistory": [
            {
                "date": "2026-03-20",
                "description": "Wire transfer",
                "amount": 2000,
                "type": "credit",
                "balance": 3999.99,
                "page": 2,
                "referenceNumber": "WIRE-1",
            },
            {
                "date": "2026-03-25",
                "description": "Rent payment",
                "amount": 999.99,
                "type": "debit",
                "balance": 5000,
                "page": 2,
                "referenceNumber": "RENT-1",
            },
        ],
        "monthlyClosingBalances": [
            {"month": "2026-01", "closingBalance": 4000, "currency": "USD", "page": 1},
            {"month": "2026-02", "closingBalance": 4500, "currency": "USD", "page": 1},
            {"month": "2026-03", "closingBalance": 5000, "currency": "USD", "page": 2},
        ],
    }
    analysis = analyze_bank_statement(fields)
    document = {
        "_id": "source-review-doc",
        "applicationId": "application",
        "requirementCode": "bank_statement",
        "status": "NEEDS_REVIEW",
        "ocrStatus": "OCR_COMPLETED",
        "extractedFields": fields,
        "bankStatementAnalysis": analysis,
        "transactionSourceReviews": {
            "0": {"evidenceReferences": ["legacy:statement-page-2"]}
        },
    }
    c.db["documents"].rows.append(deepcopy(document))
    c.db["visaapplications"].rows[0]["requirementSnapshot"][0][
        "documentConfiguration"
    ] = {"lowBalanceThresholdUsd": 4000}
    baseline_points = analysis["bankStatementScore"]["points"]
    scoring_calls = []
    original_score_bank_statement = banks.score_bank_statement

    def track_scoring(*args, **kwargs):
        scoring_calls.append(True)
        return original_score_bank_statement(*args, **kwargs)

    monkeypatch.setattr(banks, "score_bank_statement", track_scoring)

    def post_review(action, category=None, notes="", index=0, **extra):
        payload = {"action": action, "notes": notes, **extra}
        if category:
            payload["sourceCategory"] = category
        return c.client.post(
            f"/api/bank-statements/documents/source-review-doc/transactions/{index}/source-review",
            headers=c.headers,
            json=payload,
        )

    assert post_review(
        "SOURCE_UNVERIFIED", "PERSONAL_SAVINGS", "Below threshold", index=1
    ).status_code == 404
    assert post_review("CONFIRM_SOURCE", notes="Recorded the receipt.").status_code == 400
    assert post_review("CONFIRM_SOURCE", "UNKNOWN").status_code == 400
    assert post_review("SOURCE_UNVERIFIED").status_code == 400
    assert post_review("CONFIRM_SOURCE", "OTHER").status_code == 400
    assert post_review("SOURCE_UNVERIFIED", "OTHER").status_code == 400

    pending = post_review(
        "REQUEST_MORE_EVIDENCE",
        "UNKNOWN",
        requestedEvidence="Provide transfer receipt.",
    )
    assert pending.status_code == 200, pending.text
    assert pending.json()["transactionReview"]["status"] == "PENDING_REVIEW"
    assert pending.json()["transactionReview"]["sourceDeduction"]["points"] == 0
    assert "bankStatementAnalysis" not in pending.json()

    unverified = post_review("SOURCE_UNVERIFIED", "UNKNOWN")
    assert unverified.status_code == 200, unverified.text
    assert unverified.json()["transactionReview"]["status"] == "UNVERIFIED"
    assert unverified.json()["transactionReview"]["sourceDeduction"][
        "status"
    ] == "PENDING_FINAL_VERIFICATION"
    assert unverified.json()["transactionReview"]["sourceDeduction"]["points"] == 0
    assert unverified.json()["audit"]["requestedPenaltyPoints"] == 0.5
    assert unverified.json()["audit"]["deductionPoints"] == 0
    assert unverified.json()["audit"]["reviewerId"] == "reviewer"
    assert "bankStatementAnalysis" not in unverified.json()

    saved = asyncio.run(c.db["documents"].find_one({"_id": "source-review-doc"}))
    assert saved["transactionSourceReviews"]["0"]["status"] == "UNVERIFIED"
    assert saved["transactionSourceReviews"]["0"]["requestedEvidence"] is None
    assert saved["transactionSourceReviews"]["0"]["evidenceReferences"] == [
        "legacy:statement-page-2"
    ]
    assert saved["bankStatementAnalysis"]["bankStatementScore"]["points"] == (
        baseline_points
    )
    assert saved["bankStatementAnalysis"]["bankStatementScore"][
        "totalPenaltyPoints"
    ] == 0
    assert len(saved["transactionSourceReviewAudit"]) == 2
    assert scoring_calls == []

    revision = unverified.json()["transactionSourceReviewRevision"]
    repeated = post_review("SOURCE_UNVERIFIED", "UNKNOWN")
    assert repeated.status_code == 200
    assert repeated.json()["transactionSourceReviewRevision"] == revision
    assert repeated.json().get("audit")["status"] == "UNVERIFIED"
    assert len(
        asyncio.run(
            c.db["documents"].find_one({"_id": "source-review-doc"})
        )["transactionSourceReviewAudit"]
    ) == 2

def review(c, document, **overrides):
    analysis=document['abaStatementAnalysis']
    payload={'analysisRevision':analysis['analysisRevision'],'status':'VERIFIED','reason':'Checked synthetic financial evidence.',
             **overrides}
    return c.client.post(f'/api/bank-statements/documents/{document["_id"]}/aba/review',headers=c.headers,json=payload)


def ready_verification_fixture(c):
    analysis=analyze_aba_pdf(example_pdf(rows=[(date(2026,1,2),10000,0,'Synthetic income')]),'Synthetic.pdf')
    analysis.update({
        'reviewBlockers':[],
        'reconciliationStatus':'RECONCILED',
        'financialEvidenceStatus':'RECONCILED',
    })
    analysis['score']['provisional']=False
    fields=aba_to_legacy_ocr(analysis)['fields']
    fields['transactionHistory']=[{'date':'2026-01-02','amount':100,'direction':'credit'}]
    weights={'ending_balance':22.5,'starting_balance':6.75,'transaction_history':9.0,'transaction_period':6.75}
    components={key:{'points':5.75 if key=='transaction_history' else maximum,'maximum':maximum,'available':True}
                for key,maximum in weights.items()}
    bank_analysis={
        'financialRequirementStatus':'PASS',
        'bankStatementScore':{
            'points':41.75,'maximum':45,'available':True,'provisional':False,
            'components':components,'transactionReviews':[],'pendingTransactionReviews':0,
            'totalPenaltyPoints':0.0,
        },
    }
    document={
        '_id':'verify-statement','applicationId':'application','requirementCode':'bank_statement',
        'status':'NEEDS_REVIEW','ocrStatus':'OCR_COMPLETED','extractedFields':fields,
        'abaStatementAnalysis':analysis,'bankStatementAnalysis':bank_analysis,
    }
    c.db['documents'].rows.append(deepcopy(document))
    return document,bank_analysis


def test_aba_review_progress_counts_flagged_rows_using_persisted_decisions(context):
    c = context
    document, bank_analysis = ready_verification_fixture(c)
    transaction_reviews = []
    saved_reviews = {}
    for index in range(323):
        review = {
            "transactionIndex": index,
            "date": f"2026-01-{index % 28 + 1:02d}",
            "amount": 1000 + index,
            "currency": "USD",
            "direction": "credit",
            "description": f"Transaction {index}",
            "reference": f"TX-{index}",
            "requiresStaffReview": True,
            "transactionFlags": (
                [{"flagType": "MONEY_IN_THRESHOLD"}] if index < 218 else []
            ),
            "riskIndicators": [],
            "status": "PENDING_REVIEW",
        }
        transaction_reviews.append(review)
        if index < 218:
            saved_reviews[str(index)] = {
                "status": "CONFIRMED" if index < 187 else "UNVERIFIED",
                "reviewerId": "reviewer",
                "reviewedAt": "2026-11-21T00:00:00+00:00",
                "transactionIdentity": banks._transaction_identity(review),
            }

    bank_analysis["bankStatementScore"]["transactionReviews"] = transaction_reviews
    document.update(
        {
            "bankStatementAnalysis": bank_analysis,
            "transactionSourceReviews": saved_reviews,
            "transactionSourceReviewRevision": 218,
            "bankStatementScoreRevision": 0,
        }
    )

    response = banks._aba_response(
        document,
        c.db["visaapplications"].rows[0],
    )

    assert response["sourceReviewProgress"] == {
        "documentId": document["_id"],
        "total": 218,
        "confirmed": 187,
        "unverified": 31,
        "pending": 0,
        "remaining": 0,
        "unresolvedTransactions": [],
        "completionPercentage": 100,
        "verificationEligible": True,
    }
    reviews = response["bankStatementAnalysis"]["bankStatementScore"][
        "transactionReviews"
    ]
    assert reviews[0]["status"] == "CONFIRMED"
    assert reviews[187]["status"] == "UNVERIFIED"
    assert reviews[218]["status"] == "PENDING_REVIEW"


def test_aba_review_progress_keeps_one_unreviewed_flagged_transaction_pending(context):
    c = context
    document, bank_analysis = ready_verification_fixture(c)
    review = {
        "transactionIndex": 0,
        "date": "2026-01-02",
        "amount": 2000,
        "currency": "USD",
        "direction": "credit",
        "description": "Synthetic income",
        "reference": "TX-1",
        "requiresStaffReview": True,
        "transactionFlags": [{"flagType": "MONEY_IN_THRESHOLD"}],
        "riskIndicators": [],
        "status": "PENDING_REVIEW",
    }
    bank_analysis["bankStatementScore"]["transactionReviews"] = [review]
    document.update(
        {
            "bankStatementAnalysis": bank_analysis,
            "transactionSourceReviews": {},
            "transactionSourceReviewRevision": 0,
            "bankStatementScoreRevision": 0,
        }
    )

    response = banks._aba_response(document, c.db["visaapplications"].rows[0])

    assert response["sourceReviewProgress"]["total"] == 1
    assert response["sourceReviewProgress"]["pending"] == 1
    assert response["sourceReviewProgress"]["remaining"] == 1
    assert response["sourceReviewProgress"]["completionPercentage"] == 0
    assert response["sourceReviewProgress"]["verificationEligible"] is False


def test_source_review_progress_uses_unique_supported_flags_per_document(context):
    c = context
    document, bank_analysis = ready_verification_fixture(c)
    duplicate = {
        "transactionId": "shared-transaction",
        "date": "2026-01-02",
        "amount": 2000,
        "currency": "USD",
        "direction": "credit",
        "description": "Repeated transaction",
        "reference": "TX-1",
    }
    reviews = [
        {
            **duplicate,
            "transactionIndex": 0,
            "transactionFlags": [{"flagType": "MONEY_IN_THRESHOLD"}],
        },
        {
            **duplicate,
            "transactionIndex": 1,
            "transactionFlags": [
                {"flagType": "MONEY_OUT_THRESHOLD"},
                {"flagType": "TRANSACTION_BALANCE_BELOW_MINIMUM"},
            ],
        },
        {
            "transactionId": "unverified-transaction",
            "transactionIndex": 2,
            "date": "2026-01-03",
            "amount": 1200,
            "currency": "USD",
            "direction": "debit",
            "description": "Unverified transaction",
            "reference": "TX-2",
            "transactionFlags": [{"flagType": "MONEY_OUT_THRESHOLD"}],
        },
        {
            "transactionId": "pending-transaction",
            "transactionIndex": 3,
            "date": "2026-01-04",
            "amount": 50,
            "currency": "USD",
            "direction": "debit",
            "description": "Pending transaction",
            "reference": "TX-3",
            "transactionFlags": [
                {"flagType": "TRANSACTION_BALANCE_BELOW_MINIMUM"}
            ],
        },
        {
            "transactionId": "risk-only-transaction",
            "transactionIndex": 4,
            "date": "2026-01-05",
            "amount": 500,
            "currency": "USD",
            "direction": "credit",
            "description": "Risk-only transaction",
            "reference": "TX-4",
            "transactionFlags": [],
            "riskIndicators": [{"code": "LARGE_DEPOSIT_SOURCE_REVIEW"}],
        },
        {
            "transactionId": "unsupported-transaction",
            "transactionIndex": 5,
            "date": "2026-01-06",
            "amount": 600,
            "currency": "USD",
            "direction": "credit",
            "description": "Unsupported flag transaction",
            "reference": "TX-5",
            "transactionFlags": [{"flagType": "TRANSFER_REVIEW"}],
        },
        {
            "transactionId": "unflagged-transaction",
            "transactionIndex": 6,
            "date": "2026-01-07",
            "amount": 100,
            "currency": "USD",
            "direction": "debit",
            "description": "Unflagged transaction",
            "reference": "TX-6",
            "transactionFlags": [],
        },
    ]
    bank_analysis["bankStatementScore"]["transactionReviews"] = reviews
    document.update(
        {
            "_id": "statement-a",
            "applicationId": "application-a",
            "customerId": "applicant-a",
            "bankStatementAnalysis": bank_analysis,
            "transactionSourceReviews": {
                "1": {
                    "transactionId": "shared-transaction",
                    "status": "CONFIRMED",
                    "reviewerId": "reviewer",
                    "reviewedAt": "2026-12-01T00:00:00+00:00",
                    "transactionIdentity": banks._transaction_identity(
                        reviews[1]
                    ),
                },
                "2": {
                    "transactionId": "unverified-transaction",
                    "status": "UNVERIFIED",
                    "reviewerId": "reviewer",
                    "reviewedAt": "2026-12-01T00:01:00+00:00",
                    "transactionIdentity": banks._transaction_identity(
                        reviews[2]
                    ),
                },
            },
        }
    )

    updated_reviews, progress = banks._source_review_progress(
        document,
        bank_analysis,
    )

    assert progress["total"] == 3
    assert progress["confirmed"] == 1
    assert progress["unverified"] == 1
    assert progress["pending"] == 1
    assert progress["remaining"] == 1
    assert progress["completionPercentage"] == 66.67
    assert updated_reviews[0]["status"] == updated_reviews[1]["status"] == "CONFIRMED"
    assert "status" not in updated_reviews[4]
    assert "status" not in updated_reviews[5]
    assert "status" not in updated_reviews[6]

    same_tx_other_statement = deepcopy(document)
    same_tx_other_statement.update(
        {
            "_id": "statement-b",
            "applicationId": "application-a",
            "customerId": "applicant-a",
            "transactionSourceReviews": {},
        }
    )
    second_analysis = deepcopy(bank_analysis)
    second_analysis["bankStatementScore"]["transactionReviews"] = [reviews[0]]
    _, second_progress = banks._source_review_progress(
        same_tx_other_statement,
        second_analysis,
    )

    other_applicant_statement = deepcopy(document)
    other_applicant_statement.update(
        {
            "_id": "statement-c",
            "applicationId": "application-b",
            "customerId": "applicant-b",
            "transactionSourceReviews": {
                "0": {
                    "transactionId": "shared-transaction",
                    "status": "UNVERIFIED",
                    "reviewerId": "reviewer-b",
                    "reviewedAt": "2026-12-01T00:02:00+00:00",
                    "transactionIdentity": banks._transaction_identity(
                        reviews[0]
                    ),
                }
            },
        }
    )
    other_applicant_analysis = deepcopy(bank_analysis)
    other_applicant_analysis["bankStatementScore"]["transactionReviews"] = [
        reviews[0]
    ]
    _, third_progress = banks._source_review_progress(
        other_applicant_statement,
        other_applicant_analysis,
    )

    assert second_progress["pending"] == 1
    assert third_progress["unverified"] == 1


def test_source_review_decisions_match_by_transaction_id_not_description(context):
    c = context
    document, bank_analysis = ready_verification_fixture(c)
    review = {
        "transactionId": "transaction:target",
        "transactionIndex": 0,
        "date": "2026-03-01",
        "amount": 500,
        "currency": "USD",
        "direction": "credit",
        "description": "Same description",
        "reference": "TARGET",
        "transactionFlags": [{"flagType": "MONEY_IN_THRESHOLD"}],
    }
    bank_analysis["bankStatementScore"]["transactionReviews"] = [review]
    saved_identity = banks._transaction_identity(
        {
            **review,
            "transactionId": "transaction:other",
            "date": "2026-03-02",
            "reference": "OTHER",
        }
    )
    document.update(
        {
            "bankStatementAnalysis": bank_analysis,
            "transactionSourceReviews": {
                "0": {
                    "transactionId": "transaction:other",
                    "transactionIdentity": saved_identity,
                    "status": "CONFIRMED",
                    "reviewerId": "reviewer",
                    "reviewedAt": "2026-12-01T00:00:00+00:00",
                }
            },
        }
    )

    _, mismatched_progress = banks._source_review_progress(
        document,
        bank_analysis,
    )
    assert mismatched_progress["pending"] == 1
    assert mismatched_progress["unresolvedTransactions"] == [
        {
            "transactionId": "transaction:target",
            "transactionIndex": 0,
            "transactionFlags": [
                {"flagType": "MONEY_IN_THRESHOLD"}
            ],
        }
    ]

    document["transactionSourceReviews"] = {
        "7": {
            "transactionId": "transaction:target",
            "status": "CONFIRMED",
            "reviewerId": "reviewer",
            "reviewedAt": "2026-12-01T00:01:00+00:00",
        }
    }
    _, matching_progress = banks._source_review_progress(
        document,
        bank_analysis,
    )
    assert matching_progress["confirmed"] == 1
    assert matching_progress["unresolvedTransactions"] == []


def test_aba_response_counts_source_review_tabs_from_statement_transactions(context):
    c = context
    document, bank_analysis = ready_verification_fixture(c)
    document["abaStatementAnalysis"]["transactions"] = [
        {"id": f"transaction-{index}"} for index in range(5)
    ]
    bank_analysis["bankStatementScore"]["transactionReviews"] = [
        {
            "transactionId": "counted-once",
            "transactionIndex": 0,
            "transactionFlags": [
                {"flagType": "MONEY_IN_THRESHOLD"},
                {"flagType": "TRANSACTION_BALANCE_BELOW_MINIMUM"},
                {"flagType": "MONEY_IN_THRESHOLD"},
            ],
        },
        {
            "transactionIndex": 1,
            "transactionFlags": [
                {"flagType": "MONEY_OUT_THRESHOLD"},
                {"flagType": "TRANSACTION_BALANCE_BELOW_MINIMUM"},
            ],
        },
        {
            "transactionIndex": 2,
            "transactionFlags": [
                {"flagType": "MONEY_IN_THRESHOLD"},
                {"flagType": "MONEY_OUT_THRESHOLD"},
                {"flagType": "TRANSACTION_BALANCE_BELOW_MINIMUM"},
            ],
        },
        {"transactionIndex": 3, "transactionFlags": []},
        {
            "transactionId": "counted-once",
            "transactionIndex": 4,
            "transactionFlags": [{"flagType": "MONEY_IN_THRESHOLD"}],
        },
        {
            "transactionIndex": 5,
            "transactionFlags": [{"flagType": "MONEY_IN_THRESHOLD"}],
        },
    ]

    response = banks._aba_response(
        document,
        c.db["visaapplications"].rows[0],
    )

    assert response["sourceReviewCounts"] == {
        "all": 5,
        "moneyIn": 2,
        "moneyOut": 2,
        "balance": 3,
    }


def test_aba_review_progress_reports_partial_completion_precisely(context):
    c = context
    document, bank_analysis = ready_verification_fixture(c)
    transaction_reviews = []
    saved_reviews = {}
    for index in range(3):
        review = {
            "transactionIndex": index,
            "date": f"2026-01-0{index + 1}",
            "amount": 1000,
            "currency": "USD",
            "direction": "credit",
            "description": f"Transaction {index}",
            "reference": f"TX-{index}",
            "transactionFlags": [{"flagType": "MONEY_IN_THRESHOLD"}],
            "riskIndicators": [],
        }
        transaction_reviews.append(review)
        if index < 2:
            saved_reviews[str(index)] = {
                "status": "CONFIRMED",
                "reviewerId": "reviewer",
                "reviewedAt": "2026-11-21T00:00:00+00:00",
                "transactionIdentity": banks._transaction_identity(review),
            }

    bank_analysis["bankStatementScore"]["transactionReviews"] = transaction_reviews
    document.update(
        {
            "bankStatementAnalysis": bank_analysis,
            "transactionSourceReviews": saved_reviews,
        }
    )

    response = banks._aba_response(document, c.db["visaapplications"].rows[0])

    assert response["sourceReviewProgress"]["completionPercentage"] == 66.67


def test_aba_review_progress_is_isolated_between_statements(context):
    c = context
    first_document, first_analysis = ready_verification_fixture(c)
    second_document, second_analysis = ready_verification_fixture(c)
    first_transaction = {
        "transactionIndex": 0,
        "date": "2026-01-01",
        "amount": 1000,
        "currency": "USD",
        "direction": "credit",
        "description": "First statement transaction",
        "reference": "FIRST",
        "transactionFlags": [{"flagType": "MONEY_IN_THRESHOLD"}],
        "riskIndicators": [],
    }
    second_transaction = {
        **first_transaction,
        "description": "Second statement transaction",
        "reference": "SECOND",
    }
    first_analysis["bankStatementScore"]["transactionReviews"] = [
        first_transaction
    ]
    second_analysis["bankStatementScore"]["transactionReviews"] = [
        second_transaction
    ]
    first_document.update(
        {
            "bankStatementAnalysis": first_analysis,
            "transactionSourceReviews": {
                "0": {
                    "status": "CONFIRMED",
                    "reviewerId": "reviewer",
                    "reviewedAt": "2026-11-21T00:00:00+00:00",
                    "transactionIdentity": banks._transaction_identity(
                        first_transaction
                    ),
                }
            },
        }
    )
    second_document.update(
        {
            "bankStatementAnalysis": second_analysis,
            "transactionSourceReviews": {},
        }
    )

    first_response = banks._aba_response(
        first_document, c.db["visaapplications"].rows[0]
    )
    second_response = banks._aba_response(
        second_document, c.db["visaapplications"].rows[0]
    )

    assert first_response["sourceReviewProgress"]["documentId"] == first_document["_id"]
    assert first_response["sourceReviewProgress"]["confirmed"] == 1
    assert second_response["sourceReviewProgress"]["documentId"] == second_document["_id"]
    assert second_response["sourceReviewProgress"]["pending"] == 1


def test_final_verification_applies_latest_unverified_decision_once(
    context, monkeypatch
):
    c = context
    document, _ = ready_verification_fixture(c)
    fields = deepcopy(document["extractedFields"])
    fields["transactionHistory"] = [
        {
            "date": "2026-01-02",
            "description": "Synthetic salary",
            "amount": 2500,
            "type": "credit",
            "balance": 5000,
            "referenceNumber": "FINAL-VERIFY-TX",
        }
    ]
    fields["deposits"] = 2500
    bank_analysis = analyze_bank_statement(fields, document_id=document["_id"])
    baseline_points = bank_analysis["bankStatementScore"]["points"]
    bank_analysis["financialRequirementStatus"] = "PASS"
    bank_analysis["bankStatementScore"]["components"] = deepcopy(
        document["bankStatementAnalysis"]["bankStatementScore"]["components"]
    )
    document["extractedFields"] = fields
    document["bankStatementAnalysis"] = bank_analysis
    c.db["documents"].rows[-1].update(
        {
            "extractedFields": fields,
            "bankStatementAnalysis": deepcopy(bank_analysis),
        }
    )

    scoring_calls = []
    original_score_bank_statement = banks.score_bank_statement

    def track_scoring(*args, **kwargs):
        scoring_calls.append(kwargs.get("transaction_source_reviews") or {})
        return original_score_bank_statement(*args, **kwargs)

    monkeypatch.setattr(banks, "score_bank_statement", track_scoring)
    monkeypatch.setattr(
        banks, "aba_to_legacy_ocr", lambda _analysis: {"fields": fields}
    )
    monkeypatch.setattr(
        banks, "_bank_statement_verification_blockers", lambda *_args: []
    )

    decision = c.client.patch(
        f'/api/bank-statements/documents/{document["_id"]}/transactions/0/source-review-result',
        headers=c.headers,
        json={"result": "UNVERIFIED"},
    )
    assert decision.status_code == 200, decision.text
    assert decision.json()["transactionReview"]["sourceDeduction"]["points"] == 0
    saved_during_review = asyncio.run(
        c.db["documents"].find_one({"_id": document["_id"]})
    )
    assert (
        saved_during_review["bankStatementAnalysis"]["bankStatementScore"]["points"]
        == baseline_points
    )
    assert scoring_calls == []

    async def no_invalidate(*_args, **_kwargs):
        return None

    async def no_cross_document_refresh(*_args, **_kwargs):
        return None

    monkeypatch.setattr(banks, "_invalidate_aba_case", no_invalidate)
    monkeypatch.setattr(
        docs, "_refresh_cross_document_consistency", no_cross_document_refresh
    )
    verification = c.client.post(
        f'/api/bank-statements/documents/{document["_id"]}/aba/verify',
        headers=c.headers,
        json={
            "analysisRevision": document["abaStatementAnalysis"]["analysisRevision"],
            "reason": "Finalize reviewed transaction decisions.",
        },
    )
    assert verification.status_code == 200, verification.text
    final_analysis = verification.json()["bankStatementAnalysis"]
    final_score = final_analysis["bankStatementScore"]
    assert final_score["totalPenaltyPoints"] == 0.5
    assert final_score["points"] == round(baseline_points - 0.5, 2)
    assert final_analysis["computedBankScore"]["points"] == final_score["points"]
    assert verification.json()["bankStatementScoreRevision"] == 1
    assert verification.json()["transactionSourceReviewRevision"] == 1
    assert scoring_calls
    assert scoring_calls[-1]["0"]["status"] == "UNVERIFIED"


def test_one_click_bank_verification_persists_confirmed_score_and_audit(context,monkeypatch):
    c=context
    document,bank_analysis=ready_verification_fixture(c)
    monkeypatch.setattr(banks,'score_bank_statement',lambda *_args,**_kwargs:deepcopy(bank_analysis))
    url=f'/api/bank-statements/documents/{document["_id"]}/aba/verify'
    payload={'analysisRevision':document['abaStatementAnalysis']['analysisRevision'],'reason':'Reviewed required financial evidence.'}

    response=c.client.post(url,headers=c.headers,json=payload)
    assert response.status_code==200,response.text
    body=response.json()
    assert body['staffReviewStatus']=='CONFIRMED'
    assert body['documentReviewStatus']=='CONFIRMED'
    assert body['financialEvidenceStatus']=='VERIFIED'
    assert body['confirmedBankScore']=={'points':41.75,'maximum':45.0,'status':'CONFIRMED'}
    bank_score=body['bankStatementAnalysis']['bankStatementScore']
    assert bank_score['points']==41.75
    assert bank_score['components']['transaction_history']['points']==5.75
    assert body['bankStatementAnalysis']['computedBankScore']['points']==41.75
    assert body['bankStatementAnalysis']['requirementContribution']['points']==41.75
    assert bank_score['points']==round(sum(item['points'] for item in bank_score['components'].values()),2)
    assert body['bankStatementAnalysis']['confirmedBankScore']['status']=='CONFIRMED'
    assert body['verificationBlockers']==[]
    assert body['analysis']['authenticityStatus']=='NOT_VERIFIED'
    assert body['analysis']['reconciliationStatus']=='RECONCILED'
    assert body['analysis']['financialEvidenceStatus']=='VERIFIED'
    assert body['analysis']['monthlyBalanceVerification']==document['abaStatementAnalysis']['monthlyBalanceVerification']
    assert body['reviewerId']=='reviewer'
    assert body['reviewNote']=='Reviewed required financial evidence.'
    assert body['sourceReviewProgress']['verificationEligible'] is False
    assert body['manualReviewHistory'][-1]['reviewerId']=='reviewer'
    assert body['manualReviewHistory'][-1]['note']=='Reviewed required financial evidence.'
    application_score=c.db['visaapplications'].rows[0]['evidenceAssessment']
    assert application_score['confirmedReadinessPoints']==0
    assert application_score['maximumPoints']==100
    stored=asyncio.run(c.db['documents'].find_one({'_id':document['_id']}))
    assert stored['status']=='VERIFIED'
    assert stored['reviewerId']=='reviewer'
    assert stored['reviewNote']=='Reviewed required financial evidence.'
    assert stored['manualReviewHistory'][-1]['reviewerId']=='reviewer'
    assert stored['bankStatementAnalysis']['bankStatementScore']['totalPenaltyPoints']==0.0
    duplicate=c.client.post(url,headers=c.headers,json={
        'analysisRevision':body['analysis']['analysisRevision'],'reason':'Attempt duplicate verification.',
    })
    assert duplicate.status_code==200,duplicate.text
    assert duplicate.json()['status']=='VERIFIED'
    assert len(duplicate.json()['manualReviewHistory'])==1


def test_final_verification_does_not_require_applicant_name_match(context, monkeypatch):
    c = context
    document, bank_analysis = ready_verification_fixture(c)
    document["extractedFields"]["accountHolderName"] = "Unrelated Account Holder"
    c.db["documents"].rows[-1]["extractedFields"][
        "accountHolderName"
    ] = "Unrelated Account Holder"
    c.db["customers"].rows.append(
        {"_id": "owner", "fullName": "Application Applicant"}
    )
    monkeypatch.setattr(
        banks,
        "score_bank_statement",
        lambda *_args, **_kwargs: deepcopy(bank_analysis),
    )

    response = c.client.post(
        f'/api/bank-statements/documents/{document["_id"]}/aba/verify',
        headers=c.headers,
        json={
            "analysisRevision": document["abaStatementAnalysis"]["analysisRevision"],
            "reason": "Verify despite the account-holder name difference.",
        },
    )

    assert response.status_code == 200, response.text
    assert response.json()["status"] == "VERIFIED"


def test_bank_verification_persists_requirement_points_and_returns_updated_application(
    context, monkeypatch
):
    c = context
    document, bank_analysis = ready_verification_fixture(c)
    bank_requirement = deepcopy(c.db["visarequirements"].rows[0])
    bank_requirement.update(
        {
            "maximumEarnedPoints": "45",
            "weight": 45,
            "requiredForFinalAssessment": True,
        }
    )
    passport_requirement = {
        **deepcopy(bank_requirement),
        "_id": "passport",
        "requirementId": "passport",
        "name": "Passport",
        "code": "passport",
        "maximumEarnedPoints": "30",
        "weight": 30,
        "scoringMode": "FIXED",
        "required": True,
        "requiredForFinalAssessment": True,
        "qualityScorer": None,
        "qualityScorerVersion": None,
        "mappingVersion": None,
    }
    missing_required_requirement = {
        **deepcopy(passport_requirement),
        "_id": "national-id",
        "requirementId": "national-id",
        "name": "National ID",
        "code": "national_id",
        "maximumEarnedPoints": "25",
        "weight": 25,
    }
    optional_requirement = {
        **deepcopy(passport_requirement),
        "_id": "photo",
        "requirementId": "photo",
        "name": "Photo",
        "code": "photo",
        "maximumEarnedPoints": "10",
        "weight": 10,
        "required": False,
        "requiredForFinalAssessment": False,
    }
    requirements = [
        bank_requirement,
        passport_requirement,
        missing_required_requirement,
        optional_requirement,
    ]
    application = c.db["visaapplications"].rows[0]
    application["requirementSnapshot"] = deepcopy(requirements)
    application["evidencePolicySnapshot"]["requirements"] = deepcopy(
        requirements
    )
    c.db["visarequirements"].rows[:] = deepcopy(requirements)
    document["requirementId"] = "bank"
    c.db["documents"].rows[0].update(
        {
            "requirementId": "bank",
            "ocrTotalPages": 1,
            "ocrPagesProcessed": 1,
            "ocrProgressPercent": 100,
            "ocrPageNumbers": [1],
        }
    )
    c.db["documents"].rows.append(
        {
            "_id": "passport-document",
            "applicationId": "application",
            "requirementId": "passport",
            "status": "VERIFIED",
        }
    )
    monkeypatch.setattr(
        banks,
        "score_bank_statement",
        lambda *_args, **_kwargs: deepcopy(bank_analysis),
    )

    response = c.client.post(
        f'/api/bank-statements/documents/{document["_id"]}/aba/verify',
        headers=c.headers,
        json={
            "analysisRevision": document["abaStatementAnalysis"]["analysisRevision"],
            "reason": "All configured final verification checks passed.",
        },
    )

    assert response.status_code == 200, response.text
    body = response.json()
    persisted_document = asyncio.run(
        c.db["documents"].find_one({"_id": document["_id"]})
    )
    persisted_application = c.db["visaapplications"].rows[0]
    assert body["status"] == "VERIFIED"
    assert body["awardedPoints"] == 41.75
    assert persisted_document["status"] == "VERIFIED"
    assert persisted_document["awardedPoints"] == 41.75
    assert body["applicationSummary"]["applicationId"] == "application"
    assert (
        body["applicationSummary"]["evidenceAssessment"]["confirmedReadinessPoints"]
        == persisted_application["evidenceAssessment"]["confirmedReadinessPoints"]
    )
    assert (
        body["applicationSummary"]["assessmentStatus"]
        == persisted_application["assessmentStatus"]
    )
    assert (
        body["applicationSummary"]["earnedPoints"]
        == persisted_application["earnedPoints"]
        == 71.75
    )
    assert body["applicationSummary"]["totalConfiguredPoints"] == 100
    assert body["applicationSummary"]["overallVerificationPercentage"] == 71.75
    assert body["applicationSummary"]["bankStatementEarnedPoints"] == 41.75
    assert body["applicationSummary"]["bankStatementMaximumPoints"] == 45
    assert body["applicationSummary"]["otherDocumentEarnedPoints"] == 30
    assert body["applicationSummary"]["otherDocumentMaximumPoints"] == 55
    assert body["applicationSummary"]["missingRequiredDocuments"] == [
        {"requirementId": "national-id", "name": "National ID"}
    ]
    assert body["applicationSummary"]["unresolvedVerificationRequirements"]
    assert (
        body["applicationSummary"]["completenessScore"]
        == persisted_application["completenessScore"]
        > 0
    )
    assert body["applicationSummary"]["verificationPercentage"] == persisted_application["verificationPercentage"]
    bank_requirement_score = next(
        score
        for score in body["applicationSummary"]["evidenceAssessment"][
            "requirementScores"
        ]
        if score["requirementId"] == "bank"
    )
    assert bank_requirement_score["status"] == "VERIFIED"
    dashboard = json.loads(
        asyncio.run(dashboard_api.dashboard(c.db)).body
    )
    assert dashboard["metrics"]["verifiedDocuments"] == 2
    assert dashboard["metrics"]["needsReviewDocuments"] == 0
    assert (
        dashboard["recentApplications"][0]["overallVerificationPercentage"]
        == 71.75
    )
    dashboard_document = next(
        item
        for item in dashboard["recentApplications"][0]["documentVerification"]
        if item["documentId"] == document["_id"]
    )
    assert dashboard_document["status"] == "VERIFIED"
    assert dashboard_document["score"]["points"] == 41.75


def test_final_verification_keeps_the_selected_bank_revision_current(context, monkeypatch):
    c = context
    document, bank_analysis = ready_verification_fixture(c)
    document["requirementId"] = "bank"
    c.db["documents"].rows[0].update({
        "requirementId": "bank",
        "ocrTotalPages": 1,
        "ocrPagesProcessed": 1,
        "ocrProgressPercent": 100,
        "ocrPageNumbers": [1],
    })
    application = c.db["visaapplications"].rows[0]
    application.update({
        "selectedBankDocumentId": document["_id"],
        "selectedBankAnalysisRevision": document["abaStatementAnalysis"][
            "analysisRevision"
        ],
    })
    monkeypatch.setattr(
        banks,
        "score_bank_statement",
        lambda *_args, **_kwargs: deepcopy(bank_analysis),
    )

    response = c.client.post(
        f'/api/bank-statements/documents/{document["_id"]}/aba/verify',
        headers=c.headers,
        json={
            "analysisRevision": document["abaStatementAnalysis"]["analysisRevision"],
            "reason": "Final review note.",
        },
    )

    assert response.status_code == 200, response.text
    final_revision = response.json()["analysis"]["analysisRevision"]
    assert application["selectedBankAnalysisRevision"] == final_revision
    assert response.json()["selectedPrimary"] is True
    assert application["evidenceAssessment"]["gates"] == []
    assert application["evidenceAssessment"]["confirmedReadinessPoints"] > 0


def test_finalizing_the_only_statement_selects_it_for_application_scoring(
    context, monkeypatch
):
    c = context
    document, bank_analysis = ready_verification_fixture(c)
    document["requirementId"] = "bank"
    c.db["documents"].rows[0].update({
        "requirementId": "bank",
        "ocrTotalPages": 1,
        "ocrPagesProcessed": 1,
        "ocrProgressPercent": 100,
        "ocrPageNumbers": [1],
    })
    application = c.db["visaapplications"].rows[0]
    monkeypatch.setattr(
        banks,
        "score_bank_statement",
        lambda *_args, **_kwargs: deepcopy(bank_analysis),
    )

    response = c.client.post(
        f'/api/bank-statements/documents/{document["_id"]}/aba/verify',
        headers=c.headers,
        json={
            "analysisRevision": document["abaStatementAnalysis"]["analysisRevision"],
            "reason": "Final review note.",
        },
    )

    assert response.status_code == 200, response.text
    assert response.json()["selectedPrimary"] is True
    assert application["selectedBankDocumentId"] == document["_id"]
    assert application["selectedBankAnalysisRevision"] == response.json()["analysis"][
        "analysisRevision"
    ]
    assert application["evidenceAssessment"]["gates"] == []
    assert application["evidenceAssessment"]["confirmedReadinessPoints"] > 0


def test_finalizing_statement_replaces_a_stale_primary_selection(context, monkeypatch):
    c = context
    document, bank_analysis = ready_verification_fixture(c)
    document["requirementId"] = "bank"
    c.db["documents"].rows[0].update({
        "requirementId": "bank",
        "ocrTotalPages": 1,
        "ocrPagesProcessed": 1,
        "ocrProgressPercent": 100,
        "ocrPageNumbers": [1],
    })
    application = c.db["visaapplications"].rows[0]
    application.update({
        "selectedBankDocumentId": "replaced-bank-document",
        "selectedBankAnalysisRevision": "old-revision",
    })
    c.db["documents"].rows.append({
        "_id": "replaced-bank-document",
        "applicationId": "application",
        "requirementId": "bank",
        "requirementCode": "bank_statement",
        "status": "REPLACED",
    })
    monkeypatch.setattr(
        banks,
        "score_bank_statement",
        lambda *_args, **_kwargs: deepcopy(bank_analysis),
    )

    response = c.client.post(
        f'/api/bank-statements/documents/{document["_id"]}/aba/verify',
        headers=c.headers,
        json={
            "analysisRevision": document["abaStatementAnalysis"]["analysisRevision"],
            "reason": "Finalize the only active bank statement.",
        },
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["selectedPrimary"] is True
    assert application["selectedBankDocumentId"] == document["_id"]
    bank_requirement_score = next(
        score
        for score in body["applicationSummary"]["evidenceAssessment"][
            "requirementScores"
        ]
        if score["requirementId"] == "bank"
    )
    assert bank_requirement_score["status"] == "VERIFIED"
    assert float(bank_requirement_score["earnedPoints"]) > 0


def test_finalizing_statement_advances_its_stale_selected_revision(context, monkeypatch):
    c = context
    document, bank_analysis = ready_verification_fixture(c)
    document["requirementId"] = "bank"
    c.db["documents"].rows[0].update({
        "requirementId": "bank",
        "ocrTotalPages": 1,
        "ocrPagesProcessed": 1,
        "ocrProgressPercent": 100,
        "ocrPageNumbers": [1],
    })
    application = c.db["visaapplications"].rows[0]
    application.update({
        "selectedBankDocumentId": document["_id"],
        "selectedBankAnalysisRevision": "old-revision",
    })
    monkeypatch.setattr(
        banks,
        "score_bank_statement",
        lambda *_args, **_kwargs: deepcopy(bank_analysis),
    )

    response = c.client.post(
        f'/api/bank-statements/documents/{document["_id"]}/aba/verify',
        headers=c.headers,
        json={
            "analysisRevision": document["abaStatementAnalysis"]["analysisRevision"],
            "reason": "Finalize the selected current bank statement.",
        },
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["selectedPrimary"] is True
    assert application["selectedBankAnalysisRevision"] == body["analysis"][
        "analysisRevision"
    ]
    bank_requirement_score = next(
        score
        for score in body["applicationSummary"]["evidenceAssessment"][
            "requirementScores"
        ]
        if score["requirementId"] == "bank"
    )
    assert bank_requirement_score["status"] == "VERIFIED"
    assert float(bank_requirement_score["earnedPoints"]) > 0


def test_one_click_verification_calculates_bank_and_application_scores_once(context, monkeypatch):
    c = context
    document, bank_analysis = ready_verification_fixture(c)
    scoring_calls = 0
    application_refresh_calls = 0
    original_refresh = docs._refresh_application_score

    def score_once(*_args, **_kwargs):
        nonlocal scoring_calls
        scoring_calls += 1
        return deepcopy(bank_analysis)

    async def refresh_once(*args, **kwargs):
        nonlocal application_refresh_calls
        application_refresh_calls += 1
        return await original_refresh(*args, **kwargs)

    monkeypatch.setattr(banks, "score_bank_statement", score_once)
    monkeypatch.setattr(docs, "_refresh_application_score", refresh_once)

    response = c.client.post(
        f'/api/bank-statements/documents/{document["_id"]}/aba/verify',
        headers=c.headers,
        json={
            "analysisRevision": document["abaStatementAnalysis"]["analysisRevision"],
            "reason": "Reviewed required financial evidence.",
        },
    )

    assert response.status_code == 200, response.text
    assert (scoring_calls, application_refresh_calls) == (1, 1)


def test_one_click_verification_returns_useful_database_error(context, monkeypatch):
    c = context
    document, bank_analysis = ready_verification_fixture(c)

    def fail_persist(*_args, **_kwargs):
        raise banks.PyMongoError("synthetic database details")

    monkeypatch.setattr(
        banks,
        "score_bank_statement",
        lambda *_args, **_kwargs: deepcopy(bank_analysis),
    )
    monkeypatch.setattr(banks, "_save_aba_document", fail_persist)

    response = c.client.post(
        f'/api/bank-statements/documents/{document["_id"]}/aba/verify',
        headers=c.headers,
        json={
            "analysisRevision": document["abaStatementAnalysis"]["analysisRevision"],
            "reason": "Reviewed required financial evidence.",
        },
    )

    assert response.status_code == 503
    assert "database" in response.json()["message"].lower()
    assert "synthetic database details" not in response.json()["message"]


def test_one_click_verification_does_not_hide_application_score_write_failure(
    context, monkeypatch
):
    c = context
    document, bank_analysis = ready_verification_fixture(c)
    application_collection = c.db["visaapplications"]
    original_update = application_collection.update_one
    failures_remaining = 1

    async def fail_score_update(query, changes):
        nonlocal failures_remaining
        if (
            "completenessScore" in changes.get("$set", {})
            and failures_remaining
        ):
            failures_remaining -= 1
            raise banks.PyMongoError("synthetic score write failure")
        return await original_update(query, changes)

    monkeypatch.setattr(
        banks,
        "score_bank_statement",
        lambda *_args, **_kwargs: deepcopy(bank_analysis),
    )
    monkeypatch.setattr(application_collection, "update_one", fail_score_update)

    response = c.client.post(
        f'/api/bank-statements/documents/{document["_id"]}/aba/verify',
        headers=c.headers,
        json={
            "analysisRevision": document["abaStatementAnalysis"]["analysisRevision"],
            "reason": "Reviewed required financial evidence.",
        },
    )

    assert response.status_code == 503
    assert "database" in response.json()["message"].lower()
    partially_saved = asyncio.run(
        c.db["documents"].find_one({"_id": document["_id"]})
    )
    assert partially_saved["status"] == "VERIFIED"
    assert partially_saved["verificationSynchronization"]["status"] == "PENDING"

    dashboard = json.loads(asyncio.run(dashboard_api.dashboard(c.db)).body)
    assert dashboard["recentApplications"][0]["overallVerificationPercentage"] == (
        c.db["visaapplications"].rows[0]["overallVerificationPercentage"]
    )
    repaired_by_dashboard = asyncio.run(
        c.db["documents"].find_one({"_id": document["_id"]})
    )
    assert repaired_by_dashboard["verificationSynchronization"]["status"] == "COMPLETE"

    asyncio.run(
        c.db["documents"].update_one(
            {"_id": document["_id"]},
            {"$set": {"verificationSynchronization.status": "PENDING"}},
        )
    )
    application = asyncio.run(
        visa_types_api._enrich_application(
            c.db, c.db["visaapplications"].rows[0]
        )
    )
    assert application["overallVerificationPercentage"] == (
        c.db["visaapplications"].rows[0]["overallVerificationPercentage"]
    )
    repaired_by_application_read = asyncio.run(
        c.db["documents"].find_one({"_id": document["_id"]})
    )
    assert (
        repaired_by_application_read["verificationSynchronization"]["status"]
        == "COMPLETE"
    )

    retry = c.client.post(
        f'/api/bank-statements/documents/{document["_id"]}/aba/verify',
        headers=c.headers,
        json={
            "analysisRevision": document["abaStatementAnalysis"]["analysisRevision"],
            "reason": "Retry the idempotent final synchronization.",
        },
    )
    assert retry.status_code == 200, retry.text
    repaired = asyncio.run(
        c.db["documents"].find_one({"_id": document["_id"]})
    )
    assert repaired["verificationSynchronization"]["status"] == "COMPLETE"
    assert len(repaired["manualReviewHistory"]) == 1
    refreshed = c.client.get(
        f'/api/bank-statements/documents/{document["_id"]}/aba',
        headers=c.headers,
    )
    assert refreshed.status_code == 200, refreshed.text
    assert refreshed.json()["status"] == "VERIFIED"
    assert (
        c.db["visaapplications"].rows[0]["overallVerificationPercentage"]
        == c.db["visaapplications"].rows[0]["evidenceAssessment"][
            "overallVerificationPercentage"
        ]
    )


def test_bank_verification_allows_an_empty_optional_note(context):
    c = context
    document, _ = ready_verification_fixture(c)

    response = c.client.post(
        f'/api/bank-statements/documents/{document["_id"]}/aba/verify',
        headers=c.headers,
        json={
            "analysisRevision": document["abaStatementAnalysis"]["analysisRevision"],
            "reason": "",
        },
    )

    assert response.status_code == 200, response.text
    assert response.json()["reviewNote"] == ""
    assert response.json()["manualReviewHistory"][-1]["note"] == ""


def test_one_click_verification_keeps_unverified_source_aggregate_and_penalty(context,monkeypatch):
    c=context
    document,bank_analysis=ready_verification_fixture(c)
    review={
        'status':'UNVERIFIED',
        'reviewerId':'reviewer',
        'reviewedAt':'2026-11-21T00:00:00+00:00',
        'sourceCategory':'UNKNOWN',
        'penaltyPoints':0.5,
    }
    bank_score=bank_analysis['bankStatementScore']
    bank_score['points']=29.79
    bank_score['totalPenaltyPoints']=0.5
    bank_score['components']['ending_balance']['points']=7.88
    bank_score['components']['starting_balance']['points']=6.66
    bank_score['components']['transaction_history']['points']=8.5
    bank_score['transactionReviews']=[{
        'transactionIndex':3,
        'requiresStaffReview':True,
        'transactionFlags':[{'flagType':'MONEY_OUT_THRESHOLD'}],
        'status':'UNVERIFIED',
        'reviewerId':review['reviewerId'],
        'reviewedAt':review['reviewedAt'],
        'sourceCategory':'UNKNOWN',
        'penaltyPoints':0.5,
    }]
    document['transactionSourceReviews']={'3':review}
    c.db['documents'].rows[-1]['transactionSourceReviews']=deepcopy(document['transactionSourceReviews'])
    c.db['documents'].rows[-1]['bankStatementAnalysis']=deepcopy(bank_analysis)
    async def no_invalidate(*_args,**_kwargs): return None
    async def no_cross_document_refresh(*_args,**_kwargs): return None
    monkeypatch.setattr(banks,'score_bank_statement',lambda *_args,**_kwargs:deepcopy(bank_analysis))
    monkeypatch.setattr(banks,'_invalidate_aba_case',no_invalidate)
    monkeypatch.setattr(docs,'_refresh_cross_document_consistency',no_cross_document_refresh)

    response=c.client.post(
        f'/api/bank-statements/documents/{document["_id"]}/aba/verify',
        headers=c.headers,
        json={
            'analysisRevision':document['abaStatementAnalysis']['analysisRevision'],
            'reason':'Reviewed unverified source evidence.',
        },
    )
    assert response.status_code==200,response.text
    finalized=response.json()['bankStatementAnalysis']
    finalized_score=finalized['bankStatementScore']
    assert finalized_score['components']['transaction_history']['points']==8.5
    assert finalized_score['points']==29.79
    assert finalized_score['totalPenaltyPoints']==0.5
    assert finalized['computedBankScore']['points']==29.79
    assert finalized['requirementContribution']['points']==29.79
    assert finalized['sourceReviewStatus']=='UNVERIFIED'
    assert finalized['confirmedBankScore']=={
        'points':29.79,'maximum':45.0,'status':'CONFIRMED',
    }
    assert response.json()['staffReviewStatus']=='CONFIRMED'
    assert response.json()['documentReviewStatus']=='CONFIRMED'
    assert response.json()['analysis']['authenticityStatus']=='NOT_VERIFIED'


def test_one_click_bank_verification_explains_pending_transaction_review(context, monkeypatch):
    c=context
    document,bank_analysis=ready_verification_fixture(c)
    document["abaStatementAnalysis"]["statement"]["transactions"][0]["money_in"] = 250000
    fields = aba_to_legacy_ocr(document["abaStatementAnalysis"])["fields"]
    bank_analysis = analyze_bank_statement(fields, document_id=document["_id"])
    document["extractedFields"] = fields
    document["bankStatementAnalysis"] = bank_analysis
    c.db["documents"].rows[-1].update(
        {
            "extractedFields": fields,
            "bankStatementAnalysis": deepcopy(bank_analysis),
            "abaStatementAnalysis": deepcopy(document["abaStatementAnalysis"]),
        }
    )
    url=f'/api/bank-statements/documents/{document["_id"]}/aba/verify'
    response=c.client.post(url,headers=c.headers,json={
        'analysisRevision':document['abaStatementAnalysis']['analysisRevision'],
        'reason':'Reviewed required financial evidence.',
    })
    assert response.status_code==409
    assert '1 unique flagged transaction(s)' in response.json()['message']
    async def keep_test_analysis(*_args, **_kwargs):
        return None
    monkeypatch.setattr(docs, "_persist_initial_bank_statement_analysis", keep_test_analysis)
    analysis_response=c.client.get(
        f'/api/bank-statements/documents/{document["_id"]}/aba',
        headers=c.headers,
    )
    assert analysis_response.status_code==200
    assert any('1 unique flagged transaction(s)' in item for item in analysis_response.json()['verificationBlockers'])
    stored=asyncio.run(c.db['documents'].find_one({'_id':document['_id']}))
    assert stored['status']=='NEEDS_REVIEW'
    assert 'staffReviewStatus' not in stored


def test_one_click_verification_requires_a_saved_source_review_outcome(context):
    c=context
    document,bank_analysis=ready_verification_fixture(c)
    document["abaStatementAnalysis"]["statement"]["transactions"][0]["money_in"] = 250000
    fields = aba_to_legacy_ocr(document["abaStatementAnalysis"])["fields"]
    bank_analysis = analyze_bank_statement(fields, document_id=document["_id"])
    bank_analysis["bankStatementScore"]["transactionReviews"][0].update(
        {
            "status": "CONFIRMED",
            "reviewerId": "reviewer",
            "reviewedAt": "2026-11-21T00:00:00+00:00",
            "sourceCategory": "SALARY",
        }
    )
    document["extractedFields"] = fields
    document["bankStatementAnalysis"] = bank_analysis
    c.db["documents"].rows[-1].update(
        {
            "extractedFields": fields,
            "bankStatementAnalysis": deepcopy(bank_analysis),
            "abaStatementAnalysis": deepcopy(document["abaStatementAnalysis"]),
        }
    )
    response=c.client.post(
        f'/api/bank-statements/documents/{document["_id"]}/aba/verify',
        headers=c.headers,
        json={
            'analysisRevision':document['abaStatementAnalysis']['analysisRevision'],
            'reason':'Reviewed required financial evidence.',
        },
    )
    assert response.status_code==409
    assert 'Source review is unresolved for 1 unique flagged transaction(s)' in response.json()['message']
    stored=asyncio.run(c.db['documents'].find_one({'_id':document['_id']}))
    assert stored['status']=='NEEDS_REVIEW'
    assert 'staffReviewStatus' not in stored


def test_one_click_bank_verification_requires_document_checklist_completion(context):
    c=context
    document,_=ready_verification_fixture(c)
    document['extractedFields'].pop('accountNumber')
    c.db['documents'].rows[-1]['extractedFields'].pop('accountNumber')
    response=c.client.post(
        f'/api/bank-statements/documents/{document["_id"]}/aba/verify',
        headers=c.headers,
        json={
            'analysisRevision':document['abaStatementAnalysis']['analysisRevision'],
            'reason':'Reviewed required financial evidence.',
        },
    )
    assert response.status_code==409
    assert 'document review checklist items are incomplete: accountNumber' in response.json()['message']
    assert c.db['documents'].rows[-1]['status']=='NEEDS_REVIEW'


def test_one_click_bank_verification_accepts_confirmed_source_without_reference(context,monkeypatch):
    c=context
    document,bank_analysis=ready_verification_fixture(c)
    saved_review={
        'status':'CONFIRMED',
        'reviewerId':'reviewer',
        'reviewedAt':'2026-11-21T00:00:00+00:00',
        'sourceCategory':'SALARY',
    }
    bank_analysis['bankStatementScore']['transactionReviews']=[{
        'transactionIndex':3,'requiresStaffReview':True,'status':'CONFIRMED',
        'reviewerId':saved_review['reviewerId'],'reviewedAt':saved_review['reviewedAt'],
        'sourceCategory':'SALARY','evidenceReferences':[],
        'transactionFlags':[{'flagType':'MONEY_IN_THRESHOLD'}],
    }]
    document['transactionSourceReviews']={'3':saved_review}
    c.db['documents'].rows[-1]['transactionSourceReviews']=deepcopy(document['transactionSourceReviews'])
    c.db['documents'].rows[-1]['bankStatementAnalysis']=deepcopy(bank_analysis)
    async def no_invalidate(*_args,**_kwargs): return None
    async def no_cross_document_refresh(*_args,**_kwargs): return None
    monkeypatch.setattr(banks,'score_bank_statement',lambda *_args,**_kwargs:deepcopy(bank_analysis))
    monkeypatch.setattr(banks,'_invalidate_aba_case',no_invalidate)
    monkeypatch.setattr(docs,'_refresh_cross_document_consistency',no_cross_document_refresh)
    response=c.client.post(
        f'/api/bank-statements/documents/{document["_id"]}/aba/verify',
        headers=c.headers,
        json={
            'analysisRevision':document['abaStatementAnalysis']['analysisRevision'],
            'reason':'Reviewed required financial evidence.',
        },
    )
    assert response.status_code==200,response.text
    assert response.json()['staffReviewStatus']=='CONFIRMED'
    assert response.json()['bankStatementAnalysis']['sourceReviewStatus']=='CONFIRMED'


def test_bank_normalization_and_major_unit_boundary():
    a=analyze_aba_pdf(example_pdf(rows=[]),'Synthetic.pdf')
    assert a['statementStrengthScore']==5.5
    assert normalized_bank_quality(5.5)=='0.5'
    assert normalized_bank_quality(None) is None
    legacy=aba_to_legacy_ocr(a)
    assert a['metrics']['opening']==450000 and legacy['fields']['openingBalance']==4500
    assert legacy['fields']['derivedMonthlyBalances'][0]['evidenceType']=='DERIVED_DAILY_CLOSING'
    assert legacy['fields']['bankName']=='ABA Bank'
    assert a['monthlyBalanceVerification']['months'][0]['sourcePage']==1
    assert legacy['confidence'] is None


def test_final_page_summary_fields_keep_page_evidence_without_holder_matching():
    analysis=analyze_aba_pdf(final_page_summary_pdf(),'Applicant-Name.pdf')
    statement=analysis['statement']
    assert analysis['reconciliationStatus']=='RECONCILED'
    assert statement['ending']==0 and statement['reported_in']==0 and statement['reported_out']==0
    assert statement['metadata_sources']['ending']['page']==2
    assert statement['metadata_sources']['reported_in']['page']==2
    assert statement['metadata_sources']['reported_out']['page']==2
    assert statement['holder']=='SYNTHETIC SPONSOR'
    assert statement['identity_notices']==[]
    assert analysis['accountHolderExtractionStatus']=='EXTRACTED'
    assert analysis['authenticityStatus']=='NOT_VERIFIED'
    assert analysis['monthlyBalanceVerification']['months'][-1]['evidenceType']=='DERIVED_DAILY_CLOSING'


def test_monthly_closing_balance_retains_last_posted_transaction_source():
    analysis=analyze_aba_pdf(example_pdf(),'Synthetic.pdf')
    march=next(item for item in analysis['monthlyBalanceVerification']['months'] if item['month']=='2026-03')
    assert march['sourceDate']=='2026-03-31'
    assert march['sourcePage']==1
    assert march['sourceTransaction']==5
    assert march['evidenceType']=='DERIVED_DAILY_CLOSING'


def test_conflicting_summary_balance_candidates_are_not_selected():
    source=fitz.open(stream=final_page_summary_pdf(),filetype='pdf')
    source[1].insert_text((50,280),'Ending Balance 123.00 USD',fontsize=9)
    raw=source.tobytes();source.close()
    analysis=analyze_aba_pdf(raw,'Applicant-Name.pdf')
    conflict=next(issue for issue in analysis['issues'] if issue['code']=='summary_field_conflict')
    assert analysis['statement']['ending'] is None
    assert conflict['field']=='ending'
    candidates=analysis['statement']['metadata_sources']['ending']['candidates']
    assert [item['value'] for item in candidates]==[0,12300]
    assert all(item['page']==2 for item in candidates)
    assert all('Ending Balance' in item['raw'] for item in candidates)
    review_blocker=next(item for item in analysis['reviewBlockers'] if item['code']=='summary_field_conflict')
    assert [item['value'] for item in review_blocker['candidates']]==[0,123]


def test_standalone_and_application_upload_share_local_reader(context):
    c=context;raw=example_pdf(rows=[])
    standalone=c.client.post('/api/bank-statements/analyze',headers=c.headers,files={'file':('Synthetic.pdf',raw,'application/pdf')})
    assert standalone.status_code==201,standalone.text
    assert standalone.json()['result']['score']['ocr_confidence'] is None
    doc=upload_and_process(c,raw)
    assert doc['abaStatementAnalysis']['statementStrengthScore']==standalone.json()['abaStatementAnalysis']['statementStrengthScore']==5.5
    assert doc['status']=='NEEDS_REVIEW' and doc['awardedPoints']==0
    assert doc['ocrConfidence'] is None
    assert doc['abaStatementAnalysis']['ocrStatus']=='OCR_COMPLETED'
    assert doc['abaStatementAnalysis']['authenticityStatus']=='NOT_VERIFIED'
    assert 'relationship' not in doc['ocrMessage'].lower()
    assert any('Reading ABA page 1 of 1' in u.get('$set',{}).get('ocrMessage','') for u in c.db['documents'].updates)


@pytest.mark.parametrize("days", [30, 90, 150])
def test_statement_duration_does_not_block_upload_or_ocr(context, days):
    c = context
    c.db["visaapplications"].rows[0]["requirementSnapshot"][0][
        "documentConfiguration"
    ] = {"minimumStatementPeriodMonths": 12, "minimumBalanceUsd": 1000}
    start = date(2026, 1, 1)

    doc = upload_and_process(
        c,
        example_pdf(rows=[], start=start, days=days),
    )

    assert doc["ocrStatus"] == "OCR_COMPLETED"
    assert doc["abaStatementAnalysis"]["ocrStatus"] == "OCR_COMPLETED"
    assert doc["abaStatementAnalysis"]["statement"]["start"] == start.isoformat()
    assert doc["abaStatementAnalysis"]["statement"]["end"] == (
        (start + timedelta(days=days - 1)).isoformat()
    )
    assert doc["status"] != "FAILED"
    app=c.db['visaapplications'].rows[0]
    assert app['scoringVersion']=='evidence-v3'
    assert app['evidenceAssessment']['confirmedReadinessPoints']==0
    assert app['approvalProbability'] is None


def test_review_and_primary_selection_do_not_require_account_relationship(context):
    c=context;doc=upload_and_process(c)
    response=review(c,doc);assert response.status_code==200,response.text
    reviewed=response.json()['analysis']
    assert reviewed['reviewStatus']=='VERIFIED'
    assert reviewed['statement']['holder']=='SYNTHETIC EXAMPLE'
    assert reviewed['ownerRelationshipConfirmed'] is False
    assert reviewed['authenticityStatus']=='NOT_VERIFIED'
    assert 'ownerRelationship' not in reviewed['audit'][-1]
    assert c.db['visaapplications'].rows[0]['evidenceAssessment']['confirmedReadinessPoints']==0
    selected=c.client.post(f'/api/bank-statements/documents/{doc["_id"]}/aba/select-primary',headers=c.headers,
        json={'analysisRevision':reviewed['analysisRevision'],'reason':'Selected applicant primary statement.'})
    assert selected.status_code==200,selected.text
    assert selected.json()['selectedPrimary'] is True
    app=c.db['visaapplications'].rows[0]
    assert app['selectedBankAnalysisRevision']==reviewed['analysisRevision']
    assert app['evidenceAssessment']['confirmedReadinessPoints']==0
    assert app['evidenceAssessment']['maximumPoints']==100
    # Re-review rotates the analysis revision, so a previously selected account
    # must expose the primary action again rather than leaving the UI disabled.
    current=asyncio.run(c.db['documents'].find_one({'_id':doc['_id']}))
    rerun=review(c,current)
    assert rerun.status_code==200 and rerun.json()['selectedPrimary'] is False
    assert c.db['visaapplications'].rows[0]['evidenceAssessment']['confirmedReadinessPoints']==0


def test_source_preview_and_customer_authorization(context):
    c=context;doc=upload_and_process(c);url=f'/api/bank-statements/documents/{doc["_id"]}/aba'
    assert c.client.get(url).status_code==401
    assert c.client.get(url,headers={'Authorization':'Bearer CUSTOMER'}).status_code==403
    verify_url=f'/api/bank-statements/documents/{doc["_id"]}/aba/verify'
    assert c.client.post(verify_url,json={}).status_code==401
    assert c.client.post(verify_url,headers={'Authorization':'Bearer CUSTOMER'},json={}).status_code==403
    response=c.client.get(url+'/page/1',headers=c.headers)
    assert response.status_code==200 and response.headers['content-type']=='image/png'
    assert response.headers['cache-control']=='no-store'
    assert c.client.get(url+'/page/2',headers=c.headers).status_code==404


def test_aba_report_recalculates_stale_transaction_thresholds_from_application_snapshot(context):
    c = context
    doc = upload_and_process(c)
    application = c.db["visaapplications"].rows[0]
    transactions = [
        {
            "date": f"2026-08-{index + 2:02d}",
            "description": f"Small transaction {index + 1}",
            "amount": 100,
            "type": "debit",
            "balance": 900,
            "currency": "USD",
            "page": 5,
            "referenceNumber": f"TX-{index + 1}",
        }
        for index in range(19)
    ]
    doc["extractedFields"]["transactionHistory"] = transactions
    doc["extractedFields"]["statementStartDate"] = "2026-08-01"
    doc["extractedFields"]["statementEndDate"] = "2026-08-27"
    c.db["documents"].rows[-1]["extractedFields"] = deepcopy(
        doc["extractedFields"]
    )
    saved_configuration = {
        "minimumStatementPeriodMonths": 1,
        "minimumBalanceUsd": 1000,
        "moneyInThresholdUsd": 2000,
        "moneyOutThresholdUsd": 1000,
        "lowBalanceThresholdUsd": 1000,
        "currency": "USD",
    }
    application["visaTypeCode"] = "VISA-HK-TOU-SIN-V90D-15D-VS-KHM"
    application["requirementsConfigurationVersion"] = 2
    application["requirementSnapshot"][0]["documentConfiguration"] = deepcopy(
        saved_configuration
    )
    application["evidencePolicySnapshot"]["requirements"][0][
        "documentConfiguration"
    ] = deepcopy(saved_configuration)
    stale_score = doc["bankStatementAnalysis"]["bankStatementScore"]
    stale_score["transactionReviewRequirements"][
        "thresholdResolverVersion"
    ] = 2
    stale_score["transactionReviewRequirements"]["lowBalanceThresholdUsd"] = 1000
    stale_score["transactionReviewRequirements"]["thresholdSources"] = {
        "moneyIn": "VISA_CONFIGURATION",
        "moneyOut": "VISA_CONFIGURATION",
        "lowBalance": "VISA_CONFIGURATION",
    }
    stale_score["triggeredFlags"] = [
        {
            "flagType": "TRANSACTION_BALANCE_BELOW_MINIMUM",
            "thresholdUsd": 4000,
            "transactionIndex": index,
        }
        for index in range(19)
    ]
    stale_score["transactionReviews"] = [
        {
            "transactionIndex": index,
            "requiresStaffReview": True,
            "transactionFlags": [
                {
                    "flagType": "TRANSACTION_BALANCE_BELOW_MINIMUM",
                    "thresholdUsd": 4000,
                }
            ],
        }
        for index in range(19)
    ]
    scoring_context = bank_statement_scoring_context(application, doc)
    doc["bankStatementAnalysis"]["visaRequirementConfigurationFingerprint"] = (
        scoring_context["configurationFingerprint"]
    )
    doc["bankStatementAnalysis"]["bankAnalysisInputFingerprint"] = (
        bank_statement_analysis_input_fingerprint(doc)
    )
    c.db["documents"].rows[-1]["bankStatementAnalysis"] = deepcopy(
        doc["bankStatementAnalysis"]
    )

    response = c.client.get(
        f'/api/bank-statements/documents/{doc["_id"]}/aba',
        headers=c.headers,
    )

    assert response.status_code == 200, response.text
    bank_score = response.json()["bankStatementAnalysis"]["bankStatementScore"]
    assert bank_score["transactionReviewRequirements"]["moneyInFlagThresholdUsd"] == 2000
    assert bank_score["transactionReviewRequirements"]["moneyOutFlagThresholdUsd"] == 1000
    assert bank_score["transactionReviewRequirements"]["lowBalanceThresholdUsd"] == 1000
    assert bank_score["transactionReviewRequirements"]["thresholdResolverVersion"] == 2
    assert bank_score["transactionReviewRequirements"]["thresholdSources"] == {
        "moneyIn": "VISA_CONFIGURATION",
        "moneyOut": "VISA_CONFIGURATION",
        "lowBalance": "VISA_CONFIGURATION",
    }
    assert len(bank_score["transactionReviews"]) == 19
    assert all(
        flag["thresholdUsd"] == 1000
        for review in bank_score["transactionReviews"]
        for flag in review["transactionFlags"]
        if flag["flagType"] == "TRANSACTION_BALANCE_BELOW_MINIMUM"
    )
    assert all(
        flag["thresholdUsd"] == 1000
        for flag in bank_score["triggeredFlags"]
        if flag["flagType"] == "TRANSACTION_BALANCE_BELOW_MINIMUM"
    )
    refreshed_document = asyncio.run(
        c.db["documents"].find_one({"_id": doc["_id"]})
    )
    assert (
        refreshed_document["bankStatementAnalysis"][
            "visaRequirementConfigurationFingerprint"
        ] == response.json()["bankStatementAnalysis"][
            "visaRequirementConfigurationFingerprint"
        ]
    )
    assert all(
        flag["thresholdUsd"] == 1000
        for flag in bank_score.get("triggeredFlags", [])
        if flag["flagType"] == "TRANSACTION_BALANCE_BELOW_MINIMUM"
    )


def test_stale_review_cannot_overwrite_new_analysis(context):
    c=context;raw=example_pdf(rows=[(date(2026,1,2),10000,0,'Synthetic credit REF# ONE')]);doc=upload_and_process(c,raw)
    old=doc['abaStatementAnalysis']['analysisRevision'];base=f'/api/bank-statements/documents/{doc["_id"]}/aba'
    changed=c.client.post(base+'/corrections',headers=c.headers,json={'analysisRevision':old,'row':1,'field':'balance','value':'4599.91','reason':'Synthetic inconsistency for review test.','sourceResolutionConfirmed':True})
    assert changed.status_code==200,changed.text
    analysis=changed.json()['analysis']
    assert analysis['statementStrengthScore'] is None
    assert any(abs(i.get('difference',0))==9 for i in analysis['issues'])
    rejected=review(c,doc)
    assert rejected.status_code==409
    fresh=deepcopy(doc);fresh['abaStatementAnalysis']=analysis
    blocked=review(c,fresh)
    assert blocked.status_code==409 and 'reconciliation' in blocked.json()['message'].lower()
    persisted=c.db['documents'].rows[0]
    assert persisted['extractedFields']['transactionHistory'][0]['balance']==4599.91


def test_documented_correction_resolution_never_waives_arithmetic(context):
    c=context;doc=upload_and_process(c,example_pdf(rows=[(date(2026,1,2),10000,0,'Synthetic credit REF# ONE')]))
    base=f'/api/bank-statements/documents/{doc["_id"]}/aba'
    a=doc['abaStatementAnalysis']
    changed=c.client.post(base+'/corrections',headers=c.headers,json={'analysisRevision':a['analysisRevision'],'row':1,'field':'balance','value':'4599.91','reason':'Synthetic extraction correction.'}).json()['analysis']
    assert any(i['code']=='correction_requires_resolution' for i in changed['issues'])
    payload={'analysisRevision':changed['analysisRevision'],'status':'VERIFIED','reason':'Confirmed source resolution only.','resolveCorrections':True,'sourceResolutionConfirmed':True}
    assert c.client.post(base+'/review',headers=c.headers,json=payload).status_code==409


def test_password_is_consumed_and_encrypted_preview_is_private(context):
    c=context
    source=fitz.open(stream=example_pdf(rows=[]),filetype='pdf')
    raw=source.tobytes(encryption=fitz.PDF_ENCRYPT_AES_256,owner_pw='owner',user_pw='synthetic-password')
    doc=upload_and_process(c,raw,password='synthetic-password')
    assert doc['_id'] not in docs._PDF_PASSWORDS
    assert doc['abaStatementAnalysis']['reconciliationStatus']=='RECONCILED'
    assert c.client.get(f'/api/bank-statements/documents/{doc["_id"]}/aba/page/1',headers=c.headers).status_code==200
    assert 'synthetic-password' not in repr(c.db['documents'].rows)


def test_missing_password_can_be_retried_without_reuploading(context):
    c=context
    source=fitz.open(stream=example_pdf(rows=[]),filetype='pdf')
    raw=source.tobytes(encryption=fitz.PDF_ENCRYPT_AES_256,owner_pw='owner',user_pw='synthetic-password')
    doc=upload_and_process(c,raw)
    assert doc['status']=='FAILED' and doc['ocrStatus']=='OCR_FAILED'
    assert doc['abaStatementAnalysis']['statementStrengthScore'] is None
    response=c.client.post(f'/api/documents/{doc["_id"]}/ocr/retry',headers=c.headers,json={'pdfPassword':'synthetic-password'})
    assert response.status_code==200,response.text
    retry,attempt=c.scheduled[-1]
    asyncio.run(docs._process_document_ocr(retry,c.db,attempt))
    fresh=asyncio.run(c.db['documents'].find_one({'_id':doc['_id']}))
    assert fresh['ocrStatus']=='OCR_COMPLETED'
    assert fresh['abaStatementAnalysis']['statementStrengthScore']==5.5
    assert doc['_id'] not in docs._PDF_PASSWORDS


def test_late_job_does_not_resurrect_deleted_document(context):
    c=context;doc=upload_and_process(c)
    row=c.db['documents'].rows[0];row['status']='DELETED';row['ocrLeaseOwner']='new-worker'
    current=deepcopy(row)
    analysis=analyze_aba_pdf(example_pdf(rows=[]),'Synthetic.pdf')
    asyncio.run(docs._complete_local_aba(doc,c.db,analysis,'new-hash','old-worker'))
    assert row==current


def test_saved_snapshot_controls_upload_after_live_requirement_changes(context):
    c=context
    c.db['visarequirements'].rows[0].update(acceptedFormats=['png'],maxFileSize=1,name='Changed live requirement')
    doc=upload_and_process(c)
    assert doc['requirementCode']=='bank_statement'
    assert doc['abaStatementAnalysis']['statementStrengthScore']==5.5
