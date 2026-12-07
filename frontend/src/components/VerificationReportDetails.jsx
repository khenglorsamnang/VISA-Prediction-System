import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../pages/pageUtils";

const SOURCE_CATEGORIES = [
  "SALARY",
  "BUSINESS_INCOME",
  "FAMILY_SUPPORT",
  "PERSONAL_SAVINGS",
  "OTHER",
  "UNKNOWN",
];

export function Metric({ label, value }) {
  return (
    <div className="rounded-xl bg-slate-50 p-4">
      <p className="text-sm text-slate-500">{label}</p>
      <p className="mt-1 text-2xl font-bold text-slate-900">{value}</p>
    </div>
  );
}

function statementPeriodRange(startValue, endValue) {
  const start = String(startValue || "").slice(0, 10);
  const end = String(endValue || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) {
    return null;
  }
  const startTime = Date.parse(`${start}T00:00:00Z`);
  const endTime = Date.parse(`${end}T00:00:00Z`);
  if (
    !Number.isFinite(startTime) ||
    !Number.isFinite(endTime) ||
    new Date(startTime).toISOString().slice(0, 10) !== start ||
    new Date(endTime).toISOString().slice(0, 10) !== end ||
    endTime < startTime
  ) {
    return null;
  }
  return {
    start,
    end,
    days: Math.floor((endTime - startTime) / 86400000) + 1,
  };
}

