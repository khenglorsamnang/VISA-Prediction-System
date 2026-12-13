import test from "node:test";
import assert from "node:assert/strict";
import {
  getDocumentReviewItems,
  getApplicationReviewSections,
  getApplicationReviewSummary,
  getUploadedDocumentReviewSections,
  getDocumentUploadPreviewItems,
  getSelectedFilePreviewDetails,
  getPdfThumbnailScale,
  getPdfPreviewScale,
  cleanupPdfThumbnailResources,
  stepPdfPage,
  stepPdfZoom,
} from "../src/components/documentPreview.js";

test("PDF thumbnail scale fits the whole first page without changing its aspect ratio", () => {
  const scale = getPdfThumbnailScale(612, 792, 80, 100);

  assert.equal(scale, 100 / 792);
  assert.ok(612 * scale <= 80);
  assert.ok(792 * scale <= 100);
});

test("PDF preview scaling supports fit-width, fit-page, and zoom without distortion", () => {
  const fitWidth = getPdfPreviewScale(612, 792, 800, 500, "width");
  const fitPage = getPdfPreviewScale(612, 792, 800, 500, "page");
  const zoomedFitWidth = getPdfPreviewScale(612, 792, 800, 500, "width", 120);

  assert.equal(fitWidth, 800 / 612);
  assert.equal(fitPage, 500 / 792);
  assert.equal(zoomedFitWidth, (800 / 612) * 1.2);
});

test("PDF thumbnail cleanup destroys the loading task but not the document proxy", () => {
  let loadingTaskDestroyCount = 0;
  let renderTaskCancelCount = 0;
  let documentDestroyCount = 0;

  cleanupPdfThumbnailResources({
    loadingTask: {
      destroy() {
        loadingTaskDestroyCount += 1;
      },
    },
    renderTask: {
      cancel() {
        renderTaskCancelCount += 1;
      },
    },
    pdfDocument: {
      destroy() {
        documentDestroyCount += 1;
      },
    },
  });

  assert.equal(loadingTaskDestroyCount, 1);
  assert.equal(renderTaskCancelCount, 1);
  assert.equal(documentDestroyCount, 0);
  assert.doesNotThrow(() => cleanupPdfThumbnailResources({}));
});

test("PDF page navigation never goes below the first page", () => {
  assert.equal(stepPdfPage(1, -1), 1);
  assert.equal(stepPdfPage(2, -1), 1);
  assert.equal(stepPdfPage(2, 1), 3);
});

test("PDF page navigation does not pass the known document page count", () => {
  assert.equal(stepPdfPage(2, 1, 2), 2);
  assert.equal(stepPdfPage(8, 1, 4), 4);
});

test("PDF zoom controls stay within readable limits", () => {
  assert.equal(stepPdfZoom(null, -1), 80);
  assert.equal(stepPdfZoom(190, 1), 200);
  assert.equal(stepPdfZoom(60, -1), 50);
});

test("selected PDF metadata identifies a replacement file for an immediate preview", () => {
  assert.deepEqual(
    getSelectedFilePreviewDetails(
      {
        name: "new-passport.pdf",
        size: 2048,
        type: "application/pdf",
      },
      "existing-document-id",
    ),
    {
      fileName: "new-passport.pdf",
      fileSize: 2048,
      fileSizeLabel: "2.0 KB",
      fileType: "PDF",
      previewKind: "pdf",
      isReplacement: true,
    },
  );
});

test("selected image metadata supports an immediate non-replacement preview", () => {
  assert.deepEqual(
    getSelectedFilePreviewDetails(
      {
        name: "portrait.jpeg",
        size: 1024,
        type: "image/jpeg",
      },
    ),
    {
      fileName: "portrait.jpeg",
      fileSize: 1024,
      fileSizeLabel: "1.0 KB",
      fileType: "JPEG",
      previewKind: "image",
      isReplacement: false,
    },
  );
});

test("document thumbnails include each saved file and a selected replacement once", () => {
  const savedDocument = { _id: "saved-1", fileName: "old-passport.pdf" };
  const replacementFile = { name: "new-passport.pdf" };
  const previews = getDocumentUploadPreviewItems(
    [
      {
        id: "pending-1",
        file: replacementFile,
        replaceDocumentId: "saved-1",
        uploadStatus: "UPLOADING",
      },
    ],
    [savedDocument],
  );

  assert.deepEqual(
    previews.map(({ key, file, document, status, replaceDocumentId }) => ({
      key,
      file,
      document,
      status,
      replaceDocumentId,
    })),
    [
      {
        key: "pending-1",
        file: replacementFile,
        document: undefined,
        status: "UPLOADING",
        replaceDocumentId: "saved-1",
      },
      {
        key: "saved-saved-1",
        file: undefined,
        document: savedDocument,
        status: "UPLOADED",
        replaceDocumentId: undefined,
      },
    ],
  );
});

