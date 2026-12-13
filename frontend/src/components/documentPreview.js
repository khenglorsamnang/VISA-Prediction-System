import { getDocumentPreviewKind } from "./requirementSelection.js";
import { isBankStatementRequirement } from "../utils/documentProcessingPolicy.js";

const MIN_PREVIEW_ZOOM = 50;
const MAX_PREVIEW_ZOOM = 200;
const PREVIEW_ZOOM_STEP = 20;

export function getDocumentUploadPreviewItems(
  pendingFiles = [],
  documents = [],
) {
  return [
    ...pendingFiles.map((pending) => ({
      key: pending.id,
      file: pending.file,
      status: pending.uploadStatus || "READY_TO_UPLOAD",
      replaceDocumentId: pending.replaceDocumentId,
      pending,
    })),
    ...documents.map((document) => ({
      key: `saved-${document._id}`,
      document,
      status: "UPLOADED",
    })),
  ];
}

export function getDocumentReviewItems(requirements = [], fileStates = {}) {
  return requirements.flatMap((requirement) => {
    const fileState = fileStates[requirement._id] || {};
    const records = Array.isArray(fileState.documents)
      ? fileState.documents
      : fileState.documentId
        ? [
            {
              _id: fileState.documentId,
              fileName: fileState.fileName,
              size: fileState.size,
              mimeType: fileState.mimeType,
              ocrStatus: fileState.ocrStatus,
              status: fileState.status,
            },
          ]
        : [];
    const documents = records.filter(
      (document) =>
        Boolean(document?._id || document?.documentId) &&
        !["DELETED", "REPLACED"].includes(
          String(document.status || "").toUpperCase(),
        ),
    );

    if (documents.length) {
      return documents.map((document) => ({
        key: `${requirement._id}-${document._id || document.documentId}`,
        requirement,
        document,
        status: "UPLOADED",
      }));
    }

    const status = requirement.required ? "MISSING" : "OPTIONAL";
    return [
      {
        key: `${status.toLowerCase()}-${requirement._id}`,
        requirement,
        document: null,
        status,
      },
    ];
  });
}

export function getApplicationReviewSections({
  documentGroups = {},
  fileStates = {},
  employmentTypes = [],
  additionalDocuments = [],
} = {}) {
  const reviewItems = (requirements = []) =>
    getDocumentReviewItems(requirements, fileStates);
  const employmentSubcategories = employmentTypes.map((key) => ({
    key,
    items: reviewItems(documentGroups.employment?.[key] || []),
  }));
  const otherDocuments = additionalDocuments
    .filter((item) => item.document?._id)
    .map((item) => ({
      key: `additional-${item.id}`,
      documentName: item.name.trim() || "Additional document",
      document: item.document,
      status: "UPLOADED",
    }));

  return [
    { key: "personal", items: reviewItems(documentGroups.personal) },
    { key: "employment", subcategories: employmentSubcategories },
    { key: "family", items: reviewItems(documentGroups.family) },
    {
      key: "other",
      items: [...reviewItems(documentGroups.other), ...otherDocuments],
    },
  ];
}

export function getUploadedDocumentReviewSections(sections = []) {
  const isUploaded = (item) =>
    item?.status === "UPLOADED" && Boolean(item.document?._id);

  return sections.flatMap((section) => {
    if (Array.isArray(section.subcategories)) {
      const subcategories = section.subcategories
        .map((subcategory) => ({
          ...subcategory,
          items: subcategory.items.filter(isUploaded),
        }))
        .filter((subcategory) => subcategory.items.length > 0);

      return subcategories.length ? [{ ...section, subcategories }] : [];
    }

    const items = (section.items || []).filter(isUploaded);
    return items.length ? [{ ...section, items }] : [];
  });
}

