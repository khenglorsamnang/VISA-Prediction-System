import assert from "node:assert/strict";
import test from "node:test";

import { isBankStatementRequirement } from "../src/utils/documentProcessingPolicy.js";
import { buildDocumentRequirementRows } from "../src/utils/documentRequirementRows.js";

test("ordinary evidence displays upload status and configured requirement points", () => {
  const rows = buildDocumentRequirementRows(
    [
      {
        requirementId: "passport-slot",
        name: "Passport",
        configuredPoints: 25,
        earnedPoints: 25,
        status: "NEEDS_REVIEW",
        documentIds: ["passport-file"],
      },
      {
        requirementId: "custom-slot",
        name: "Newly configured evidence",
        configuredPoints: 10,
        earnedPoints: 0,
        status: "NOT_UPLOADED",
        documentIds: [],
      },
      {
        requirementId: "optional-slot",
        name: "Optional evidence",
        configuredPoints: 5,
        earnedPoints: 0,
        status: "NOT_UPLOADED",
        optional: true,
        documentIds: [],
      },
    ],
    [
      {
        documentId: "passport-file",
        requirementId: "passport-slot",
        requirementCode: "passport",
        fileName: "passport-copy.pdf",
        status: "REJECTED",
      },
    ],
    [
      { requirementId: "passport-slot", code: "passport" },
      { requirementId: "custom-slot", code: "future_configured_evidence" },
      {
        requirementId: "optional-slot",
        code: "optional_evidence",
        required: false,
      },
    ],
  );

  assert.deepEqual(rows[0].documents.map((item) => item.fileName), [
    "passport-copy.pdf",
  ]);
  assert.equal(rows[0].status, "UPLOADED");
  assert.equal(rows[0].configuredPoints, 25);
  assert.equal(rows[0].earnedPoints, 25);
  assert.equal(rows[1].status, "MISSING");
  assert.equal(rows[1].earnedPoints, 0);
  assert.equal(rows[2].status, "OPTIONAL");
});

test("Bank Statement review status and scored points remain unchanged", () => {
  const [row] = buildDocumentRequirementRows(
    [
      {
        requirementId: "bank-slot",
        configuredPoints: 40,
        earnedPoints: 12,
        status: "NEEDS_REVIEW",
        documentIds: ["bank-file"],
      },
    ],
    [
      {
        documentId: "bank-file",
        requirementId: "bank-slot",
        requirementCode: "bank_statement",
        fileName: "statement.pdf",
        status: "NEEDS_REVIEW",
      },
    ],
    [{ requirementId: "bank-slot", code: "bank_statement" }],
  );

  assert.equal(row.status, "NEEDS_REVIEW");
  assert.equal(row.configuredPoints, 40);
  assert.equal(row.earnedPoints, 12);
});

test("submitted ordinary evidence uses backend VERIFIED, MISSING, and OPTIONAL statuses", () => {
  const rows = buildDocumentRequirementRows(
    [
      {
        requirementId: "passport-slot",
        configuredPoints: 25,
        earnedPoints: 25,
        status: "VERIFIED",
        documentIds: ["passport-file"],
      },
      {
        requirementId: "future-slot",
        configuredPoints: 10,
        earnedPoints: 0,
        status: "MISSING",
        documentIds: [],
      },
      {
        requirementId: "optional-slot",
        configuredPoints: 5,
        earnedPoints: 0,
        status: "OPTIONAL",
        optional: true,
        documentIds: [],
      },
    ],
    [
      {
        documentId: "passport-file",
        requirementId: "passport-slot",
        requirementCode: "passport",
        status: "UPLOADED",
      },
    ],
    [
      { requirementId: "passport-slot", code: "passport" },
      { requirementId: "future-slot", code: "future_configured_evidence" },
      {
        requirementId: "optional-slot",
        code: "optional_evidence",
        required: false,
      },
    ],
  );

  assert.equal(rows[0].status, "VERIFIED");
  assert.equal(rows[0].earnedPoints, 25);
  assert.equal(rows[1].status, "MISSING");
  assert.equal(rows[1].earnedPoints, 0);
  assert.equal(rows[2].status, "OPTIONAL");
});

test("ordinary requirement rows do not attach another applicant's document", () => {
  const [row] = buildDocumentRequirementRows(
    [
      {
        requirementId: "applicant-one-slot",
        applicantId: "applicant-one",
        configuredPoints: 20,
        earnedPoints: 0,
        status: "MISSING",
        documentIds: [],
      },
    ],
    [
      {
        documentId: "applicant-two-file",
        applicantId: "applicant-two",
        requirementId: "applicant-one-slot",
        fileName: "other-applicant.pdf",
      },
    ],
    [
      {
        requirementId: "applicant-one-slot",
        applicantId: "applicant-one",
        code: "applicant_bound_evidence",
      },
    ],
  );

  assert.equal(row.status, "MISSING");
  assert.deepEqual(row.documents, []);
  assert.equal(row.earnedPoints, 0);
});

test("only explicitly configured Bank Statement types use bank processing", () => {
  assert.equal(
    isBankStatementRequirement({
      name: "Business statement document",
      code: "business_statement",
    }),
    false,
  );
  assert.equal(
    isBankStatementRequirement({ code: "bank_statement" }),
    true,
  );
});