test("reloaded and removed document records produce the matching thumbnail count", () => {
  const savedDocument = { _id: "saved-2", fileName: "visa.pdf" };
  assert.deepEqual(
    getDocumentUploadPreviewItems([], [savedDocument]).map(({ key }) => key),
    ["saved-saved-2"],
  );
  assert.deepEqual(getDocumentUploadPreviewItems([], []), []);
});

test("review items use persisted documents and show missing records without a preview", () => {
  const uploaded = { _id: "doc-1", fileName: "passport.pdf" };
  const requirements = [
    { _id: "passport", name: "Passport", required: true },
    { _id: "bank", name: "Bank statement", required: true },
    { _id: "optional", name: "Optional letter", required: false },
  ];

  const items = getDocumentReviewItems(requirements, {
    passport: {
      documents: [
        uploaded,
        { _id: "old-doc", fileName: "old.pdf", status: "REPLACED" },
      ],
    },
  });

  assert.deepEqual(
    items.map(({ key, requirement, document, status }) => ({
      key,
      requirement: requirement.name,
      documentId: document?._id || "",
      status,
    })),
    [
      {
        key: "passport-doc-1",
        requirement: "Passport",
        documentId: "doc-1",
        status: "UPLOADED",
      },
      {
        key: "missing-bank",
        requirement: "Bank statement",
        documentId: "",
        status: "MISSING",
      },
      {
        key: "optional-optional",
        requirement: "Optional letter",
        documentId: "",
        status: "OPTIONAL",
      },
    ],
  );
});

test("review summary reports missing required uploads without blocking submission", () => {
  const reviewItems = [
    {
      status: "UPLOADED",
      requirement: { required: true },
      document: {
        _id: "passport-1",
        ocrStatus: "OCR_COMPLETED",
        automatedVerificationStatus: "NEEDS_REVIEW",
      },
    },
    {
      status: "MISSING",
      requirement: { required: true },
      document: null,
    },
    {
      status: "UPLOADED",
      requirement: { code: "bank_statement", required: false },
      document: { _id: "extra-1", ocrStatus: "OCR_FAILED" },
    },
    {
      status: "UPLOADED",
      requirement: { code: "supporting_document", required: false },
      document: { _id: "extra-2", ocrStatus: "OCR_FAILED" },
    },
  ];

  assert.deepEqual(getApplicationReviewSummary(reviewItems), {
    uploadedCount: 3,
    requiredCount: 2,
    completedRequiredCount: 1,
    missingRequiredItems: [reviewItems[1]],
    manualReviewItems: [reviewItems[2]],
    maximumRequiredPoints: 0,
    missingRequiredPoints: 0,
    documentCompletenessPercentage: 50,
    documentsComplete: false,
    canSubmit: true,
  });
});

test("review summary permits submission only when all required documents are persisted", () => {
  const reviewItems = [
    {
      status: "UPLOADED",
      requirement: { required: true },
      document: { _id: "passport-1" },
    },
    {
      status: "OPTIONAL",
      requirement: { required: false },
      document: null,
    },
  ];

  assert.equal(getApplicationReviewSummary(reviewItems).canSubmit, true);
  assert.equal(getApplicationReviewSummary(reviewItems).documentsComplete, true);
});

test("missing required document points are counted once from Management weights", () => {
  const summary = getApplicationReviewSummary([
    {
      key: "passport-missing",
      status: "MISSING",
      requirement: { _id: "passport", required: true, maximumEarnedPoints: 15 },
      document: null,
    },
    {
      key: "photo-1",
      status: "UPLOADED",
      requirement: { _id: "photo", required: true, weight: 5 },
      document: { _id: "photo-file-1" },
    },
    {
      key: "photo-2",
      status: "UPLOADED",
      requirement: { _id: "photo", required: true, weight: 5 },
      document: { _id: "photo-file-2" },
    },
    {
      key: "optional",
      status: "OPTIONAL",
      requirement: { _id: "optional", required: false, weight: 90 },
      document: null,
    },
  ]);

  assert.equal(summary.requiredCount, 2);
  assert.equal(summary.completedRequiredCount, 1);
  assert.equal(summary.maximumRequiredPoints, 20);
  assert.equal(summary.missingRequiredPoints, 15);
  assert.equal(summary.documentCompletenessPercentage, 50);
  assert.equal(summary.canSubmit, true);
});

