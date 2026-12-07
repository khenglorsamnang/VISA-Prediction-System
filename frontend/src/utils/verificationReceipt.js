export function isAvailableVerifiedReceipt({
  role,
  receiptNumber,
  receiptIsCurrent,
  applicationStatus,
  finalStatus,
}) {
  return (
    ["ADMIN", "STAFF"].includes(String(role || "").toUpperCase()) &&
    Boolean(receiptNumber) &&
    receiptIsCurrent === true &&
    String(applicationStatus || "").toUpperCase() === "VERIFIED" &&
    String(finalStatus || "").toUpperCase() === "VERIFIED"
  );
}