export function getApplicationReviewSummary(reviewItems = []) {
  const uploadedItems = reviewItems.filter(
    (item) => item.status === "UPLOADED" && Boolean(item.document?._id),
  );
  const requiredById = new Map();
  reviewItems.forEach((item, index) => {
    if (!item.requirement?.required) return;
    const requirementId = String(
      item.requirement._id || item.requirement.requirementId || item.key || index,
    );
    const current = requiredById.get(requirementId);
    if (!current || item.status === "UPLOADED") {
      requiredById.set(requirementId, item);
    }
  });
  const requiredItems = [...requiredById.values()];
  const missingRequiredItems = requiredItems.filter(
    (item) => item.status !== "UPLOADED" || !item.document?._id,
  );
  const pointsFor = (item) => {
    const value = Number(
      item.requirement?.maximumEarnedPoints ??
        item.requirement?.weight ??
        item.requirement?.points ??
        0,
    );
    return Number.isFinite(value) && value > 0 ? value : 0;
  };
  const maximumRequiredPoints = requiredItems.reduce(
    (total, item) => total + pointsFor(item),
    0,
  );
  const missingRequiredPoints = missingRequiredItems.reduce(
    (total, item) => total + pointsFor(item),
    0,
  );
  const manualReviewStatuses = new Set([
    "INSUFFICIENT_DATA",
    "MANUAL_REVIEW",
    "NEEDS_REVIEW",
    "SUSPICIOUS",
  ]);
  const manualOcrStatuses = new Set(["OCR_FAILED", "OCR_PARTIAL"]);
  const manualReviewItems = uploadedItems.filter((item) => {
    if (!isBankStatementRequirement(item.requirement, item.document)) {
      return false;
    }
    const verificationStatus = String(
      item.document.automatedVerificationStatus ||
        item.document.automatedVerification?.status ||
        item.document.verificationStatus ||
        "",
    ).toUpperCase();
    const ocrStatus = String(item.document.ocrStatus || "").toUpperCase();
    return (
      manualReviewStatuses.has(verificationStatus) ||
      manualOcrStatuses.has(ocrStatus)
    );
  });

  return {
    uploadedCount: uploadedItems.length,
    requiredCount: requiredItems.length,
    completedRequiredCount: requiredItems.length - missingRequiredItems.length,
    missingRequiredItems,
    maximumRequiredPoints,
    missingRequiredPoints,
    documentCompletenessPercentage: requiredItems.length
      ? Math.round(
          (100 * (requiredItems.length - missingRequiredItems.length)) /
            requiredItems.length,
        )
      : 100,
    manualReviewItems,
    documentsComplete: missingRequiredItems.length === 0,
    canSubmit: true,
  };
}

function formatFileSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function getSelectedFilePreviewDetails(file, replaceDocumentId = "") {
  if (!file) return null;

  const fileName = String(file.name || file.fileName || "Selected file");
  const extension = fileName.includes(".")
    ? fileName.split(".").pop().toUpperCase()
    : "";
  const fileType =
    extension ||
    String(file.type || file.mimeType || "Unknown")
      .split("/")
      .pop()
      .toUpperCase();

  return {
    fileName,
    fileSize: Number(file.size) || 0,
    fileSizeLabel: formatFileSize(Number(file.size) || 0),
    fileType,
    previewKind: getDocumentPreviewKind({
      fileName,
      mimeType: file.type || file.mimeType,
    }),
    isReplacement: Boolean(replaceDocumentId),
  };
}

export function getPdfThumbnailScale(
  pageWidth,
  pageHeight,
  containerWidth,
  containerHeight,
) {
  if (
    ![pageWidth, pageHeight, containerWidth, containerHeight].every(
      (value) => Number.isFinite(value) && value > 0,
    )
  ) {
    return 0;
  }
  return Math.min(containerWidth / pageWidth, containerHeight / pageHeight);
}

export function getPdfPreviewScale(
  pageWidth,
  pageHeight,
  containerWidth,
  containerHeight,
  fitMode = "page",
  zoom = 100,
) {
  if (
    ![pageWidth, pageHeight, containerWidth, containerHeight].every(
      (value) => Number.isFinite(value) && value > 0,
    )
  ) {
    return 0;
  }
  const widthScale = containerWidth / pageWidth;
  const fitScale =
    fitMode === "width"
      ? widthScale
      : Math.min(widthScale, containerHeight / pageHeight);
  const safeZoom = Number.isFinite(zoom)
    ? Math.max(MIN_PREVIEW_ZOOM, Math.min(MAX_PREVIEW_ZOOM, zoom))
    : 100;
  return fitScale * (safeZoom / 100);
}

export function cleanupPdfThumbnailResources({ loadingTask, renderTask } = {}) {
  if (typeof renderTask?.cancel === "function") {
    renderTask.cancel();
  }
  if (typeof loadingTask?.destroy === "function") {
    return loadingTask.destroy();
  }
  return undefined;
}

export function stepPdfPage(page, direction, totalPages = 0) {
  const currentPage = Number.isFinite(page) ? Math.floor(page) : 1;
  const pageStep = Number.isFinite(direction) ? Math.trunc(direction) : 0;
  const safePage = Math.max(1, currentPage + pageStep);
  return Number.isFinite(totalPages) && totalPages > 0
    ? Math.min(Math.floor(totalPages), safePage)
    : safePage;
}

export function stepPdfZoom(zoom, direction) {
  const currentZoom = Number.isFinite(zoom) ? zoom : 100;
  const zoomDirection = Number.isFinite(direction) ? Math.sign(direction) : 0;
  return Math.max(
    MIN_PREVIEW_ZOOM,
    Math.min(MAX_PREVIEW_ZOOM, currentZoom + zoomDirection * PREVIEW_ZOOM_STEP),
  );
}