test("legacy OCR failures do not turn an ordinary uploaded file into a review blocker", () => {
  const summary = getApplicationReviewSummary([
    {
      status: "UPLOADED",
      requirement: { name: "Passport", required: true },
      document: {
        _id: "uploaded-passport",
        ocrStatus: "OCR_FAILED",
        automatedVerificationStatus: "FAILED",
      },
    },
  ]);

  assert.equal(summary.canSubmit, true);
  assert.deepEqual(summary.missingRequiredItems, []);
  assert.deepEqual(summary.manualReviewItems, []);
});

test("review checklist excludes unselected employment subcategories", () => {
  const sections = getApplicationReviewSections({
    documentGroups: {
      employment: {
        employee: [
          { _id: "salary", name: "Salary Slip", required: true },
        ],
        company: [
          { _id: "registration", name: "Business Registration", required: true },
        ],
        businessOwner: [
          { _id: "patent", name: "Patent", required: true },
        ],
      },
    },
    employmentTypes: ["employee"],
  });
  const employment = sections.find((section) => section.key === "employment");

  assert.deepEqual(
    employment.subcategories.map((subcategory) => subcategory.key),
    ["employee"],
  );
  assert.equal(
    getApplicationReviewSummary(employment.subcategories.flatMap(({ items }) => items))
      .missingRequiredItems[0].requirement.name,
    "Salary Slip",
  );
});

test("review sections follow applicable categories and selected employment types", () => {
  const passport = { _id: "passport-1", fileName: "passport.pdf" };
  const employeeDoc = { _id: "employee-1", fileName: "employment.pdf" };
  const familyDoc = { _id: "family-1", fileName: "birth-certificate.pdf" };
  const extraDoc = { _id: "extra-1", fileName: "supporting.pdf" };
  const sections = getApplicationReviewSections({
    documentGroups: {
      personal: [{ _id: "passport", name: "Passport", required: true }],
      employment: {
        employee: [{ _id: "employee", name: "Employment letter", required: true }],
        company: [{ _id: "company", name: "Company registration", required: true }],
        businessOwner: [
          { _id: "business", name: "Business license", required: true },
        ],
      },
      family: [{ _id: "family", name: "Birth certificate", required: false }],
      other: [{ _id: "other", name: "Other proof", required: false }],
    },
    fileStates: {
      passport: { documents: [passport] },
      employee: { documents: [employeeDoc] },
      family: { documents: [familyDoc] },
      other: {},
    },
    employmentTypes: ["employee", "company"],
    additionalDocuments: [
      { id: "additional-1", name: "Supporting paper", document: extraDoc },
    ],
  });

  assert.deepEqual(sections.map(({ key }) => key), [
    "personal",
    "employment",
    "family",
    "other",
  ]);
  assert.deepEqual(
    sections[1].subcategories.map(({ key }) => key),
    ["employee", "company"],
  );
  assert.deepEqual(
    sections[3].items.map((item) => item.document?._id || item.status),
    ["OPTIONAL", "extra-1"],
  );
});

test("uploaded review sections omit unuploaded documents and empty categories", () => {
  const uploadedItem = {
    key: "passport-1",
    status: "UPLOADED",
    requirement: { name: "Passport", required: true },
    document: { _id: "passport-1" },
  };
  const missingItem = {
    key: "missing-marriage",
    status: "MISSING",
    requirement: { name: "Marriage certificate", required: true },
    document: null,
  };
  const sections = [
    { key: "personal", items: [uploadedItem, missingItem] },
    {
      key: "employment",
      subcategories: [
        { key: "employee", items: [missingItem] },
        { key: "company", items: [uploadedItem] },
      ],
    },
    { key: "family", items: [missingItem] },
    { key: "other", items: [] },
  ];

  const visibleSections = getUploadedDocumentReviewSections(sections);

  assert.deepEqual(
    visibleSections.map((section) => section.key),
    ["personal", "employment"],
  );
  assert.deepEqual(
    visibleSections[0].items.map((item) => item.document._id),
    ["passport-1"],
  );
  assert.deepEqual(
    visibleSections[1].subcategories.map(({ key, items }) => ({
      key,
      documentId: items[0].document._id,
    })),
    [{ key: "company", documentId: "passport-1" }],
  );
  assert.equal(
    getApplicationReviewSummary([
      ...sections[0].items,
      ...sections[1].subcategories.flatMap(({ items }) => items),
      ...sections[2].items,
    ]).documentsComplete,
    false,
  );
});