export function AutomatedVerificationReport({ verification, isPhoto = false }) {
  const { t, i18n } = useTranslation();
  const checks = verification.checks || [];
  return (
    <section className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4 className="font-semibold text-slate-900">
            {isPhoto ? t("verificationApplicantPhotoValidation") : t("verificationAutomated")}:
            {" "}{verification.status || t("evidenceUnavailable").toUpperCase()}
          </h4>
          <p className="mt-1 text-sm text-slate-600">
            {t("evidenceDocumentScore")}: {verification.documentScore ?? "—"}/100 ·{" "}
            {isPhoto
              ? t("verificationPhotoOcrNotUsed")
              : `${t("verificationOcrConfidence")}: ${
                  verification.ocrConfidencePercent == null
                    ? t("evidenceUnavailable")
                    : `${verification.ocrConfidencePercent}%`
                }`}
          </p>
        </div>
        <p className="text-sm font-semibold text-slate-700">
          {t("verificationRisk")}: {verification.riskLevel || t("evidenceUnavailable").toUpperCase()}
          {verification.riskScore == null
            ? ""
            : ` (${verification.riskScore}/100)`}
        </p>
      </div>
      <p className="text-xs text-slate-600">
        {t("verificationChecked")}{" "}
        {verification.verificationTimestamp
          ? new Date(verification.verificationTimestamp).toLocaleString(i18n.language === "kh" ? "km-KH" : "en-US")
          : t("evidenceTimeUnavailable")}
        . {t("verificationAuthenticityNotEstablished")}
      </p>
      {checks.length > 0 && (
        <div className="grid gap-3 md:grid-cols-2">
          {[
            [
              t("verificationPassedChecks"),
              checks.filter((check) => check.status === "PASSED"),
            ],
            [
              t("verificationUnresolvedChecks"),
              checks.filter((check) => check.status !== "PASSED"),
            ],
          ].map(([title, items]) => (
            <div key={title} className="rounded-lg bg-white p-3">
              <h5 className="text-sm font-semibold text-slate-800">{title}</h5>
              {items.length ? (
                <ul className="mt-2 space-y-2 text-xs text-slate-700">
                  {items.map((check) => (
                    <li key={check.code}>
                      <span
                        className={`font-semibold ${
                          check.status === "PASSED"
                            ? "text-emerald-700"
                            : check.status === "FAILED"
                              ? "text-red-700"
                              : "text-amber-800"
                        }`}
                      >
                        {check.label} · {check.status}
                      </span>
                      <p>{check.reason}</p>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-xs text-slate-500">{t("verificationNone")}</p>
              )}
            </div>
          ))}
        </div>
      )}
      {verification.warnings?.length > 0 && (
        <ul className="list-disc space-y-1 pl-5 text-xs text-amber-800">
          {verification.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function BankStatementAnalysis({
  analysis,
  documentConfiguration = {},
  requirementScore,
  documentId,
  canManage = false,
  showDetailsByDefault = false,
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language === "kh" ? "km-KH" : "en-US";
  const [showDetails, setShowDetails] = useState(showDetailsByDefault);
  const [sourceReviewInputs, setSourceReviewInputs] = useState({});
  const [expandedSourceReviews, setExpandedSourceReviews] = useState({});
  const [sourceReviewResults, setSourceReviewResults] = useState({});
  const [sourceReviewSavingRows, setSourceReviewSavingRows] = useState({});
  const [sourceReviewError, setSourceReviewError] = useState("");
  const [sourceReviewNotice, setSourceReviewNotice] = useState("");
  const sourceReviewSaving = useRef(new Set());
  const [query, setQuery] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [direction, setDirection] = useState("all");
  const [page, setPage] = useState(0);
  const transactions = analysis.transactions || [];
  const invalid = analysis.invalidTransactions || [];
  const monthly = analysis.transactionSummary?.monthly || [];
  const checks = analysis.monthlyBalanceChecks || [];
  const requiredBalanceUsd = Number(documentConfiguration.minimumBalanceUsd);
  const hasRequiredBalance =
    Number.isFinite(requiredBalanceUsd) && requiredBalanceUsd >= 0;
  const observedStatementPeriod = statementPeriodRange(
    analysis.statementPeriod?.startDate || analysis.statementStartDate,
    analysis.statementPeriod?.endDate || analysis.statementEndDate,
  );
  const scoringAnalysisPeriod = statementPeriodRange(
    analysis.statementPeriod?.scoringStartDate,
    analysis.statementPeriod?.scoringEndDate,
  );
  const bankScore =
    requirementScore?.bankDiagnosticScore ||
    requirementScore?.score ||
    analysis.bankStatementScore ||
    {};
  const documentScore =
    requirementScore?.documentScore || analysis.documentScore || bankScore;
  const computedBankScore =
    requirementScore?.computedBankScore ||
    analysis.computedBankScore;
  const confirmedBankScore = requirementScore?.confirmedBankScore ||
    analysis.confirmedBankScore || {
      status: "NOT_YET_CONFIRMED",
      maximum: bankScore.maximum,
    };
  const requirementContribution =
    requirementScore?.requirementContribution ||
    analysis.requirementContribution;
  const requirementPointsEarned =
    requirementScore?.bankRequirementPointsEarned ??
    analysis.bankRequirementPointsEarned;
  const requirementPointsMaximum =
    requirementScore?.bankRequirementPointsMaximum ??
    requirementScore?.maximumConfiguredPoints ??
    analysis.bankRequirementPointsMaximum ??
    requirementScore?.configuredPoints;
  const bankScorePercentage =
    computedBankScore?.available &&
    computedBankScore.points != null &&
    Number(computedBankScore.maximum) > 0
      ? (
          (Number(computedBankScore.points) /
            Number(computedBankScore.maximum)) *
          100
        ).toFixed(2)
      : null;
  const reviewRequirements = bankScore.transactionReviewRequirements || {};
  const deductionPoints =
    reviewRequirements.unverifiedSourcePenaltyPoints ?? 0.5;
  const bankScoreMaximum =
    computedBankScore?.maximum ??
    bankScore.maximum ??
    reviewRequirements.maximumBankScore;
  const deductionText =
    typeof deductionPoints === "number" &&
    Number.isFinite(deductionPoints) &&
    typeof bankScoreMaximum === "number" &&
    Number.isFinite(bankScoreMaximum) &&
    bankScoreMaximum > 0
      ? `−${deductionPoints.toFixed(2)} points (−${((deductionPoints / bankScoreMaximum) * 100).toFixed(2)}%)`
      : null;
  const reviewableTransactions = (bankScore.transactionReviews || []).filter(
    (transaction) => transaction.requiresStaffReview === true,
  );
  const reviewedBalanceIndices = new Set(
    reviewableTransactions
      .filter((transaction) =>
        transaction.transactionFlags?.some(
          (flag) => flag.flagType === "TRANSACTION_BALANCE_BELOW_MINIMUM",
        ),
      )
      .map((transaction) => transaction.transactionIndex),
  );
  const additionalBalanceFlags = (bankScore.triggeredFlags || []).filter(
    (flag) =>
      flag.flagType === "TRANSACTION_BALANCE_BELOW_MINIMUM" &&
      !reviewedBalanceIndices.has(flag.transactionIndex),
  );
  const pageSize = 10;
  const money = (value, currency = "USD") => {
    if (value == null) return "—";
    const code = String(currency || "").toUpperCase();
    if (["USD", "KHR", "EUR", "THB", "GBP", "CAD", "AUD"].includes(code)) {
      return new Intl.NumberFormat(locale, {
        style: "currency",
        currency: code,
        maximumFractionDigits: 2,
      }).format(Number(value));
    }
    return `${Number(value).toLocaleString(locale, { maximumFractionDigits: 2 })} ${currency || ""}`.trim();
  };
  const monthlyBalance = (value, currency = "USD") => {
    const amount = Number(value);
    if (value == null || !Number.isFinite(amount)) return "—";
    return `${String(currency || "USD").toUpperCase()} ${amount.toLocaleString(
      locale,
      { minimumFractionDigits: 2, maximumFractionDigits: 2 },
    )}`;
  };
  const filtered = transactions.filter((item) => {
    const text = [
      item.date,
      item.description,
      item.amount,
      item.direction,
      item.currency,
      item.page,
      item.evidence,
    ]
      .filter((value) => value != null)
      .join(" ")
      .toLowerCase();
    return (
      text.includes(query.trim().toLowerCase()) &&
      (!fromDate || (item.date && item.date >= fromDate)) &&
      (!toDate || (item.date && item.date <= toDate)) &&
      (direction === "all" || item.direction === direction)
    );
  });
  const pages = Math.ceil(filtered.length / pageSize);
  const currentPage = Math.min(page, Math.max(0, pages - 1));
  const visible = filtered.slice(
    currentPage * pageSize,
    (currentPage + 1) * pageSize,
  );
  async function reviewTransaction(transaction, action) {
    const index = transaction.transactionIndex;
    if (sourceReviewSaving.current.has(index)) return;
    const input = sourceReviewInputs[transaction.transactionIndex] || {};
    const notes = (input.notes ?? transaction.reviewNotes ?? "").trim();
    const sourceCategory =
      input.sourceCategory ?? transaction.sourceCategory ?? "";
    if (!sourceCategory) {
      setSourceReviewError(
        "Choose a source category before saving either decision.",
      );
      return;
    }
    if (action === "CONFIRM_SOURCE" && sourceCategory === "UNKNOWN") {
      setSourceReviewError("Unknown source can only be marked unverified.");
      return;
    }
    if (sourceCategory === "OTHER" && !notes) {
      setSourceReviewError(
        "A Staff Review Note is required when “Other / ផ្សេងៗ” is selected.",
      );
      return;
    }
    if (action === "SOURCE_UNVERIFIED" && !deductionText) {
      setSourceReviewError("The source-review deduction is unavailable.");
      return;
    }
    sourceReviewSaving.current.add(index);
    setSourceReviewSavingRows((current) => ({ ...current, [index]: true }));
    setSourceReviewError("");
    setSourceReviewNotice("");
    try {
      const { data: response } = await api.post(
        `/bank-statements/documents/${documentId}/transactions/${transaction.transactionIndex}/source-review`,
        {
          action,
          sourceCategory,
          notes,
          evidenceReferences: transaction.evidenceReferences || [],
        },
      );
      const audit = response?.audit || {};
      const status =
        audit.status ||
        (action === "CONFIRM_SOURCE" ? "CONFIRMED" : "UNVERIFIED");
      const auditHistory = (
        Array.isArray(response?.auditHistory) ? response.auditHistory : []
      ).filter((entry) => entry.transactionIndex === index);
      if (auditHistory.length === 0 && audit.status) auditHistory.push(audit);
      const savedSourceCategory = audit.sourceCategory || sourceCategory;
      const sourceCategoryLabel = SOURCE_CATEGORIES.includes(savedSourceCategory)
        ? t(`bankSourceCategory_${savedSourceCategory}`)
        : audit.sourceCategoryLabel || savedSourceCategory;
      setSourceReviewResults((current) => ({
        ...current,
        [index]: {
          status,
          sourceCategory: savedSourceCategory,
          sourceCategoryLabel,
          reviewerId: audit.reviewerId,
          reviewedAt: audit.reviewedAt,
          notes: audit.notes ?? notes,
          reviewHistory: auditHistory,
          pendingFinalVerification:
            response?.transactionReview?.sourceDeduction?.status ===
            "PENDING_FINAL_VERIFICATION",
        },
      }));
      setSourceReviewInputs((current) => ({
        ...current,
        [index]: {
          ...current[index],
          sourceCategory: savedSourceCategory,
          notes: audit.notes ?? notes,
        },
      }));
      setExpandedSourceReviews((current) => ({ ...current, [index]: false }));
      setSourceReviewNotice(`Transaction source review saved: ${status}.`);
    } catch (error) {
      setSourceReviewError(
        error.response?.data?.message ||
          error.message ||
          "Review could not be saved.",
      );
    } finally {
      sourceReviewSaving.current.delete(index);
      setSourceReviewSavingRows((current) => {
        const next = { ...current };
        delete next[index];
        return next;
      });
    }
  }
  function updateSourceReviewInput(index, key, value) {
    setSourceReviewInputs((current) => ({
      ...current,
      [index]: { ...current[index], [key]: value },
    }));
  }

  return (
    <section className="rounded-xl border border-blue-100 bg-blue-50/50 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h4 className="font-semibold text-slate-900">
            {t("bankFinancialChecks")}
          </h4>
          <p className="mt-1 text-xs text-slate-600">
            {analysis.financialRequirementStatus || t("bankPendingReview")} ·
            {` ${t("bankAuthenticityNotConfirmed")}`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="rounded-lg bg-white px-3 py-2 text-sm font-bold text-blue-900">
            {t("bankCurrentCalculatedScore")}:{" "}
            {computedBankScore?.available
              ? `${Number(computedBankScore.points).toFixed(2)} / ${computedBankScore.maximum}${bankScorePercentage == null ? "" : ` (${bankScorePercentage}%)`}${computedBankScore.complete === false ? " · Partial" : ""}`
              : `${t("evidenceUnavailable")} / ${computedBankScore?.maximum ?? bankScore.maximum ?? "—"}`}
          </span>
          <span className="rounded-lg bg-white px-3 py-2 text-sm font-bold text-blue-900">
            {t("bankRequirementContribution")}:{" "}
            {requirementContribution?.available &&
            requirementContribution.points != null
              ? `${Number(requirementContribution.points).toFixed(2)} / ${requirementContribution.maximum}`
              : `${t("evidenceUnavailable")} / ${requirementContribution?.maximum ?? "—"}`}
          </span>
          <span className="rounded-lg bg-white px-3 py-2 text-sm font-bold text-blue-900">
            {t("bankConfirmedApplicationPoints")}:{" "}
            {requirementPointsMaximum == null
              ? t("evidenceUnavailable")
              : `${requirementPointsEarned == null ? t("bankNotYetEarned") : requirementPointsEarned} / ${requirementPointsMaximum}`}
          </span>
          <span className="rounded-lg bg-white px-3 py-2 text-sm font-bold text-emerald-800">
            {t("bankConfirmedScore")}:{" "}
            {confirmedBankScore.status === "CONFIRMED"
              ? `${confirmedBankScore.points} / ${confirmedBankScore.maximum}`
              : t("bankNotYetConfirmed")}
          </span>
          <button
            type="button"
            aria-expanded={showDetails}
            onClick={() => setShowDetails((value) => !value)}
            className="rounded-lg border border-blue-300 bg-white px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50"
          >
            {showDetails ? t("bankHideDetails") : t("bankViewDetailedAnalysis")}
          </button>
        </div>
      </div>
      {showDetails && (
        <div className="mt-4 space-y-4">
          {computedBankScore?.available &&
            computedBankScore.complete === false && (
              <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                {t("bankPartialScore")}: {computedBankScore.availableMaximumPoints ?? 0}{" "}
                {t("bankPartialScoreExplanation", { maximum: computedBankScore.maximum ?? "—" })}
              </p>
            )}
          <div className="grid gap-3 rounded-lg bg-white p-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
            {[
              ["Financial Evidence", analysis.financialEvidenceStatus],
              [
                "Balance Reconciliation",
                analysis.balanceReconciliationStatus ||
                  analysis.reconciliation?.status,
              ],
              [
                "Monthly Balance Verification",
                analysis.monthlyBalanceVerification,
              ],
              [
                "Financial Assessment",
                analysis.financialAssessmentStatus ||
                  analysis.financialRequirementStatus,
              ],
              [
                "Staff Review",
                requirementScore?.staffReviewStatus ||
                  analysis.staffReviewStatus,
              ],
              [
                "Transaction Source Review",
                requirementScore?.sourceReviewStatus ||
                  analysis.sourceReviewStatus,
              ],
              [
                "Document Review",
                requirementScore?.documentReviewStatus ||
                  analysis.documentReviewStatus ||
                  analysis.reviewStatus,
              ],
              ["Authenticity", analysis.authenticityStatus],
            ].map(([label, value]) => (
              <div key={label}>
                <p className="font-semibold text-slate-700">{label}</p>
                <p className="mt-1 text-slate-600">
                  {value || "NOT_AVAILABLE"}
                </p>
              </div>
            ))}
          </div>
          {computedBankScore?.components?.length > 0 && (
            <details className="rounded-lg bg-white p-3 text-xs">
              <summary className="cursor-pointer font-semibold text-slate-800">
                {t("bankEvidenceDetails")}
              </summary>
              <ul className="mt-2 space-y-3">
                {computedBankScore.components.map((component) => (
                  <li key={component.name}>
                    <strong>{component.name}:</strong>{" "}
                    {component.explanation || "Evidence unavailable."}
                    {component.evidence &&
                      Object.keys(component.evidence).length > 0 && (
                        <pre className="mt-1 overflow-auto rounded bg-slate-50 p-2 text-[11px]">
                          {JSON.stringify(component.evidence, null, 2)}
                        </pre>
                      )}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {(requirementScore?.bankDiagnosticScore ||
            analysis.bankStatementScore) &&
            (documentScore?.available ?? true) && (
              <div className="rounded-lg bg-white p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h5 className="font-semibold text-slate-800">
                    {t("bankAssessment")}
                  </h5>
                  <span className="rounded-md bg-slate-100 px-2 py-1 text-xs font-bold text-slate-700">
                    {["NEEDS_REVIEW", "INSUFFICIENT_DATA", "MANUAL_REVIEW"].includes(
                      String(bankScore.assessment || "").toUpperCase(),
                    )
                      ? t("bankPendingReview")
                      : bankScore.assessment || t("bankPendingReview")}
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-600">
                  {bankScore.assessmentNote || t("bankHumanReviewRequired")}
                </p>
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  {[
                    ["ending_balance", "Ending Balance"],
                    ["starting_balance", "Starting Balance"],
                    ["transaction_history", "Transaction History"],
                    ["transaction_period", "Transaction Period"],
                  ].map(([key, label]) => {
                    const item = bankScore.components?.[key];
                    return (
                      <p key={key} className="rounded bg-slate-50 p-2 text-xs">
                        <strong>{label}:</strong>{" "}
                        {item?.points == null
                          ? `Unavailable / ${item?.maximum ?? "—"}`
                          : `${Number(item.points).toFixed(2)} / ${item.maximum ?? "—"}`}
                      </p>
                    );
                  })}
                </div>
                <p className="mt-2 text-xs text-slate-600">
                  OCR confidence:{" "}
                  {analysis.ocrConfidence == null
                    ? "Unavailable"
                    : `${Math.round(Number(analysis.ocrConfidence) * 100)}%`}
                  {" · "}{t("bankBalanceReconciliation")}:{" "}
                  {analysis.balanceReconciliationStatus ||
                    analysis.reconciliation?.status ||
                    "NOT_AVAILABLE"}
                </p>
                <p className="mt-3 text-xs">
                  Confirmed Bank Score:{" "}
                  {confirmedBankScore?.status === "CONFIRMED"
                    ? `${Number(confirmedBankScore.points).toFixed(2)} / ${confirmedBankScore.maximum}`
                    : t("bankNotYetConfirmed")}{" "}
                  · {t("bankPendingReviews")}:{" "}
                  {bankScore.pendingTransactionReviews ?? "—"} ·
                </p>
                {bankScore.sourceReviewDeductionAudit && (
                  <p className="mt-2 text-xs font-medium text-slate-700">
                    UNVERIFIED transactions:{" "}
                    {bankScore.sourceReviewDeductionAudit
                      .unverifiedTransactionCount ?? 0}
                    {" · "}Total deduction: −
                    {Number(
                      bankScore.sourceReviewDeductionAudit
                        .totalDeductionPoints || 0,
                    ).toFixed(2)}{" "}
                    points
                    {" · "}Ending Balance deduction: −
                    {Number(
                      bankScore.sourceReviewDeductionAudit
                        .endingBalanceDeductedPoints || 0,
                    ).toFixed(2)}
                    {" · "}Score:{" "}
                    {Number(
                      bankScore.sourceReviewDeductionAudit
                        .endingBalanceCurrentPoints ??
                        bankScore.components?.ending_balance?.points ??
                        0,
                    ).toFixed(2)}
                    /{" "}
                    {Number(
                      bankScore.sourceReviewDeductionAudit
                        .endingBalanceBasePoints ??
                        bankScore.components?.ending_balance?.maximum ??
                        22.5,
                    ).toFixed(2)}
                    {" · "}Transaction History deduction: −
                    {Number(
                      bankScore.sourceReviewDeductionAudit
                        .transactionHistoryDeductedPoints || 0,
                    ).toFixed(2)}
                    {" · "}Score:{" "}
                    {Number(
                      bankScore.sourceReviewDeductionAudit
                        .transactionHistoryCurrentPoints ?? 0,
                    ).toFixed(2)}
                    /{" "}
                    {Number(
                      bankScore.sourceReviewDeductionAudit
                        .transactionHistoryBasePoints ?? 9,
                    ).toFixed(2)}
                  </p>
                )}
              </div>
            )}
          <section className="space-y-3 rounded-lg bg-white p-3">
            <h5 className="text-sm font-semibold text-slate-800">
              {t("bankSourceReviews")}
            </h5>
            <p className="text-xs text-slate-600">
              {t("bankSourceReviewDescription")}
            </p>
            {sourceReviewError && (
              <p role="alert" className="text-sm text-red-700">
                {sourceReviewError}
              </p>
            )}
            {sourceReviewNotice && (
              <p role="status" className="text-sm text-green-700">
                {sourceReviewNotice}
              </p>
            )}
            {reviewableTransactions.length === 0 && (
              <p className="text-xs text-slate-600">
                {t("bankNoSourceReviews")}
              </p>
            )}
            {reviewableTransactions.map((transaction) => {
                const index = transaction.transactionIndex;
                const input = sourceReviewInputs[index] || {};
                const savedReview = sourceReviewResults[index] || {};
                const reviewHistory = savedReview.reviewHistory?.length
                  ? savedReview.reviewHistory
                  : transaction.reviewHistory || [];
                const reviewNotes =
                  savedReview.notes ?? transaction.reviewNotes;
                const sourceCategory =
                  input.sourceCategory ?? transaction.sourceCategory ?? "";
                const reviewNote = (
                  input.notes ??
                  transaction.reviewNotes ??
                  ""
                ).trim();
                const noteRequired = sourceCategory === "OTHER";
                const sourceReviewFlags = transaction.transactionFlags || [];
                const hasLowBalanceFlag = sourceReviewFlags.some(
                  (flag) =>
                    flag.flagType === "TRANSACTION_BALANCE_BELOW_MINIMUM",
                );
                const direction = String(
                  transaction.direction || "",
                ).toLowerCase();
                const reviewStatus =
                  savedReview.status ||
                  transaction.status ||
                  "PENDING_REVIEW";
                const sourceCategoryLabel =
                  savedReview.sourceCategoryLabel ||
                  transaction.sourceCategoryLabel;
                const decisionLabel =
                  reviewStatus === "CONFIRMED"
                    ? "Confirm source"
                    : reviewStatus === "UNVERIFIED"
                      ? "Source unverified"
                      : "Pending review";
                return (
                  <article
                    key={index}
                    className="rounded border border-slate-200 p-3 text-xs"
                  >
                    <p className="font-semibold">
                      Transaction date: {transaction.date || "Date unavailable"}
                    </p>
                    <p className="mt-1">
                      {transaction.description || "Description unavailable"} ·
                      Page {transaction.page || "—"} · Ref{" "}
                      {transaction.reference || "—"}
                    </p>
                    <p className="mt-1">
                      Money In:{" "}
                      {direction === "credit"
                        ? money(transaction.amount, transaction.currency)
                        : "—"}{" "}
                      · Money Out:{" "}
                      {direction === "debit"
                        ? money(transaction.amount, transaction.currency)
                        : "—"}
                    </p>
                    <p
                      className={`mt-1 ${hasLowBalanceFlag ? "integration-low-balance-amount" : ""}`}
                    >
                      Balance:{" "}
                      {transaction.balance == null ||
                      String(transaction.balance).trim() === ""
                        ? "Balance unavailable"
                        : money(
                            transaction.balance,
                            transaction.balanceCurrency || transaction.currency,
                          )}
                    </p>
                    <p className="mt-1">
                      Sender: {transaction.sender || "Unavailable"} · Receiver:{" "}
                      {transaction.receiver ||
                        transaction.counterparty ||
                        "Unavailable"}
                    </p>
                    <p className="mt-1">
                      USD equivalent: {money(transaction.amountUsd, "USD")} ·
                      Rate: {Number(transaction.exchangeRateToUsd).toFixed(6)}{" "}
                      USD per {transaction.currency} · Review threshold:{" "}
                      {money(transaction.staffReviewThresholdUsd, "USD")}
                    </p>
                    <p className="mt-1 break-words">
                      Detected source:{" "}
                      {transaction.sourceEvidence ||
                        transaction.detectedSource ||
                        sourceCategoryLabel ||
                        "Unavailable"}
                    </p>
                    <p className="mt-1">
                      Risk indicators:{" "}
                      {transaction.riskIndicators.length
                        ? transaction.riskIndicators
                            .map((item) => `${item.code}: ${item.reason}`)
                            .join(" · ")
                        : "None identified; review is based on the configured amount threshold."}
                    </p>
                    <p className="mt-1 font-semibold">
                      Staff review decision: {decisionLabel}
                    </p>
                    <p className="mt-1">Review status: {reviewStatus}</p>
                    {sourceReviewFlags.length > 0 && (
                      <div className="mt-1 grid gap-1">
                        <strong>{t("bankInformationalFlags")}</strong>
                        {sourceReviewFlags.map((flag) => (
                          <span
                            key={flag.flagType}
                            className={
                              flag.flagType ===
                              "TRANSACTION_BALANCE_BELOW_MINIMUM"
                                ? "integration-review-balance-flag"
                                : "integration-review-flag-label"
                            }
                          >
                            {flag.flagType === "MONEY_IN_THRESHOLD"
                              ? `Money In flag · ${money(flag.amountUsd, "USD")} ≥ ${money(flag.thresholdUsd, "USD")}`
                              : flag.flagType === "MONEY_OUT_THRESHOLD"
                                ? `Money Out flag · ${money(flag.amountUsd, "USD")} ≥ ${money(flag.thresholdUsd, "USD")}`
                                : `Balance below minimum · ${money(flag.amountUsd, "USD")} < ${money(flag.thresholdUsd, "USD")}`}
                            {" · no score deduction"}
                          </span>
                        ))}
                      </div>
                    )}
                    <p className="mt-1">
                      Source review deduction:{" "}
                      {savedReview.pendingFinalVerification &&
                      reviewStatus === "UNVERIFIED"
                        ? "UNVERIFIED — pending final verification"
                        : Number(transaction.sourceDeduction?.points) > 0
                        ? `−${Number(transaction.sourceDeduction.points).toFixed(2)} points`
                        : transaction.sourceDeduction?.status ===
                            "PENDING_POLICY_EXCLUDED"
                          ? "No deduction · pending review"
                          : transaction.sourceDeduction?.status ===
                              "SOURCE_CONFIRMED"
                            ? "No deduction · source confirmed"
                            : transaction.sourceDeduction?.status ===
                                "PENDING_REVIEW"
                              ? "No deduction · pending review"
                              : "No source deduction"}
                    </p>
                    {sourceCategoryLabel && (
                      <p className="mt-1">
                        Source category:{" "}
                        {sourceCategoryLabel}
                      </p>
                    )}
                    {reviewNotes && (
                      <p className="mt-1 break-words">
                        Staff Review Note: {reviewNotes}
                      </p>
                    )}
                    {(savedReview.reviewerId || transaction.reviewerId) && (
                      <p className="mt-1">
                        Reviewer{" "}
                        {savedReview.reviewerId || transaction.reviewerId} ·{" "}
                        {savedReview.reviewedAt || transaction.reviewedAt}
                      </p>
                    )}
                    {canManage && (
                      <button
                        type="button"
                        className="mt-3 rounded bg-blue-700 px-3 py-2 text-white"
                        aria-expanded={Boolean(expandedSourceReviews[index])}
                        onClick={() =>
                          setExpandedSourceReviews((current) => ({
                            ...current,
                            [index]: !current[index],
                          }))
                        }
                      >
                        {expandedSourceReviews[index]
                          ? "Hide source review actions"
                          : "Review source"}
                      </button>
                    )}
                    {canManage && expandedSourceReviews[index] && (
                      <div className="mt-3 grid gap-2">
                        <label className="grid gap-1">
                          ប្រភេទប្រភពប្រាក់
                          <select
                            required
                            aria-required="true"
                            value={
                              input.sourceCategory ??
                              transaction.sourceCategory ??
                              ""
                            }
                            onChange={(event) =>
                              updateSourceReviewInput(
                                index,
                                "sourceCategory",
                                event.target.value,
                              )
                            }
                          >
                            <option value="">{t("bankSelectSourceCategory")}</option>
                            {SOURCE_CATEGORIES.map((value) => (
                              <option key={value} value={value}>
                                {t(`bankSourceCategory_${value}`)}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="grid gap-1">
                          Staff Review Note
                          {noteRequired && (
                            <span className="text-red-700"> *</span>
                          )}
                          <textarea
                            aria-required={noteRequired}
                            rows={4}
                            value={input.notes ?? transaction.reviewNotes ?? ""}
                            onChange={(event) =>
                              updateSourceReviewInput(
                                index,
                                "notes",
                                event.target.value,
                              )
                            }
                            placeholder={t("bankReviewNotePlaceholder")}
                          />
                        </label>
                        {noteRequired && !reviewNote && (
                          <p role="status" className="text-sm text-red-700">
                            {t("bankStaffReviewNoteRequired")}
                          </p>
                        )}
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            aria-describedby={
                              sourceCategory === "UNKNOWN"
                                ? `unknown-source-help-${index}`
                                : undefined
                            }
                            className="rounded bg-blue-700 px-3 py-2 text-white disabled:cursor-not-allowed disabled:opacity-50"
                            disabled={
                              sourceReviewSaving.current.has(
                                transaction.transactionIndex,
                              ) ||
                              !sourceCategory ||
                              sourceCategory === "UNKNOWN" ||
                              (noteRequired && !reviewNote)
                            }
                            onClick={() =>
                              reviewTransaction(transaction, "CONFIRM_SOURCE")
                            }
                          >
                            {t("bankConfirmSource")}
                          </button>
                          <button
                            type="button"
                            className="rounded bg-amber-700 px-3 py-2 text-white disabled:opacity-50"
                            disabled={
                              sourceReviewSaving.current.has(
                                transaction.transactionIndex,
                              ) ||
                              !sourceCategory ||
                              (noteRequired && !reviewNote) ||
                              !deductionText
                            }
                            onClick={() =>
                              reviewTransaction(
                                transaction,
                                "SOURCE_UNVERIFIED",
                              )
                            }
                          >
                            {t("bankSourceUnverified")}
                          </button>
                          <span aria-live="polite">
                            {sourceReviewSavingRows[index]
                              ? "Saving…"
                              : sourceReviewResults[index]
                                    ?.pendingFinalVerification &&
                                  sourceReviewResults[index]?.status ===
                                    "UNVERIFIED"
                                ? "UNVERIFIED — pending final verification"
                                : deductionText
                                ? `Potential final deduction · ${deductionText}`
                              : "Source-review deduction unavailable"}
                          </span>
                        </div>
                        {sourceCategory === "UNKNOWN" && (
                          <p
                            id={`unknown-source-help-${index}`}
                            role="status"
                            className="text-sm font-medium text-amber-800"
                          >
                            ប្រភពប្រាក់មិនច្បាស់លាស់ — អាចជ្រើសរើស Source
                            unverified បានតែប៉ុណ្ណោះ។
                          </p>
                        )}
                      </div>
                    )}
                    {reviewHistory.length > 0 && (
                      <details className="mt-3">
                        <summary className="cursor-pointer font-semibold">
                          {t("bankReviewHistoryCount", { count: reviewHistory.length })}
                        </summary>
                        <ol className="mt-2 list-decimal space-y-2 pl-5">
                          {reviewHistory.map((entry, historyIndex) => (
                            <li
                              key={`${entry.reviewedAt || "review"}-${historyIndex}`}
                            >
                              <strong>
                                {entry.status || "PENDING_REVIEW"}
                              </strong>
                              {entry.sourceCategoryLabel && (
                                <> · {entry.sourceCategoryLabel}</>
                              )}
                              {" · "}
                              {entry.reviewerId ||
                                "Reviewer unavailable"} ·{" "}
                              {entry.reviewedAt || "Date unavailable"}
                              <p className="mt-1 break-words">
                                {entry.notes || "No note recorded"}
                              </p>
                              {entry.evidenceReferences?.length > 0 && (
                                <p>
                                  Evidence references:{" "}
                                  {entry.evidenceReferences.join(", ")}
                                </p>
                              )}
                            </li>
                          ))}
                        </ol>
                      </details>
                    )}
                  </article>
                );
            })}
            {analysis.sourceReviewAudit?.length > 0 && (
              <details>
                <summary className="cursor-pointer font-semibold">
                  {t("bankTransactionReviewAuditHistory")}
                </summary>
                <pre className="mt-2 max-h-64 overflow-auto text-xs">
                  {JSON.stringify(analysis.sourceReviewAudit, null, 2)}
                </pre>
              </details>
            )}
          </section>
          {additionalBalanceFlags.length > 0 && (
            <section className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs">
              <h5 className="font-semibold text-red-800">
                {t("bankLowTransactionBalancesInfo")}
              </h5>
              <ul className="mt-2 grid gap-2 sm:grid-cols-2">
                {additionalBalanceFlags.map((flag) => (
                  <li
                    key={`${flag.transactionId}-${flag.flagType}`}
                    className="rounded-md border border-red-200 bg-white p-2"
                  >
                    <p className="font-semibold">
                      {flag.date || "Date unavailable"} ·{" "}
                      {flag.transactionAmountUsd == null
                        ? "Transaction amount unavailable"
                        : money(flag.transactionAmountUsd, "USD")}{" "}
                      · {flag.direction || "Direction unavailable"}
                    </p>
                    <p className="mt-1 integration-low-balance-amount">
                      Balance below minimum ·{" "}
                      {money(flag.balanceUsd ?? flag.amountUsd, "USD")} &lt;{" "}
                      {money(flag.thresholdUsd, "USD")}
                    </p>
                    <p className="mt-1 text-slate-600">
                      Ref {flag.transactionReference || "Unavailable"}
                      {flag.page ? ` · Page ${flag.page}` : ""}
                    </p>
                    <p className="mt-1 text-slate-600">
                      {t("bankInformationalNoDeduction")}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              ["Bank", analysis.accountInformation?.bankName],
              [
                "Account holder",
                analysis.accountInformation?.accountHolderName,
              ],
              ["Account number", analysis.accountInformation?.accountNumber],
              ["Currency", analysis.accountInformation?.currency],
            ].map(([label, value]) => (
              <div key={label} className="rounded-lg bg-white p-3">
                <p className="text-xs text-slate-500">{label}</p>
                <p className="mt-1 break-words text-sm font-semibold text-slate-800">
                  {value || "NOT_AVAILABLE"}
                </p>
              </div>
            ))}
          </div>
          <div className="rounded-lg bg-white p-3 text-sm">
            <h5 className="font-semibold text-slate-800">
              {t("bankOcrStatementPeriod")}
            </h5>
            <p className="mt-1 text-xs text-slate-600">
              {analysis.ocrProcessingSummary?.status || "NOT_AVAILABLE"} ·{" "}
              {analysis.ocrProcessingSummary?.pagesProcessed ?? 0}/
              {analysis.ocrProcessingSummary?.totalPages ??
                analysis.documentInformation?.ocrPageCount ??
                0}{" "}
              pages processed · {transactions.length} normalized transactions ·{" "}
              {invalid.length} requiring review
            </p>
            {hasRequiredBalance && (
              <p className="mt-1 text-xs text-slate-600">
                Required minimum balance: USD{" "}
                {requiredBalanceUsd.toLocaleString(locale)}
              </p>
            )}
            {observedStatementPeriod && (
              <p className="mt-1 text-xs text-slate-600">
                Observed statement period: {observedStatementPeriod.start} —{" "}
                {observedStatementPeriod.end} ({observedStatementPeriod.days}{" "}
                days)
              </p>
            )}
            {scoringAnalysisPeriod && (
              <p className="mt-1 text-xs text-slate-600">
                Bank scoring analysis window: {scoringAnalysisPeriod.start} —{" "}
                {scoringAnalysisPeriod.end} ({scoringAnalysisPeriod.days} days)
              </p>
            )}
            {analysis.statementPeriod?.status && (
              <p className="mt-1 text-xs text-slate-500">
                Scoring-window status: {analysis.statementPeriod.status}
              </p>
            )}
          </div>
          <div className="overflow-x-hidden rounded-lg bg-white p-3">
            <h5 className="text-sm font-semibold text-slate-800">
              {t("bankMonthlyFinancialSummary")}
            </h5>
            <table className="mt-2 w-full table-fixed text-left text-xs">
              <thead className="text-slate-500">
                <tr>
                  <th className="w-[10%] py-1 pr-3">{t("bankMonth")}</th>
                  <th className="w-[12%] py-1 pr-3">{t("bankCredits")}</th>
                  <th className="w-[12%] py-1 pr-3">{t("bankDebits")}</th>
                  <th className="w-[12%] py-1 pr-3">{t("bankTransactions")}</th>
                  <th className="w-[21%] py-1 pr-3">{t("bankClosingBalance")}</th>
                  <th className="w-[17%] py-1 pr-3">{t("bankEvidenceStatus")}</th>
                  <th className="w-[16%] py-1">{t("bankSource")}</th>
                </tr>
              </thead>
              <tbody>
                {monthly.length ? (
                  monthly.map((item) => {
                    const check = checks.find(
                      (entry) => entry.month === item.month,
                    );
                    const closingBalance =
                      check?.closingBalance ?? item.closingBalance;
                    const minimumBalanceStatus =
                      check?.minimumBalanceStatus ?? item.minimumBalanceStatus;
                    const minimumRequired =
                      check?.minimumRequired ?? item.minimumRequired;
                    const shortfall = check?.shortfall ?? item.shortfall;
                    return (
                      <tr
                        key={item.month}
                        className="border-t border-slate-100"
                      >
                        <td className="break-words py-1 pr-3">{item.month}</td>
                        <td className="break-words py-1 pr-3">
                          {money(item.totalDeposits, item.currency)}
                        </td>
                        <td className="break-words py-1 pr-3">
                          {money(item.totalWithdrawals, item.currency)}
                        </td>
                        <td className="break-words py-1 pr-3">
                          {item.transactionCount ??
                            (item.incomingCount || 0) +
                              (item.outgoingCount || 0)}
                        </td>
                        <td className="break-words py-1 pr-3 [overflow-wrap:anywhere]">
                          {minimumBalanceStatus === "BELOW_MINIMUM" ? (
                            <>
                              <p className="font-semibold text-red-700">
                                {t("bankBelowMinimumManualReview")}
                              </p>
                              <p className="mt-1 font-medium text-red-700">
                                Closing balance:{" "}
                                {monthlyBalance(closingBalance, item.currency)}{" "}
                                · Minimum:{" "}
                                {monthlyBalance(minimumRequired, "USD")} ·
                                Shortfall: {monthlyBalance(shortfall, "USD")}
                              </p>
                            </>
                          ) : closingBalance == null ? (
                            "Balance unavailable"
                          ) : (
                            monthlyBalance(closingBalance, item.currency)
                          )}
                        </td>
                        <td className="break-words py-1 pr-3 [overflow-wrap:anywhere]">
                          {check?.status ||
                            item.closingBalanceStatus ||
                            "NOT_AVAILABLE"}
                        </td>
                        <td className="break-words py-1 [overflow-wrap:anywhere]">
                          {check?.sourcePage
                            ? `Page ${check.sourcePage}${check.sourceTransaction ? ` · ref ${check.sourceTransaction}` : ""}${check.sourceDate ? ` · ${check.sourceDate}` : ""}`
                            : item.closingBalanceSource || "—"}
                        </td>
                      </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td colSpan="7" className="py-2 text-slate-500">
                      {t("bankMonthlyEvidenceUnavailable")}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-lg bg-white p-3 text-xs">
              <h5 className="font-semibold">{t("bankBalanceReconciliation")}</h5>
              <p className="mt-1">
                {analysis.reconciliation?.status || "NOT_AVAILABLE"}
              </p>
              <p>
                Expected:{" "}
                {money(analysis.reconciliation?.expected_closing_balance)} ·
                Extracted:{" "}
                {money(analysis.reconciliation?.extracted_closing_balance)}
              </p>
            </div>
            <div className="rounded-lg bg-white p-3 text-xs">
              <h5 className="font-semibold">{t("bankAccountHolderEvidence")}</h5>
              <p className="mt-1">
                {t("bankAccountHolderPrivacyNote")}
              </p>
              <p className="mt-1">
                {analysis.accountHolderCheck?.status || "Pending review"} ·{" "}
                {analysis.accountHolderCheck?.reason ||
                  "Name evidence unavailable."}
              </p>
            </div>
          </div>
          {analysis.sourceOfFundsAnalysis && (
            <div className="rounded-lg bg-white p-3 text-xs">
              <h5 className="font-semibold">{t("bankSourceOfFunds")}</h5>
              <p className="mt-1">
                {analysis.sourceOfFundsAnalysis.status || "Pending review"}
              </p>
              <p>{analysis.sourceOfFundsAnalysis.note}</p>
            </div>
          )}
          {analysis.reviewFlags?.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs">
              <h5 className="font-semibold text-amber-900">{t("bankReviewFlags")}</h5>
              <ul className="mt-1 list-disc pl-5">
                {analysis.reviewFlags.map((flag, index) => (
                  <li key={`${flag.code}-${index}`}>{flag.reason}</li>
                ))}
              </ul>
            </div>
          )}
          {(transactions.length > 0 || invalid.length > 0) && (
            <details className="rounded-lg bg-white p-3">
              <summary className="cursor-pointer text-sm font-semibold">
                {t("bankTransactionHistory")}
              </summary>
              <div className="mt-3 grid gap-2 sm:grid-cols-3">
                <input
                  type="search"
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setPage(0);
                  }}
                  placeholder={t("bankSearchTransactions")}
                  className="rounded-lg border px-3 py-2 text-sm"
                />
                <input
                  type="date"
                  value={fromDate}
                  onChange={(event) => {
                    setFromDate(event.target.value);
                    setPage(0);
                  }}
                  aria-label={t("bankFromDate")}
                  className="rounded-lg border px-3 py-2 text-sm"
                />
                <input
                  type="date"
                  value={toDate}
                  onChange={(event) => {
                    setToDate(event.target.value);
                    setPage(0);
                  }}
                  aria-label={t("bankToDate")}
                  className="rounded-lg border px-3 py-2 text-sm"
                />
                <select
                  value={direction}
                  onChange={(event) => {
                    setDirection(event.target.value);
                    setPage(0);
                  }}
                  className="rounded-lg border px-3 py-2 text-sm"
                >
                  <option value="all">{t("bankAllDirections")}</option>
                  <option value="debit">{t("bankDebit")}</option>
                  <option value="credit">{t("bankCredit")}</option>
                </select>
              </div>
              <div className="mt-3 max-h-72 overflow-x-hidden overflow-y-auto">
                <table className="w-full table-fixed text-left text-xs">
                  <thead className="text-slate-500">
                    <tr>
                      <th className="w-[10%] py-1 pr-2">{t("bankDate")}</th>
                      <th className="w-[26%] py-1 pr-2">{t("bankDescription")}</th>
                      <th className="w-[9%] py-1 pr-2">{t("bankDebit")}</th>
                      <th className="w-[9%] py-1 pr-2">{t("bankCredit")}</th>
                      <th className="w-[10%] py-1 pr-2">{t("bankBalance")}</th>
                      <th className="w-[7%] py-1 pr-2">{t("bankCurrency")}</th>
                      <th className="w-[6%] py-1 pr-2">{t("bankPage")}</th>
                      <th className="w-[11%] py-1 pr-2">{t("bankStatus")}</th>
                      <th className="w-[12%] py-1">{t("bankEvidence")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((item, index) => (
                      <tr
                        key={`${item.date}-${item.page}-${currentPage}-${index}`}
                        className="border-t"
                      >
                        <td className="break-words py-1 pr-2">
                          {item.date || "—"}
                        </td>
                        <td className="max-w-0 break-words py-1 pr-2 [overflow-wrap:anywhere]">
                          {item.description || "—"}
                        </td>
                        <td className="py-1 pr-2">
                          {item.direction === "debit"
                            ? money(item.amount, item.currency)
                            : "—"}
                        </td>
                        <td className="py-1 pr-2">
                          {item.direction === "credit"
                            ? money(item.amount, item.currency)
                            : "—"}
                        </td>
                        <td className="py-1 pr-2">
                          {money(item.running_balance, item.currency)}
                        </td>
                        <td className="py-1 pr-2">{item.currency || "—"}</td>
                        <td className="py-1 pr-2">{item.page ?? "—"}</td>
                        <td className="py-1 pr-2">
                          {item.extraction_status === "NEEDS_REVIEW"
                            ? "Pending review"
                            : item.extraction_status || "Pending review"}
                        </td>
                        <td className="max-w-0 break-words py-1 [overflow-wrap:anywhere]">
                          {item.evidence || "—"}
                        </td>
                      </tr>
                    ))}
                    {!visible.length && (
                      <tr>
                        <td colSpan="9" className="py-3 text-slate-500">
                          {t("bankNoMatchingTransactions")}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <div className="mt-3 flex items-center justify-between text-xs">
                <span>
                  {filtered.length
                    ? `Transaction page ${currentPage + 1} of ${pages}`
                    : "No results"}
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={!currentPage}
                    onClick={() => setPage(currentPage - 1)}
                    className="rounded border px-3 py-1 disabled:opacity-40"
                  >
                    {t("previousPage")}
                  </button>
                  <button
                    type="button"
                    disabled={!pages || currentPage >= pages - 1}
                    onClick={() => setPage(currentPage + 1)}
                    className="rounded border px-3 py-1 disabled:opacity-40"
                  >
                    {t("nextPage")}
                  </button>
                </div>
              </div>
            </details>
          )}
        </div>
      )}
      <p className="text-xs text-slate-500">{analysis.disclaimer}</p>
    </section>
  );
}
