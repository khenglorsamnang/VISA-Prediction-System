import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  getBankStatementDocumentDetails,
  groupVerificationDocuments,
} from "../src/utils/bankStatementGroups.js";

const verificationResultsSource = readFileSync(
  new URL("../src/pages/VerificationResultsPage.jsx", import.meta.url),
  "utf8",
);

test("bank statements use the same expandable document rows as other files", () => {
  assert.match(
    verificationResultsSource,
    /groupedVerificationDocuments\.groups\.flatMap\(\(group\) =>[\s\S]*?group\.documents\.map\(\(item, index\) =>\s*renderDocumentVerificationDetails\(\s*item,\s*true,\s*index === 0 \? bankGroup : null/,
  );
  assert.doesNotMatch(
    verificationResultsSource,
    /rounded-xl bg-teal-50 p-4/,
  );
});

test("bank document status comes from the persisted document, not the group diagnostic", () => {
  assert.match(
    verificationResultsSource,
    /isBankStatement\s*\?\s*item\.status/,
  );
  assert.doesNotMatch(
    verificationResultsSource,
    /bankGroup\?\.status\s*\|\|\s*item\.status/,
  );
});

test("places every bank statement file under one group and leaves other documents separate", () => {
  const documents = [
    { documentId: "bank-1", fileName: "Kom Dalin - Bank Statement 3 Months.pdf" },
    { documentId: "passport", fileName: "Passport.pdf" },
    { documentId: "bank-2", fileName: "Ratha Kong - Bank Statement 3 Months.pdf" },
    {
      documentId: "bank-3",
      fileName: "Pin Pitou Sopheak Neath - Bank Statement This Month.pdf",
    },
  ];

  const result = groupVerificationDocuments(documents, [
    {
      requirementId: "bank-requirement",
      documentIds: ["bank-1", "bank-2", "bank-3"],
    },
  ]);

  assert.deepEqual(
    result.groups[0].documents.map((item) => item.fileName),
    [
      "Kom Dalin - Bank Statement 3 Months.pdf",
      "Ratha Kong - Bank Statement 3 Months.pdf",
      "Pin Pitou Sopheak Neath - Bank Statement This Month.pdf",
    ],
  );
  assert.deepEqual(
    result.ungroupedDocuments.map((item) => item.documentId),
    ["passport"],
  );
});

test("keeps applicant, account holder, period, and OCR details specific to each file", () => {
  const documents = [
    {
      fileName: "Kom Dalin - Bank Statement 3 Months.pdf",
      ocrStatus: "OCR_COMPLETED",
      extractedFields: {
        accountHolderName: "Kom Dalin",
        statementStartDate: "2026-01-01",
        statementEndDate: "2026-03-31",
      },
      bankStatementAnalysis: {
        accountInformation: { accountHolderName: "Kom Dalin" },
        transactions: [{ reference: "KOM-1" }],
      },
    },
    {
      fileName: "Ratha Kong - Bank Statement 3 Months.pdf",
      ocrStatus: "OCR_COMPLETED",
      extractedFields: {
        accountHolderName: "Ratha Kong",
        statementStartDate: "2026-01-01",
        statementEndDate: "2026-03-31",
      },
      bankStatementAnalysis: {
        accountInformation: { accountHolderName: "Ratha Kong" },
        transactions: [{ reference: "RATHA-1" }, { reference: "RATHA-2" }],
      },
    },
    {
      fileName: "Pin Pitou Sopheak Neath - Bank Statement This Month.pdf",
      ocrStatus: "OCR_COMPLETED",
      extractedFields: {
        statementPeriod: {
          startDate: "2026-03-01",
          endDate: "2026-03-31",
        },
      },
      bankStatementAnalysis: {
        transactions: [{ reference: "PIN-1" }],
      },
    },
  ];

  assert.deepEqual(
    documents.map((document) =>
      getBankStatementDocumentDetails(document, "Ratha Kong"),
    ),
    [
      {
        applicantName: "Ratha Kong",
        accountHolderName: "Kom Dalin",
        statementPeriod: "2026-01-01 – 2026-03-31",
        ocrStatus: "OCR_COMPLETED",
      },
      {
        applicantName: "Ratha Kong",
        accountHolderName: "Ratha Kong",
        statementPeriod: "2026-01-01 – 2026-03-31",
        ocrStatus: "OCR_COMPLETED",
      },
      {
        applicantName: "Ratha Kong",
        accountHolderName: "Not extracted",
        statementPeriod: "2026-03-01 – 2026-03-31",
        ocrStatus: "OCR_COMPLETED",
      },
    ],
  );
});
