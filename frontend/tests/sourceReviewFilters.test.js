import assert from "node:assert/strict";
import test from "node:test";
import {
  filterSourceReviewTransactions,
  getSourceReviewTransactionFlags,
  sourceReviewThresholdsFromVisaConfiguration,
  SOURCE_REVIEW_FILTERS,
} from "../src/components/sourceReviewFilters.js";

const currentVisaThresholds = {
  moneyInThresholdUsd: 2000,
  moneyOutThresholdUsd: 1000,
  lowBalanceThresholdUsd: 1000,
};

const otherVisaThresholds = {
  moneyInThresholdUsd: 2500,
  moneyOutThresholdUsd: 1500,
  lowBalanceThresholdUsd: 500,
};

const transactions = [
  {
    transactionIndex: 1,
    date: "2026-03-01",
    description: "Exact money-in threshold",
    direction: "credit",
    amount: 2000,
    currency: "USD",
    balance: 999.99,
    balanceCurrency: "USD",
    status: "PENDING_REVIEW",
    transactionFlags: [
      { flagType: "MONEY_IN_THRESHOLD" },
      { flagType: "TRANSACTION_BALANCE_BELOW_MINIMUM" },
    ],
  },
  {
    transactionIndex: 2,
    date: "2026-03-02",
    description: "Above money-in threshold",
    direction: "credit",
    amount: 2500,
    currency: "USD",
    balance: 1000,
    balanceCurrency: "USD",
    status: "CONFIRMED",
    transactionFlags: [{ flagType: "MONEY_IN_THRESHOLD" }],
  },
  {
    transactionIndex: 3,
    date: "2026-03-03",
    description: "Below money-in threshold",
    direction: "credit",
    amount: 1999.99,
    currency: "USD",
    balance: 1500,
    balanceCurrency: "USD",
    status: "PENDING_REVIEW",
  },
  {
    transactionIndex: 4,
    date: "2026-03-04",
    description: "Exact money-out threshold",
    direction: "debit",
    amount: 1000,
    currency: "USD",
    balance: 400,
    balanceCurrency: "USD",
    status: "UNVERIFIED",
    transactionFlags: [
      { flagType: "MONEY_OUT_THRESHOLD" },
      { flagType: "TRANSACTION_BALANCE_BELOW_MINIMUM" },
    ],
  },
  {
    transactionIndex: 5,
    date: "2026-03-05",
    description: "Above money-out threshold",
    direction: "debit",
    amount: 1500,
    currency: "USD",
    balance: 1000,
    balanceCurrency: "USD",
    status: "PENDING_REVIEW",
    transactionFlags: [{ flagType: "MONEY_OUT_THRESHOLD" }],
  },
  {
    transactionIndex: 6,
    date: "2026-03-06",
    description: "Below money-out threshold",
    direction: "debit",
    amount: 999.99,
    currency: "USD",
    balance: "invalid",
    status: "PENDING_REVIEW",
  },
  {
    transactionIndex: 7,
    date: "2026-03-07",
    description: "Exact balance threshold",
    direction: "debit",
    amount: 50,
    currency: "USD",
    balance: 1000,
    balanceCurrency: "USD",
    status: "PENDING_REVIEW",
  },
  {
    transactionIndex: 8,
    date: "2026-03-08",
    description: "Missing balance",
    direction: "credit",
    amount: 10,
    currency: "USD",
    balance: null,
    status: "PENDING_REVIEW",
  },
  {
    transactionIndex: 9,
    date: "2026-03-09",
    description: "Zero balance",
    direction: "debit",
    amount: 25,
    currency: "USD",
    balance: 0,
    balanceCurrency: "USD",
    status: "UNVERIFIED",
    transactionFlags: [{ flagType: "TRANSACTION_BALANCE_BELOW_MINIMUM" }],
  },
];

const usdRates = { USD: 1 };

function visibleIds(filter, thresholds, query = "", rows = transactions) {
  return filterSourceReviewTransactions(
    rows,
    filter,
    query,
    thresholds,
    usdRates,
    "USD",
  ).map(({ transactionIndex }) => transactionIndex);
}

