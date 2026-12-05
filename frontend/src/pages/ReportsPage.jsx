import { useCallback, useMemo, useRef, useState } from "react";
import {
  ArrowDownToLine,
  ArrowRight,
  FileCheck2,
  Search,
  Trash2,
} from "lucide-react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { deleteReportOptimistically } from "./reportDelete";
import { api, useSecureData } from "./pageUtils";

const EMPTY_REPORT_DATA = {
  applications: [],
  documents: [],
};

function getId(record) {
  return String(record?._id || record?.id || "");
}

function getDate(value) {
  if (!value) return null;

  const date = new Date(value);

  return Number.isNaN(date.getTime()) ? null : date;
}

function normalizeDocumentStatus(document) {
  const status = String(
    document?.status ||
      document?.automatedVerificationStatus ||
      document?.automatedVerification?.status ||
      document?.verificationStatus ||
      document?.verification?.status ||
      "",
  ).toUpperCase();

  if (["VERIFIED", "APPROVED", "PASSED", "PASS"].includes(status)) {
    return "verified";
  }

  if (["REJECTED", "FAILED", "FAIL"].includes(status)) {
    return "rejected";
  }

  return "pending";
}

function getApplicationStatus(application, documents) {
  const status = String(application?.status || "").toUpperCase();

  if (
    ["REJECTED", "FINAL_FAIL", "FAILED"].includes(status) ||
    documents.some(
      (document) => normalizeDocumentStatus(document) === "rejected",
    )
  ) {
    return "rejected";
  }

  const verificationPercentage = Number(application?.verificationPercentage);

  if (
    ["FINAL_PASS", "APPROVED", "VERIFIED"].includes(status) ||
    (application?.hasVerificationResult === true &&
      Number.isFinite(verificationPercentage) &&
      verificationPercentage >= 100 &&
      documents.length > 0 &&
      documents.every(
        (document) => normalizeDocumentStatus(document) === "verified",
      ))
  ) {
    return "verified";
  }

  return "pending";
}

function getApplicationScore(application) {
  const readiness = application?.documentReadiness;

  const score =
    readiness && typeof readiness === "object" ? readiness.score : readiness;

  const value =
    score ??
    application?.completenessScore ??
    application?.documentAssessmentScore;

  if (value === null || value === undefined || value === "") {
    return null;
  }

  const parsed = Number(value);

  return Number.isFinite(parsed) ? parsed : null;
}

function formatPercent(value) {
  return `${Number(value || 0).toFixed(1)}%`;
}

function formatDate(value, locale) {
  const date = getDate(value);

  return date
    ? new Intl.DateTimeFormat(locale, {
        year: "numeric",
        month: "short",
        day: "numeric",
      }).format(date)
    : "—";
}

