import assert from "node:assert/strict";
import test from "node:test";

import { getChecklistDisplayStatus } from "../src/components/applicationReviewStatus.js";

test("uploaded non-bank documents show a passing upload status", () => {
  assert.equal(
    getChecklistDisplayStatus({
      documentIds: ["passport-file"],
      status: "NEEDS_REVIEW",
    }),
    "PASS",
  );
});

test("uploaded bank statements remain pending human review", () => {
  assert.equal(
    getChecklistDisplayStatus({
      documentIds: ["bank-file"],
      requirementCode: "bank_statement",
      status: "VERIFIED",
    }),
    "PENDING_REVIEW",
  );
});

test("bank statement checks identify uploaded statements as pending review", () => {
  assert.equal(
    getChecklistDisplayStatus({
      documentIds: ["bank-file"],
      bankStatementRequirementChecks: [{ documentId: "bank-file" }],
      status: "PASS",
    }),
    "PENDING_REVIEW",
  );
});

test("missing documents keep their verification status", () => {
  assert.equal(
    getChecklistDisplayStatus({
      documentIds: [],
      status: "MISSING",
    }),
    "MISSING",
  );
});
