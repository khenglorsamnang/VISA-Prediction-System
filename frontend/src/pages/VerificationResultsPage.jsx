import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  CircleCheck,
  CircleX,
  Clock3,
  Download,
  FileText,
  FolderOpen,
  Hourglass,
  Percent,
  Eye,
  X,
} from "lucide-react";
import { Link, useLocation, useParams } from "react-router-dom";
import {
  api,
  getStoredAuthToken,
  isBankStatementRequirement,
} from "./pageUtils";
import { getCountryDisplayName } from "./countryDropdownUtils.js";
import { buildDocumentRequirementRows } from "../utils/documentRequirementRows.js";
import { buildReceiptVerificationSections } from "../utils/receiptVerificationSections.js";
const AbaBankPanel = lazy(() => import("../components/AbaBankPanel"));
import {
  getBankStatementDocumentDetails,
  groupVerificationDocuments,
} from "../utils/bankStatementGroups";
import { claimRequestedDocumentNavigation } from "../utils/requestedDocumentNavigation";
import {
  AutomatedVerificationReport,
  BankStatementAnalysis,
  Metric,
} from "../components/VerificationReportDetails";
import notoSansKhmerBold from "../assets/fonts/NotoSansKhmer-Bold.ttf?url";
import notoSansKhmerRegular from "../assets/fonts/NotoSansKhmer-Regular.ttf?url";
import {
  bilingualDocumentName,
  localizeReceiptText,
  receiptLanguageFromAppLanguage,
} from "../utils/receiptLocalization.js";

function isBankStatementDocument(document = {}) {
  return (
    Boolean(document.bankStatementAnalysis || document.abaStatementAnalysis) ||
    isBankStatementRequirement(document)
  );
}

const escapeHtml = (value) =>
  String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const APPLICANT_PHOTO_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
]);
const VERIFICATION_RESULTS_CACHE_TTL_MS = 15000;
const MAX_VERIFICATION_RESULTS_CACHE_ENTRIES = 5;
const verificationResultsCache = new Map();

