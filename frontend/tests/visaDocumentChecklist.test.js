import test from "node:test";
import assert from "node:assert/strict";
import {
  getChecklistRequirementDocuments,
  getVisaDocumentChecklistSummary,
} from "../src/components/visaDocumentChecklist.js";

const requirements = [
  { requirementId: "passport", required: true },
  { requirementId: "employment", required: true },
  { requirementId: "optional", required: false },
];

const documents = [
  { _id: "passport-1", requirementId: "passport", status: "PROCESSING" },
  { _id: "passport-2", requirement: "passport", status: "VERIFIED" },
  { _id: "replaced", requirementId: "passport", status: "REPLACED" },
  { _id: "deleted", requirementId: "employment", status: "DELETED" },
  { _id: "optional-1", requirementId: "optional", status: "UPLOADED" },
  { requirementId: "passport", fileName: "local-only.pdf", status: "PROCESSING" },
];

test("requirement document list includes all saved files and excludes removed records", () => {
  assert.deepEqual(
    getChecklistRequirementDocuments(documents, "passport").map(
      (document) => document._id,
    ),
    ["passport-1", "passport-2"],
  );
});

test("checklist summary counts actual records and required-document gaps", () => {
  assert.deepEqual(getVisaDocumentChecklistSummary(requirements, documents), {
    uploadedDocumentCount: 3,
    totalRequiredCount: 2,
    uploadedRequiredCount: 1,
    missingRequiredCount: 1,
    completeness: 50,
  });
});
