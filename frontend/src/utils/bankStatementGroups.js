export function getBankStatementDocumentDetails(document, applicantName = "") {
  const analysis = document.bankStatementAnalysis || {};
  const extractedFields = document.extractedFields || {};
  const accountHolderName =
    analysis.accountInformation?.accountHolderName ||
    extractedFields.accountHolderName ||
    extractedFields.account_holder_name ||
    "Not extracted";
  const statementStart =
    analysis.statementPeriod?.startDate ||
    analysis.statementStartDate ||
    extractedFields.statementPeriod?.startDate ||
    extractedFields.statementStartDate;
  const statementEnd =
    analysis.statementPeriod?.endDate ||
    analysis.statementEndDate ||
    extractedFields.statementPeriod?.endDate ||
    extractedFields.statementEndDate;
  const statementPeriod =
    statementStart && statementEnd
      ? `${statementStart} – ${statementEnd}`
      : statementStart || statementEnd || "Unavailable";

  return {
    applicantName: applicantName || "Unavailable",
    accountHolderName,
    statementPeriod,
    ocrStatus: String(
      document.ocrStatus ||
        (document.ocrCompleted ? "OCR_COMPLETED" : document.workflowStatus) ||
        "UPLOADED",
    ).toUpperCase(),
  };
}

export function groupVerificationDocuments(documents, bankStatementGroups) {
  const documentsById = new Map(
    documents.map((document) => [String(document.documentId), document]),
  );
  const groupedDocumentIds = new Set();
  const groups = bankStatementGroups.map((group) => {
    const groupDocuments = [];
    for (const documentId of new Set(group.documentIds || [])) {
      const document = documentsById.get(String(documentId));
      if (!document) continue;
      groupedDocumentIds.add(String(documentId));
      groupDocuments.push(document);
    }
    return { ...group, documents: groupDocuments };
  });

  return {
    groups,
    ungroupedDocuments: documents.filter(
      (document) => !groupedDocumentIds.has(String(document.documentId)),
    ),
  };
}
