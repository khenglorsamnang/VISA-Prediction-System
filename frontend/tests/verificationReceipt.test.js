import assert from "node:assert/strict";
import test from "node:test";

import { isAvailableVerifiedReceipt } from "../src/utils/verificationReceipt.js";

const verified = {
  role: "STAFF",
  receiptNumber: "GE-RECEIPT-1",
  receiptIsCurrent: true,
  applicationStatus: "VERIFIED",
  finalStatus: "VERIFIED",
};

test("only authorized staff can access a current verified receipt", () => {
  assert.equal(isAvailableVerifiedReceipt(verified), true);
  assert.equal(
    isAvailableVerifiedReceipt({ ...verified, role: "CUSTOMER" }),
    false,
  );
});

test("pending, review, rejected, and stale applications have no receipt actions", () => {
  for (const status of [
    "SUBMITTED",
    "PENDING",
    "INSUFFICIENT_DATA",
    "NEEDS_REVIEW",
    "REJECTED",
  ]) {
    assert.equal(
      isAvailableVerifiedReceipt({
        ...verified,
        applicationStatus: status,
        finalStatus: status,
      }),
      false,
    );
  }
  assert.equal(
    isAvailableVerifiedReceipt({ ...verified, receiptIsCurrent: false }),
    false,
  );
});
