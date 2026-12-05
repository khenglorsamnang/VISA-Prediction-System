export const SOURCE_REVIEW_FILTERS = [
  ["all", "All", "all"],
  ["money-in", "Money In", "moneyIn"],
  ["money-out", "Money Out", "moneyOut"],
  ["balance", "Balance", "balance"],
];

const SOURCE_REVIEW_FLAG_LABELS = {
  MONEY_IN_THRESHOLD: "Money In",
  MONEY_OUT_THRESHOLD: "Money Out",
  TRANSACTION_BALANCE_BELOW_MINIMUM: "Balance",
  LARGE_DEPOSIT_SOURCE_REVIEW: "Large deposit source review",
  RECENT_LARGE_DEPOSIT: "Recent large deposit",
  TRANSFER_REVIEW: "Transfer review",
  RAPID_FUNDS_OUTFLOW: "Rapid funds outflow",
  FREQUENT_UNEXPLAINED_DEPOSITS: "Frequent unexplained deposits",
  MISSING_COUNTERPARTY: "Missing counterparty",
  HISTORICAL_PATTERN_DEVIATION: "Historical pattern deviation",
  TRANSACTION_CURRENCY_MISMATCH: "Currency mismatch",
};

const isFiniteAmount = (value) =>
  (typeof value === "number" ||
    (typeof value === "string" && value.trim() !== "")) &&
  Number.isFinite(Number(value));

function configuredThreshold(value) {
  if (!isFiniteAmount(value) || Number(value) < 0) return null;
  return Number(value);
}

export function sourceReviewThresholdsFromVisaConfiguration(requirements = {}) {
  const sources = requirements.thresholdSources || {};
  return {
    moneyInThresholdUsd:
      sources.moneyIn === "VISA_CONFIGURATION"
        ? configuredThreshold(requirements.moneyInFlagThresholdUsd)
        : null,
    moneyOutThresholdUsd:
      sources.moneyOut === "VISA_CONFIGURATION"
        ? configuredThreshold(requirements.moneyOutFlagThresholdUsd)
        : null,
    lowBalanceThresholdUsd:
      sources.lowBalance === "VISA_CONFIGURATION"
        ? configuredThreshold(requirements.lowBalanceThresholdUsd)
        : null,
  };
}

function amountInUsd(value, currency, exchangeRatesToUsd, fallbackCurrency) {
  if (!isFiniteAmount(value)) return null;
  const code = String(currency || fallbackCurrency || "USD").toUpperCase();
  const rate = code === "USD" ? 1 : Number(exchangeRatesToUsd[code]);
  return Number.isFinite(rate) && rate > 0 ? Number(value) * rate : null;
}

function transactionAmount(transaction, direction) {
  const key = direction === "credit" ? "moneyInAmount" : "moneyOutAmount";
  if (Object.prototype.hasOwnProperty.call(transaction, key)) {
    return transaction[key];
  }
  return transaction.direction === direction ? transaction.amount : null;
}

export function getSourceReviewTransactionFlags(
  transaction,
  thresholds = {},
  exchangeRatesToUsd = { USD: 1 },
  fallbackCurrency = "USD",
) {
  const flags = [];
  const supportedTypes = new Set([
    "MONEY_IN_THRESHOLD",
    "MONEY_OUT_THRESHOLD",
    "TRANSACTION_BALANCE_BELOW_MINIMUM",
  ]);
  const savedFlags = Array.isArray(transaction.transactionFlags)
    ? transaction.transactionFlags
    : [];
  for (const flag of savedFlags) {
    const type = flag.flagType || flag.code || flag.type;
    if (typeof type !== "string" || !supportedTypes.has(type)) {
      continue;
    }
    if (flags.some((existingFlag) => existingFlag.type === type)) {
      continue;
    }
    flags.push({
      type,
      label:
        SOURCE_REVIEW_FLAG_LABELS[type] ||
        type.toLowerCase().replaceAll("_", " "),
    });
  }
  return flags;
}

export function filterSourceReviewTransactions(
  transactions,
  filter,
  query = "",
  thresholds = {},
  exchangeRatesToUsd = { USD: 1 },
  fallbackCurrency = "USD",
) {
  const search = query.trim().toLowerCase();

  return transactions.filter((transaction) => {
    const matchesSearch =
      !search ||
      `${transaction.date || ""} ${transaction.description || ""} ${
        transaction.reference || transaction.referenceNumber || ""
      }`
        .toLowerCase()
        .includes(search);
    if (!matchesSearch) return false;

    const flags = getSourceReviewTransactionFlags(
      transaction,
      thresholds,
      exchangeRatesToUsd,
      fallbackCurrency,
    );
    if (filter === "all") return true;
    if (filter === "money-in")
      return flags.some((flag) => flag.type === "MONEY_IN_THRESHOLD");
    if (filter === "money-out")
      return flags.some((flag) => flag.type === "MONEY_OUT_THRESHOLD");
    if (filter === "balance")
      return flags.some(
        (flag) => flag.type === "TRANSACTION_BALANCE_BELOW_MINIMUM",
      );
    return false;
  });
}