function exportCsv(rows, labels) {
  const csvEscape = (value) => {
    const text = String(value ?? "");
    const safeText = /^[=+\-@]/.test(text) ? `'${text}` : text;

    return `"${safeText.replace(/"/g, '""')}"`;
  };

  const lines = [
    labels,
    ...rows.map((row) => [
      row.applicationNumber,
      row.applicant,
      row.visaType,
      row.documentCount,
      row.score === null ? "" : `${row.score}%`,
      row.status,
      row.date ? row.date.toISOString() : "",
    ]),
  ];

  const blob = new Blob(
    [
      `\uFEFF${lines
        .map((line) => line.map(csvEscape).join(","))
        .join("\r\n")}`,
    ],
    { type: "text/csv;charset=utf-8" },
  );

  const url = URL.createObjectURL(blob);
  const link = window.document.createElement("a");

  link.href = url;
  link.download = "verification-reports.csv";
  link.click();

  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

export default function ReportsPage() {
  const { t, i18n } = useTranslation();

  const [periodDays, setPeriodDays] = useState(30);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [hiddenReportIds, setHiddenReportIds] = useState(() => new Set());
  const [pendingDeleteIds, setPendingDeleteIds] = useState(() => new Set());
  const pendingDeleteIdsRef = useRef(new Set());
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleteNotice, setDeleteNotice] = useState(null);

  const [now] = useState(() => new Date());

  // Keep the loader reference stable between renders.
  const loadReportData = useCallback(async () => {
    const response = await api.get("/reports/statistics");

    return {
      applications: Array.isArray(response.data?.applications)
        ? response.data.applications
        : [],
      documents: [],
    };
  }, []);

  const { data, loading, error, reload } = useSecureData(
    loadReportData,
    EMPTY_REPORT_DATA,
  );

  const locale = i18n.language?.startsWith("km") ? "km-KH" : "en-US";

  const applications = useMemo(
    () => (Array.isArray(data?.applications) ? data.applications : []),
    [data],
  );

  const currentStart = useMemo(() => {
    const start = new Date(now);

    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - periodDays + 1);

    return start;
  }, [now, periodDays]);

  const reportRows = useMemo(() => {
    return applications
      .map((application) => {
        const applicationId = getId(application);

        const date =
          getDate(application.reportDate) ||
          getDate(application.updatedAt) ||
          getDate(application.createdAt);

        const applicant =
          application.applicantName ||
          application.fullName ||
          (typeof application.applicant === "string"
            ? application.applicant
            : application.applicant?.fullName) ||
          application.customerName ||
          "";

        const visaType =
          application.visaTypeName ||
          application.visaCategory ||
          application.visaType?.name ||
          application.visaTypeCode ||
          "";

        return {
          id: applicationId,

          applicationNumber:
            application.applicationNumber ||
            application.applicationNo ||
            applicationId,

          applicant,
          visaType,

          documentCount: Number(application.documentCount || 0),

          score:
            application.score == null
              ? getApplicationScore(application)
              : Number(application.score),

          status:
            application.reportStatus || getApplicationStatus(application, []),

          date,
        };
      })
      .filter(
        (row) =>
          !hiddenReportIds.has(row.id) &&
          row.date &&
          row.date >= currentStart &&
          row.date <= now &&
          (statusFilter === "all" || row.status === statusFilter) &&
          `${row.applicationNumber} ${row.applicant} ${row.visaType}`
            .toLowerCase()
            .includes(query.trim().toLowerCase()),
      )
      .sort((left, right) => right.date - left.date);
  }, [applications, currentStart, hiddenReportIds, now, query, statusFilter]);

  const handleExport = () =>
    exportCsv(reportRows, [
      t("reportApplication"),
      t("applicant"),
      t("visaType"),
      t("reportDocuments"),
      t("reportScore"),
      t("status"),
      t("reportUpdated"),
    ]);

  const handleDelete = (row) => {
    if (pendingDeleteIdsRef.current.has(row.id)) return;
    setDeleteNotice(null);
    setDeleteTarget(row);
  };

  const confirmDelete = async () => {
    const row = deleteTarget;
    if (!row) return;

    setDeleteTarget(null);
    const result = await deleteReportOptimistically({
      id: row.id,
      pendingIds: pendingDeleteIdsRef,
      setPendingIds: setPendingDeleteIds,
      setHiddenIds: setHiddenReportIds,
      deleteRequest: (id) =>
        api.delete(`/visa-types/applications/${encodeURIComponent(id)}`),
    });

    if (result.status === "deleted") {
      setDeleteNotice({
        type: "success",
        message: t("reportDeleteSuccess", {
          application: row.applicationNumber,
          defaultValue: "Application report {{application}} removed.",
        }),
      });
    } else if (result.status === "failed") {
      setDeleteNotice({
        type: "error",
        message:
          result.error?.response?.data?.message ||
          t("reportDeleteError", {
            defaultValue: "The application report could not be deleted.",
          }),
      });
    }
  };

  return (
    <div className="space-y-6 p-4 sm:p-6 lg:p-8">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-blue-700">
            <FileCheck2 size={18} />
            {t("reports")}
          </div>

          <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
            {t("reportTitle")}
          </h1>

          <p className="mt-1 max-w-2xl text-sm text-slate-500">
            {t("reportDescription")}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="report-period">
            {t("reportDateRange")}
          </label>

          <select
            id="report-period"
            className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-700 shadow-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
            value={periodDays}
            onChange={(event) => setPeriodDays(Number(event.target.value))}
          >
            <option value={7}>{t("reportLast7Days")}</option>

            <option value={30}>{t("reportLast30Days")}</option>

            <option value={90}>{t("reportLast90Days")}</option>

            <option value={365}>{t("reportLast12Months")}</option>
          </select>

          <button
            type="button"
            onClick={handleExport}
            disabled={loading || reportRows.length === 0}
            className="inline-flex h-10 items-center gap-2 rounded-lg bg-blue-700 px-4 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <ArrowDownToLine size={16} />
            {t("reportExport")}
          </button>
        </div>
      </header>

      {deleteNotice && (
        <div
          className={`rounded-xl border px-4 py-3 text-sm ${
            deleteNotice.type === "success"
              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
              : "border-red-200 bg-red-50 text-red-800"
          }`}
          role={deleteNotice.type === "success" ? "status" : "alert"}
        >
          {deleteNotice.message}
        </div>
      )}

      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="flex flex-col gap-4 border-b border-slate-100 p-5 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <h2 className="font-semibold text-slate-900">
                {t("reportRecentTitle")}
              </h2>

              <p className="mt-1 text-sm text-slate-500">
                {t("reportRecentDescription")}
              </p>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row">
              <label className="relative block">
                <span className="sr-only">{t("reportSearch")}</span>

                <Search
                  size={16}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                />

                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={t("reportSearch")}
                  className="h-10 w-full rounded-lg border border-slate-200 bg-white pl-9 pr-3 text-sm outline-none placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-100 sm:w-64"
                />
              </label>

              <label>
                <span className="sr-only">{t("filterByStatus")}</span>

                <select
                  value={statusFilter}
                  onChange={(event) => setStatusFilter(event.target.value)}
                  className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-700 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100 sm:w-40"
                >
                  <option value="all">{t("reportAllStatuses")}</option>

                  <option value="verified">{t("reportVerified")}</option>

                  <option value="rejected">{t("reportRejected")}</option>

                  <option value="pending">{t("reportPending")}</option>
                </select>
              </label>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-100 text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-5 py-3 font-semibold">
                    {t("reportApplication")}
                  </th>

                  <th className="px-5 py-3 font-semibold">{t("applicant")}</th>

                  <th className="px-5 py-3 font-semibold">{t("visaType")}</th>

                  <th className="px-5 py-3 font-semibold">
                    {t("reportDocuments")}
                  </th>

                  <th className="px-5 py-3 font-semibold">
                    {t("reportScore")}
                  </th>

                  <th className="px-5 py-3 font-semibold">{t("status")}</th>

                  <th className="px-5 py-3 font-semibold">
                    {t("reportUpdated")}
                  </th>

                  <th className="px-5 py-3 font-semibold">
                    <span className="sr-only">{t("viewReport")}</span>
                  </th>

                  <th className="px-5 py-3 font-semibold">
                    <span className="sr-only">Delete</span>
                  </th>
                </tr>
              </thead>

              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr>
                    <td colSpan={9} className="px-5 py-5">
                      <div
                        role="status"
                        aria-label={t("reportLoading", {
                          defaultValue: "Loading verification reports",
                        })}
                        className="space-y-3"
                      >
                        {Array.from({ length: 4 }, (_, index) => (
                          <div
                            key={index}
                            aria-hidden="true"
                            className="grid grid-cols-4 gap-4 py-1 md:grid-cols-8"
                          >
                            {Array.from({ length: 8 }, (_, cell) => (
                              <span
                                key={cell}
                                className={`h-4 animate-pulse rounded bg-slate-100 ${
                                  cell === 0
                                    ? "col-span-2"
                                    : cell > 5
                                      ? "hidden md:block"
                                      : ""
                                }`}
                              />
                            ))}
                          </div>
                        ))}
                      </div>
                    </td>
                  </tr>
                ) : error && applications.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-5 py-12 text-center">
                      <p role="alert" className="mb-3 text-sm text-red-700">
                        {error}
                      </p>
                      <button
                        type="button"
                        onClick={() => reload()}
                        disabled={loading}
                        className="rounded-lg border border-red-300 bg-white px-3 py-1.5 text-sm font-semibold text-red-800 hover:bg-red-50 disabled:opacity-50"
                      >
                        {t("retry")}
                      </button>
                    </td>
                  </tr>
                ) : reportRows.length === 0 ? (
                  <tr>
                    <td
                      colSpan={9}
                      className="px-5 py-12 text-center text-sm text-slate-500"
                    >
                      {t("reportNoMatchingRows")}
                    </td>
                  </tr>
                ) : (
                  reportRows.map((row) => (
                    <tr
                      key={row.id}
                      className="transition hover:bg-slate-50/70"
                    >
                      <td className="whitespace-nowrap px-5 py-4 font-medium text-slate-900">
                        {row.applicationNumber}
                      </td>

                      <td className="whitespace-nowrap px-5 py-4 text-slate-700">
                        {row.applicant || "—"}
                      </td>

                      <td className="whitespace-nowrap px-5 py-4 text-slate-600">
                        {row.visaType || "—"}
                      </td>

                      <td className="px-5 py-4 text-slate-600">
                        {row.documentCount.toLocaleString(locale)}
                      </td>

                      <td className="whitespace-nowrap px-5 py-4 font-medium text-slate-700">
                        {row.score === null ? "—" : formatPercent(row.score)}
                      </td>

                      <td className="whitespace-nowrap px-5 py-4">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${
                            row.status === "verified"
                              ? "bg-emerald-50 text-emerald-700"
                              : row.status === "rejected"
                                ? "bg-red-50 text-red-700"
                                : "bg-amber-50 text-amber-800"
                          }`}
                        >
                          <span className="h-1.5 w-1.5 rounded-full bg-current" />

                          {t(
                            row.status === "verified"
                              ? "reportVerified"
                              : row.status === "rejected"
                                ? "reportRejected"
                                : "reportPending",
                          )}
                        </span>
                      </td>

                      <td className="whitespace-nowrap px-5 py-4 text-slate-500">
                        {formatDate(row.date, locale)}
                      </td>

                      <td className="whitespace-nowrap px-5 py-4 text-right">
                        <Link
                          to={`/applications/${encodeURIComponent(row.id)}/results`}
                          className="inline-flex items-center gap-1 text-sm font-semibold text-blue-700 hover:text-blue-900"
                        >
                          {t("viewReport")}
                          <ArrowRight size={14} />
                        </Link>
                      </td>

                      <td className="whitespace-nowrap px-5 py-4 text-right">
                        <button
                          type="button"
                          onClick={() => handleDelete(row)}
                          disabled={pendingDeleteIds.has(row.id)}
                          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <Trash2 size={14} aria-hidden="true" />

                          {pendingDeleteIds.has(row.id) ? "Deleting…" : "Delete"}
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between border-t border-slate-100 px-5 py-3 text-xs text-slate-500">
            <span>
              {loading
                ? t("reportLoading", { defaultValue: "Loading reports…" })
                : t("reportShowingRows", {
                    count: reportRows.length,
                  })}
            </span>

            <span>
              {t("reportDateRange")}: {formatDate(currentStart, locale)} –{" "}
              {formatDate(now, locale)}
            </span>
          </div>
        </section>

        {deleteTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4">
            <div
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="report-delete-title"
              aria-describedby="report-delete-description"
              onKeyDown={(event) => {
                if (event.key === "Escape") setDeleteTarget(null);
              }}
              className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl"
            >
              <h2
                id="report-delete-title"
                className="text-lg font-semibold text-slate-900"
              >
                {t("reportDeleteConfirmTitle", {
                  defaultValue: "Remove application report?",
                })}
              </h2>
              <dl className="mt-4 space-y-2 text-sm">
                <div className="flex gap-2">
                  <dt className="font-medium text-slate-600">
                    {t("reportApplication", { defaultValue: "Application" })}
                  </dt>
                  <dd className="text-slate-900">
                    {deleteTarget.applicationNumber}
                  </dd>
                </div>
                <div className="flex gap-2">
                  <dt className="font-medium text-slate-600">
                    {t("applicant", { defaultValue: "Applicant" })}
                  </dt>
                  <dd className="text-slate-900">
                    {deleteTarget.applicant || "—"}
                  </dd>
                </div>
                <div className="flex gap-2">
                  <dt className="font-medium text-slate-600">
                    {t("reportApplicationId", {
                      defaultValue: "Application ID",
                    })}
                  </dt>
                  <dd className="break-all text-slate-900">{deleteTarget.id}</dd>
                </div>
              </dl>
              <p
                id="report-delete-description"
                className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900"
              >
                {t("reportDeleteWarning", {
                  defaultValue:
                    "This marks the application as cancelled and removes it from reports. Linked documents are retained.",
                })}
              </p>
              <div className="mt-6 flex justify-end gap-3">
                <button
                  type="button"
                  autoFocus
                  onClick={() => setDeleteTarget(null)}
                  className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  {t("cancel", { defaultValue: "Cancel" })}
                </button>
                <button
                  type="button"
                  onClick={() => void confirmDelete()}
                  className="rounded-lg bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-800"
                >
                  {t("reportDeleteAction", {
                    defaultValue: "Remove report",
                  })}
                </button>
              </div>
            </div>
          </div>
        )}
    </div>
  );
}