test("Money In includes amounts at and above the configured USD threshold", () => {
  assert.deepEqual(
    visibleIds("money-in", currentVisaThresholds),
    [1, 2],
  );
});

test("Money Out includes amounts at and above the configured USD threshold", () => {
  assert.deepEqual(
    visibleIds("money-out", currentVisaThresholds),
    [4, 5],
  );
});

test("Balance includes only valid values strictly below its configured threshold", () => {
  assert.deepEqual(visibleIds("balance", currentVisaThresholds), [1, 4, 9]);
});

test("All includes every statement transaction while flag tabs require their own flags", () => {
  assert.deepEqual(
    visibleIds("all", currentVisaThresholds),
    transactions.map(({ transactionIndex }) => transactionIndex),
  );
  assert.deepEqual(
    visibleIds("all", currentVisaThresholds, "2026-03"),
    transactions.map(({ transactionIndex }) => transactionIndex),
  );
  assert.deepEqual(
    visibleIds("money-in", currentVisaThresholds, "exact money-in"),
    [1],
  );
  assert.deepEqual(
    SOURCE_REVIEW_FILTERS.map(([, label]) => label),
    ["All", "Money In", "Money Out", "Balance"],
  );
});

test("another VISA configuration filters with its own thresholds", () => {
  assert.deepEqual(visibleIds("money-in", otherVisaThresholds), [1, 2]);
  assert.deepEqual(visibleIds("money-out", otherVisaThresholds), [4, 5]);
  assert.deepEqual(visibleIds("balance", otherVisaThresholds), [1, 4, 9]);
});

test("shown counts equal the returned rows and filtering does not mutate transactions", () => {
  const original = structuredClone(transactions);
  const expectedCounts = {
    all: transactions.length,
    "money-in": 2,
    "money-out": 2,
    balance: 3,
  };
  for (const filter of ["all", "money-in", "money-out", "balance"]) {
    const visible = filterSourceReviewTransactions(
      transactions,
      filter,
      "",
      currentVisaThresholds,
      usdRates,
      "USD",
    );
    assert.equal(visible.length, expectedCounts[filter]);
  }
  assert.deepEqual(
    visibleIds("money-in", currentVisaThresholds, "no matching transaction"),
    [],
  );
  assert.deepEqual(transactions, original);
});

test("transaction amounts in other currencies are compared in USD", () => {
  const euroTransaction = {
    transactionIndex: 9,
    direction: "credit",
    amount: 1000,
    currency: "EUR",
    transactionFlags: [{ flagType: "MONEY_IN_THRESHOLD" }],
  };
  assert.deepEqual(
    filterSourceReviewTransactions(
      [euroTransaction],
      "money-in",
      "",
      currentVisaThresholds,
      { USD: 1, EUR: 2 },
      "USD",
    ),
    [euroTransaction],
  );
});

test("All retains activities without flags and flagged rows keep every applicable flag", () => {
  const rows = [
    {
      transactionIndex: 10,
      date: "2026-03-10",
      description: "Multiple threshold flags",
      moneyInAmount: 2500,
      moneyOutAmount: 1500,
      balance: 999,
      currency: "USD",
      transactionFlags: [
        { flagType: "MONEY_IN_THRESHOLD" },
        { flagType: "MONEY_OUT_THRESHOLD" },
        { flagType: "TRANSACTION_BALANCE_BELOW_MINIMUM" },
      ],
    },
    {
      transactionIndex: 11,
      date: "2026-03-11",
      description: "No threshold flags",
      moneyInAmount: 100,
      moneyOutAmount: 200,
      balance: 1000,
      currency: "USD",
    },
  ];

  assert.deepEqual(
    visibleIds("all", currentVisaThresholds, "", rows),
    [10, 11],
  );
  assert.deepEqual(
    getSourceReviewTransactionFlags(rows[0], currentVisaThresholds, usdRates),
    [
      { type: "MONEY_IN_THRESHOLD", label: "Money In" },
      { type: "MONEY_OUT_THRESHOLD", label: "Money Out" },
      { type: "TRANSACTION_BALANCE_BELOW_MINIMUM", label: "Balance" },
    ],
  );
  assert.deepEqual(
    getSourceReviewTransactionFlags(rows[1], currentVisaThresholds, usdRates),
    [],
  );
  for (const filter of ["money-in", "money-out", "balance"]) {
    assert.deepEqual(
      getSourceReviewTransactionFlags(rows[0], currentVisaThresholds, usdRates),
      [
        { type: "MONEY_IN_THRESHOLD", label: "Money In" },
        { type: "MONEY_OUT_THRESHOLD", label: "Money Out" },
        { type: "TRANSACTION_BALANCE_BELOW_MINIMUM", label: "Balance" },
      ],
    );
    assert.deepEqual(visibleIds(filter, currentVisaThresholds, "", rows), [10]);
  }
});

