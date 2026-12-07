import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  applySourceReviewResponse,
  bankStatementScoresForDisplay,
  canVerifyBankStatement,
  sourceReviewProgressFromResponse,
  withPendingSourceReviewResult,
} from "../src/components/sourceReviewActions.js";

const bankPanelSource = readFileSync(
  new URL("../src/components/AbaBankPanel.jsx", import.meta.url),
  "utf8",
);

test("final verification is presented without a note field and success refreshes the report", () => {
  assert.doesNotMatch(bankPanelSource, /Source review progress/);
  assert.doesNotMatch(bankPanelSource, /Final verification note/);
  assert.doesNotMatch(bankPanelSource, /Review progress is loading/);
  assert.match(bankPanelSource, /aria-label=\{t\("bankStatementVerification"\)\}/);
  assert.match(bankPanelSource, /reason: ""/);
  assert.match(bankPanelSource, /await onChange\(\)/);
  assert.match(
    bankPanelSource,
    /Bank Statement is verified, but application results could not be refreshed/,
  );
  assert.match(bankPanelSource, /applicationSummary: response\.applicationSummary/);
});

test("calculated and confirmed Bank Statement scores display independently", () => {
  const scores = bankStatementScoresForDisplay(
    { bankStatementScore: { points: 45, maximum: 45 } },
    { points: 44.5, maximum: 45, status: "CONFIRMED" },
  );

  assert.deepEqual(scores, {
    calculated: { points: 45, maximum: 45, status: "CALCULATED" },
    confirmed: { points: 44.5, maximum: 45, status: "CONFIRMED" },
  });
});

test("calculated Bank Statement score remains visible before confirmation", () => {
  const scores = bankStatementScoresForDisplay(
    { bankStatementScore: { points: 45, maximum: 45, available: true } },
    { points: null, maximum: 45, status: "NOT_YET_CONFIRMED" },
  );

  assert.deepEqual(scores, {
    calculated: { points: 45, maximum: 45, status: "CALCULATED" },
    confirmed: {
      points: null,
      maximum: 45,
      status: "NOT_YET_CONFIRMED",
    },
  });
});

test("an unavailable Bank Statement score is not displayed as zero", () => {
  const scores = bankStatementScoresForDisplay(
    { bankStatementScore: { points: null, maximum: 45, available: false } },
    null,
  );

  assert.deepEqual(scores, {
    calculated: { points: null, maximum: 45, status: "UNAVAILABLE" },
    confirmed: {
      points: null,
      maximum: 45,
      status: "NOT_YET_CONFIRMED",
    },
  });
});

test("pending source-review updates show the decision without changing calculated points", () => {
  const transaction = {
    transactionIndex: 4,
    status: "PENDING_REVIEW",
    sourceDeduction: { points: 0, status: "PENDING_REVIEW" },
  };

  const confirmed = withPendingSourceReviewResult(transaction, "CONFIRMED");
  assert.equal(confirmed.status, "CONFIRMED");
  assert.equal(confirmed.sourceDeduction.points, 0);
  assert.equal(confirmed.sourceReviewSaving, true);

  const unverified = withPendingSourceReviewResult(transaction, "UNVERIFIED");
  assert.equal(unverified.status, "UNVERIFIED");
  assert.equal(unverified.sourceDeduction.points, 0);
  assert.equal(unverified.sourceReviewSaving, true);
  assert.equal(transaction.status, "PENDING_REVIEW");
});

