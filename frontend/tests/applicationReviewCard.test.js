import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(
  new URL("../src/components/ApplicationCreator.jsx", import.meta.url),
  "utf8",
);
const applicationsPageSource = readFileSync(
  new URL("../src/pages/ApplicationsPage.jsx", import.meta.url),
  "utf8",
);
const applicationReviewStatusSource = readFileSync(
  new URL("../src/components/applicationReviewStatus.js", import.meta.url),
  "utf8",
);
const appPagesSource = readFileSync(
  new URL("../src/pages/AppPages.jsx", import.meta.url),
  "utf8",
);
const renderReviewDocument = source.match(
  /const renderReviewDocument = \(item\) => \{[\s\S]*?(?=\n  const steps = \[)/,
)?.[0];

test("Step 4 document cards show upload details without OCR review results", () => {
  assert.ok(renderReviewDocument, "the Step 4 document card renderer exists");
  assert.match(renderReviewDocument, /InlineDocumentPreview/);
  assert.match(renderReviewDocument, /fileNameLabel/);
  assert.match(renderReviewDocument, /fileSizeLabel/);

  for (const reviewDetail of [
    "ocrStatusLabel",
    "verificationStatus",
    "extractedFields",
    "Missing required information",
    "Validation errors",
    "Warnings",
  ]) {
    assert.ok(
      !renderReviewDocument.includes(reviewDetail),
      `the document card does not display ${reviewDetail}`,
    );
  }
});

test("automated document results appear only after successful submission", () => {
  const resultPanelIndex = source.indexOf("<VerificationResultPanel");

  assert.notEqual(resultPanelIndex, -1, "the verification result panel exists");
  assert.match(
    source.slice(Math.max(0, resultPanelIndex - 120), resultPanelIndex),
    /\{application\?\.status === "SUBMITTED" && \(\s*$/,
    "the verification result panel is gated by submitted status",
  );
});

test("review checklist shows document names and statuses without explanatory text", () => {
  assert.match(source, /getChecklistDisplayStatus\(item\)/);
  assert.doesNotMatch(source, /Automated verification: \{item\.status\}/);
  assert.doesNotMatch(source, /detailMessages\.map/);
  assert.match(applicationReviewStatusSource, /PENDING_REVIEW/);
  assert.match(appPagesSource, /uploadStatusExplanation/);
});

test("review summary omits employment and family information sections", () => {
  const reviewSummary = source.match(
    /\{activeStep === 3 && \([\s\S]*?<VerificationResultPanel/,
  )?.[0];

  assert.ok(reviewSummary, "the review summary exists");
  assert.doesNotMatch(reviewSummary, /Employment Information/);
  assert.doesNotMatch(reviewSummary, /Family Information/);
});

test("successful submission stays on the review screen to show its result", () => {
  const submissionCallback = applicationsPageSource.match(
    /onApplicationSubmitted=\{async \(application\) => \{([\s\S]*?)\n          \}\}/,
  )?.[1];

  assert.ok(submissionCallback, "the application submission callback exists");
  assert.ok(
    !submissionCallback.includes("navigate("),
    "the submission callback does not navigate away before the result appears",
  );
});

test("verification starts from submit rather than when entering the review step", () => {
  const stepNavigation = source.match(
    /const goToStep = \(nextStep\) => \{([\s\S]*?)\n  \};/,
  )?.[1];
  const submission = source.match(
    /const submitApplication = async \(\) => \{([\s\S]*?)\n  \};/,
  )?.[1];

  assert.ok(stepNavigation, "the step navigation handler exists");
  assert.ok(submission, "the submission handler exists");
  assert.ok(
    !stepNavigation.includes("startApplicationReview()"),
    "entering Step 4 does not start verification",
  );
  const verificationStart = submission.indexOf("await startApplicationReview()");
  const submitRequest = submission.indexOf("api.put(");
  assert.ok(
    verificationStart >= 0 && submitRequest > verificationStart,
    "submission waits for verification before sending the submit request",
  );
  assert.ok(
    !submission.includes(
      'if (!["COMPLETED", "FAILED"].includes(reviewJobStatus))',
    ),
    "submission does not require verification to have completed beforehand",
  );
});

test("uploading evidence does not start verification before explicit submission", () => {
  const uploadHandler = applicationsPageSource.match(
    /const uploadFile = async \([\s\S]*?(?=\n  const retryDocumentOcr)/,
  )?.[0];
  const retryHandler = applicationsPageSource.match(
    /const retryDocumentOcr = async \([\s\S]*?(?=\n  const removeDocument)/,
  )?.[0];

  assert.ok(uploadHandler, "the document upload handler exists");
  assert.ok(retryHandler, "the OCR retry handler exists");
  assert.doesNotMatch(uploadHandler, /runVerificationForApplication/);
  assert.doesNotMatch(retryHandler, /runVerificationForApplication/);
  assert.match(
    uploadHandler,
    /if \(isBankStatementRequirement\(requirement\)\)\s*\{\s*void waitForDocumentOcr/,
    "Bank Statement OCR progress remains monitored after upload",
  );
  assert.match(
    applicationsPageSource,
    /onClick=\{\(\) =>\s*runVerificationForApplication\(selectedApplication\)\s*\}/,
    "verification remains available through the explicit submit action",
  );
});

test("submission reuses the draft application that completed verification", () => {
  const submission = source.match(
    /const submitApplication = async \(\) => \{([\s\S]*?)\n  \};/,
  )?.[1];

  assert.ok(submission, "the submission handler exists");
  assert.match(submission, /reviewedDraft = await startApplicationReview\(\)/);
  assert.match(
    submission,
    /reviewedDraft \|\| \(await ensureDraftApplication\(\)\)/,
  );
});

test("Submit application starts the verification and submission flow directly", () => {
  assert.match(
    source,
    /onClick=\{\(\) => void submitApplication\(\)\}/,
  );
  assert.ok(
    !source.includes("submitConfirmationOpen"),
    "the first Submit application click does not stop at a confirmation dialog",
  );
});

test("Submit is allowed with missing documents so verification can score them", () => {
  const submission = source.match(
    /const submitApplication = async \(\) => \{([\s\S]*?)\n  \};/,
  )?.[1];
  const submitButtonIndex = source.lastIndexOf(
    'onClick={() => void submitApplication()}',
  );
  const submitButtonEnd = source.indexOf("</button>", submitButtonIndex);
  const submitButton = source.slice(submitButtonIndex, submitButtonEnd);

  assert.ok(submission, "the submission handler exists");
  assert.ok(
    !submission.includes("if (!reviewSummary.canSubmit)"),
    "the submission handler does not reject missing uploads",
  );
  assert.ok(
    !submitButton.includes("!reviewSummary.canSubmit"),
    "the submit button is not disabled just because documents are missing",
  );
});