export default function VerificationResultsPage({ profile = {} }) {
  const { t, i18n } = useTranslation();
  const reportEnglish = i18n.getFixedT("en");
  const reportKhmer = i18n.getFixedT("kh");
  const appLocale = i18n.language === "kh" ? "km-KH" : "en-US";
  const formatNumber = (value) =>
    Number(value).toLocaleString(appLocale, { maximumFractionDigits: 2 });
  const { applicationId } = useParams();
  const { search } = useLocation();
  const requestedDocumentId = new URLSearchParams(search).get("documentId");
  const resultsCacheKey = `${getStoredAuthToken()}:${applicationId || ""}`;
  const cachedResults =
    verificationResultsCache.get(resultsCacheKey)?.data || null;
  const [resultsState, setResultsState] = useState(() => ({
    cacheKey: resultsCacheKey,
    data: cachedResults,
  }));
  const results =
    resultsState.cacheKey === resultsCacheKey
      ? resultsState.data
      : cachedResults;
  const [receiptLanguageOverride, setReceiptLanguageOverride] = useState(null);
  const receiptLanguage =
    receiptLanguageOverride || receiptLanguageFromAppLanguage(i18n.language);
  const [isReceiptLanguageMenuOpen, setIsReceiptLanguageMenuOpen] =
    useState(false);
  const receiptLanguageMenuRef = useRef(null);
  const receiptLanguageTriggerRef = useRef(null);
  const [applicantPhoto, setApplicantPhoto] = useState({
    documentId: "",
    contentUrl: "",
    mimeType: "",
    url: "",
    status: "missing",
  });
  const applicantPhotoObjectUrl = useRef("");
  const [documentThumbnails, setDocumentThumbnails] = useState({});
  const [selectedDocumentId, setSelectedDocumentId] = useState("");
  const [documentPdfPreview, setDocumentPdfPreview] = useState({
    documentId: "",
    url: "",
    error: "",
  });
  const [isDocumentPreviewOpen, setIsDocumentPreviewOpen] = useState(false);
  const [downloadingDocumentId, setDownloadingDocumentId] = useState("");
  const requestedDocumentScrollKey = useRef("");
  const activeResultsRequestRef = useRef(null);
  const pageRequestSignalRef = useRef(null);
  const resultsPollTimerRef = useRef(null);
  const [errorState, setErrorState] = useState({
    cacheKey: resultsCacheKey,
    message: "",
  });
  const error =
    errorState.cacheKey === resultsCacheKey ? errorState.message : "";
  const setError = useCallback(
    (message) => setErrorState({ cacheKey: resultsCacheKey, message }),
    [resultsCacheKey],
  );
  const canManage = ["ADMIN", "STAFF"].includes(profile.role);

  useEffect(() => {
    if (!isReceiptLanguageMenuOpen) return undefined;

    const closeOnOutsidePointer = (event) => {
      if (!receiptLanguageMenuRef.current?.contains(event.target)) {
        setIsReceiptLanguageMenuOpen(false);
      }
    };
    const closeOnEscape = (event) => {
      if (event.key === "Escape") {
        setIsReceiptLanguageMenuOpen(false);
        receiptLanguageTriggerRef.current?.focus();
      }
    };

    document.addEventListener("pointerdown", closeOnOutsidePointer);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePointer);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [isReceiptLanguageMenuOpen]);

  const loadResults = useCallback(
    (options = {}) => {
      const force = Boolean(options.force);
      const signal = options.signal || pageRequestSignalRef.current;
      const activeRequest = activeResultsRequestRef.current;
      if (
        !force &&
        activeRequest &&
        activeRequest.applicationId === applicationId &&
        activeRequest.cacheKey === resultsCacheKey &&
        !activeRequest.controller.signal.aborted
      ) {
        return activeRequest.promise;
      }

      activeRequest?.controller.abort();
      const controller = new AbortController();
      const abortRequest = () => controller.abort();
      if (signal) {
        if (signal.aborted) {
          controller.abort();
        } else {
          signal.addEventListener("abort", abortRequest, { once: true });
        }
      }

      setError("");
      const promise = api
        .get(`/verification/results/${applicationId}`, {
          signal: controller.signal,
        })
        .then((response) => {
          if (!controller.signal.aborted) {
            const cachedAt = Date.now();
            for (const [key, entry] of verificationResultsCache) {
              if (
                cachedAt - entry.cachedAt >=
                VERIFICATION_RESULTS_CACHE_TTL_MS
              ) {
                verificationResultsCache.delete(key);
              }
            }
            verificationResultsCache.set(resultsCacheKey, {
              data: response.data,
              cachedAt,
            });
            while (
              verificationResultsCache.size >
              MAX_VERIFICATION_RESULTS_CACHE_ENTRIES
            ) {
              verificationResultsCache.delete(
                verificationResultsCache.keys().next().value,
              );
            }
            setResultsState({
              cacheKey: resultsCacheKey,
              data: response.data,
            });
          }
        })
        .catch((requestError) => {
          if (
            !controller.signal.aborted &&
            requestError?.code !== "ERR_CANCELED"
          ) {
            setError(
              requestError?.response?.data?.message ||
                "Unable to load verification results.",
            );
          }
        })
        .finally(() => {
          signal?.removeEventListener("abort", abortRequest);
          if (activeResultsRequestRef.current?.controller === controller) {
            activeResultsRequestRef.current = null;
          }
        });

      activeResultsRequestRef.current = {
        applicationId,
        cacheKey: resultsCacheKey,
        controller,
        promise,
      };
      return promise;
    },
    [applicationId, resultsCacheKey, setError],
  );
  const refreshResults = useCallback(
    () => loadResults({ force: true }),
    [loadResults],
  );

  useEffect(() => {
    const controller = new AbortController();
    pageRequestSignalRef.current = controller.signal;
    const cached = verificationResultsCache.get(resultsCacheKey);
    if (
      !cached ||
      Date.now() - cached.cachedAt >= VERIFICATION_RESULTS_CACHE_TTL_MS
    ) {
      void loadResults({ signal: controller.signal });
    }
    return () => {
      controller.abort();
      if (pageRequestSignalRef.current === controller.signal) {
        pageRequestSignalRef.current = null;
      }
      if (activeResultsRequestRef.current?.applicationId === applicationId) {
        activeResultsRequestRef.current.controller.abort();
      }
    };
  }, [applicationId, loadResults, resultsCacheKey]);
  const selectedDocument =
    results?.documents?.find(
      (item) => item.documentId === selectedDocumentId,
    ) || results?.documents?.[0];
  const selectedDocumentContentUrl = selectedDocument?.contentUrl;
  const selectedDocumentMimeType = selectedDocument?.mimeType;
  const selectedDocumentPreviewId = selectedDocument?.documentId;
  const applicantPhotoDocument = results?.applicantPhotoDocument || null;
  const applicantPhotoDocumentId = applicantPhotoDocument?.documentId || "";
  const applicantPhotoPath = applicantPhotoDocument?.contentUrl || "";
  const applicantPhotoMimeType = String(
    applicantPhotoDocument?.mimeType || "",
  ).toLowerCase();
  const applicantPhotoStatus =
    !applicantPhotoDocument ||
    !APPLICANT_PHOTO_MIME_TYPES.has(applicantPhotoMimeType)
      ? "missing"
      : applicantPhoto.documentId === applicantPhotoDocumentId &&
          applicantPhoto.contentUrl === applicantPhotoPath &&
          applicantPhoto.mimeType === applicantPhotoMimeType
        ? applicantPhoto.status
        : "loading";
  const thumbnailSourcesKey = JSON.stringify(
    (results?.documents || [])
      .filter((item) => item.mimeType?.startsWith("image/"))
      .map((item) => [item.documentId, item.contentUrl]),
  );

  const downloadDocument = async (item) => {
    if (!item.contentUrl) {
      setError("The original document is unavailable for download.");
      return;
    }
    setDownloadingDocumentId(item.documentId);
    setError("");
    try {
      const response = await api.get(item.contentUrl, {
        responseType: "blob",
      });
      const url = URL.createObjectURL(response.data);
      const link = document.createElement("a");
      link.href = url;
      link.download = item.fileName || "bank-statement";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (requestError) {
      setError(
        requestError?.response?.data?.message ||
          "Unable to download the original document.",
      );
    } finally {
      setDownloadingDocumentId("");
    }
  };

  useEffect(() => {
    if (
      !applicantPhotoDocumentId ||
      !applicantPhotoPath ||
      !APPLICANT_PHOTO_MIME_TYPES.has(applicantPhotoMimeType)
    ) {
      return undefined;
    }

    const controller = new AbortController();
    const loadApplicantPhoto = async () => {
      const response = await api.get(applicantPhotoPath, {
        responseType: "blob",
        signal: controller.signal,
      });
      const contentType = String(response.data?.type || "").toLowerCase();
      if (!APPLICANT_PHOTO_MIME_TYPES.has(contentType)) {
        throw new Error(
          "The uploaded Photo document is not a supported image.",
        );
      }
      const objectUrl = URL.createObjectURL(response.data);
      try {
        const image = new Image();
        image.src = objectUrl;
        await image.decode();
      } catch (imageError) {
        URL.revokeObjectURL(objectUrl);
        throw imageError;
      }
      if (controller.signal.aborted) {
        URL.revokeObjectURL(objectUrl);
        return;
      }
      applicantPhotoObjectUrl.current = objectUrl;
      setApplicantPhoto({
        documentId: applicantPhotoDocumentId,
        contentUrl: applicantPhotoPath,
        mimeType: applicantPhotoMimeType,
        url: objectUrl,
        status: "ready",
      });
    };
    loadApplicantPhoto().catch((requestError) => {
      if (controller.signal.aborted) return;
      setApplicantPhoto({
        documentId: applicantPhotoDocumentId,
        contentUrl: applicantPhotoPath,
        mimeType: applicantPhotoMimeType,
        url: "",
        status: "missing",
      });
      if (requestError?.response?.status !== 404) {
        setError(
          requestError?.response?.data?.message ||
            "Unable to load the uploaded Photo document.",
        );
      }
    });

    return () => {
      controller.abort();
      if (applicantPhotoObjectUrl.current) {
        URL.revokeObjectURL(applicantPhotoObjectUrl.current);
        applicantPhotoObjectUrl.current = "";
      }
    };
  }, [
    applicantPhotoDocumentId,
    applicantPhotoMimeType,
    applicantPhotoPath,
    setError,
  ]);

  useEffect(() => {
    if (!requestedDocumentId || !results?.documents?.length) return;
    if (
      results.documents.some(
        (item) => String(item.documentId) === String(requestedDocumentId),
      )
    ) {
      const navigationKey = `${applicationId}:${requestedDocumentId}`;
      if (
        !claimRequestedDocumentNavigation(
          requestedDocumentScrollKey,
          navigationKey,
        )
      ) {
        return;
      }
      setSelectedDocumentId(requestedDocumentId);
      document
        .getElementById("document-verification-details")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [applicationId, requestedDocumentId, results]);

  useEffect(() => {
    const needsRefresh = results?.documents?.some((item) => {
      if (!isBankStatementDocument(item)) return false;
      const status = String(item.ocrStatus || "").toUpperCase();
      return (
        ["OCR_PENDING", "OCR_PROCESSING"].includes(status) ||
        (status === "OCR_COMPLETED" && !item.automatedVerification)
      );
    });
    if (!needsRefresh) return undefined;
    const controller = new AbortController();
    const poll = async () => {
      await loadResults({ signal: controller.signal });
      if (!controller.signal.aborted) {
        resultsPollTimerRef.current = window.setTimeout(poll, 1500);
      }
    };
    resultsPollTimerRef.current = window.setTimeout(poll, 1500);
    return () => {
      controller.abort();
      window.clearTimeout(resultsPollTimerRef.current);
    };
  }, [applicationId, loadResults, results]);

  useEffect(() => {
    const imageDocuments = JSON.parse(thumbnailSourcesKey).map(
      ([documentId, contentUrl]) => ({ documentId, contentUrl }),
    );
    if (!imageDocuments.length) {
      return undefined;
    }

    const controller = new AbortController();
    let active = true;
    const objectUrls = [];
    Promise.all(
      imageDocuments.map(async (document) => {
        try {
          const response = await api.get(document.contentUrl, {
            responseType: "blob",
            signal: controller.signal,
          });
          if (!active || controller.signal.aborted) {
            return [document.documentId, ""];
          }
          const url = URL.createObjectURL(response.data);
          objectUrls.push(url);
          return [document.documentId, url];
        } catch {
          return [document.documentId, ""];
        }
      }),
    ).then((items) => {
      if (!active) return;
      setDocumentThumbnails(Object.fromEntries(items));
    });
    return () => {
      active = false;
      controller.abort();
      objectUrls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [thumbnailSourcesKey]);

  useEffect(() => {
    if (
      selectedDocumentMimeType !== "application/pdf" ||
      !selectedDocumentPreviewId ||
      !selectedDocumentContentUrl
    ) {
      return undefined;
    }

    const controller = new AbortController();
    let objectUrl = "";
    api
      .get(selectedDocumentContentUrl, {
        responseType: "blob",
        signal: controller.signal,
      })
      .then((response) => {
        objectUrl = URL.createObjectURL(response.data);
        setDocumentPdfPreview({
          documentId: selectedDocumentPreviewId,
          url: objectUrl,
          error: "",
        });
      })
      .catch((requestError) => {
        if (!controller.signal.aborted) {
          setDocumentPdfPreview({
            documentId: selectedDocumentPreviewId,
            url: "",
            error:
              requestError?.response?.data?.message ||
              "Document preview could not be loaded.",
          });
        }
      });

    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [
    selectedDocumentPreviewId,
    selectedDocumentContentUrl,
    selectedDocumentMimeType,
  ]);

  if (
    !results ||
    String(results.application?.id || "") !== String(applicationId || "")
  ) {
    return (
      <main className="space-y-4">
        <h1 className="text-2xl font-bold text-slate-900">
          {t("reportTitle")}
        </h1>
        {error ? (
          <p role="alert" className="rounded-xl bg-red-50 p-4 text-red-700">
            {error}
          </p>
        ) : (
          <p role="status" className="text-slate-600">
            {t("reportLoading")}
          </p>
        )}
      </main>
    );
  }

  const application = results.application || {};
  const applicant = results.applicant || {};
  const summary = results.summary || {};
  const bankRequirementScores = Object.fromEntries(
    (summary.bankStatementScore || []).map((item) => [item.documentId, item]),
  );
  const documents = results.documents || [];
  const requirementScores = summary.requirementScores || [];
  const savedRequirementsById = Object.fromEntries(
    (results.requirements || []).map((item) => [
      String(item.requirementId),
      item,
    ]),
  );
  const requirementResultRows = buildDocumentRequirementRows(
    requirementScores,
    documents,
    results.requirements || [],
  );
  const requirementById = Object.fromEntries(
    requirementScores.map((item) => [String(item.requirementId), item]),
  );
  const bankStatementDocuments = documents.filter(isBankStatementDocument);
  const latestVerification = results.latestVerification;
  const report = results.verificationReport || {};
  const receiptNumber = results.receiptNumber;
  const finalized =
    Boolean(receiptNumber) && results.receiptIsCurrent !== false;
  const calculatedReportStatus =
    application.verificationStatus ||
    summary.applicationVerificationStatus ||
    (finalized
      ? report.finalStatus || application.status || "RECORDED"
      : summary.automatedVerificationStatus || "");
  const reportStatus = ["", "INSUFFICIENT_DATA"].includes(
    String(calculatedReportStatus).toUpperCase(),
  )
    ? "PENDING_REVIEW"
    : String(calculatedReportStatus).toUpperCase();
  const statusStyle =
    reportStatus === "VERIFIED"
      ? "border-emerald-200 bg-emerald-50 text-emerald-800"
      : reportStatus === "REJECTED"
        ? "border-red-200 bg-red-50 text-red-800"
        : "border-amber-200 bg-amber-50 text-amber-900";
  const terminalDocumentStates = [
    "VERIFIED",
    "REJECTED",
    "SUSPICIOUS",
    "INSUFFICIENT_DATA",
  ];
  const pendingDocuments = bankStatementDocuments.filter(
    (item) =>
      !terminalDocumentStates.includes(String(item.status || "").toUpperCase()),
  ).length;
  const rejectedBankStatements = bankStatementDocuments.filter((item) =>
    ["REJECTED", "FAIL"].includes(String(item.status || "").toUpperCase()),
  ).length;
  const verificationScore = Number(
    summary.documentAssessmentScore ??
      summary.documentReadiness ??
      summary.verificationPercentage ??
      0,
  );
  const earnedScorePoints = summary.earnedPoints ?? summary.verifiedPoints ?? 0;
  const maximumScorePoints =
    summary.maximumPoints ?? summary.totalAvailablePoints ?? 0;
  const reportDate = latestVerification?.createdAt || application.createdAt;
  const printReport = async () => {
    const text = (english, khmer) =>
      escapeHtml(localizeReceiptText(english, khmer, receiptLanguage));
    const invoiceReference =
      receiptNumber ||
      application.applicationNumber ||
      `INV-${String(applicationId || "")
        .slice(-8)
        .toUpperCase()}`;
    const dateLocale = receiptLanguage === "khmer" ? "km-KH" : "en-US";
    const issueDate = reportDate
      ? new Intl.DateTimeFormat(dateLocale, {
          year: "numeric",
          month: "short",
          day: "2-digit",
        }).format(new Date(reportDate))
      : localizeReceiptText("Not recorded", "មិនមានកំណត់ត្រា", receiptLanguage);
    const dueDate = reportDate
      ? new Intl.DateTimeFormat(dateLocale, {
          year: "numeric",
          month: "short",
          day: "2-digit",
        }).format(new Date(new Date(reportDate).getTime() + 7 * 86400000))
      : localizeReceiptText("Not recorded", "មិនមានកំណត់ត្រា", receiptLanguage);
    const verificationPercent = Math.round(
      Number(summary.documentReadiness ?? summary.verificationPercentage ?? 0),
    );
    const requirementStatusesById = new Map(
      requirementScores.map((item) => [
        String(item.requirementId),
        String(item.status || ""),
      ]),
    );
    const receiptAssessmentRows = requirementResultRows.map((item) => ({
      ...item,
      status:
        requirementStatusesById.get(String(item.requirementId)) || item.status,
      optional: item.optional === true || item.status === "OPTIONAL",
    }));
    const receiptSections = buildReceiptVerificationSections(
      receiptAssessmentRows,
    );
    const renderReceiptRows = (rows) =>
      rows
        .map((item) => {
          const filenames = (item.documents || [])
            .map((document) => document.fileName)
            .filter(Boolean)
            .map(escapeHtml)
            .join(", ");
          const formatPoints = (value) => {
            const points = Number(value);
            return Number.isFinite(points)
              ? points.toLocaleString(dateLocale, { maximumFractionDigits: 2 })
              : "0";
          };
          return `<div class="receipt-document-row">
            <div class="receipt-document">
              <strong class="receipt-document-name">${escapeHtml(bilingualDocumentName(item.name || "Document", receiptLanguage))}</strong>
              ${filenames ? `<small class="receipt-filenames">${filenames}</small>` : ""}
            </div>
            <span class="receipt-points">${formatPoints(item.earnedPoints)} / ${formatPoints(item.configuredPoints)}</span>
          </div>`;
        })
        .join("");
    const verifiedSplitIndex = Math.ceil(receiptSections.verify.length / 2);
    const verifiedLeft = receiptSections.verify.slice(0, verifiedSplitIndex);
    const verifiedRight = receiptSections.verify.slice(verifiedSplitIndex);
    const verifiedColumns = receiptSections.verify.length
      ? [verifiedLeft, verifiedRight]
          .map(
            (rows) => `<div class="receipt-column">
              <div class="receipt-list-header"><span>${text("Document", "ឯកសារ")}</span><strong>${text("Points", "ពិន្ទុ")}</strong></div>
              <div class="receipt-document-list">${renderReceiptRows(rows)}</div>
            </div>`,
          )
          .join("")
      : `<p class="receipt-empty">${text("No verified documents.", "មិនមានឯកសារដែលបានផ្ទៀងផ្ទាត់")}</p>`;
    const missingDocumentNames = receiptSections.missing
      .map((item) =>
        bilingualDocumentName(item.name || "Document", receiptLanguage),
      )
      .join(", ");
    const verificationSections = `
      <section class="documents-section">
        <h2 class="receipt-section-title">${text("Verified documents", "ឯកសារដែលបានផ្ទៀងផ្ទាត់")}</h2>
        <div class="verification-columns">
          ${verifiedColumns}
        </div>
      </section>
      <section class="missing-section">
        <div class="missing-summary">
          <strong>${text("Missing", "ខ្វះ")}</strong>
          <span>${renderReceiptRows(receiptSections.missing) || text("No required documents missing.", "មិនខ្វះឯកសារដែលត្រូវការ")}</span>
        </div>
        <div class="follow-up">
          <div>
            <h2>${receiptSections.missing.length ? text("Please provide the missing document(s)", "សូមផ្តល់ឯកសារដែលខ្វះ") : text("Your documents are complete", "ឯកសាររបស់អ្នកបានគ្រប់គ្រាន់")}</h2>
            <p>${receiptSections.missing.length ? escapeHtml(missingDocumentNames) : text("No additional documents are required at this time.", "បច្ចុប្បន្នមិនត្រូវការឯកសារបន្ថែមទៀតទេ")}</p>
          </div>
          <strong class="follow-up-date">${text("Follow-up target", "កាលបរិច្ឆេទតាមដាន")} &nbsp;${escapeHtml(dueDate)}</strong>
        </div>
      </section>`;
    const printFrame = document.createElement("iframe");
    printFrame.title = text("Invoice print", "បោះពុម្ពវិក្កយបត្រ");
    printFrame.setAttribute("aria-hidden", "true");
    Object.assign(printFrame.style, {
      position: "fixed",
      width: "1px",
      height: "1px",
      right: "0",
      bottom: "0",
      border: "0",
      opacity: "0",
      pointerEvents: "none",
    });
    document.body.appendChild(printFrame);
    const printDocument =
      printFrame.contentDocument || printFrame.contentWindow?.document;
    if (!printDocument) {
      printFrame.remove();
      setError("Unable to prepare the invoice for printing.");
      return;
    }
    printDocument.open();
    printDocument.write(`<!doctype html>
      <html lang="${receiptLanguage === "khmer" ? "km" : "en"}">
        <head>
          <meta charset="utf-8" />
          <title>${escapeHtml(invoiceReference)}</title>
          <style>
            @font-face { font-family: "Noto Sans Khmer"; src: url("${notoSansKhmerRegular}") format("truetype"); font-style: normal; font-weight: 400; font-display: swap; }
            @font-face { font-family: "Noto Sans Khmer"; src: url("${notoSansKhmerBold}") format("truetype"); font-style: normal; font-weight: 700; font-display: swap; }
            @page { size: A4; margin: 0; }
            * { box-sizing: border-box; }
            body { margin: 0; color: #26344d; font-family: Arial, "Noto Sans Khmer", sans-serif; font-size: 10px; background: #fff; }
            .sheet { width: 100%; overflow: visible; border: 1px solid #dfe7f5; }
            .top { position: relative; height: 118px; flex: 0 0 118px; overflow: hidden; border-bottom: 1px solid #dbe7ff; background: linear-gradient(135deg, #eef6ff 0%, #fff 58%, #eef5ff 100%); }
            .top:before { content: ""; position: absolute; width: 290px; height: 90px; right: -70px; top: -58px; border: 12px solid #b9d5fb; border-radius: 0 0 0 180px; transform: rotate(-8deg); }
            .top:after { content: ""; position: absolute; width: 260px; height: 40px; right: -50px; top: 18px; border-top: 9px solid #3b82d0; border-radius: 50%; transform: rotate(-12deg); }
            .brand { position: absolute; z-index: 2; left: 22px; top: 20px; display: flex; align-items: center; gap: 12px; }
            .logo { width: 72px; height: 72px; border-radius: 12px; object-fit: contain; background: #111a2d; }
            .brand-text strong { display: block; color: #22569d; font-size: 27px; line-height: 1; }
            .contact { position: absolute; z-index: 3; right: 22px; top: 26px; max-width: 300px; color: #315d96; font-size: 8px; line-height: 1.65; text-align: right; }
            .contact strong { color: #173d70; }
            .invoice-title { display: flex; height: 68px; flex: 0 0 68px; align-items: center; justify-content: space-between; border-top: 1px solid #8ab0df; margin: 12px 22px 0; }
            .title-left { display: flex; min-height: 48px; align-items: center; gap: 10px; border-radius: 8px; padding: 6px 14px; color: #fff; background: #214f94; }
            .title-icon { width: 27px; height: 31px; border: 2px solid #fff; border-radius: 4px; position: relative; }
            .title-icon:before { content: ""; position: absolute; left: 5px; right: 5px; top: 8px; height: 2px; background: #fff; box-shadow: 0 6px #fff, 0 12px #fff; }
            .title-left strong { display: block; font-size: 17px; letter-spacing: 1px; }
            .title-subtitle { display: block; margin-top: 3px; font-size: 8px; line-height: 1.35; }
            .title-subtitle small { display: block; margin-top: 2px; font-family: "Noto Sans Khmer", sans-serif; font-size: 8px; }
            .invoice-meta { max-width: 290px; text-align: right; color: #314a6b; font-size: 9px; line-height: 1.65; }
            .invoice-meta strong { color: #173d70; }
            .invoice-meta small { font-family: "Noto Sans Khmer", sans-serif; font-size: 8px; font-weight: 400; }
            .content { display: flex; flex-direction: column; padding: 0 22px 16px; }
            .applicant-row { display: grid; grid-template-columns: minmax(0, 1fr) 184px; gap: 12px; margin-top: 10px; align-items: stretch; }
            .section { overflow: hidden; border: 1px solid #dde6f4; border-radius: 8px; }
            .section-title { display: flex; min-height: 36px; align-items: center; gap: 8px; padding: 5px 12px; color: #fff; background: linear-gradient(90deg, #1e4f9a, #2e67ad); font-size: 12px; font-weight: 800; }
            .section-icon { width: 18px; height: 18px; border: 1px solid #fff; border-radius: 3px; position: relative; }
            .section-title-text { display: grid; gap: 2px; line-height: 1.2; }
            .section-title-text small { font-family: "Noto Sans Khmer", sans-serif; font-size: 8px; font-weight: 400; }
            .applicant-body { display: grid; min-width: 0; grid-template-columns: minmax(0, 1fr) 154px; gap: 12px; align-items: center; padding: 10px 12px; }
            .app-grid { display: grid; min-width: 0; grid-template-columns: minmax(0, 1fr); gap: 0; }
            .app-field { display: grid; min-width: 0; grid-template-columns: 112px minmax(0, 1fr); min-height: 31px; align-items: center; gap: 6px; border-bottom: 1px solid #edf1f7; }
            .app-field:last-child { border-bottom: 0; }
            .app-field > span { color: #35517a; font-size: 9px; line-height: 1.2; }
            .app-field > span small { display: block; margin-top: 2px; color: #526783; font-family: "Noto Sans Khmer", sans-serif; font-size: 8px; line-height: 1.25; }
            .app-field strong { min-width: 0; overflow-wrap: anywhere; color: #26344d; font-size: 11px; }
            .app-field.applicant-name strong { color: #173d70; font-size: 13px; font-weight: 800; }
            .photo-column { display: grid; justify-items: center; gap: 5px; }
            .photo-label { display: grid; gap: 2px; color: #526783; font-size: 8px; text-align: center; }
            .photo-label small { font-family: "Noto Sans Khmer", sans-serif; font-size: 8px; }
            .applicant-photo { display: block; width: 146px; height: 194px; border: 1px solid #cbd6e5; border-radius: 5px; background: #f1f5f9; object-fit: cover; }
            .photo-placeholder { display: flex; width: 146px; height: 194px; flex-direction: column; align-items: center; justify-content: center; gap: 5px; border: 1px solid #cbd6e5; border-radius: 5px; padding: 10px; color: #64748b; background: #f1f5f9; text-align: center; font-size: 10px; line-height: 1.4; }
            .photo-placeholder small { font-family: "Noto Sans Khmer", sans-serif; font-size: 9px; }
            .verification { display: grid; min-height: 100%; place-items: center; border: 1px solid; border-radius: 8px; padding: 12px 8px; text-align: center; }
            .verification.success { border-color: #a8d6b5; color: #1b9a55; background: #eaf8ef; }
            .verification.pending { border-color: #f2d18a; color: #9a6508; background: #fff8e8; }
            .verification.rejected { border-color: #f0b5b5; color: #b42323; background: #fff0f0; }
            .score-row { display: flex; align-items: center; justify-content: center; gap: 7px; }
            .shield { width: 34px; height: 38px; border-radius: 4px 4px 12px 12px; color: #fff; background: #22a55a; clip-path: polygon(50% 0, 92% 16%, 82% 72%, 50% 100%, 18% 72%, 8% 16%); text-align: center; line-height: 38px; font-size: 16px; }
            .verification .score-row > strong { font-size: 30px; line-height: 1; }
            .verification span { display: block; font-size: 9px; }
            .verification-label { display: block; margin-top: 3px; }
            .verification-label strong { display: block; font-size: 9px; line-height: 1.25; }
            .verification-label small, .completeness-line small { display: block; margin-top: 2px; font-family: "Noto Sans Khmer", sans-serif; font-size: 7px; line-height: 1.2; }
            .completeness-line { display: flex; align-items: center; justify-content: center; gap: 4px; margin-top: 6px; font-size: 7px; line-height: 1.2; }
            .completeness-line span { font-size: 7px; text-align: left; }
            .completeness-line > strong { color: #173d70; font-size: 9px; white-space: nowrap; }
            .application-status-label { margin: 5px 0 3px; color: #526783; font-size: 7px; line-height: 1.2; }
            .progress { width: 110px; height: 5px; overflow: hidden; border-radius: 99px; background: #dbe8df; margin: 6px auto 4px; }
            .progress div { height: 100%; border-radius: 99px; background: #22a55a; }
            .status { display: inline-block; max-width: 160px; border-radius: 4px; padding: 4px 7px; color: #fff; font-size: 7px; font-weight: 800; line-height: 1.3; }
            .verification.success .shield, .verification.success .progress div, .status.success { background: #22a55a; }
            .verification.pending .shield, .verification.pending .progress div, .status.pending { background: #d97706; }
            .verification.rejected .shield, .verification.rejected .progress div, .status.rejected { background: #dc2626; }
            .verification.success strong { color: #159447; }
            .verification.pending strong { color: #9a6508; }
            .verification.rejected strong { color: #b42323; }
            .verification-columns { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: start; gap: 12px; margin-top: 12px; }
            .verification-panel { min-width: 0; border: 1px solid #d5deeb; border-radius: 8px; }
            .receipt-column-heading { display: flex; min-height: 36px; align-items: center; gap: 8px; padding: 5px 11px; font-size: 12px; font-weight: 800; letter-spacing: .5px; break-after: avoid; page-break-after: avoid; }
            .verify-panel .receipt-column-heading { color: #166534; background: #eaf8ef; border-bottom: 1px solid #ccebd5; }
            .missing-panel .receipt-column-heading { color: #991b1b; background: #fff0f0; border-bottom: 1px solid #f3d0d0; }
            .receipt-heading-badge { display: inline-flex; width: 18px; height: 18px; align-items: center; justify-content: center; border-radius: 50%; color: #fff; font-size: 11px; }
            .verify-panel .receipt-heading-badge { background: #22a55a; }
            .missing-panel .receipt-heading-badge { background: #dc2626; }
            .receipt-heading-text { display: grid; gap: 2px; line-height: 1.15; }
            .receipt-heading-text small { font-family: "Noto Sans Khmer", sans-serif; font-size: 8px; font-weight: 500; letter-spacing: 0; }
            .receipt-list-header { display: grid; grid-template-columns: 16px minmax(0, 1fr) 76px; align-items: center; gap: 5px; border-bottom: 1px solid #dfe7f1; padding: 6px 8px; color: #314b70; background: #f7f9fc; }
            .receipt-header-cell { display: grid; min-width: 0; gap: 2px; font-size: 7px; line-height: 1.15; }
            .receipt-header-cell strong { font-size: 7px; }
            .receipt-header-cell small { color: #526783; font-family: "Noto Sans Khmer", sans-serif; font-size: 7px; }
            .receipt-document-list { min-width: 0; }
            .receipt-document-row { display: grid; min-width: 0; grid-template-columns: 16px minmax(0, 1fr) 76px; align-items: start; gap: 5px; border-bottom: 1px solid #edf1f7; padding: 8px; color: #26344d; font-size: 9px; break-inside: avoid; page-break-inside: avoid; }
            .receipt-document-row:last-child { border-bottom: 0; }
            .receipt-number { color: #526783; font-weight: 800; }
            .verify-row .receipt-number { color: #168044; }
            .missing-row .receipt-number { color: #b42323; }
            .receipt-document { min-width: 0; }
            .receipt-document-name { display: block; overflow-wrap: anywhere; font-weight: 700; }
            .receipt-filenames { display: block; margin-top: 3px; color: #64748b; font-size: 9px; line-height: 1.35; overflow-wrap: anywhere; }
            .status-badge { display: inline-flex; max-width: 76px; align-items: center; justify-content: center; border-radius: 6px; padding: 3px 4px; font-size: 7.5px; font-weight: 800; line-height: 1.3; text-align: center; overflow-wrap: anywhere; }
            .status-badge.verified { color: #166534; background: #dcfce7; }
            .status-badge.missing { color: #991b1b; background: #fee2e2; }
            .status-badge small { display: block; font-family: "Noto Sans Khmer", sans-serif; font-size: 6px; font-weight: 500; }
            .receipt-empty { margin: 0; padding: 12px 9px; color: #64748b; font-size: 9px; font-style: italic; line-height: 1.4; }
            .receipt-empty small { display: block; margin-top: 3px; font-family: "Noto Sans Khmer", sans-serif; font-size: 8px; font-style: normal; }
            .footer { display: grid; min-height: 68px; grid-template-columns: minmax(0, 1fr) 180px; align-items: end; gap: 18px; margin-top: 14px; border-bottom: 1px solid #2d63a7; padding-bottom: 8px; }
            .thank-you { color: #314a6b; text-align: center; font-size: 10px; font-style: italic; line-height: 1.4; }
            .thank-you strong, .thank-you span { display: block; color: #1f568e; }
            .thank-you small { display: block; color: #526783; font-family: "Noto Sans Khmer", sans-serif; font-size: 8px; font-style: normal; }
            .signature { width: 100%; color: #315d96; text-align: center; }
            .signature-line { height: 22px; border-bottom: 1px solid #8da0ba; }
            .signature-label { margin-top: 5px; color: #526783; font-size: 8px; font-weight: 700; }
            .signature-label small { font-family: "Noto Sans Khmer", sans-serif; font-size: 8px; font-weight: 500; }
            .signature-company { margin-top: 2px; color: #173d70; font-size: 10px; font-weight: 800; letter-spacing: .5px; }
            .applicant-row, .footer { break-inside: avoid; page-break-inside: avoid; }
            @media screen and (max-width: 640px) {
              .applicant-row { grid-template-columns: minmax(0, 1fr); }
              .verification-columns { grid-template-columns: minmax(0, 1fr); }
              .verification { min-height: 120px; }
              .applicant-body { grid-template-columns: minmax(0, 1fr) 132px; }
              .applicant-photo, .photo-placeholder { width: 126px; height: 168px; }
              .app-field { grid-template-columns: 100px minmax(0, 1fr); }
            }
            @media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } .verification-columns { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
            html[lang="km"] body { font-family: "Noto Sans Khmer", Arial, sans-serif; line-height: 1.45; }
            html[lang="km"] :is(.receipt-meta, .section-title-text, .app-field > span, .eyebrow, .score-detail, .receipt-list-header, .receipt-empty, .follow-up-date, .footer-note, .signature-label) { font-family: "Noto Sans Khmer", sans-serif; line-height: 1.45; letter-spacing: 0; }
            body { color: #342d24; }
            .sheet { width: 210mm; min-height: 297mm; border: 0; padding: 14mm 15mm 12mm; }
            .top { position: static; display: flex; height: auto; flex: 0 0 auto; flex-direction: column; align-items: center; overflow: visible; border: 0; border-bottom: 1px solid #c8a86c; background: #fff; padding: 0 0 20px; text-align: center; }
            .top:before, .top:after { display: none; }
            .logo { width: 64px; height: 60px; border: 0; border-radius: 0; background: transparent; object-fit: contain; }
            .brand-text { margin-top: 24px; }
            .brand-text strong { display: block; color: #80602d; font-size: 13px; letter-spacing: 2px; line-height: 1.2; }
            .top h1 { margin: 21px 0 0; color: #765725; font-size: 36px; line-height: 1.1; }
            .receipt-meta { margin: 19px 0 0; color: #51483d; font-family: Consolas, monospace; font-size: 12px; }
            .invoice-title { display: block; height: 1px; flex: 0 0 1px; border: 0; border-top: 1px solid #c8a86c; margin: 16px 0 14px; padding: 0; }
            .content { min-height: calc(297mm - 26mm - 214px); flex: 1 0 auto; padding: 0 0 8px; }
            .applicant-row { display: block; margin: 0; }
            .section { overflow: visible; border: 0; border-bottom: 1px dashed #b58b42; border-radius: 0; }
            .section-title { display: none; }
            .section-icon { display: none; }
            .applicant-body { grid-template-columns: minmax(0, 1fr) 88px; gap: 18px; padding: 12px 0 25px; }
            .app-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); column-gap: 16px; }
            .app-field { display: flex; min-height: 54px; flex-direction: column; align-items: flex-start; justify-content: center; gap: 4px; border: 0; padding: 3px 0; }
            .app-field > span { color: #71695d; font-size: 8px; font-weight: 700; letter-spacing: .7px; text-transform: uppercase; }
            .app-field > span small { display: none; }
            .app-field strong { color: #302b25; font-size: 10px; }
            .app-field.applicant-name strong { color: #302b25; font-size: 11px; }
            .app-field.application-number > span { color: #80602d; }
            .app-field.application-number > strong { color: #765725; font-family: Consolas, monospace; font-size: 12px; letter-spacing: .2px; }
            .photo-column { gap: 0; }
            .applicant-photo, .photo-placeholder { width: 88px; height: 114px; border: 1px solid #ded5c5; border-radius: 0; background: #f8f6f1; }
            .score-summary { display: grid; grid-template-columns: 1fr 1fr; margin-top: 28px; border-bottom: 1px dashed #b58b42; padding: 0 0 32px; }
            .score-panel, .approval-panel { display: flex; min-width: 0; flex-direction: column; justify-content: center; padding: 5px 12px 5px 0; }
            .approval-panel { border-left: 1px solid #d8c49c; padding: 5px 0 5px 16px; }
            .eyebrow { color: #80602d; font-size: 9px; font-weight: 800; letter-spacing: .8px; text-transform: uppercase; }
            .score-value { margin-top: 6px; color: #765725; font-size: 40px; line-height: 1; }
            .score-detail { margin-top: 7px; color: #51483d; font-size: 10px; }
            .approval-panel > strong { margin-top: 12px; color: #302b25; font-size: 29px; }
            .documents-section { margin-top: 38px; padding-bottom: 4px; }
            .receipt-section-title { margin: 0 0 10px; color: #765725; font-size: 23px; line-height: 1.2; }
            .verification-columns { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 44px; }
            .receipt-column { min-width: 0; }
            .receipt-list-header { display: grid; grid-template-columns: minmax(0, 1fr) 56px; align-items: center; border: 0; padding: 9px 0 11px; color: #51483d; background: #fff; font-size: 9px; font-weight: 800; letter-spacing: .6px; text-transform: uppercase; }
            .receipt-list-header strong { text-align: right; }
            .receipt-document-row { display: grid; min-width: 0; grid-template-columns: minmax(0, 1fr) 56px; align-items: start; gap: 8px; border: 0; border-bottom: 1px solid #ded9cf; padding: 7px 0; color: #342d24; font-size: 10px; line-height: 1.3; }
            .receipt-document-name { font-weight: 500; }
            .receipt-filenames { margin-top: 2px; color: #766e62; font-size: 8px; }
            .receipt-points { color: #342d24; font-family: Consolas, monospace; font-size: 9px; text-align: right; white-space: nowrap; }
            .receipt-empty { margin: 0; padding: 6px 0; color: #766e62; font-size: 9px; font-style: italic; }
            .missing-section { margin-top: 18px; border-top: 1px solid #b58b42; }
            .missing-summary { display: grid; grid-template-columns: 74px minmax(0, 1fr); align-items: start; gap: 10px; padding: 16px 0; }
            .missing-summary > strong { color: #80602d; font-size: 10px; }
            .missing-summary .receipt-document-row { border: 0; padding: 0; }
            .follow-up { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; border-top: 1px dashed #b58b42; padding: 24px 0 20px; }
            .follow-up h2 { margin: 0; color: #765725; font-size: 19px; line-height: 1.25; }
            .follow-up p { margin: 7px 0 0; color: #51483d; font-size: 10px; }
            .follow-up-date { color: #80602d; font-size: 9px; font-weight: 700; text-align: right; white-space: nowrap; }
            .footer { display: grid; min-height: 30px; grid-template-columns: minmax(0, 1fr) 180px; align-items: end; gap: 18px; margin-top: auto; border: 0; padding: 8px 0 0; }
            .footer::before, .footer::after { display: none; }
            .footer-note { display: grid; gap: 3px; color: #766e62; font-size: 8px; }
            .footer-note strong { color: #342d24; font-size: 8px; }
            .signature { width: 100%; padding: 0; color: #342d24; text-align: left; }
            .signature-line { width: 100%; height: 16px; border-bottom: 1px solid #c9c1b4; }
            .signature-label { margin-top: 4px; color: #766e62; font-size: 8px; font-weight: 400; }
            .signature-company { display: none; }
            .applicant-row, .score-summary, .receipt-document-row, .missing-summary, .follow-up, .footer { break-inside: avoid; page-break-inside: avoid; }
            @media screen and (max-width: 640px) {
              .app-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
              .verification-columns { gap: 12px; }
              .follow-up { flex-direction: column; }
              .follow-up-date { text-align: left; }
            }
            @media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
          </style>
        </head>
        <body>
          <main class="sheet">
            <header class="top">
              <img class="logo" src="/global-eagle-seal.png" alt="" />
              <div class="brand-text"><strong>GLOBAL EAGLE</strong></div>
              <h1>${text("Visa assessment receipt", "បង្កាន់ដៃវាយតម្លៃ VISA")}</h1>
              <p class="receipt-meta">${escapeHtml(invoiceReference)} &nbsp; / &nbsp; ${escapeHtml(application.applicationNumber || application.id || "—")} &nbsp; / &nbsp; ${escapeHtml(issueDate)}</p>
            </header>

            <div class="content">
              <div class="applicant-row">
                <section class="section">
                  <div class="section-title">
                    <span class="section-icon"></span>
                    <span class="section-title-text">${text("Applicant Information", "ព័ត៌មានអ្នកដាក់ពាក្យ")}</span>
                  </div>
                  <div class="applicant-body">
                    <div class="app-grid">
                      <div class="app-field applicant-name"><span>${text("Applicant Name", "ឈ្មោះអ្នកដាក់ពាក្យ")}</span><strong>${escapeHtml(applicant.fullName || "—")}</strong></div>
                      <div class="app-field"><span>${text("Destination Country", "ប្រទេសគោលដៅ")}</span><strong>${escapeHtml(getCountryDisplayName(application.destination || "—", "en"))}</strong></div>
                      <div class="app-field"><span>${text("Passport Number", "លេខលិខិតឆ្លងដែន")}</span><strong>${escapeHtml(applicant.passportNumber || "—")}</strong></div>
                      <div class="app-field"><span>${text("Visa Type", "ប្រភេទ VISA")}</span><strong>${escapeHtml(application.visaTypeName || "—")}</strong></div>
                      <div class="app-field"><span>${text("Nationality", "សញ្ជាតិ")}</span><strong>${escapeHtml(applicant.nationality || "—")}</strong></div>
                      <div class="app-field application-number"><span>${text("Application ID", "លេខសម្គាល់ពាក្យស្នើសុំ")}</span><strong>${escapeHtml(application.applicationNumber || application.application_id || application.id || "—")}</strong></div>
                    </div>
                    <div class="photo-column">
                      ${
                        applicantPhotoStatus === "ready"
                          ? `<img class="applicant-photo" src="${escapeHtml(applicantPhoto.url)}" alt="${text("Applicant photo", "រូបថតអ្នកដាក់ពាក្យ")}" />`
                          : `<div class="photo-placeholder" role="img" aria-label="${text("Photo Not Available", "រូបថតមិនមាន")}">${text("Photo Not Available", "រូបថតមិនមាន")}</div>`
                      }
                    </div>
                  </div>
                </section>
              </div>

              <section class="score-summary">
                <div class="score-panel">
                  <span class="eyebrow">${text("Document score", "ពិន្ទុឯកសារ")}</span>
                  <strong class="score-value">${Math.round(verificationPercent)}%</strong>
                  <span class="score-detail">${escapeHtml(earnedScorePoints)} ${text("of", "ក្នុងចំណោម")} ${escapeHtml(maximumScorePoints)} ${text("points", "ពិន្ទុ")} &nbsp; / &nbsp; ${escapeHtml(summary.verifiedDocuments ?? receiptSections.verify.length)} ${text("of", "ក្នុងចំណោម")} ${escapeHtml(summary.totalRequiredDocuments ?? receiptSections.verify.length + receiptSections.missing.length)} ${text("requirements verified", "លក្ខខណ្ឌបានផ្ទៀងផ្ទាត់")}</span>
                </div>
                <div class="approval-panel">
                  <span class="eyebrow">${text("Estimated approval chance", "ឱកាសទទួលបានការអនុម័តប៉ាន់ស្មាន")}</span>
                  <strong>${text("Unavailable", "មិនមានទិន្នន័យ")}</strong>
                </div>
              </section>

              ${verificationSections}

              <footer class="footer">
                <div class="footer-note">
                  <span>${text("The visa authority makes the final decision.", "អាជ្ញាធរ VISA ជាអ្នកសម្រេចចុងក្រោយ។")}</span>
                  <strong>GLOBAL EAGLE &nbsp; / &nbsp; ${text("Phnom Penh, Cambodia", "ភ្នំពេញ កម្ពុជា")}</strong>
                </div>
                <div class="signature">
                  <div class="signature-line"></div>
                  <div class="signature-label">${text("Authorized Signature", "ហត្ថលេខាអ្នកមានសិទ្ធិអនុម័ត")}</div>
                  <div class="signature-company">GLOBAL EAGLE</div>
                </div>
              </footer>
            </div>
          </main>
        </body>
      </html>`);
    printDocument.close();
    const printWindow = printFrame.contentWindow;
    if (!printWindow) {
      printFrame.remove();
      setError("Unable to prepare the invoice for printing.");
      return;
    }
    await Promise.all(
      Array.from(printDocument.images).map(async (image) => {
        try {
          await image.decode();
        } catch {
          if (image.classList.contains("applicant-photo")) {
            const placeholder = printDocument.createElement("div");
            placeholder.className = "photo-placeholder";
            placeholder.setAttribute("role", "img");
            const photoUnavailable = localizeReceiptText(
              "Photo Not Available",
              "រូបថតមិនមាន",
              receiptLanguage,
            );
            placeholder.setAttribute("aria-label", photoUnavailable);
            placeholder.textContent = photoUnavailable;
            image.replaceWith(placeholder);
          } else {
            image.remove();
            setError("The Global Eagle logo could not be loaded for printing.");
          }
        }
      }),
    );
    try {
      if (printDocument.fonts) {
        await printDocument.fonts.load('400 10px "Noto Sans Khmer"');
        await printDocument.fonts.load('700 10px "Noto Sans Khmer"');
        await printDocument.fonts.ready;
      }
    } catch {
      printFrame.remove();
      setError("Unable to load Khmer fonts for printing. Please try again.");
      return;
    }
    await new Promise((resolve) => {
      printWindow.requestAnimationFrame(() =>
        printWindow.requestAnimationFrame(resolve),
      );
    });
    window.setTimeout(() => {
      printWindow.focus();
      printWindow.print();
      window.setTimeout(() => printFrame.remove(), 1000);
    }, 0);
  };
  const pdfAction = printReport;
  const groupedVerificationDocuments = groupVerificationDocuments(
    documents,
    summary.bankStatementGroups || [],
  );
  const documentName = (item) =>
    (item.isAdditionalDocument && item.additionalDocumentName) ||
    requirementById[String(item.requirementId)]?.name ||
    item.requirementCode ||
    item.fileName ||
    "Document";
  const employmentTypeLabel = (employmentType) => {
    if (employmentType === "employee") return "Employee";
    if (employmentType === "company") return "Company Owner";
    if (employmentType === "businessOwner") return "Business Owner";
    return "";
  };
  const statusMeta = (status) => {
    const normalized = String(status || "PROCESSING").toUpperCase();
    if (normalized === "OPTIONAL") {
      return {
        label: "Optional",
        icon: FileText,
        badge: "bg-slate-100 text-slate-600",
        border: "border-slate-200",
      };
    }
    if (normalized === "VERIFIED" || normalized === "PASS") {
      return {
        label: t("verificationLabelVerified"),
        icon: CheckCircle2,
        badge: "bg-emerald-50 text-emerald-700",
        border: "border-emerald-200",
      };
    }
    if (normalized === "REJECTED" || normalized === "FAIL") {
      return {
        label: t("verificationLabelRejected"),
        icon: CircleX,
        badge: "bg-red-50 text-red-700",
        border: "border-red-200",
      };
    }
    if (normalized === "NOT_UPLOADED" || normalized === "MISSING") {
      return {
        label: t("verificationLabelMissing"),
        icon: FileText,
        badge: "bg-slate-100 text-slate-600",
        border: "border-slate-200",
      };
    }
    if (normalized === "UPLOADED") {
      return {
        label: t("verificationLabelUploaded"),
        icon: CheckCircle2,
        badge: "bg-emerald-50 text-emerald-700",
        border: "border-emerald-200",
      };
    }
    return {
      label:
        normalized === "NEEDS_REVIEW"
          ? t("verificationLabelPendingReview")
          : t("verificationLabelProcessing"),
      icon: Hourglass,
      badge: "bg-amber-50 text-amber-700",
      border: "border-amber-200",
    };
  };
  const renderDocumentVerificationDetails = (
    item,
    isGroupedBankStatement = false,
    bankGroup = null,
  ) => {
    const bankAssessment =
      bankRequirementScores[item.documentId] || item.bankStatementAnalysis;
    const isBankStatement =
      Boolean(bankAssessment) || isBankStatementDocument(item);
    const bankDocumentDetails = isBankStatement
      ? getBankStatementDocumentDetails(item, results.applicant?.fullName)
      : null;

    return (
      <details
        key={item.documentId}
        className="group p-4"
        open={String(item.documentId) === String(selectedDocumentId)}
      >
        <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 text-sm">
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold text-slate-900">
              {documentName(item)}
            </span>
            <span className="mt-1 block truncate text-xs text-slate-500">
              {item.fileName}
            </span>
            {item.isAdditionalDocument && (
              <span className="mt-1 inline-flex rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-700">
                {t("verificationAdditionalDocument")}
                {employmentTypeLabel(item.employmentType)
                  ? ` · ${employmentTypeLabel(item.employmentType)}`
                  : ""}
              </span>
            )}
            {isBankStatement && (
              <>
                <span className="mt-1 block text-xs text-slate-600">
                  {t("verificationApplicantLabel")}:{" "}
                  {bankDocumentDetails.applicantName} ·{" "}
                  {t("verificationAccountHolder")}:{" "}
                  {bankDocumentDetails.accountHolderName}
                </span>
              </>
            )}
          </span>
          <span className="text-xs text-slate-600">
            {t("verificationDocumentStatus")}:{" "}
            {isBankStatement
              ? item.status
              : item.verificationStatus || item.status || "UPLOADED"}
          </span>
        </summary>
        <div className="mt-4 space-y-4">
          {!isBankStatement && (
            <p className="text-sm font-semibold text-slate-800">
              {t("verificationUploadedEvidenceOnly")}
            </p>
          )}
          {isBankStatement &&
            item.automatedVerification &&
            !item.abaStatementAnalysis && (
              <AutomatedVerificationReport
                verification={item.automatedVerification}
                isPhoto={false}
              />
            )}
          {item.abaStatementAnalysis && canManage && (
            <Suspense
              fallback={
                <div
                  role="status"
                  aria-live="polite"
                  className="text-sm text-slate-500"
                >
                  {t("loading")}
                </div>
              }
            >
              <AbaBankPanel
                documentId={item.documentId}
                applicationId={applicationId}
                canManage={canManage}
                onChange={refreshResults}
              />
            </Suspense>
          )}
          {item.bankStatementAnalysis && !item.abaStatementAnalysis && (
            <BankStatementAnalysis
              analysis={item.bankStatementAnalysis}
              showDetailsByDefault={isGroupedBankStatement}
              documentConfiguration={
                savedRequirementsById[String(item.requirementId)]
                  ?.documentConfiguration || {}
              }
              documentId={item.documentId}
              canManage={canManage}
              onChange={refreshResults}
              requirementScore={{
                ...(bankRequirementScores[item.documentId] || {}),
                maximumConfiguredPoints: bankRequirementScores[item.documentId]
                  ?.bankDiagnosticScore
                  ? (summary.requirementScores || []).find(
                      (requirement) =>
                        String(requirement.requirementId || requirement._id) ===
                        String(item.requirementId),
                    )?.configuredPoints ||
                    item.assignedPoints ||
                    0
                  : item.assignedPoints || 0,
              }}
            />
          )}
          {(item.verificationComments || item.rejectionReason) && (
            <p className="text-sm text-slate-600">
              {item.verificationComments || item.rejectionReason}
            </p>
          )}
          {isBankStatement &&
            Object.keys(item.extractedFields || {}).length > 0 && (
              <details className="rounded-lg bg-slate-50 p-3">
                <summary className="cursor-pointer text-sm font-semibold text-slate-800">
                  {t("verificationExtractedFields")}
                </summary>
                <dl className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
                  {Object.entries(item.extractedFields).map(([key, value]) => (
                    <div key={key} className="min-w-0">
                      <dt className="font-medium text-slate-500">{key}</dt>
                      <dd className="break-words text-slate-800">
                        {Array.isArray(value)
                          ? `${value.length} entries`
                          : value && typeof value === "object"
                            ? JSON.stringify(value)
                            : String(value ?? "—")}
                      </dd>
                    </div>
                  ))}
                </dl>
              </details>
            )}
        </div>
      </details>
    );
  };
  const verificationDocumentRows = [
    ...groupedVerificationDocuments.groups.flatMap((group) => {
      const score = group.computedBankScore || {};
      const transactionCount =
        group.transactionCount ??
        group.documents.reduce(
          (count, item) =>
            count +
            (Array.isArray(item.bankStatementAnalysis?.transactions)
              ? item.bankStatementAnalysis.transactions.length
              : 0),
          0,
        );
      const fileCountLabel = `${group.documents.length} ${
        group.documents.length === 1 ? "file" : "files"
      }`;
      const percentage =
        score.available && score.points != null && Number(score.maximum) > 0
          ? ((Number(score.points) / Number(score.maximum)) * 100).toFixed(2)
          : null;
      const bankGroup = {
        ...group,
        fileCountLabel,
        transactionCount,
        combinedScoreLabel: score.available
          ? `Combined score: ${Number(score.points).toFixed(2)} / ${score.maximum}${percentage == null ? "" : ` · ${percentage}%`}`
          : `Combined score unavailable / ${score.maximum ?? 45}`,
      };

      return group.documents.map((item, index) =>
        renderDocumentVerificationDetails(
          item,
          true,
          index === 0 ? bankGroup : null,
        ),
      );
    }),
    ...groupedVerificationDocuments.ungroupedDocuments.map((item) =>
      renderDocumentVerificationDetails(item),
    ),
  ];
  return (
    <main className="verification-report mx-auto max-w-[1500px] space-y-5">
      <header className="verification-hero flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div>
            <p className="verification-breadcrumb text-xs font-semibold text-blue-700">
              {t("visaApplicationsTitle")} <span aria-hidden="true">›</span>{" "}
              {t("verificationResultsTitle")}
            </p>
            <h1 className="text-2xl font-bold text-slate-900">
              {t("applicationAssessmentTitle")}
            </h1>
            <p className="text-sm text-slate-600">
              {applicant.fullName || "Applicant"} ·{" "}
              {application.visaTypeName ||
                getCountryDisplayName(application.destination || "", "en") ||
                t("verificationVisaTypeUnavailable")}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            to="/applications"
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />{" "}
            {t("backToApplications")}
          </Link>
          <div className="relative" ref={receiptLanguageMenuRef}>
            <button
              ref={receiptLanguageTriggerRef}
              type="button"
              className="inline-flex h-11 min-w-[180px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-3 text-sm font-medium text-slate-800 shadow-sm transition hover:border-teal-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
              aria-label={`Receipt language: ${receiptLanguage === "khmer" ? "Khmer" : "English"}`}
              aria-haspopup="true"
              aria-expanded={isReceiptLanguageMenuOpen}
              aria-controls="receipt-language-menu"
              onClick={() => setIsReceiptLanguageMenuOpen((isOpen) => !isOpen)}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setIsReceiptLanguageMenuOpen(true);
                }
              }}
            >
              <FileText
                className="h-4 w-4 shrink-0 text-slate-500"
                aria-hidden="true"
              />
              <span className="flex-1 text-left">
                {receiptLanguage === "khmer"
                  ? "Khmer / ខ្មែរ"
                  : "English / អង់គ្លេស"}
              </span>
              <ChevronDown
                className={`h-4 w-4 shrink-0 text-slate-500 transition-transform ${isReceiptLanguageMenuOpen ? "rotate-180" : ""}`}
                aria-hidden="true"
              />
            </button>
            {isReceiptLanguageMenuOpen && (
              <div
                id="receipt-language-menu"
                className="absolute right-0 top-[calc(100%+7px)] z-50 w-64 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl"
                role="group"
                aria-label="Receipt language / ភាសា Receipt"
              >
                <p className="px-2 py-1.5 text-xs font-semibold text-slate-500">
                  Choose receipt language / ជ្រើសរើសភាសា Receipt
                </p>
                {[
                  {
                    value: "khmer",
                    label: "Khmer receipt / Receipt ជាភាសាខ្មែរ",
                  },
                  {
                    value: "english",
                    label: "English receipt / Receipt ជាភាសាអង់គ្លេស",
                  },
                ].map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className="flex min-h-10 w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-sm text-slate-800 transition hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                    aria-pressed={receiptLanguage === option.value}
                    onClick={() => {
                      setReceiptLanguageOverride(option.value);
                      setIsReceiptLanguageMenuOpen(false);
                      receiptLanguageTriggerRef.current?.focus();
                    }}
                  >
                    <span>{option.label}</span>
                    {receiptLanguage === option.value && (
                      <CircleCheck
                        className="h-4 w-4 shrink-0 text-teal-700"
                        aria-hidden="true"
                      />
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={pdfAction}
            disabled={applicantPhotoStatus === "loading"}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:cursor-wait disabled:opacity-60"
          >
            <Download className="h-4 w-4" aria-hidden="true" />{" "}
            {applicantPhotoStatus === "loading"
              ? t("verificationLoadingApplicantPhoto")
              : t("verificationPrintSavePdf")}
          </button>
        </div>
      </header>

      {error && (
        <p
          role="alert"
          className="rounded-xl bg-red-50 p-3 text-sm text-red-700"
        >
          {error}
        </p>
      )}
      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {[
          {
            id: "totalDocuments",
            label: t("verificationTotalDocuments"),
            value: summary.totalDocuments ?? documents.length,
            detail: t("verificationDocumentsUploaded", {
              count: formatNumber(summary.totalDocuments ?? documents.length),
            }),
            Icon: FolderOpen,
            color: "bg-blue-50 text-blue-700",
          },
          {
            id: "verificationScore",
            label: t("verificationScoreTitle"),
            value: `${verificationScore}%`,
            detail: t("verificationEvidenceCompleteness", {
              earned: formatNumber(earnedScorePoints),
              maximum: formatNumber(maximumScorePoints),
            }),
            Icon: Percent,
            color: "bg-violet-50 text-violet-600",
          },
          {
            id: "pendingReview",
            label: t("verificationPendingReview"),
            value: pendingDocuments,
            detail: pendingDocuments ? t("verificationNeedsAttention") : "0%",
            Icon: Hourglass,
            color: "bg-amber-50 text-amber-600",
          },
          {
            id: "rejectedDocuments",
            label: t("verificationRejectedDocuments"),
            value: rejectedBankStatements,
            detail: bankStatementDocuments.length
              ? t("verificationPercentOfBankStatements", {
                  percent: Math.round(
                    (rejectedBankStatements / bankStatementDocuments.length) *
                      100,
                  ),
                })
              : t("verificationBankStatementsOnly"),
            Icon: CircleX,
            color: "bg-red-50 text-red-600",
          },
          {
            id: "submissionCompleteness",
            label: t("verificationSubmissionCompleteness"),
            value: `${summary.submissionCompleteness ?? 0}%`,
            detail: t("verificationRequiredSubmitted", {
              submitted: formatNumber(summary.submittedRequiredDocuments ?? 0),
              total: formatNumber(summary.totalRequiredDocuments ?? 0),
            }),
            Icon: Percent,
            color: "bg-violet-50 text-violet-600",
          },
        ].map(({ id, label, value, detail, Icon, color }) => (
          <article
            key={id}
            className="verification-metric rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold text-slate-500">{label}</p>
                <p className="mt-2 text-2xl font-extrabold text-slate-900">
                  {typeof value === "number"
                    ? value.toLocaleString(appLocale)
                    : value}
                </p>
                <p className="mt-1 text-[11px] font-medium text-slate-500">
                  {detail}
                </p>
                {id === "submissionCompleteness" && (
                  <p className="mt-1 text-[11px] text-slate-500">
                    {t("verificationUploadCountOnlyDisclaimer")}
                  </p>
                )}
              </div>
            </div>
            <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-slate-100">
              <div
                className={`h-full rounded-full ${id === "submissionCompleteness" ? "bg-violet-500" : id === "rejectedDocuments" ? "bg-red-500" : id === "pendingReview" ? "bg-amber-500" : "bg-emerald-500"}`}
                style={{
                  width: `${id === "submissionCompleteness" ? summary.submissionCompleteness || 0 : id === "verificationScore" ? Math.max(0, Math.min(100, verificationScore)) : id === "totalDocuments" ? 100 : id === "rejectedDocuments" ? (bankStatementDocuments.length ? (rejectedBankStatements / bankStatementDocuments.length) * 100 : 0) : pendingDocuments ? 45 : 0}%`,
                }}
              />
            </div>
          </article>
        ))}
      </section>

      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-100 px-5 py-4">
          <h2 className="text-base font-bold text-slate-900">
            {t("verificationRequirementUploadStatus")}
          </h2>
          <p className="mt-1 text-xs text-slate-600">
            {t("verificationRequirementUploadDescription")}
          </p>
        </div>
        {requirementResultRows.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[700px] text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3 font-semibold">
                    {t("verificationDocument")}
                  </th>
                  <th className="px-4 py-3 font-semibold">
                    {t("verificationUploadedFilename")}
                  </th>
                  <th className="px-4 py-3 font-semibold">{t("bankStatus")}</th>
                  <th className="px-4 py-3 text-right font-semibold">
                    {t("verificationConfiguredPoints")}
                  </th>
                  <th className="px-4 py-3 text-right font-semibold">
                    {t("verificationEarnedPoints")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {requirementResultRows.map((row) => {
                  const meta = statusMeta(row.status);
                  return (
                    <tr key={row.requirementId}>
                      <td className="px-4 py-3 font-medium text-slate-900">
                        {row.name || t("verificationDocument")}
                      </td>
                      <td className="px-4 py-3 text-slate-600">
                        {row.documents.length
                          ? row.documents
                              .map((item) => item.fileName)
                              .filter(Boolean)
                              .join(", ") ||
                            t("verificationFilenameUnavailable")
                          : "—"}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-1 text-xs font-bold ${meta.badge}`}
                        >
                          {row.isBankStatement
                            ? meta.label.toUpperCase()
                            : row.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right text-slate-700">
                        {row.configuredPoints}
                      </td>
                      <td className="px-4 py-3 text-right font-semibold text-slate-900">
                        {row.earnedPoints}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="p-5 text-sm text-slate-500">
            {t("verificationNoApplicableRequirements")}
          </p>
        )}
      </section>

      <section className="hidden">
        <article className="verification-panel overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
            <div>
              <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
                <FolderOpen className="h-5 w-5 text-blue-700" />{" "}
                {t("verificationDocumentList")}
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                {t("uploadedFilesVerificationState")}
              </p>
            </div>
          </div>
          <div className="divide-y divide-slate-100">
            {documents.length ? (
              documents.map((item) => {
                const meta = statusMeta(item.status);
                const StatusIcon = meta.icon;
                const selected =
                  selectedDocument?.documentId === item.documentId;
                return (
                  <button
                    type="button"
                    key={item.documentId}
                    aria-pressed={selected}
                    onClick={() => {
                      setSelectedDocumentId(item.documentId);
                      setIsDocumentPreviewOpen(true);
                    }}
                    className={`verification-document-row flex w-full items-center gap-3 p-4 text-left transition ${selected ? "bg-blue-50/50" : "hover:bg-blue-50/50"} ${["VERIFIED", "PASS"].includes(String(item.verificationStatus || item.status).toUpperCase()) ? "is-verified" : ["REJECTED", "FAIL"].includes(String(item.verificationStatus || item.status).toUpperCase()) ? "is-rejected" : "is-pending"}`}
                  >
                    {documentThumbnails[item.documentId] ? (
                      <img
                        src={documentThumbnails[item.documentId]}
                        alt=""
                        className="h-14 w-16 rounded-lg border border-slate-200 object-cover"
                      />
                    ) : (
                      <span className="flex h-14 w-16 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-700">
                        <FileText className="h-7 w-7" />
                      </span>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-bold text-slate-900">
                        {documentName(item)}
                      </span>
                      <span className="mt-1 block truncate text-xs text-slate-500">
                        {item.fileName}
                      </span>
                      {item.isAdditionalDocument && (
                        <span className="mt-1 inline-flex rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-700">
                          {t("additionalDocuments")}
                          {employmentTypeLabel(item.employmentType)
                            ? ` · ${employmentTypeLabel(item.employmentType)}`
                            : ""}
                        </span>
                      )}
                      {item.uploadDate && (
                        <span className="mt-1 block text-[11px] text-slate-400">
                          {t("uploaded")}{" "}
                          {new Date(item.uploadDate).toLocaleDateString(
                            appLocale,
                          )}
                        </span>
                      )}
                    </span>
                    <span
                      className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold ${meta.badge}`}
                    >
                      <StatusIcon className="h-3.5 w-3.5" /> {meta.label}
                    </span>
                  </button>
                );
              })
            ) : (
              <p className="p-6 text-sm text-slate-500">
                {t("verificationNoDocumentsUploaded")}
              </p>
            )}
          </div>
          {selectedDocument && (
            <div className="border-t border-slate-100">
              <button
                type="button"
                aria-expanded={isDocumentPreviewOpen}
                aria-controls="document-preview-content"
                onClick={() => setIsDocumentPreviewOpen((open) => !open)}
                className="flex w-full items-center justify-between px-4 py-3 text-left text-sm font-bold text-slate-900 hover:bg-slate-50"
              >
                <span className="flex items-center gap-2">
                  <Eye className="h-4 w-4 text-blue-700" />
                  {t("documentPreview")}
                </span>
                <ChevronDown
                  className={`h-4 w-4 text-slate-500 transition-transform ${isDocumentPreviewOpen ? "rotate-180" : ""}`}
                />
              </button>
              <div
                id="document-preview-content"
                hidden={!isDocumentPreviewOpen}
                aria-hidden={!isDocumentPreviewOpen}
                style={{ display: isDocumentPreviewOpen ? "flex" : "none" }}
                className="flex min-h-[300px] items-center justify-center bg-slate-50 p-3"
              >
                {selectedDocument.mimeType?.startsWith("image/") ? (
                  documentThumbnails[selectedDocument.documentId] ? (
                    <img
                      src={documentThumbnails[selectedDocument.documentId]}
                      alt={selectedDocument.fileName}
                      className="max-h-[420px] max-w-full object-contain"
                    />
                  ) : Object.prototype.hasOwnProperty.call(
                      documentThumbnails,
                      selectedDocument.documentId,
                    ) ? (
                    <p className="text-sm text-slate-500">
                      {t("imagePreviewCouldNotLoad")}
                    </p>
                  ) : (
                    <p className="text-sm text-slate-500">
                      {t("verificationLoadingDocument")}
                    </p>
                  )
                ) : selectedDocument.mimeType === "application/pdf" ? (
                  documentPdfPreview.documentId ===
                    selectedDocument.documentId && documentPdfPreview.url ? (
                    <iframe
                      title={selectedDocument.fileName}
                      src={documentPdfPreview.url}
                      className="h-[420px] w-full rounded-lg bg-white"
                    />
                  ) : (
                    <p className="text-sm text-slate-500">
                      {documentPdfPreview.documentId ===
                        selectedDocument.documentId && documentPdfPreview.error
                        ? documentPdfPreview.error
                        : t("verificationLoadingDocument")}
                    </p>
                  )
                ) : (
                  <p className="text-sm text-slate-500">
                    {t("previewUnavailableFileType")}
                  </p>
                )}
              </div>
            </div>
          )}
        </article>
      </section>

      <section className="hidden grid gap-4 xl:grid-cols-[1.65fr_1fr]">
        <article className="grid gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm md:grid-cols-2">
          <div>
            <h2 className="mb-3 text-sm font-bold text-slate-900">
              {t("applicantInformation")}
            </h2>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-sm">
              <dt className="text-slate-500">{t("name")}</dt>
              <dd className="font-medium text-slate-900">
                {applicant.fullName || "—"}
              </dd>
              <dt className="text-slate-500">{t("nationality")}</dt>
              <dd className="font-medium text-slate-900">
                {applicant.nationality || "—"}
              </dd>
              <dt className="text-slate-500">{t("passportNumber")}</dt>
              <dd className="font-medium text-slate-900">
                {applicant.passportNumber || "—"}
              </dd>
              <dt className="text-slate-500">{t("reportApplicationId")}</dt>
              <dd className="break-all font-medium text-slate-900">
                {application.applicationNumber || application.id || "—"}
              </dd>
              <dt className="text-slate-500">{t("destination")}</dt>
              <dd className="font-medium text-slate-900">
                {getCountryDisplayName(application.destination || "—", "en")}
              </dd>
              <dt className="text-slate-500">{t("visaType")}</dt>
              <dd className="font-medium text-slate-900">
                {application.visaTypeName || "—"}
              </dd>
            </dl>
          </div>
          <div className="border-t border-slate-100 pt-4 md:border-l md:border-t-0 md:pl-5 md:pt-0">
            <h2 className="mb-3 text-sm font-bold text-slate-900">
              {t("reportDetails")}
            </h2>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-sm">
              <dt className="flex items-center gap-1 text-slate-500">
                <CalendarDays className="h-4 w-4" />
                {t("reportDate")}
              </dt>
              <dd className="font-medium text-slate-900">
                {reportDate
                  ? new Date(reportDate).toLocaleString(appLocale)
                  : "—"}
              </dd>
              <dt className="text-slate-500">{t("reportId")}</dt>
              <dd className="break-all font-medium text-slate-900">
                {latestVerification?._id || "NOT AVAILABLE"}
              </dd>
              <dt className="text-slate-500">{t("reviewedBy")}</dt>
              <dd className="font-medium text-slate-900">
                {report.verifiedBy || "Not finalized"}
              </dd>
              <dt className="text-slate-500">{t("receiptLabel")}</dt>
              <dd className="font-medium text-slate-900">
                {receiptNumber || "Not issued"}
              </dd>
            </dl>
          </div>
        </article>
        <article
          className={`flex min-h-40 flex-col items-center justify-center rounded-2xl border p-5 text-center shadow-sm ${statusStyle}`}
        >
          {reportStatus === "VERIFIED" ? (
            <CircleCheck className="h-12 w-12" aria-hidden="true" />
          ) : reportStatus === "REJECTED" ? (
            <CircleX className="h-12 w-12" aria-hidden="true" />
          ) : (
            <Clock3 className="h-12 w-12" aria-hidden="true" />
          )}
          <h2 className="mt-2 text-lg font-bold">
            {t("reportVerificationStatus")}
          </h2>
          <p className="text-2xl font-extrabold">{reportStatus}</p>
          <p className="mt-1 text-xs">
            {finalized
              ? "Staff-finalized document review"
              : bankStatementDocuments.length
                ? "Ordinary documents are upload-only; Bank Statement processing is separate."
                : "Upload completeness only; document contents and authenticity are not assessed."}
          </p>
        </article>
      </section>

      <section className="hidden grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <Metric
          label={t("totalDocuments")}
          value={summary.totalDocuments ?? documents.length}
        />
        <Metric
          label={t("verifiedDocuments")}
          value={summary.verifiedDocuments ?? 0}
        />
        <Metric label={t("pendingReview")} value={pendingDocuments} />
        <Metric
          label={t("rejectedDocuments")}
          value={summary.rejectedDocuments ?? 0}
        />
        <Metric
          label={t("submittedRequiredDocuments")}
          value={`${summary.submissionCompleteness ?? 0}%`}
        />
      </section>

      <section className="hidden rounded-2xl border border-blue-200 bg-blue-50 p-5 shadow-sm">
        <h2 className="font-bold text-blue-950">
          {t("reportSubmissionCompleteness")}
        </h2>
        <p className="mt-2 text-3xl font-extrabold text-blue-900">
          {summary.documentAssessmentScore ?? summary.documentReadiness ?? 0}%
        </p>
        <p className="mt-1 text-sm text-blue-900">
          Earned {summary.earnedPoints ?? summary.verifiedPoints ?? 0} /{" "}
          {summary.maximumPoints ?? summary.totalAvailablePoints ?? 0}{" "}
          configured points
        </p>
        <p className="mt-1 text-xs text-blue-800">
          Required uploaded: {summary.uploadedRequiredDocuments ?? 0} /{" "}
          {summary.totalRequiredDocuments ?? 0} · Missing:{" "}
          {summary.missingRequiredDocuments?.length ?? 0} · Processing:{" "}
          {summary.processingDocuments ?? 0} · Rejected:{" "}
          {summary.rejectedDocuments ?? 0} · Needs review:{" "}
          {summary.needsReviewDocuments ?? 0}
        </p>
        <p className="mt-1 text-xs text-blue-800">
          Last calculated:{" "}
          {summary.lastCalculationAt
            ? new Date(summary.lastCalculationAt).toLocaleString(appLocale)
            : "Not calculated"}
        </p>
      </section>

      <section
        id="document-verification-details"
        className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"
      >
        <div className="flex items-center gap-2 bg-slate-900 px-4 py-3 text-sm font-bold text-white">
          <FileText className="h-4 w-4" />
          {t("verificationDocumentReviewDetails")}
        </div>
        {documents.length ? (
          <div className="divide-y divide-slate-100">
            {verificationDocumentRows}
          </div>
        ) : (
          <p className="p-5 text-sm text-slate-500">
            {t("verificationNoDocumentsUploaded")}
          </p>
        )}
      </section>

      <section
        className="verification-invoice"
        aria-label={t("verificationInvoiceAriaLabel")}
      >
        <header className="verification-invoice-header">
          <div className="verification-invoice-brand">
            <span>V</span>
            <div>
              <strong>GLOBAL EAGLE</strong>
              <small>VISA INVOICE</small>
              <small>
                Visa Application Assessment Report /
                របាយការណ៍វាយតម្លៃពាក្យស្នើសុំ VISA
              </small>
              <small>Phnom Penh, Cambodia / ភ្នំពេញ កម្ពុជា</small>
            </div>
          </div>
          <div className="verification-invoice-number">
            <span>Invoice / លេខវិក្កយបត្រ</span>
            <strong>
              {receiptNumber ||
                application.applicationNumber ||
                `INV-${applicationId.slice(-8).toUpperCase()}`}
            </strong>
          </div>
        </header>

        <div className="verification-invoice-meta">
          <div>
            <span>Issue Date / កាលបរិច្ឆេទចេញ</span>
            <strong>
              {reportDate
                ? new Date(reportDate).toLocaleDateString(appLocale)
                : "—"}
            </strong>
          </div>
          <div>
            <span>Due Date / កាលបរិច្ឆេទកំណត់</span>
            <strong>
              {reportDate
                ? new Date(
                    new Date(reportDate).getTime() + 7 * 86400000,
                  ).toLocaleDateString(appLocale)
                : "—"}
            </strong>
          </div>
        </div>

        <div className="verification-invoice-section">
          <h2>
            {reportEnglish("reportApplicantInformationLabel")}
            <small>{reportKhmer("reportApplicantInformationLabel")}</small>
          </h2>
          <div className="verification-invoice-applicant grid gap-3 sm:grid-cols-[minmax(0,1fr)_84px] sm:items-center">
            <div className="verification-invoice-grid grid grid-cols-2 gap-2 sm:grid-cols-3">
              <div>
                <span>{reportEnglish("reportApplicantNameLabel")}</span>
                <small>{reportKhmer("reportApplicantNameLabel")}</small>
                <strong>{applicant.fullName || "—"}</strong>
              </div>
              <div>
                <span>{reportEnglish("reportPassportNumberLabel")}</span>
                <small>{reportKhmer("reportPassportNumberLabel")}</small>
                <strong>{applicant.passportNumber || "—"}</strong>
              </div>
              <div>
                <span>{reportEnglish("reportNationalityLabel")}</span>
                <small>{reportKhmer("reportNationalityLabel")}</small>
                <strong>{applicant.nationality || "—"}</strong>
              </div>
              <div>
                <span>{reportEnglish("reportDestinationCountryLabel")}</span>
                <small>{reportKhmer("reportDestinationCountryLabel")}</small>
                <strong>
                  {getCountryDisplayName(application.destination || "—", "en")}
                </strong>
              </div>
              <div>
                <span>{reportEnglish("reportVisaTypeLabel")}</span>
                <small>{reportKhmer("reportVisaTypeLabel")}</small>
                <strong>{application.visaTypeName || "—"}</strong>
              </div>
              <div>
                <span>{reportEnglish("reportApplicationIdLabel")}</span>
                <small>{reportKhmer("reportApplicationIdLabel")}</small>
                <strong>
                  {application.applicationNumber || application.id || "—"}
                </strong>
              </div>
            </div>
            <div className="verification-applicant-photo">
              <span>Applicant Photo / រូបថតអ្នកដាក់ពាក្យ</span>
              {applicantPhotoStatus === "ready" ? (
                <img
                  src={applicantPhoto.url}
                  alt="Applicant Photo / រូបថតអ្នកដាក់ពាក្យ"
                  className="h-28 w-[84px] rounded-md border border-slate-300 object-cover"
                />
              ) : (
                <div
                  className="flex h-28 w-[84px] items-center justify-center rounded-md border border-slate-300 bg-slate-100 p-2 text-center text-xs text-slate-500"
                  role="img"
                  aria-label="Photo Not Available / រូបថតមិនមាន"
                >
                  Photo Not Available / រូបថតមិនមាន
                </div>
              )}
            </div>
          </div>
        </div>

        <footer className="verification-invoice-footer">
          <div className="verification-invoice-signature">
            <div className="verification-invoice-signature-line" />
            <span>Authorized Signature / ហត្ថលេខាអ្នកមានសិទ្ធិអនុម័ត</span>
            <strong>GLOBAL EAGLE</strong>
          </div>
        </footer>
      </section>

      {isDocumentPreviewOpen && selectedDocument && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3 sm:p-6">
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="document-preview-title"
            className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl"
          >
            <header className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-4">
              <div className="min-w-0">
                <h2
                  id="document-preview-title"
                  className="text-base font-bold text-slate-900"
                >
                  {t("documentPreview")}
                </h2>
                <p className="mt-1 truncate text-sm text-slate-600">
                  {selectedDocument.fileName}
                </p>
              </div>
              <button
                type="button"
                autoFocus
                aria-label={t("verificationClosePreview")}
                onClick={() => setIsDocumentPreviewOpen(false)}
                className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </header>
            <div className="flex min-h-[300px] flex-1 items-center justify-center overflow-auto bg-slate-50 p-3">
              {selectedDocument.mimeType?.startsWith("image/") ? (
                documentThumbnails[selectedDocument.documentId] ? (
                  <img
                    src={documentThumbnails[selectedDocument.documentId]}
                    alt={selectedDocument.fileName}
                    className="max-h-[70vh] max-w-full object-contain"
                  />
                ) : Object.prototype.hasOwnProperty.call(
                    documentThumbnails,
                    selectedDocument.documentId,
                  ) ? (
                  <p className="text-sm text-slate-500">
                    {t("imagePreviewCouldNotLoad")}
                  </p>
                ) : (
                  <p className="text-sm text-slate-500">
                    {t("verificationLoadingDocument")}
                  </p>
                )
              ) : selectedDocument.mimeType === "application/pdf" ? (
                documentPdfPreview.documentId === selectedDocument.documentId &&
                documentPdfPreview.url ? (
                  <iframe
                    title={selectedDocument.fileName}
                    src={documentPdfPreview.url}
                    className="h-[70vh] w-full rounded-lg bg-white"
                  />
                ) : (
                  <p className="text-sm text-slate-500">
                    {documentPdfPreview.documentId ===
                      selectedDocument.documentId && documentPdfPreview.error
                      ? documentPdfPreview.error
                      : t("verificationLoadingDocument")}
                  </p>
                )
              ) : (
                <p className="text-sm text-slate-500">
                  {t("previewUnavailableFileType")}
                </p>
              )}
            </div>
            <footer className="flex justify-end border-t border-slate-200 px-5 py-3">
              <button
                type="button"
                disabled={downloadingDocumentId === selectedDocument.documentId}
                onClick={() => downloadDocument(selectedDocument)}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                {downloadingDocumentId === selectedDocument.documentId
                  ? "Downloading…"
                  : "Download original"}
              </button>
            </footer>
          </section>
        </div>
      )}
    </main>
  );
}