test("server responses replace only the selected transaction in the analysis", () => {
  const first = { transactionIndex: 0, status: "PENDING_REVIEW" };
  const second = { transactionIndex: 1, status: "PENDING_REVIEW" };
  const analysis = {
    bankStatementScore: {
      points: 45,
      components: {
        transaction_history: { points: 9, maximum: 9 },
      },
      transactionReviews: [first, second],
    },
  };

  const updated = applySourceReviewResponse(analysis, {
    transactionIndex: 1,
    status: "UNVERIFIED",
    sourceDeduction: {
      points: 0,
      requestedPoints: 0.5,
      status: "PENDING_FINAL_VERIFICATION",
    },
    pendingFinalVerification: true,
  });

  assert.equal(updated.bankStatementScore.transactionReviews[0], first);
  assert.deepEqual(updated.bankStatementScore.transactionReviews[1], {
    transactionIndex: 1,
    status: "UNVERIFIED",
    sourceDeduction: {
      points: 0,
      requestedPoints: 0.5,
      status: "PENDING_FINAL_VERIFICATION",
    },
    pendingFinalVerification: true,
  });
  assert.equal(updated.bankStatementScore.points, 45);
  assert.equal(
    updated.bankStatementScore.components.transaction_history.points,
    9,
  );
  assert.equal(analysis.bankStatementScore.transactionReviews[1], second);
});

test("server score responses replace the total, component, and transaction scores", () => {
  const analysis = {
    bankStatementScore: {
      points: 45,
      components: {
        transaction_history: { points: 9, maximum: 9 },
      },
      transactionReviews: [{ transactionIndex: 0, status: "PENDING_REVIEW" }],
    },
    computedBankScore: { points: 45, maximum: 45 },
    confirmedBankScore: { points: null, maximum: 45, status: "NOT_YET_CONFIRMED" },
  };
  const response = {
    bankStatementAnalysis: {
      bankStatementScore: {
        points: 44.5,
        components: {
          transaction_history: { points: 8.5, maximum: 9 },
        },
        transactionReviews: [
          {
            transactionIndex: 0,
            status: "UNVERIFIED",
            sourceDeduction: { points: 0.5, status: "APPLIED" },
          },
        ],
      },
      computedBankScore: { points: 44.5, maximum: 45 },
      confirmedBankScore: {
        points: null,
        maximum: 45,
        status: "NOT_YET_CONFIRMED",
      },
    },
  };

  const updated = applySourceReviewResponse(analysis, response);

  assert.equal(updated.bankStatementScore.points, 44.5);
  assert.equal(
    updated.bankStatementScore.components.transaction_history.points,
    8.5,
  );
  assert.equal(updated.computedBankScore.points, 44.5);
  assert.equal(
    updated.bankStatementScore.transactionReviews[0].sourceDeduction.points,
    0.5,
  );
});

test("three confirmed and two unverified decisions allow verification without a note gate", () => {
  const progress = sourceReviewProgressFromResponse({
    documentId: "statement-1",
    total: 5,
    confirmed: 3,
    unverified: 2,
    pending: 0,
    remaining: 0,
    completionPercentage: 100,
    verificationEligible: true,
  });

  assert.deepEqual(progress, {
    available: true,
    documentId: "statement-1",
    total: 5,
    confirmed: 3,
    unverified: 2,
    pending: 0,
    remaining: 0,
    completionPercentage: 100,
    verificationEligible: true,
  });
  assert.equal(
    canVerifyBankStatement(progress, { verificationBusy: false }),
    true,
  );
  assert.equal(
    canVerifyBankStatement(progress, { verificationBusy: true }),
    false,
  );
});

test("backend verification blockers prevent finalization despite completed source review", () => {
  const progress = sourceReviewProgressFromResponse({
    total: 5,
    confirmed: 3,
    unverified: 2,
    pending: 0,
    remaining: 0,
    completionPercentage: 100,
    verificationEligible: false,
  });

  assert.equal(
    canVerifyBankStatement(progress, { verificationBusy: false }),
    false,
  );
});

test("verification stays disabled until authoritative progress is available", () => {
  const progress = sourceReviewProgressFromResponse(null);

  assert.equal(progress.available, false);
  assert.equal(
    canVerifyBankStatement(progress, { verificationBusy: false }),
    false,
  );
});

test("a genuinely pending flagged transaction prevents final verification", () => {
  const progress = sourceReviewProgressFromResponse({
    total: 218,
    confirmed: 186,
    unverified: 31,
    pending: 1,
    remaining: 1,
    completionPercentage: 99.54,
    verificationEligible: false,
  });

  assert.equal(
    canVerifyBankStatement(progress, { verificationBusy: false }),
    false,
  );
});
