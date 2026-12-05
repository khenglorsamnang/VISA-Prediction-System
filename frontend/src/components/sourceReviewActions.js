export function bankStatementScoresForDisplay(
  bankStatementAnalysis,
  confirmedBankScore,
) {
  const bankScore = bankStatementAnalysis?.bankStatementScore || {};
  const confirmedScore =
    confirmedBankScore || bankStatementAnalysis?.confirmedBankScore;
  const toFiniteNumber = (value) => {
    if (value === null || value === undefined || value === "") return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  };
  const maximum =
    toFiniteNumber(bankScore.maximum) ??
    toFiniteNumber(confirmedScore?.maximum) ??
    toFiniteNumber(bankScore.transactionReviewRequirements?.maximumBankScore);
  const calculatedPoints =
    bankScore.available === false ? null : toFiniteNumber(bankScore.points);
  const confirmedPoints =
    confirmedScore?.status === "CONFIRMED"
      ? toFiniteNumber(confirmedScore.points)
      : null;

  return {
    calculated: {
      points: calculatedPoints,
      maximum,
      status:
        calculatedPoints === null || maximum === null
          ? "UNAVAILABLE"
          : "CALCULATED",
    },
    confirmed: {
      points: confirmedPoints,
      maximum,
      status:
        confirmedPoints === null || maximum === null
          ? "NOT_YET_CONFIRMED"
          : "CONFIRMED",
    },
  };
}

export function withPendingSourceReviewResult(transaction, result) {
  return {
    ...transaction,
    status: result,
    reviewStatus:
      result === "CONFIRMED"
        ? "SOURCE_CONFIRMED"
        : result === "UNVERIFIED"
          ? "SOURCE_UNVERIFIED"
          : "PENDING_REVIEW",
    sourceDeduction: {
      ...transaction.sourceDeduction,
      status: "SAVING",
    },
    sourceReviewSaving: true,
  };
}

export function applySourceReviewResponse(analysis, updatedTransaction) {
  const updatedAnalysis = updatedTransaction?.bankStatementAnalysis;
  if (updatedAnalysis && typeof updatedAnalysis === "object") {
    return { ...analysis, ...updatedAnalysis };
  }

  const bankStatementScore = analysis?.bankStatementScore;
  const transactionReviews = bankStatementScore?.transactionReviews;
  if (!Array.isArray(transactionReviews)) return analysis;

  let updated = false;
  const nextTransactionReviews = transactionReviews.map((transaction) => {
    if (transaction.transactionIndex !== updatedTransaction.transactionIndex) {
      return transaction;
    }
    updated = true;
    return { ...transaction, ...updatedTransaction };
  });
  if (!updated) return analysis;

  return {
    ...analysis,
    bankStatementScore: {
      ...bankStatementScore,
      transactionReviews: nextTransactionReviews,
    },
  };
}

export function uniqueSourceReviewTransactions(transactions) {
  const grouped = new Map();
  for (const transaction of transactions || []) {
    const transactionId = String(transaction?.transactionId || "").trim();
    const identity = [
      transaction?.date,
      transaction?.amount,
      transaction?.currency,
      transaction?.direction,
      transaction?.description,
      transaction?.reference || transaction?.referenceNumber,
    ].map((value) => String(value ?? "")).join("|");
    const key = transactionId || `identity:${identity}`;
    const current = grouped.get(key);
    if (!current) {
      grouped.set(key, { ...transaction });
      continue;
    }
    const flags = new Map(
      (current.transactionFlags || []).map((flag) => [flag.flagType, flag]),
    );
    for (const flag of transaction.transactionFlags || []) {
      if (!flags.has(flag.flagType)) flags.set(flag.flagType, flag);
    }
    current.transactionFlags = [...flags.values()];
  }
  return [...grouped.values()];
}

export function sourceReviewProgressFromResponse(progress) {
  const isCount = (value) =>
    value !== undefined &&
    value !== null &&
    Number.isInteger(Number(value)) &&
    Number(value) >= 0;
  const count = (value) => (isCount(value) ? Number(value) : 0);
  const unresolvedTransactions = Array.isArray(progress?.unresolvedTransactions)
    ? progress.unresolvedTransactions
    : [];
  const available =
    progress !== null &&
    typeof progress === "object" &&
    typeof progress.verificationEligible === "boolean" &&
    ["total", "confirmed", "unverified"].every((key) =>
      isCount(progress[key]),
    ) &&
    Array.isArray(progress.unresolvedTransactions);
  const total = count(progress?.total);
  const confirmed = count(progress?.confirmed);
  const unverified = count(progress?.unverified);

  return {
    available,
    documentId: progress?.documentId,
    total,
    confirmed,
    unverified,
    unresolvedTransactions,
    verificationEligible: progress?.verificationEligible === true,
  };
}

export function canVerifyBankStatement(progress, { verificationBusy }) {
  return (
    progress?.available === true &&
    progress?.verificationEligible === true &&
    !verificationBusy
  );
}
