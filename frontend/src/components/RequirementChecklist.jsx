import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertCircle, CheckCircle2, Eye, FileText, X } from "lucide-react";
import FileUpload from "./FileUpload";
import InlineDocumentPreview from "./InlineDocumentPreview";
import { api, getRequirementMaxFileSize } from "../pages/pageUtils";
import {
  getDocumentPreviewKind,
  getRequirementBadgeLabel,
  getRequirementUploadStatus,
} from "./requirementSelection";
import {
  getChecklistRequirementDocuments,
} from "./visaDocumentChecklist";

/** Reusable requirements checklist; callers supply data and document actions. */
export default function RequirementChecklist({
  requirements = [],
  documents = [],
  onUpload,
  onRetryOcr,
  retryingOcrDocumentId,
  onRemoveDocument,
  removingDocumentId,
}) {
  const { t, i18n } = useTranslation();
  const [checkedOverrides, setCheckedOverrides] = useState({});
  const [previewDocument, setPreviewDocument] = useState(null);
  const [preview, setPreview] = useState({
    documentId: "",
    url: "",
    error: "",
    loading: false,
  });
  const previewDocumentId = previewDocument?._id || previewDocument?.documentId;
  const previewKind = getDocumentPreviewKind(previewDocument);

  const openDocumentPreview = (document) => {
    const documentId = document._id || document.documentId || "";
    setPreviewDocument(document);
    setPreview({
      documentId,
      url: "",
      error: "",
      loading:
        Boolean(documentId) &&
        getDocumentPreviewKind(document) !== "unsupported",
    });
  };
  const closeDocumentPreview = () => {
    setPreviewDocument(null);
    setPreview({ documentId: "", url: "", error: "", loading: false });
  };
  const removeUploadedDocument = async (
    document,
    requirementId,
    remainingDocumentCount,
  ) => {
    if (!onRemoveDocument) return;
    const removed = await onRemoveDocument(document);
    if (removed) {
      setCheckedOverrides((current) => ({
        ...current,
        [requirementId]: remainingDocumentCount > 0,
      }));
    }
  };

  useEffect(() => {
    if (!previewDocumentId || previewKind === "unsupported") {
      return undefined;
    }

    const controller = new AbortController();
    let objectUrl = "";
    api
      .get(`/documents/${encodeURIComponent(previewDocumentId)}/content`, {
        responseType: "blob",
        signal: controller.signal,
      })
      .then((response) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(response.data);
        setPreview({
          documentId: previewDocumentId,
          url: objectUrl,
          error: "",
          loading: false,
        });
      })
      .catch((requestError) => {
        if (!controller.signal.aborted) {
          setPreview({
            documentId: previewDocumentId,
            url: "",
            error:
              requestError?.response?.data?.message ||
              t("documentPreviewFailed"),
            loading: false,
          });
        }
      });

    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [previewDocumentId, previewKind, t]);

  return (
    <div className="space-y-3">
      {requirements.map((requirement) => {
        const id = requirement.requirementId || requirement._id;
        const currentFiles = getChecklistRequirementDocuments(documents, id);
        const currentDocument = currentFiles[0];
        const ocrStatus = String(currentDocument?.ocrStatus || "").toUpperCase();
        const ocrProgress = Math.min(
          100,
          Math.max(0, Number(currentDocument?.ocrProgressPercent) || 0),
        );
        const documentType =
          requirement.documentType ||
          (/bank.?statement/i.test(
            `${requirement.code || ""} ${requirement.name || ""}`,
          )
            ? "BANK_STATEMENT"
            : /fixed.?deposit/i.test(
                  `${requirement.code || ""} ${requirement.name || ""}`,
                )
              ? "FIXED_DEPOSIT"
              : "");
        const isBankStatement = documentType === "BANK_STATEMENT";
        const documentConfiguration = requirement.documentConfiguration || {};
        const formats = requirement.acceptedFormats || [
          "pdf",
          "jpg",
          "jpeg",
          "png",
        ];
        const isChecked = checkedOverrides[id] ?? currentFiles.length > 0;
        const maxFileSize = getRequirementMaxFileSize(requirement);
        const uploadStatus = getRequirementUploadStatus({
          documents: currentFiles,
        });
        const isComplete = uploadStatus === "UPLOADED";
        const bankAnalysis = currentDocument?.bankStatementAnalysis;
        const bankScore =
          bankAnalysis?.computedBankScore ?? bankAnalysis?.bankStatementScore;
        const bankScoreAvailable =
          bankScore?.available &&
          bankScore.points != null &&
          Number.isFinite(Number(bankScore.points)) &&
          Number(bankScore.maximum) > 0;
        return (
          <article
            key={id}
            className="space-y-4 p-4 transition hover:bg-blue-50/30"
          >
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(170px,220px)_minmax(120px,170px)] sm:items-center">
              <div className="flex min-w-0 items-start gap-3">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-700">
                <FileText className="h-5 w-5" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <div className="font-semibold text-slate-900">
                  {requirement.name}
                  <span
                    className={`ml-2 inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${isComplete ? "bg-emerald-50 text-emerald-700" : requirement.required ? "bg-red-50 text-red-700" : "bg-blue-50 text-blue-700"}`}
                  >
                    {t(
                      isComplete
                        ? "uploaded"
                        : requirement.required
                          ? "missingDocument"
                          : getRequirementBadgeLabel(requirement, isComplete),
                    )}
                  </span>
                  </div>
                {requirement.description && (
                  <p className="mt-1 text-sm text-slate-600">
                    {typeof requirement.description === "string"
                      ? requirement.description
                      : requirement.description[i18n.language] ||
                        requirement.description.en}
                  </p>
                )}
                {documentType === "BANK_STATEMENT" &&
                  documentConfiguration.minimumBalanceUsd != null && (
                  <p className="mt-1 text-xs font-medium text-blue-800">
                    Minimum balance: USD{" "}
                    {Number(
                      documentConfiguration.minimumBalanceUsd,
                    ).toLocaleString(i18n.language === "kh" ? "km-KH" : "en-US")}
                  </p>
                )}
                {documentType === "FIXED_DEPOSIT" &&
                  documentConfiguration.minimumDepositAmountUsd != null && (
                  <p className="mt-1 text-xs font-medium text-blue-800">
                    Minimum deposit amount: USD{" "}
                    {Number(
                      documentConfiguration.minimumDepositAmountUsd,
                    ).toLocaleString(i18n.language === "kh" ? "km-KH" : "en-US")}
                  </p>
                )}
                <p className="mt-1 text-xs text-slate-500">
                  {t("acceptedFormats")}: {formats.join(", ").toUpperCase()} ·{" "}
                  {t("maximum")} {(maxFileSize / 1024 / 1024).toFixed(0)} MB ·{" "}
                  <span className="font-semibold text-blue-700">
                    {Number(requirement.weight ?? requirement.points ?? 0)} points
                  </span>
                </p>
                <label className="mt-2 inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-600">
                  <input
                    type="checkbox"
                    checked={isChecked}
                    className="h-4 w-4 accent-blue-600"
                    onChange={(event) =>
                      setCheckedOverrides((current) => ({
                        ...current,
                        [id]: event.target.checked,
                      }))
                    }
                  />
                  {t("iHaveThisDocument")}
                </label>
              </div>
            </div>

            <div className="flex min-w-0 items-center gap-2 sm:justify-center">
              {isComplete ? (
                <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" aria-hidden="true" />
              ) : (
                <AlertCircle
                  className={`h-5 w-5 shrink-0 ${
                    requirement.required ? "text-red-600" : "text-slate-400"
                  }`}
                  aria-hidden="true"
                />
              )}
              <div className="min-w-0">
                <p
                  className={`text-sm font-semibold ${
                    isComplete
                      ? "text-emerald-700"
                      : requirement.required
                        ? "text-red-700"
                        : "text-slate-600"
                  }`}
                >
                  {isComplete
                    ? t("uploaded")
                    : requirement.required
                      ? t("missingDocument")
                      : t("notUploaded")}
                </p>
                <p className="text-xs font-medium text-slate-500">
                  {t("uploadStatus")}: {t(
                    isComplete ? "uploaded" : "notUploaded",
                  )}
                </p>
                {currentDocument && (
                  <p className="text-xs text-slate-500">
                    {t("documentStatus")}:{" "}
                    {isBankStatement
                      ? String(currentDocument.status || "PROCESSING").toUpperCase()
                      : "UPLOADED"}
                  </p>
                )}
                {isBankStatement && currentDocument && (
                  <p
                    role={["OCR_PENDING", "OCR_PROCESSING"].includes(ocrStatus) ? "status" : undefined}
                    className={`mt-1 text-xs ${
                      ocrStatus === "OCR_FAILED"
                        ? "text-red-700"
                        : ocrStatus === "OCR_PARTIAL"
                          ? "text-red-700"
                        : ocrStatus === "OCR_COMPLETED"
                          ? "text-emerald-700"
                          : "text-blue-700"
                    }`}
                  >
                    {ocrStatus === "OCR_COMPLETED"
                      ? t("ocrCompletedReady")
                      : ocrStatus === "OCR_FAILED"
                        ? currentDocument.ocrError || t("documentReadingFailed")
                        : ocrStatus === "OCR_PARTIAL"
                          ? currentDocument.ocrError ||
                            currentDocument.ocrMessage ||
                            t("documentReadingFailed")
                        : ocrStatus === "UPLOADED"
                          ? t("uploaded")
                          : t("readingDocument")}
                  </p>
                )}
                {isBankStatement && ocrStatus === "OCR_COMPLETED" && (
                  <p className="mt-1 text-xs font-medium text-blue-800">
                    {t("bankStatementFieldCheck")}:{" "}
                    {currentDocument.bankStatementCheckPercent === null ||
                    currentDocument.bankStatementCheckPercent === undefined
                      ? t("bankStatementCheckUnavailable")
                      : `${currentDocument.bankStatementCheckPercent}%`}
                  </p>
                )}
                {isBankStatement && currentDocument && (
                  <div className="mt-2 rounded-lg border border-slate-200 bg-white p-2 text-xs">
                    <p className="font-semibold text-slate-800">
                      Status: {String(currentDocument.status || "PROCESSING").toUpperCase()}
                    </p>
                    <p className="mt-1 text-slate-700">
                      Score:{" "}
                      {isBankStatement
                        ? bankScoreAvailable
                          ? t("bankScore", {
                              points: Number(bankScore.points).toFixed(2),
                              maximum: bankScore.maximum,
                              percentage: (
                                (Number(bankScore.points) /
                                  Number(bankScore.maximum)) *
                                100
                              ).toFixed(2),
                            })
                          : t("bankScoreUnavailable", {
                              maximum: bankScore?.maximum ?? 45,
                            })
                        : `${currentDocument.awardedPoints ?? 0} / ${Number(requirement.weight ?? requirement.points ?? 0)} points`}
                    </p>
                    {isBankStatement && currentDocument.automatedVerification && (
                      <>
                        <p className="mt-1 text-slate-600">
                          Automated checks: {currentDocument.automatedVerification.documentScore ?? "—"}/100
                        </p>
                        <p className="mt-1 text-slate-600">
                          Risk:{" "}
                          {currentDocument.automatedVerification.riskLevel ||
                            "UNAVAILABLE"}
                        </p>
                        {(currentDocument.automatedVerification.crossDocumentChecks || [])
                          .filter((check) => check.status !== "PASSED")
                          .map((check) => (
                            <p key={check.code} className="mt-1 text-amber-800">
                              {check.label}: {check.reason}
                            </p>
                          ))}
                        {!currentDocument.automatedVerification.crossDocumentChecks?.length &&
                          currentDocument.automatedVerification.reasons?.length > 0 && (
                            <p className="mt-1 text-amber-800">
                              {currentDocument.automatedVerification.reasons[0]}
                            </p>
                          )}
                      </>
                    )}
                  </div>
                )}
                {isBankStatement && Number(currentDocument?.ocrTotalPages) > 0 && (
                  <>
                    <p className="mt-1 text-xs text-slate-600">
                      {t("ocrPagesProgress", {
                        processed: currentDocument.ocrPagesProcessed || 0,
                        total: currentDocument.ocrTotalPages,
                      })}
                      {" · "}
                      {t("ocrProgressPercent", { percent: ocrProgress })}
                    </p>
                    <div
                      className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100"
                      role="progressbar"
                      aria-valuenow={ocrProgress}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-label={t("readingDocument")}
                    >
                      <div
                        className="h-full rounded-full bg-blue-600 transition-all"
                        style={{ width: `${ocrProgress}%` }}
                      />
                    </div>
                  </>
                )}
                {isBankStatement &&
                  ["OCR_FAILED", "OCR_PARTIAL", "UPLOADED"].includes(ocrStatus) &&
                  onRetryOcr && (
                  <button
                    type="button"
                    disabled={retryingOcrDocumentId === currentDocument._id}
                    onClick={() => onRetryOcr(currentDocument)}
                    className="mt-1 text-xs font-semibold text-blue-700 underline disabled:opacity-50"
                  >
                    {retryingOcrDocumentId === currentDocument._id
                      ? t("readingDocument")
                      : t("retryOcr")}
                  </button>
                  )}
              </div>
            </div>

            <div className="flex items-center justify-start gap-2 sm:justify-end">
              {isChecked && <FileUpload
                acceptedFormats={formats}
                maxFileSize={maxFileSize}
                disabled={!isChecked}
                label={currentDocument && !requirement.allowMultiple ? "replace" : "uploadDocument"}
                onUpload={(file, setProgress) =>
                  onUpload(
                    requirement,
                    file,
                    currentDocument && !requirement.allowMultiple
                      ? currentDocument._id
                      : undefined,
                    setProgress,
                  )
                }
                capture={requirement.code === "photo" ? "user" : undefined}
              />}
            </div>
            </div>
            {currentFiles.length > 0 && (
              <div className="grid gap-3 md:grid-cols-2">
                {currentFiles.map((document) => {
                  const rawStoredStatus = isBankStatement
                    ? String(document.status || "PROCESSING").toUpperCase()
                    : "UPLOADED";
                  const storedStatus =
                    ["NEEDS_REVIEW", "INSUFFICIENT_DATA", "MANUAL_REVIEW"].includes(
                      rawStoredStatus,
                    )
                      ? "PENDING_REVIEW"
                      : rawStoredStatus;
                  const rawVerificationStatus = String(
                    document.automatedVerificationStatus ||
                      document.automatedVerification?.status ||
                      document.verificationStatus ||
                      (["VERIFIED", "REJECTED", "NEEDS_REVIEW"].includes(
                        storedStatus,
                      )
                        ? storedStatus
                        : "PENDING"),
                  ).toUpperCase();
                  const verificationStatus =
                    ["NEEDS_REVIEW", "INSUFFICIENT_DATA", "MANUAL_REVIEW"].includes(
                      rawVerificationStatus,
                    )
                      ? "PENDING"
                      : rawVerificationStatus;
                  const documentOcrStatus = String(
                    document.ocrStatus || "OCR_PENDING",
                  ).toUpperCase();
                  const documentOcrProgress = Math.min(
                    100,
                    Math.max(0, Number(document.ocrProgressPercent) || 0),
                  );
                  const documentBankAnalysis =
                    document.bankStatementAnalysis;
                  const documentBankScore =
                    documentBankAnalysis?.computedBankScore ??
                    documentBankAnalysis?.bankStatementScore;
                  const documentBankScoreAvailable =
                    documentBankScore?.available &&
                    documentBankScore.points != null &&
                    Number.isFinite(Number(documentBankScore.points)) &&
                    Number(documentBankScore.maximum) > 0;
                  const automatedVerification =
                    document.automatedVerification;
                  const verificationBadgeStyle =
                    verificationStatus === "VERIFIED"
                      ? "bg-emerald-50 text-emerald-700"
                      : ["FAILED", "REJECTED"].includes(verificationStatus)
                        ? "bg-red-50 text-red-700"
                        : "bg-amber-50 text-amber-800";

                  return (
                    <article
                      key={document._id || document.documentId}
                      className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="break-all text-sm font-semibold text-slate-900">
                            {document.fileName || requirement.name}
                          </p>
                          {Number.isFinite(Number(document.size)) && (
                            <p className="mt-0.5 text-xs text-slate-500">
                              {(Number(document.size) / 1024 / 1024).toFixed(1)} MB
                            </p>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-full bg-emerald-50 px-2 py-1 text-xs font-semibold text-emerald-700">
                            {t("uploaded")}
                          </span>
                          <button
                            type="button"
                            onClick={() => openDocumentPreview(document)}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 underline"
                            aria-label={`${t("viewDocument")}: ${document.fileName || requirement.name}`}
                          >
                            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                            {t("viewDocument")}
                          </button>
                          {onRemoveDocument && (
                            <button
                              type="button"
                              disabled={Boolean(removingDocumentId)}
                              onClick={() =>
                                void removeUploadedDocument(
                                  document,
                                  id,
                                  currentFiles.filter(
                                    (file) =>
                                      (file._id || file.documentId) !==
                                      (document._id || document.documentId),
                                  ).length,
                                )
                              }
                              className="text-xs font-semibold text-red-700 underline disabled:opacity-50"
                              aria-label={`${t("remove")}: ${document.fileName || requirement.name}`}
                            >
                              {t("remove")}
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        {isBankStatement && <span
                          className={`rounded-full px-2 py-1 font-medium ${verificationBadgeStyle}`}
                        >
                          {t("verificationStatus")}:{" "}
                          {verificationStatus === "PENDING"
                            ? t("pendingVerification")
                            : verificationStatus}
                        </span>}
                        <span className="rounded-full bg-slate-200 px-2 py-1 text-slate-700">
                          {t("documentStatus")}: {storedStatus}
                        </span>
                        {isBankStatement && (
                          <span className="text-slate-600">
                            OCR: {documentOcrStatus}
                          </span>
                        )}
                      </div>
                      {isBankStatement && <p className="text-xs text-slate-700">
                        {t("score")}:{" "}
                        {documentBankScoreAvailable
                          ? t("bankScore", {
                              points: Number(
                                documentBankScore.points,
                              ).toFixed(2),
                              maximum: documentBankScore.maximum,
                              percentage: (
                                (Number(documentBankScore.points) /
                                  Number(documentBankScore.maximum)) *
                                100
                              ).toFixed(2),
                            })
                          : t("bankScoreUnavailable", {
                              maximum: documentBankScore?.maximum ?? 45,
                            })}
                      </p>}
                      {isBankStatement && document.automatedVerification && (
                        <div className="text-xs text-slate-600">
                          <p>
                            Automated checks:{" "}
                            {automatedVerification.documentScore ?? "—"}/100 ·{" "}
                            {t("risk")}:{" "}
                            {automatedVerification.riskLevel || "UNAVAILABLE"}
                          </p>
                          {(automatedVerification.crossDocumentChecks || [])
                            .filter((check) => check.status !== "PASSED")
                            .map((check) => (
                              <p
                                key={check.code}
                                className="mt-1 text-amber-800"
                              >
                                {check.label}: {check.reason}
                              </p>
                            ))}
                          {!automatedVerification.crossDocumentChecks?.length &&
                            automatedVerification.reasons?.length > 0 && (
                              <p className="mt-1 text-amber-800">
                                {automatedVerification.reasons[0]}
                              </p>
                            )}
                        </div>
                      )}
                      {isBankStatement && documentOcrStatus === "OCR_COMPLETED" && (
                        <p className="text-xs font-medium text-blue-800">
                          {t("bankStatementFieldCheck")}:{" "}
                          {document.bankStatementCheckPercent == null
                            ? t("bankStatementCheckUnavailable")
                            : `${document.bankStatementCheckPercent}%`}
                          {" · "}
                          {documentBankScoreAvailable
                            ? t("bankScore", {
                                points: Number(
                                  documentBankScore.points,
                                ).toFixed(2),
                                maximum: documentBankScore.maximum,
                                percentage: (
                                  (Number(documentBankScore.points) /
                                    Number(documentBankScore.maximum)) *
                                  100
                                ).toFixed(2),
                              })
                            : t("bankScoreUnavailable", {
                                maximum: documentBankScore?.maximum ?? 45,
                              })}
                        </p>
                      )}
                      {isBankStatement && Number(document.ocrTotalPages) > 0 && (
                        <div>
                          <p className="text-xs text-slate-600">
                            {t("ocrPagesProgress", {
                              processed: document.ocrPagesProcessed || 0,
                              total: document.ocrTotalPages,
                            })}
                            {" · "}
                            {t("ocrProgressPercent", {
                              percent: documentOcrProgress,
                            })}
                          </p>
                          <div
                            className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-200"
                            role="progressbar"
                            aria-valuenow={documentOcrProgress}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-label={t("readingDocument")}
                          >
                            <div
                              className="h-full rounded-full bg-blue-600 transition-all"
                              style={{ width: `${documentOcrProgress}%` }}
                            />
                          </div>
                        </div>
                      )}
                      {isBankStatement &&
                        ["OCR_FAILED", "OCR_PARTIAL", "UPLOADED"].includes(
                          documentOcrStatus,
                        ) &&
                        onRetryOcr && (
                          <button
                            type="button"
                            disabled={
                              retryingOcrDocumentId ===
                              (document._id || document.documentId)
                            }
                            onClick={() => onRetryOcr(document)}
                            className="text-xs font-semibold text-blue-700 underline disabled:opacity-50"
                          >
                            {retryingOcrDocumentId ===
                            (document._id || document.documentId)
                              ? t("readingDocument")
                              : t("retryOcr")}
                          </button>
                        )}
                      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white p-2">
                        <InlineDocumentPreview document={document} api={api} />
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </article>
        );
      })}
      {previewDocument && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="requirement-document-preview-title"
            className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl"
          >
            <header className="flex items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
              <h2
                id="requirement-document-preview-title"
                className="min-w-0 truncate font-semibold text-slate-900"
              >
                {previewDocument.fileName || t("uploadedDocuments")}
              </h2>
              <button
                type="button"
                onClick={closeDocumentPreview}
                className="rounded-lg p-2 text-slate-600 hover:bg-slate-100"
                aria-label={t("closePreview")}
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </header>
            <div className="flex min-h-[300px] items-center justify-center overflow-auto bg-slate-50 p-4">
              {preview.loading ? (
                <p role="status" className="text-sm text-slate-600">
                  {t("readingDocument")}
                </p>
              ) : preview.error ? (
                <p role="alert" className="text-sm text-red-700">
                  {preview.error}
                </p>
              ) : previewKind === "image" && preview.url ? (
                <img
                  src={preview.url}
                  alt={previewDocument.fileName || t("preview")}
                  className="max-h-[75vh] max-w-full object-contain"
                />
              ) : previewKind === "pdf" && preview.url ? (
                <iframe
                  title={previewDocument.fileName || t("preview")}
                  src={preview.url}
                  className="h-[75vh] w-full rounded-lg bg-white"
                />
              ) : (
                <p className="text-sm text-slate-600">
                  {t("documentPreviewUnavailable")}
                </p>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
