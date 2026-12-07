const VERIFIED_STATUSES = new Set(["VERIFIED", "PASS"]);
const MISSING_STATUSES = new Set(["MISSING", "NOT_UPLOADED"]);

export function buildReceiptVerificationSections(rows = []) {
  const verified = [];
  const missing = [];

  for (const row of Array.isArray(rows) ? rows : []) {
    const status = String(row?.status || "").toUpperCase();
    const hasUploadedDocuments =
      Array.isArray(row?.documents) && row.documents.length > 0;
    const isOptional =
      status === "OPTIONAL" || row?.optional === true || row?.required === false;

    if (VERIFIED_STATUSES.has(status) && hasUploadedDocuments) {
      verified.push(row);
    } else if (
      MISSING_STATUSES.has(status) &&
      !hasUploadedDocuments &&
      !isOptional
    ) {
      missing.push(row);
    }
  }

  const numberRows = (items) =>
    items.map((item, index) => ({ ...item, receiptNumber: index + 1 }));

  return {
    verify: numberRows(verified),
    missing: numberRows(missing),
  };
}
