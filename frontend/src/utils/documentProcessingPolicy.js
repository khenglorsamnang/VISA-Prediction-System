const BANK_STATEMENT_CODES = new Set([
  "bank_statement",
  "bank_statements",
  "bank_statement_3_month",
  "bank_statement_3_months",
  "3_month_bank_statement",
  "3_months_bank_statement",
  "three_month_bank_statement",
  "three_months_bank_statement",
]);

function normalizeCode(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function isBankStatementRequirement(requirement = {}, document = {}) {
  if ([requirement.qualityScorer, document.qualityScorer].some(
    (value) => String(value || "").trim().toUpperCase() === "ABA_STATEMENT_V1",
  )) {
    return true;
  }
  return [
    requirement.documentType,
    requirement.code,
    requirement.requirementCode,
    document.documentType,
    document.requirementCode,
  ].some((value) => BANK_STATEMENT_CODES.has(normalizeCode(value))) ||
    Boolean(document.bankStatementAnalysis || document.abaStatementAnalysis);
}
