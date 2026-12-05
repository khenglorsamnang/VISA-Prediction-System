import { isBankStatementRequirement } from "./documentProcessingPolicy.js";

function numericPoints(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function buildDocumentRequirementRows(
  requirementScores = [],
  documents = [],
  requirements = [],
) {
  const requirementsById = new Map(
    requirements.map((item) => [String(item.requirementId || item._id || ""), item]),
  );
  const activeDocuments = documents.filter(
    (item) => !["DELETED", "REPLACED"].includes(String(item.status || "").toUpperCase()),
  );

  return requirementScores.map((score) => {
    const requirementId = String(score.requirementId || "");
    const requirement = requirementsById.get(requirementId) || {};
    const requirementIds = new Set([
      requirementId,
      ...(score.alternativeRequirementIds || []).map(String),
    ]);
    const documentIds = new Set((score.documentIds || []).map(String));
    const applicantId = String(score.applicantId || requirement.applicantId || "");
    const attached = activeDocuments.filter(
      (item) =>
        (documentIds.has(String(item.documentId || item._id || "")) ||
          requirementIds.has(String(item.requirementId || ""))) &&
        (!applicantId || String(item.applicantId || "") === applicantId),
    );
    const bankStatement =
      isBankStatementRequirement(requirement) ||
      attached.some((item) => isBankStatementRequirement(item));
    const uploaded = attached.length > 0;
    const optional = score.optional === true || requirement.required === false;
    const normalizedStatus = String(score.status || "").toUpperCase();

    return {
      ...score,
      documents: attached,
      isBankStatement: bankStatement,
      status: !uploaded && optional
        ? "OPTIONAL"
        : bankStatement
          ? normalizedStatus === "NOT_UPLOADED"
            ? "MISSING"
            : normalizedStatus || (uploaded ? "PROCESSING" : "MISSING")
          : uploaded
              ? normalizedStatus === "VERIFIED"
                ? "VERIFIED"
                : "UPLOADED"
              : normalizedStatus === "OPTIONAL" || optional
                ? "OPTIONAL"
                : "MISSING",
      configuredPoints: numericPoints(score.configuredPoints),
      earnedPoints:
        bankStatement || uploaded ? numericPoints(score.earnedPoints) : 0,
    };
  });
}
