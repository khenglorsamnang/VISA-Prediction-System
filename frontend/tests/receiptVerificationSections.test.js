import assert from "node:assert/strict";
import test from "node:test";

import { buildReceiptVerificationSections } from "../src/utils/receiptVerificationSections.js";

const uploaded = [{ documentId: "document-1", fileName: "evidence.pdf" }];

test("splits verified and required missing documents with independent numbering", () => {
  const sections = buildReceiptVerificationSections([
    { name: "Passport", status: "VERIFIED", documents: uploaded },
    { name: "Optional form", status: "OPTIONAL", documents: [] },
    { name: "Marriage Certificate", status: "MISSING", documents: [] },
    { name: "Photo", status: "PASS", documents: uploaded },
    { name: "Family Book", status: "NOT_UPLOADED", documents: [] },
  ]);

  assert.deepEqual(
    sections.verify.map(({ name, receiptNumber }) => [name, receiptNumber]),
    [
      ["Passport", 1],
      ["Photo", 2],
    ],
  );
  assert.deepEqual(
    sections.missing.map(({ name, receiptNumber }) => [name, receiptNumber]),
    [
      ["Marriage Certificate", 1],
      ["Family Book", 2],
    ],
  );
});

test("excludes uploaded, optional, rejected, and review documents from missing or verify lists", () => {
  const sections = buildReceiptVerificationSections([
    { name: "Uploaded", status: "MISSING", documents: uploaded },
    { name: "Optional", status: "MISSING", optional: true, documents: [] },
    { name: "Not required", status: "MISSING", required: false, documents: [] },
    { name: "Review", status: "NEEDS_REVIEW", documents: uploaded },
    { name: "Rejected", status: "REJECTED", documents: uploaded },
    { name: "Failed", status: "FAIL", documents: uploaded },
    { name: "Stale verified", status: "VERIFIED", documents: [] },
    { name: "Still uploaded", status: "UPLOADED", documents: uploaded },
  ]);

  assert.deepEqual(sections, { verify: [], missing: [] });
});

test("returns empty sections when no assessment rows are available", () => {
  assert.deepEqual(buildReceiptVerificationSections(), {
    verify: [],
    missing: [],
  });
  assert.deepEqual(buildReceiptVerificationSections(null), {
    verify: [],
    missing: [],
  });
});

test("keeps each section empty when only the other section has entries", () => {
  const missingOnly = buildReceiptVerificationSections([
    { name: "Required form", status: "MISSING", documents: [] },
  ]);
  const verifiedOnly = buildReceiptVerificationSections([
    { name: "Passport", status: "VERIFIED", documents: uploaded },
  ]);

  assert.deepEqual(missingOnly.verify, []);
  assert.deepEqual(missingOnly.missing.map((item) => item.receiptNumber), [1]);
  assert.deepEqual(verifiedOnly.verify.map((item) => item.receiptNumber), [1]);
  assert.deepEqual(verifiedOnly.missing, []);
});
