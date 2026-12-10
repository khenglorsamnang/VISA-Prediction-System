export function getChecklistDisplayStatus(item) {
  const documentIds = Array.isArray(item?.documentIds) ? item.documentIds : [];
  if (documentIds.length === 0) {
    return item?.status || "MISSING";
  }

  const requirement =
    `${item.requirementCode || ""} ${item.requirementName || ""}`
      .toLowerCase()
      .replace(/[\s-]+/g, "_");
  const isBankStatement =
    item.bankStatements?.length > 0 ||
    item.bankStatementRequirementChecks?.length > 0 ||
    requirement.includes("bank_statement");

  return isBankStatement ? "PENDING_REVIEW" : "PASS";
}
