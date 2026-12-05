import { useEffect, useRef, useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  ChevronLeft,
  ChevronRight,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { api } from "../pages/pageUtils";
import {
  filterSourceReviewTransactions,
  getSourceReviewTransactionFlags,
  sourceReviewThresholdsFromVisaConfiguration,
  SOURCE_REVIEW_FILTERS,
} from "./sourceReviewFilters";
import {
  applySourceReviewResponse,
  bankStatementScoresForDisplay,
  canVerifyBankStatement,
  sourceReviewProgressFromResponse,
  withPendingSourceReviewResult,
} from "./sourceReviewActions";
import "./Integration.css";

const money = (value, currency = "USD") =>
  value == null
    ? "—"
    : new Intl.NumberFormat("en-US", { style: "currency", currency }).format(
        Number(value) / 100,
      );
const chartAmount = (value) => {
  const amount = Number(value) / 100;
  return Math.abs(amount) >= 1000
    ? `${new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(amount / 1000)}k`
    : new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(
        amount,
      );
};
const majorAmount = (value, currency) =>
  value == null
    ? "—"
    : new Intl.NumberFormat("en-US", { style: "currency", currency }).format(
        Number(value),
      );
const transactionReceiptDetails = (transaction) => {
  const description = String(transaction.description || "").trim();
  const title = (description.split(/\s+ORIGINAL AMOUNT\b/i)[0] || description)
    .replace(/^FUNDS\s+TRANSFERRED\b/i, "TRANSFER")
    .trim();
  const dateMatch = description.match(/\bON\s+([\s\S]*?)(?=\s+REMARK\s*:|$)/i);
  return {
    title,
    transactionDate:
      dateMatch?.[1]?.trim() || transaction.date || "Unavailable",
  };
};
const shouldDisplaySourceReviewStatus = (status, hasFlags) =>
  status !== "NOT_IN_REVIEW_QUEUE" && (hasFlags || status !== "PENDING_REVIEW");

function panelDataFromResponse(response) {
  return {
    ...response.analysis,
    status: response.status ?? response.analysis?.reviewStatus,
    awardedPoints: response.awardedPoints,
    applicationSummary: response.applicationSummary,
    staffReviewStatus:
      response.staffReviewStatus ?? response.analysis?.staffReviewStatus,
    documentReviewStatus:
      response.documentReviewStatus ??
      response.analysis?.documentReviewStatus,
    financialEvidenceStatus:
      response.financialEvidenceStatus ??
      response.analysis?.financialEvidenceStatus,
    confirmedBankScore: response.confirmedBankScore,
    bankStatementAnalysis: response.bankStatementAnalysis,
    verificationBlockers: response.verificationBlockers || [],
    reviewerId: response.reviewerId,
    reviewedAt: response.reviewedAt,
    reviewNote: response.reviewNote,
    manualReviewHistory: response.manualReviewHistory || [],
    transactionSourceReviewRevision:
      response.transactionSourceReviewRevision ?? 0,
    bankStatementScoreRevision: response.bankStatementScoreRevision ?? 0,
    sourceReviewProgress: response.sourceReviewProgress,
    sourceReviewCounts: response.sourceReviewCounts,
  };
}

export default function AbaBankPanel({ documentId, canManage, onChange }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [sourceReviewPage, setSourceReviewPage] = useState(0);
  const [sourceReviewFilter, setSourceReviewFilter] = useState("all");
  const [pendingSourceReviewResults, setPendingSourceReviewResults] = useState(
    {},
  );
  const [verificationBusy, setVerificationBusy] = useState(false);
  const [savedSourceReviewResults, setSavedSourceReviewResults] = useState({});
  const [expandedReviewRows, setExpandedReviewRows] = useState({});
  const [highlightedReviewTransaction, setHighlightedReviewTransaction] =
    useState(null);
  const [mappingInputs, setMappingInputs] = useState({});
  const [sourcePageImages, setSourcePageImages] = useState({});
  const sourceReviewTableRef = useRef(null);
  const sourceReviewQueueRef = useRef(null);
  const sourceReviewResultSaving = useRef(new Set());
  const sourceReviewSavedTimers = useRef(new Map());
  const base = `/bank-statements/documents/${documentId}/aba`;
  function applyResponse(response) {
    setData(panelDataFromResponse(response));
  }
  useEffect(() => {
    let active = true;
    setError("");
    api
      .get(base)
      .then((r) => {
        if (active) applyResponse(r.data);
      })
      .catch((e) => {
        if (active)
          setError(
            e.response?.data?.message ||
              "ABA analysis is not yet available. Complete document processing or retry.",
          );
      });
    return () => {
      active = false;
    };
  }, [base]);
  useEffect(() => {
    setPage(0);
    setSourceReviewPage(0);
    setSourceReviewFilter("all");
    setPendingSourceReviewResults({});
    setSavedSourceReviewResults({});
    setVerificationBusy(false);
    sourceReviewResultSaving.current.clear();
    sourceReviewSavedTimers.current.forEach(clearTimeout);
    sourceReviewSavedTimers.current.clear();
    setExpandedReviewRows({});
    setHighlightedReviewTransaction(null);
  }, [documentId]);
  const unresolvedHeaderPages = [
    ...new Set(
      (data?.reviewBlockers || [])
        .filter(
          (item) => item.code === "table_header" && Number.isInteger(item.page),
        )
        .map((item) => item.page),
    ),
  ];
  useEffect(() => {
    if (!unresolvedHeaderPages.length) {
      setSourcePageImages({});
      return undefined;
    }
    let active = true;
    const objectUrls = [];
    Promise.all(
      unresolvedHeaderPages.map(async (sourcePage) => {
        const response = await api.get(`${base}/page/${sourcePage}`, {
          responseType: "blob",
        });
        const url = URL.createObjectURL(response.data);
        objectUrls.push(url);
        return [sourcePage, url];
      }),
    )
      .then((pages) => {
        if (active) setSourcePageImages(Object.fromEntries(pages));
      })
      .catch((requestError) => {
        if (active) {
          setError(
            requestError.response?.data?.message ||
              "The source page could not be loaded for OCR review.",
          );
        }
      });
    return () => {
      active = false;
      objectUrls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [base, unresolvedHeaderPages.join(","), data?.analysisRevision]);
  useEffect(() => {
    setPage(0);
    setSourceReviewPage(0);
    setHighlightedReviewTransaction(null);
  }, [query]);
  const metrics = data?.metrics || {};
  const currency = data?.source?.currency || data?.statement?.currency || "USD";
  const rows = data?.transactions || [];
  const daily = data?.daily || [];
  const bankScore = data?.bankStatementAnalysis?.bankStatementScore || {};
  const scoreSummaries = bankStatementScoresForDisplay(
    data?.bankStatementAnalysis,
    data?.confirmedBankScore,
  );
  const reviewRequirements = bankScore.transactionReviewRequirements || {};
  const exchangeRatesToUsd = reviewRequirements.exchangeRatesToUsd || {
    USD: 1,
  };
  const sourceReviewFilterThresholds =
    sourceReviewThresholdsFromVisaConfiguration(reviewRequirements);
  const reviewableTransactions = (bankScore.transactionReviews || []).filter(
    (transaction) =>
      (transaction.transactionFlags || []).some((flag) =>
        [
          "MONEY_IN_THRESHOLD",
          "MONEY_OUT_THRESHOLD",
          "TRANSACTION_BALANCE_BELOW_MINIMUM",
        ].includes(flag.flagType),
      ),
  );
  const reviewableTransactionsByIndex = new Map(
    reviewableTransactions.map((transaction) => [
      transaction.transactionIndex,
      transaction,
    ]),
  );
  const reviewProgress = sourceReviewProgressFromResponse(
    data?.sourceReviewProgress,
  );
  const scoreFinalized =
    data?.reviewStatus === "VERIFIED" ||
    (data?.transactionSourceReviewRevision || 0) <=
      (data?.bankStatementScoreRevision || 0);
  const verificationBlockers = data?.verificationBlockers || [];
  const otherVerificationBlockers = [
    ...new Set(
      verificationBlockers.filter(
        (blocker) =>
          !String(blocker)
            .toLowerCase()
            .includes("source review is unresolved"),
      ),
    ),
  ];
  const thresholdFlagsForReview = (transaction) =>
    getSourceReviewTransactionFlags(
      transaction,
      sourceReviewFilterThresholds,
      exchangeRatesToUsd,
      currency,
    );
  const SOURCE_REVIEW_PAGE_SIZE = 20;
  const sourceReviewTransactions = rows.map((row, transactionIndex) => {
    const review = reviewableTransactionsByIndex.get(transactionIndex);
    const toMajorAmount = (value) => {
      if (value == null || !Number.isFinite(Number(value))) return null;
      const amount = Number(value) / 100;
      return Number.isFinite(amount) ? amount : null;
    };
    const moneyInAmount = toMajorAmount(row.money_in);
    const moneyOutAmount = toMajorAmount(row.money_out);
    const balance = toMajorAmount(row.balance);
    const direction =
      review?.direction ||
      (moneyInAmount != null && moneyInAmount !== 0
        ? "credit"
        : moneyOutAmount != null && moneyOutAmount !== 0
          ? "debit"
          : null);
    const transaction = {
      ...review,
      transactionIndex,
      sourceRowId: row.id,
      date: row.date || review?.date,
      description: row.description || review?.description,
      reference: row.reference || review?.reference,
      page: row.page || review?.page,
      currency: row.currency || review?.currency || currency,
      balanceCurrency:
        row.balanceCurrency || review?.balanceCurrency || currency,
      moneyInAmount,
      moneyOutAmount,
      amount:
        review?.amount ??
        (direction === "credit" ? moneyInAmount : moneyOutAmount),
      direction,
      balance: balance ?? review?.balance ?? null,
      requiresStaffReview: Boolean(
        review?.requiresStaffReview ||
          thresholdFlagsForReview(review || {}).length > 0,
      ),
    };
    const pendingResult = pendingSourceReviewResults[transactionIndex];
    return pendingResult
      ? withPendingSourceReviewResult(transaction, pendingResult)
      : transaction;
  });
  const sourceReviewTotal = Number.isInteger(data?.sourceReviewCounts?.all)
    ? data.sourceReviewCounts.all
    : sourceReviewTransactions.length;
  const filteredSourceReviewTransactions = filterSourceReviewTransactions(
    sourceReviewTransactions,
    sourceReviewFilter,
    query,
    sourceReviewFilterThresholds,
    exchangeRatesToUsd,
    currency,
  );
  const filteredSourceReviewTotal = filteredSourceReviewTransactions.length;
  const sourceReviewPageCount = Math.max(
    1,
    Math.ceil(filteredSourceReviewTotal / SOURCE_REVIEW_PAGE_SIZE),
  );
  const sourceReviewStart = sourceReviewPage * SOURCE_REVIEW_PAGE_SIZE;
  const pagedFilteredReviewTransactions =
    filteredSourceReviewTransactions.slice(
      sourceReviewStart,
      sourceReviewStart + SOURCE_REVIEW_PAGE_SIZE,
    );
  useEffect(() => {
    if (sourceReviewFilter !== "all" || highlightedReviewTransaction == null) {
      return;
    }
    sourceReviewTableRef.current
      ?.querySelector(
        `[data-transaction-index="${highlightedReviewTransaction}"]`,
      )
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [highlightedReviewTransaction, sourceReviewFilter, sourceReviewPage]);
  function showTransactionInAllView(transaction) {
    const allTransactions = filterSourceReviewTransactions(
      sourceReviewTransactions,
      "all",
      query,
      sourceReviewFilterThresholds,
      exchangeRatesToUsd,
      currency,
    );
    const transactionPosition = allTransactions.findIndex(
      (item) => item.transactionIndex === transaction.transactionIndex,
    );
    if (transactionPosition < 0) {
      setError(
        "This transaction is no longer available in the All view. Refresh the transaction list and try again.",
      );
      return;
    }
    setError("");
    setSourceReviewFilter("all");
    setSourceReviewPage(
      Math.floor(transactionPosition / SOURCE_REVIEW_PAGE_SIZE),
    );
    setHighlightedReviewTransaction(transaction.transactionIndex);
  }
  function changeSourceReviewPage(nextPage) {
    setSourceReviewPage(nextPage);
    sourceReviewQueueRef.current?.scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
  }
  const filtered = rows.filter((t) =>
    `${t.date} ${t.description} ${t.reference || ""}`
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  const thresholdFlagsForRow = (transaction) =>
    getSourceReviewTransactionFlags(
      {
        currency: transaction.currency || currency,
        moneyInAmount:
          transaction.money_in == null
            ? null
            : Number(transaction.money_in) / 100,
        moneyOutAmount:
          transaction.money_out == null
            ? null
            : Number(transaction.money_out) / 100,
        balance:
          transaction.balance == null
            ? null
            : Number(transaction.balance) / 100,
      },
      sourceReviewFilterThresholds,
      exchangeRatesToUsd,
      currency,
    );
  const reconciled = data?.reconciliationStatus === "RECONCILED";
  async function setSourceReviewResult(transaction, result) {
    if (result === "CONFIRMED" || result === "UNVERIFIED") {
      setHighlightedReviewTransaction(null);
    }
    const index = transaction.transactionIndex;
    if (sourceReviewResultSaving.current.has(index)) return;
    const currentResult =
      transaction.status ||
      (transaction.requiresStaffReview
        ? "PENDING_REVIEW"
        : "NOT_IN_REVIEW_QUEUE");
    if (currentResult === result) return;
    sourceReviewResultSaving.current.add(index);
    setPendingSourceReviewResults((current) => ({
      ...current,
      [index]: result,
    }));
    setError("");
    try {
      const response = await api.patch(
        `/bank-statements/documents/${documentId}/transactions/${index}/source-review-result`,
        { result, transactionId: transaction.transactionId },
      );
      const updatedTransaction = response.data?.transactionReview;
      if (updatedTransaction?.transactionIndex !== index) {
        throw new Error("The saved source-review result was not returned.");
      }
      setData((current) => {
        if (!current?.bankStatementAnalysis) return current;
        const bankStatementAnalysis = applySourceReviewResponse(
          current.bankStatementAnalysis,
          updatedTransaction,
        );
        return {
          ...current,
          bankStatementAnalysis:
            bankStatementAnalysis === current.bankStatementAnalysis
              ? current.bankStatementAnalysis
              : bankStatementAnalysis,
          transactionSourceReviewRevision:
            response.data.transactionSourceReviewRevision ??
            current.transactionSourceReviewRevision,
          sourceReviewProgress:
            response.data.sourceReviewProgress ?? current.sourceReviewProgress,
          verificationBlockers:
            response.data.verificationBlockers ?? current.verificationBlockers,
        };
      });
      setPendingSourceReviewResults((current) => {
        const next = { ...current };
        delete next[index];
        return next;
      });
      setSavedSourceReviewResults((current) => ({
        ...current,
        [index]: result,
      }));
      clearTimeout(sourceReviewSavedTimers.current.get(index));
      sourceReviewSavedTimers.current.set(
        index,
        setTimeout(() => {
          setSavedSourceReviewResults((current) => {
            if (current[index] !== result) return current;
            const next = { ...current };
            delete next[index];
            return next;
          });
          sourceReviewSavedTimers.current.delete(index);
        }, 2000),
      );
    } catch (requestError) {
      setPendingSourceReviewResults((current) => {
        const next = { ...current };
        delete next[index];
        return next;
      });
      setError(
        requestError.response?.data?.message ||
          requestError.message ||
          "The source review result could not be saved.",
      );
    } finally {
      sourceReviewResultSaving.current.delete(index);
    }
  }
  async function verifyBankStatement() {
    if (!canVerifyBankStatement(reviewProgress, { verificationBusy })) {
      return;
    }
    setVerificationBusy(true);
    setError("");
    try {
      const response = await api.post(`${base}/verify`, {
        analysisRevision: data.analysisRevision,
        reason: "",
      });
      applyResponse(response.data);
      if (onChange) {
        try {
          await onChange();
        } catch (refreshError) {
          setError(
            `Bank Statement is verified, but application results could not be refreshed: ${
              refreshError.response?.data?.message ||
              refreshError.message ||
              "Reload the results to see the latest scores."
            }`,
          );
        }
      }
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ||
          requestError.message ||
          "Bank statement verification could not be completed.",
      );
    } finally {
      setVerificationBusy(false);
    }
  }
  if (!data)
    return (
      <section className="integration-panel">
        <h2>ABA statement reader</h2>
        <p className="integration-note">
          {error || "Loading the local statement analysis…"}
        </p>
      </section>
    );
  return (
    <section
      className="integration-panel"
      aria-label="ABA statement strength and source review"
    >
      <div className="integration-heading">
        <div>
          <h2>Bank statement review</h2>
          <p>
            {data.source?.start || data.statement?.start} —{" "}
            {data.source?.end || data.statement?.end} · {metrics.days || "—"}{" "}
            days
          </p>
        </div>
      </div>
      {error && (
        <p role="alert" className="integration-error">
          {error}
        </p>
      )}
      {data.reviewBlockers?.length > 0 && (
        <details className="integration-warning" role="status">
          <summary>
            {data.reviewBlockers.length} unresolved evidence item
            {data.reviewBlockers.length === 1 ? "" : "s"}
          </summary>
          {data.reviewBlockers.map((item, index) => (
            <div key={`${item.code}-${index}`}>
              {item.code === "table_header" && (
                <strong className="block text-amber-900">
                  OCR / extraction review
                </strong>
              )}
              <p>
                {item.message}
                {item.field ? ` · ${item.field}` : ""}
                {item.page ? ` · page ${item.page}` : ""}
                {item.pages?.length ? ` · pages ${item.pages.join(", ")}` : ""}
                {item.row ? ` · row ${item.row}` : ""}
              </p>
              {item.code === "table_header" && (
                <p className="mt-1 text-slate-700">
                  This recognition issue requires staff review; by itself it is
                  not a fraud finding or an authenticity failure.
                </p>
              )}
              {item.code === "table_header" && canManage && (
                <div className="mt-3 space-y-3 rounded border border-amber-300 bg-white p-3">
                  {sourcePageImages[item.page] && (
                    <img
                      src={sourcePageImages[item.page]}
                      alt={`Statement source page ${item.page}`}
                      className="max-h-[36rem] w-full object-contain"
                    />
                  )}
                  <p className="font-semibold">
                    Inspect page {item.page} and map its extracted amount
                    columns.
                  </p>
                  <div className="grid gap-2 sm:grid-cols-3">
                    {[
                      ["money_in", "Money In"],
                      ["money_out", "Money Out"],
                      ["balance", "Balance"],
                    ].map(([field, label]) => (
                      <label key={field} className="grid gap-1">
                        {label} column
                        <select
                          value={
                            mappingInputs[item.page]?.[field] ??
                            (field === "money_in"
                              ? "0"
                              : field === "money_out"
                                ? "1"
                                : "2")
                          }
                          onChange={(event) =>
                            setMappingInputs((current) => ({
                              ...current,
                              [item.page]: {
                                ...current[item.page],
                                [field]: event.target.value,
                              },
                            }))
                          }
                        >
                          <option value="0">Source amount 1</option>
                          <option value="1">Source amount 2</option>
                          <option value="2">Source amount 3</option>
                        </select>
                      </label>
                    ))}
                  </div>
                  <label className="grid gap-1">
                    Review reason
                    <textarea
                      value={mappingInputs[item.page]?.reason || ""}
                      onChange={(event) =>
                        setMappingInputs((current) => ({
                          ...current,
                          [item.page]: {
                            ...current[item.page],
                            reason: event.target.value,
                          },
                        }))
                      }
                      minLength={8}
                      required
                    />
                  </label>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => saveColumnMapping(item.page)}
                  >
                    Confirm page {item.page} column mapping
                  </button>
                </div>
              )}
              {item.candidates?.length > 0 && (
                <pre className="overflow-auto text-xs">
                  {JSON.stringify(item.candidates, null, 2)}
                </pre>
              )}
            </div>
          ))}
        </details>
      )}
      <section
        aria-label="Bank statement verification and transaction source review"
        className="flex flex-col"
      >
        {otherVerificationBlockers.length > 0 && (
          <details className="integration-warning" role="status">
            <summary>
              {otherVerificationBlockers.length} additional verification item
              {otherVerificationBlockers.length === 1 ? "" : "s"}
            </summary>
            <ul className="mt-2 list-disc pl-5">
              {otherVerificationBlockers.map((blocker, index) => (
                <li key={`${blocker}-${index}`}>{blocker}</li>
              ))}
            </ul>
          </details>
        )}
        {canManage && (
          <>
            <section
              aria-label="Bank Statement verification"
              className="order-2 flex flex-col gap-4 rounded-xl border border-emerald-200 bg-gradient-to-r from-emerald-50 to-white p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex items-start gap-3">
                <span className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
                  <ShieldCheck size={20} aria-hidden="true" />
                </span>
                <div>
                  <h3 className="font-semibold text-slate-900">
                    Verify Bank Statement
                  </h3>
                  <p className="mt-1 text-sm text-slate-600" aria-live="polite">
                    {data.status === "VERIFIED"
                      ? "This Bank Statement has been verified."
                      : !reviewProgress.available
                        ? "Verification readiness is unavailable. Refresh the statement and try again."
                        : reviewProgress.verificationEligible
                          ? "All flagged transactions have saved decisions. You can finalize this statement."
                          : reviewProgress.unresolvedTransactions.length > 0
                            ? `${reviewProgress.unresolvedTransactions.length} flagged transaction(s) still need a saved decision.`
                            : "Resolve the remaining verification items to enable finalization."}
                  </p>
                </div>
              </div>
              <button
                type="button"
                title={
                  !reviewProgress.verificationEligible
                    ? data.verificationBlockers?.join(" ") ||
                      "Bank statement verification is not currently eligible."
                    : undefined
                }
                className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-lg bg-emerald-700 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600 disabled:shadow-none"
                disabled={
                  data.status === "VERIFIED" ||
                  !canVerifyBankStatement(reviewProgress, { verificationBusy })
                }
                onClick={verifyBankStatement}
              >
                {data.status === "VERIFIED"
                  ? "Verified"
                  : verificationBusy
                    ? "Verifying…"
                    : "Verify Bank Statement"}
              </button>
            </section>
            {data.status === "VERIFIED" && (
            <div className="space-y-1 text-sm font-medium text-emerald-700" role="status">
              <p>
                Bank Statement:{" "}
                {Number(
                  data.applicationSummary?.bankStatementEarnedPoints ??
                    data.awardedPoints ??
                    0,
                ).toFixed(2)}
                {data.applicationSummary?.bankStatementMaximumPoints != null &&
                  ` / ${Number(
                    data.applicationSummary.bankStatementMaximumPoints,
                  ).toFixed(2)}`}
                {data.applicationSummary?.maximumPoints != null &&
                  ` · Application score: ${Number(
                    data.applicationSummary.totalEarnedPoints ??
                      data.applicationSummary.earnedPoints ??
                      0,
                  ).toFixed(2)} / ${Number(
                    data.applicationSummary.totalConfiguredPoints ??
                      data.applicationSummary.maximumPoints,
                  ).toFixed(2)} · Overall verification: ${Number(
                    data.applicationSummary.overallVerificationPercentage ??
                      data.applicationSummary.documentAssessmentScore ??
                      0,
                  ).toFixed(2)}%`}
              </p>
              {data.applicationSummary?.missingRequiredDocuments?.length >
                0 && (
                <p>
                  Missing required documents:{" "}
                  {data.applicationSummary.missingRequiredDocuments
                    .map((item) => item.name || item.requirementId)
                    .join(", ")}
                </p>
              )}
            </div>
            )}
            <section
              aria-label="Period score components"
              className="order-2 space-y-3 py-2"
            >
              <h3 className="font-semibold text-slate-900">
                Period score components
              </h3>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {[
                  ["ending_balance", "Ending Balance"],
                  ["starting_balance", "Starting Balance"],
                  ["transaction_history", "Transaction History"],
                  ["transaction_period", "Transaction Period"],
                ].map(([key, label]) => {
                  const component = bankScore.components?.[key];
                  return (
                    <div
                      key={key}
                      className="rounded-lg border border-slate-200 bg-white p-3"
                    >
                      <p className="text-sm text-slate-600">{label}</p>
                      <strong className="mt-1 block text-base text-slate-900">
                        {component?.available !== false &&
                        component?.points != null
                          ? `${Number(component.points).toFixed(2)} / ${component.maximum ?? "—"}`
                          : `Unavailable / ${component?.maximum ?? "—"}`}
                      </strong>
                    </div>
                  );
                })}
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="rounded-lg border border-slate-200 bg-white p-3">
                  <p className="text-sm text-slate-600">
                    Bank Financial Score (calculated)
                  </p>
                  <strong className="mt-1 block text-lg text-slate-900">
                    {scoreSummaries.calculated.status === "CALCULATED"
                      ? `${scoreSummaries.calculated.points.toFixed(2)} / ${scoreSummaries.calculated.maximum}`
                      : `Unavailable / ${scoreSummaries.calculated.maximum ?? "—"}`}
                  </strong>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white p-3">
                  <p className="text-sm text-slate-600">Confirmed score</p>
                  <strong className="mt-1 block text-lg text-slate-900">
                    {scoreSummaries.confirmed.status === "CONFIRMED"
                      ? `${scoreSummaries.confirmed.points.toFixed(2)} / ${scoreSummaries.confirmed.maximum}`
                      : "Not yet confirmed"}
                  </strong>
                </div>
              </div>
            </section>
          </>
        )}
        {sourceReviewTransactions.length > 0 && (
          <details
            ref={sourceReviewQueueRef}
            className="integration-review-queue order-1"
            open
          >
            <summary>
              <span>Source Reviews</span>
              <strong>
                {filteredSourceReviewTotal} shown ·{" "}
                {sourceReviewTotal} total
              </strong>
            </summary>
            <div
              className="integration-review-filter-group"
              role="group"
              aria-label="Filter source review transactions"
            >
              {SOURCE_REVIEW_FILTERS.map(([value, label, countKey]) => (
                <button
                  key={value}
                  type="button"
                  className={
                    sourceReviewFilter === value
                      ? "integration-review-filter-button is-active"
                      : "integration-review-filter-button"
                  }
                  aria-pressed={sourceReviewFilter === value}
                  onClick={() => {
                    setSourceReviewFilter(value);
                    setSourceReviewPage(0);
                    setHighlightedReviewTransaction(null);
                  }}
                >
                  {label} (
                  {Number.isInteger(data?.sourceReviewCounts?.[countKey])
                    ? data.sourceReviewCounts[countKey]
                    : countKey === "all"
                      ? sourceReviewTransactions.length
                      : filterSourceReviewTransactions(
                          sourceReviewTransactions,
                          value,
                          "",
                          sourceReviewFilterThresholds,
                          exchangeRatesToUsd,
                          currency,
                        ).length}
                  )
                </button>
              ))}
            </div>
            {sourceReviewFilter === "all" ? (
              <div className="integration-source-review-table-wrap">
                <table
                  ref={sourceReviewTableRef}
                  className="integration-source-review-table"
                >
                  <thead>
                    <tr>
                      <th scope="col">Date</th>
                      <th scope="col">Description</th>
                      <th scope="col">Money in</th>
                      <th scope="col">Money out</th>
                      <th scope="col">Posted balance</th>
                      <th scope="col">Flags</th>
                      <th scope="col">Source</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedFilteredReviewTransactions.map((transaction) => {
                      const index = transaction.transactionIndex;
                      const transactionFlags =
                        thresholdFlagsForReview(transaction);
                      const hasMoneyInFlag = transactionFlags.some(
                        (flag) => flag.type === "MONEY_IN_THRESHOLD",
                      );
                      const hasMoneyOutFlag = transactionFlags.some(
                        (flag) => flag.type === "MONEY_OUT_THRESHOLD",
                      );
                      const hasLowBalanceFlag = transactionFlags.some(
                        (flag) =>
                          flag.type === "TRANSACTION_BALANCE_BELOW_MINIMUM",
                      );
                      const reviewStatus =
                        transaction.status ||
                        (transaction.requiresStaffReview
                          ? "PENDING_REVIEW"
                          : "NOT_IN_REVIEW_QUEUE");
                      const appliedDeductionTotal = Math.max(
                        0,
                        Number(transaction.sourceDeduction?.points) || 0,
                      );
                      const reviewStatusClass = reviewStatus
                        .toLowerCase()
                        .replaceAll("_", "-");
                      return (
                        <tr
                          key={index}
                          data-transaction-index={index}
                          className={
                            highlightedReviewTransaction === index
                              ? "is-highlighted"
                              : undefined
                          }
                        >
                          <td className="integration-source-review-date">
                            {transaction.date || "—"}
                          </td>
                          <td className="integration-source-review-description">
                            {transaction.description || "—"}
                          </td>
                          <td className="integration-source-review-amount">
                            <span
                              className={
                                hasMoneyInFlag
                                  ? "integration-review-amount-flagged"
                                  : ""
                              }
                            >
                              {transaction.moneyInAmount == null
                                ? "—"
                                : majorAmount(
                                    transaction.moneyInAmount,
                                    transaction.currency || currency,
                                  )}
                            </span>
                          </td>
                          <td className="integration-source-review-amount">
                            <span
                              className={
                                hasMoneyOutFlag
                                  ? "integration-review-amount-flagged"
                                  : ""
                              }
                            >
                              {transaction.moneyOutAmount == null
                                ? "—"
                                : majorAmount(
                                    transaction.moneyOutAmount,
                                    transaction.currency || currency,
                                  )}
                            </span>
                          </td>
                          <td className="integration-source-review-amount">
                            <span
                              className={
                                hasLowBalanceFlag
                                  ? "integration-review-amount-flagged"
                                  : ""
                              }
                            >
                              {transaction.balance == null
                                ? "—"
                                : majorAmount(
                                    transaction.balance,
                                    transaction.balanceCurrency ||
                                      transaction.currency ||
                                      currency,
                                  )}
                            </span>
                          </td>
                          <td className="integration-source-review-flags">
                            {transactionFlags.length > 0 ? (
                              <span className="integration-review-flags">
                                {transactionFlags.map((flag) => (
                                  <span
                                    key={flag.type}
                                    className={
                                      flag.type ===
                                      "TRANSACTION_BALANCE_BELOW_MINIMUM"
                                        ? "integration-review-balance-flag"
                                        : "integration-review-flag-label"
                                    }
                                  >
                                    {flag.label}
                                  </span>
                                ))}
                              </span>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td className="integration-source-review-source">
                            {transaction.requiresStaffReview &&
                              transactionFlags.length > 0 && (
                                <div className="integration-source-review-source-review">
                                  <div className="integration-source-review-meta">
                                    <small>
                                      Row {transaction.sourceRowId ?? index + 1}
                                      {transaction.page != null
                                        ? ` · Page ${transaction.page}`
                                        : ""}
                                    </small>
                                    <small
                                      className={`integration-source-review-deduction ${
                                        appliedDeductionTotal > 0
                                          ? "is-applied"
                                          : "is-none"
                                      }`}
                                    >
                                      {reviewStatus === "UNVERIFIED" &&
                                      !scoreFinalized
                                        ? "UNVERIFIED — pending final verification"
                                        : appliedDeductionTotal > 0
                                        ? `−${appliedDeductionTotal.toFixed(2)} points applied`
                                        : "0.00 deduction points"}
                                    </small>
                                    {transaction.sourceReviewSaving && (
                                      <span
                                        role="status"
                                        className="integration-tag integration-status-pending-review"
                                      >
                                        Saving…
                                      </span>
                                    )}
                                    {!transaction.sourceReviewSaving &&
                                      savedSourceReviewResults[index] ===
                                        reviewStatus && (
                                        <span role="status">Saved</span>
                                      )}
                                  </div>
                                  <div
                                    className="integration-source-result-control"
                                    role="group"
                                    aria-label="Source review result"
                                  >
                                    <strong className="sr-only">
                                      Source review result
                                    </strong>
                                    <label
                                      className={
                                        reviewStatus === "CONFIRMED"
                                          ? "is-selected is-confirmed"
                                          : ""
                                      }
                                    >
                                      <input
                                        type="checkbox"
                                        aria-label="Confirm source"
                                        checked={reviewStatus === "CONFIRMED"}
                                        disabled={
                                          !canManage ||
                                          transaction.sourceReviewSaving
                                        }
                                        onChange={(event) =>
                                          setSourceReviewResult(
                                            transaction,
                                            event.currentTarget.checked
                                              ? "CONFIRMED"
                                              : "PENDING_REVIEW",
                                          )
                                        }
                                      />
                                      <span title="Confirm source">
                                        Confirm
                                      </span>
                                    </label>
                                    <label
                                      className={
                                        reviewStatus === "UNVERIFIED"
                                          ? "is-selected is-unverified"
                                          : ""
                                      }
                                    >
                                      <input
                                        type="checkbox"
                                        aria-label="Source unverified"
                                        checked={reviewStatus === "UNVERIFIED"}
                                        disabled={
                                          !canManage ||
                                          transaction.sourceReviewSaving
                                        }
                                        onChange={(event) =>
                                          setSourceReviewResult(
                                            transaction,
                                            event.currentTarget.checked
                                              ? "UNVERIFIED"
                                              : "PENDING_REVIEW",
                                          )
                                        }
                                      />
                                      <span title="Source unverified">
                                        Unverified
                                      </span>
                                    </label>
                                  </div>
                                </div>
                              )}
                            {(!transaction.requiresStaffReview ||
                              transactionFlags.length === 0) && (
                              <>
                                <small>
                                  Row {transaction.sourceRowId ?? index + 1}
                                  {transaction.page != null
                                    ? ` · Page ${transaction.page}`
                                    : ""}
                                </small>
                                {shouldDisplaySourceReviewStatus(
                                  reviewStatus,
                                  transactionFlags.length > 0,
                                ) && (
                                  <span
                                    className={`integration-tag integration-status-${reviewStatusClass}`}
                                  >
                                    {reviewStatus}
                                  </span>
                                )}
                              </>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <>
                <div className="integration-review-columns" aria-hidden="true">
                  <span>Transaction</span>
                  <span>Money in</span>
                  <span>Money out</span>
                  <span>Balance</span>
                  <span>Flags</span>
                  <span>Source / review status</span>
                </div>
                <ol
                  className="integration-review-list"
                  aria-label="Source review transactions"
                >
                  {pagedFilteredReviewTransactions.map((transaction) => {
                    const index = transaction.transactionIndex;
                    const reviewNotes = transaction.reviewNotes;
                    const transactionFlags =
                      thresholdFlagsForReview(transaction);
                    const hasMoneyInFlag = transactionFlags.some(
                      (flag) => flag.type === "MONEY_IN_THRESHOLD",
                    );
                    const hasMoneyOutFlag = transactionFlags.some(
                      (flag) => flag.type === "MONEY_OUT_THRESHOLD",
                    );
                    const sourceDeduction = transaction.sourceDeduction || {
                      points: 0,
                      status: "NO_DEDUCTION",
                    };
                    const reference =
                      transaction.reference ?? transaction.referenceNumber;
                    const reviewStatus =
                      transaction.status ||
                      (transaction.requiresStaffReview
                        ? "PENDING_REVIEW"
                        : "NOT_IN_REVIEW_QUEUE");
                    const appliedDeductionTotal = Math.max(
                      0,
                      Number(sourceDeduction.points) || 0,
                    );
                    const reviewStatusClass = reviewStatus
                      .toLowerCase()
                      .replaceAll("_", "-");
                    const hasLowBalanceFlag = transactionFlags.some(
                      (flag) =>
                        flag.type === "TRANSACTION_BALANCE_BELOW_MINIMUM",
                    );
                    const balanceAvailable =
                      transaction.balance != null &&
                      String(transaction.balance).trim() !== "" &&
                      Number.isFinite(Number(transaction.balance));
                    const receipt = transactionReceiptDetails(transaction);
                    const originalAmount =
                      transaction.amount != null &&
                      Number.isFinite(Number(transaction.amount))
                        ? `${Number(transaction.amount).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${transaction.currency || currency}`
                        : "Unavailable";
                    return (
                      <li key={index} className="integration-review-item">
                        <details
                          open={Boolean(expandedReviewRows[index])}
                          onToggle={(event) => {
                            const isOpen = event.currentTarget.open;
                            setExpandedReviewRows((current) =>
                              current[index] === isOpen
                                ? current
                                : { ...current, [index]: isOpen },
                            );
                          }}
                        >
                          <summary className="integration-review-transaction-summary">
                            <span className="integration-review-transaction-description">
                              <strong>
                                {transaction.date || "Date unavailable"}
                              </strong>
                              <small>
                                {transaction.description ||
                                  "Transaction activity"}
                              </small>
                            </span>
                            <span className="integration-review-transaction-cell">
                              <small>Money in</small>
                              <strong
                                className={
                                  hasMoneyInFlag
                                    ? "integration-review-amount-flagged"
                                    : ""
                                }
                              >
                                {transaction.moneyInAmount == null
                                  ? "—"
                                  : majorAmount(
                                      transaction.moneyInAmount,
                                      transaction.currency || currency,
                                    )}
                              </strong>
                            </span>
                            <span className="integration-review-transaction-cell">
                              <small>Money out</small>
                              <strong
                                className={
                                  hasMoneyOutFlag
                                    ? "integration-review-amount-flagged"
                                    : ""
                                }
                              >
                                {transaction.moneyOutAmount == null
                                  ? "—"
                                  : majorAmount(
                                      transaction.moneyOutAmount,
                                      transaction.currency || currency,
                                    )}
                              </strong>
                            </span>
                            <span className="integration-review-transaction-cell">
                              <small>Balance</small>
                              <strong
                                className={
                                  hasLowBalanceFlag
                                    ? "integration-review-amount-flagged"
                                    : ""
                                }
                              >
                                {balanceAvailable
                                  ? majorAmount(
                                      transaction.balance,
                                      transaction.balanceCurrency ||
                                        transaction.currency ||
                                        currency,
                                    )
                                  : "Balance unavailable"}
                              </strong>
                            </span>
                            <span
                              className="integration-review-flags-cell"
                              aria-label="Transaction flags"
                            >
                              {transactionFlags.length > 0 ? (
                                <span className="integration-review-flags">
                                  {transactionFlags.map((flag) => (
                                    <span
                                      key={flag.type}
                                      className={
                                        flag.type ===
                                        "TRANSACTION_BALANCE_BELOW_MINIMUM"
                                          ? "integration-review-balance-flag"
                                          : "integration-review-flag-label"
                                      }
                                    >
                                      {flag.label}
                                    </span>
                                  ))}
                                </span>
                              ) : (
                                "—"
                              )}
                            </span>
                            <span className="integration-review-status-cell">
                              {transaction.sourceReviewSaving ? (
                                <span
                                  role="status"
                                  className="integration-tag integration-status-pending-review"
                                >
                                  Saving…
                                </span>
                              ) : (
                                shouldDisplaySourceReviewStatus(
                                  reviewStatus,
                                  transactionFlags.length > 0,
                                ) && (
                                  <span
                                    className={`integration-tag integration-status-${reviewStatusClass}`}
                                  >
                                    {reviewStatus}
                                  </span>
                                )
                              )}
                              {!transaction.sourceReviewSaving &&
                                savedSourceReviewResults[index] ===
                                  reviewStatus && (
                                  <span role="status">Saved</span>
                                )}
                              {transaction.requiresStaffReview &&
                                transactionFlags.length > 0 && (
                                  <small>
                                    {reviewStatus === "UNVERIFIED" &&
                                    !scoreFinalized
                                      ? "UNVERIFIED — pending final verification"
                                      : appliedDeductionTotal > 0
                                      ? `−${appliedDeductionTotal.toFixed(2)} points applied`
                                      : "0.00 deduction points"}
                                  </small>
                                )}
                              {!transaction.requiresStaffReview && (
                                <small>Not queued for staff review</small>
                              )}
                              {transaction.requiresStaffReview &&
                                transactionFlags.length > 0 && (
                                  <div
                                    className="integration-source-result-control"
                                    role="group"
                                    aria-label="Source review result"
                                    onClick={(event) => event.stopPropagation()}
                                  >
                                    <strong className="sr-only">
                                      Source review result
                                    </strong>
                                    <label
                                      className={
                                        reviewStatus === "CONFIRMED"
                                          ? "is-selected is-confirmed"
                                          : ""
                                      }
                                    >
                                      <input
                                        type="checkbox"
                                        aria-label="Confirm source"
                                        checked={reviewStatus === "CONFIRMED"}
                                        disabled={
                                          !canManage ||
                                          transaction.sourceReviewSaving
                                        }
                                        onChange={(event) =>
                                          setSourceReviewResult(
                                            transaction,
                                            event.currentTarget.checked
                                              ? "CONFIRMED"
                                              : "PENDING_REVIEW",
                                          )
                                        }
                                      />
                                      <span title="Confirm source">
                                        Confirm
                                      </span>
                                    </label>
                                    <label
                                      className={
                                        reviewStatus === "UNVERIFIED"
                                          ? "is-selected is-unverified"
                                          : ""
                                      }
                                    >
                                      <input
                                        type="checkbox"
                                        aria-label="Source unverified"
                                        checked={reviewStatus === "UNVERIFIED"}
                                        disabled={
                                          !canManage ||
                                          transaction.sourceReviewSaving
                                        }
                                        onChange={(event) =>
                                          setSourceReviewResult(
                                            transaction,
                                            event.currentTarget.checked
                                              ? "UNVERIFIED"
                                              : "PENDING_REVIEW",
                                          )
                                        }
                                      />
                                      <span title="Source unverified">
                                        Unverified
                                      </span>
                                    </label>
                                  </div>
                                )}
                            </span>
                          </summary>
                          <article className="integration-review-content">
                            <dl className="integration-review-detail-grid">
                              <div>
                                <dt>Transaction description</dt>
                                <dd>{receipt.title || "Transaction"}</dd>
                              </div>
                              <div>
                                <dt>Original amount</dt>
                                <dd>{originalAmount}</dd>
                              </div>
                              <div>
                                <dt>Reference #</dt>
                                <dd>{reference || "—"}</dd>
                              </div>
                              <div>
                                <dt>Transaction date</dt>
                                <dd>{receipt.transactionDate}</dd>
                              </div>
                              <div>
                                <dt>USD equivalent</dt>
                                <dd>
                                  {transaction.amountUsd != null &&
                                  Number.isFinite(
                                    Number(transaction.exchangeRateToUsd),
                                  )
                                    ? `${majorAmount(transaction.amountUsd, "USD")} · ${Number(transaction.exchangeRateToUsd).toFixed(6)} USD per ${transaction.currency}`
                                    : "—"}
                                </dd>
                              </div>
                            </dl>
                            {transaction.sourceCategoryLabel && (
                              <p className="text-sm">
                                <strong>Source category:</strong>{" "}
                                {transaction.sourceCategoryLabel}
                              </p>
                            )}
                            {reviewNotes && (
                              <p className="break-words text-sm">
                                <strong>Staff Review Note:</strong>{" "}
                                {reviewNotes}
                              </p>
                            )}
                            {transactionFlags.length > 0 && (
                              <div
                                className="integration-review-flags"
                                aria-label="Transaction flags"
                              >
                                {transactionFlags.map((flag) => (
                                  <span
                                    key={flag.type}
                                    className={
                                      flag.type ===
                                      "TRANSACTION_BALANCE_BELOW_MINIMUM"
                                        ? "integration-review-balance-flag"
                                        : "integration-review-flag-label"
                                    }
                                  >
                                    {flag.label}
                                  </span>
                                ))}
                              </div>
                            )}
                            <button
                              type="button"
                              className="integration-review-view-in-all"
                              onClick={() =>
                                showTransactionInAllView(transaction)
                              }
                            >
                              View in All
                            </button>
                          </article>
                        </details>
                      </li>
                    );
                  })}
                </ol>
              </>
            )}
            {!filteredSourceReviewTotal && (
              <p className="integration-note integration-review-empty">
                No matching transactions.
              </p>
            )}
            <div
              className="integration-pagination"
              aria-label="Source review pagination"
            >
              <span>
                Showing{" "}
                {filteredSourceReviewTotal === 0 ? 0 : sourceReviewStart + 1}–
                {Math.min(
                  sourceReviewStart + SOURCE_REVIEW_PAGE_SIZE,
                  filteredSourceReviewTotal,
                )}{" "}
                of {filteredSourceReviewTotal} matching transactions ·{" "}
                {sourceReviewTotal} total
              </span>
              <div>
                <button
                  type="button"
                  disabled={sourceReviewPage === 0}
                  onClick={() => changeSourceReviewPage(sourceReviewPage - 1)}
                  aria-label="Previous source review page"
                >
                  <ChevronLeft size={16} />
                </button>
                <span>
                  Page {sourceReviewPage + 1} of {sourceReviewPageCount}
                </span>
                <button
                  type="button"
                  disabled={sourceReviewPage + 1 >= sourceReviewPageCount}
                  onClick={() => changeSourceReviewPage(sourceReviewPage + 1)}
                  aria-label="Next source review page"
                >
                  <ChevronRight size={16} />
                </button>
              </div>
            </div>
          </details>
        )}
      </section>
      {data.score?.provisional && (
        <p className="integration-warning">
          Limited history: this reader score is provisional. Standard bank
          confirmation requires at least 60 complete days.
        </p>
      )}
      {!reconciled && (
        <p className="integration-warning">
          <ShieldAlert size={16} /> Score withheld while financial evidence
          remains unresolved. Displayed metrics are unverified.
        </p>
      )}
      {/* <details className="integration-transaction-history">
        <summary>Transaction activity · {rows.length} records</summary>
        {daily.length > 0 && (
          <>
            <div className="integration-chart">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={daily}
                  margin={{ left: 0, right: 15, top: 10, bottom: 5 }}
                >
                  <CartesianGrid vertical={false} stroke="#e2e8f0" />
                  <XAxis
                    dataKey="date"
                    tickFormatter={(d) => d.slice(5)}
                    minTickGap={45}
                    tickLine={false}
                    axisLine={false}
                  />
                  <YAxis
                    width={60}
                    tickFormatter={chartAmount}
                    tickLine={false}
                    axisLine={false}
                  />
                  <ReferenceArea
                    x1={daily[Math.max(0, daily.length - 7)].date}
                    x2={daily[daily.length - 1].date}
                    fill="#fef3c7"
                    fillOpacity={0.65}
                  />
                  {currency === "USD" && (
                    <>
                      <ReferenceLine
                        y={400000}
                        stroke="#94a3b8"
                        strokeDasharray="4 4"
                      />
                      <ReferenceLine
                        y={500000}
                        stroke="#94a3b8"
                        strokeDasharray="4 4"
                      />
                    </>
                  )}
                  <Tooltip
                    trigger="click"
                    wrapperStyle={{ pointerEvents: "auto" }}
                    content={({ active, payload, label }) => {
                      if (!active || !payload?.length) return null;
                      const d = payload[0].payload;
                      const ids = d.transactions?.length
                        ? d.transactions
                        : d.source_transaction
                          ? [d.source_transaction]
                          : [];
                      return (
                        <div className="integration-tooltip">
                          <strong>{label}</strong>
                          <span>{money(d.balance, currency)}</span>
                          {!d.transactions?.length && (
                            <span>Carried-forward close</span>
                          )}
                          {ids.slice(-4).map((id) => {
                            const t = rows.find((t) => t.id === id);
                            return t ? (
                              <span key={id}>
                                Row {id} · page {t.page}
                              </span>
                            ) : null;
                          })}
                          {!ids.length && <span>Opening balance · page 1</span>}
                        </div>
                      );
                    }}
                  />
                  <Area
                    type="stepAfter"
                    dataKey="balance"
                    stroke="#2563eb"
                    fill="#dbeafe"
                    strokeWidth={2}
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
            <p className="integration-note">
              Chart amounts are in {currency}. Source row references are shown
              with each transaction. The final week is shaded. USD 4,000 / 5,000
              reference lines appear only for USD accounts.
            </p>
          </>
        )}
        <div className="integration-toolbar mt-5">
          <Search size={17} />
          <label className="grow">
            Search transactions
            <input
              value={query}
              placeholder="Date, description, reference"
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
        </div>
        <div
          className="integration-table-wrap"
          tabIndex={0}
          role="region"
          aria-label="ABA transactions"
        >
          <table className="integration-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Description</th>
                <th>Money in</th>
                <th>Money out</th>
                <th>Posted balance</th>
                <th>Flags</th>
                <th>Source</th>
              </tr>
            </thead>
            <tbody>
              {filtered.slice(page * 20, (page + 1) * 20).map((t) => {
                const flags = thresholdFlagsForRow(t);
                const lowBalance = flags.some(
                  (flag) => flag.type === "TRANSACTION_BALANCE_BELOW_MINIMUM",
                );
                return (
                  <tr key={t.id}>
                    <td>{t.date}</td>
                    <td className="integration-description">{t.description}</td>
                    <td>
                      {t.money_in
                        ? money(t.money_in, t.currency || currency)
                        : "—"}
                    </td>
                    <td>
                      {t.money_out
                        ? money(t.money_out, t.currency || currency)
                        : "—"}
                    </td>
                    <td
                      className={
                        lowBalance ? "integration-low-balance-amount" : ""
                      }
                    >
                      {t.balance == null
                        ? "Balance unavailable"
                        : money(
                            t.balance,
                            t.balanceCurrency || t.currency || currency,
                          )}
                    </td>
                    <td>
                      {flags.length
                        ? flags.map((flag) => (
                            <span
                              key={flag.type}
                              className={
                                flag.type ===
                                "TRANSACTION_BALANCE_BELOW_MINIMUM"
                                  ? "integration-review-balance-flag"
                                  : "integration-review-flag-label"
                              }
                            >
                              {flag.label}
                            </span>
                          ))
                        : "—"}
                    </td>
                    <td>
                      Row {t.id} · page {t.page}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!filtered.length && (
            <p className="integration-note">No matching transactions.</p>
          )}
        </div>
        <div className="integration-pagination">
          <span>
            {filtered.length} rows · page {page + 1} of{" "}
            {Math.max(1, Math.ceil(filtered.length / 20))}
          </span>
          <div>
            <button
              type="button"
              disabled={page === 0}
              onClick={() => setPage((p) => p - 1)}
              aria-label="Previous transaction page"
            >
              <ChevronLeft size={16} />
            </button>
            <button
              type="button"
              disabled={(page + 1) * 20 >= filtered.length}
              onClick={() => setPage((p) => p + 1)}
              aria-label="Next transaction page"
            >
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
      </details> */}
      {data.audit?.length > 0 && (
        <details className="mt-5">
          <summary>Bank correction and review audit</summary>
          <pre className="overflow-auto max-h-72 text-xs">
            {JSON.stringify(data.audit, null, 2)}
          </pre>
        </details>
      )}
    </section>
  );
}