test("unflagged transactions appear only in All and Needs Review is not a filter", () => {
  const riskOnlyTransaction = {
    transactionIndex: 13,
    description: "Large recent deposit",
    amount: 500,
    currency: "USD",
    requiresStaffReview: true,
    status: "PENDING_REVIEW",
    transactionFlags: [],
    riskIndicators: [
      {
        code: "LARGE_DEPOSIT_SOURCE_REVIEW",
        reason: "Confirm the source of this deposit.",
      },
    ],
  };
  const unflaggedCandidate = {
    transactionIndex: 14,
    description: "Routine transaction",
    amount: 100,
    currency: "USD",
    requiresStaffReview: true,
    status: "PENDING_REVIEW",
  };

  assert.deepEqual(
    getSourceReviewTransactionFlags(
      riskOnlyTransaction,
      {},
      usdRates,
      "USD",
    ),
    [],
  );
  assert.deepEqual(
    visibleIds("all", {}, "", [riskOnlyTransaction, unflaggedCandidate]),
    [13, 14],
  );
  assert.deepEqual(
    visibleIds("needs-review", {}, "", [riskOnlyTransaction, unflaggedCandidate]),
    [],
  );
  assert.deepEqual(
    visibleIds("money-in", {}, "", [riskOnlyTransaction, unflaggedCandidate]),
    [],
  );
});

test("thresholds are read only from the active VISA configuration snapshot", () => {
  const activeVisaSnapshot = {
    moneyInFlagThresholdUsd: 1800,
    moneyOutFlagThresholdUsd: 900,
    lowBalanceThresholdUsd: 1200,
    thresholdSources: {
      moneyIn: "VISA_CONFIGURATION",
      moneyOut: "VISA_CONFIGURATION",
      lowBalance: "VISA_CONFIGURATION",
    },
  };
  const thresholds =
    sourceReviewThresholdsFromVisaConfiguration(activeVisaSnapshot);
  const transaction = {
    transactionIndex: 12,
    direction: "credit",
    amount: 1900,
    currency: "USD",
    balance: 1100,
    balanceCurrency: "USD",
    transactionFlags: [
      { flagType: "MONEY_IN_THRESHOLD" },
      { flagType: "TRANSACTION_BALANCE_BELOW_MINIMUM" },
    ],
  };

  assert.deepEqual(thresholds, {
    moneyInThresholdUsd: 1800,
    moneyOutThresholdUsd: 900,
    lowBalanceThresholdUsd: 1200,
  });
  assert.deepEqual(visibleIds("money-in", thresholds, "", [transaction]), [12]);
  assert.deepEqual(visibleIds("balance", thresholds, "", [transaction]), [12]);
  assert.deepEqual(
    sourceReviewThresholdsFromVisaConfiguration({
      ...activeVisaSnapshot,
      thresholdSources: {
        moneyIn: "SYSTEM_DEFAULT",
        moneyOut: "SYSTEM_DEFAULT",
        lowBalance: "SYSTEM_DEFAULT",
      },
    }),
    {
      moneyInThresholdUsd: null,
      moneyOutThresholdUsd: null,
      lowBalanceThresholdUsd: null,
    },
  );
});
