import { getRequirementUploadStatus } from "./requirementSelection.js";

const isCurrentDocument = (document) =>
  Boolean(document?._id || document?.documentId) &&
  !["DELETED", "REPLACED"].includes(
    String(document?.status || "").toUpperCase(),
  );

export function getChecklistRequirementDocuments(documents, requirementId) {
  const expectedId = String(requirementId || "");
  return (Array.isArray(documents) ? documents : []).filter((document) => {
    const documentRequirementId = String(
      document?.requirementId || document?.requirement || "",
    );
    return (
      isCurrentDocument(document) && documentRequirementId === expectedId
    );
  });
}

export function getVisaDocumentChecklistSummary(requirements, documents) {
  const requiredRequirements = (Array.isArray(requirements) ? requirements : [])
    .filter((requirement) => requirement.required);
  const currentDocuments = (Array.isArray(documents) ? documents : []).filter(
    isCurrentDocument,
  );
  const uploadedRequiredCount = requiredRequirements.filter((requirement) => {
    const requirementId = requirement.requirementId || requirement._id;
    return (
      getRequirementUploadStatus({
        documents: getChecklistRequirementDocuments(
          currentDocuments,
          requirementId,
        ),
      }) === "UPLOADED"
    );
  }).length;
  const totalRequiredCount = requiredRequirements.length;

  return {
    uploadedDocumentCount: currentDocuments.length,
    totalRequiredCount,
    uploadedRequiredCount,
    missingRequiredCount: totalRequiredCount - uploadedRequiredCount,
    completeness: totalRequiredCount
      ? Math.round((uploadedRequiredCount / totalRequiredCount) * 100)
      : 0,
  };
}
