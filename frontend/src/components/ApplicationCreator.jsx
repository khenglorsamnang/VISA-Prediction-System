import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  CloudUpload,
  Globe2,
  Mars,
  MapPin,
  Plus,
  Trash2,
  Venus,
  X,
} from "lucide-react";
import { getRequirementMaxFileSize } from "../pages/pageUtils";
import {
  VISA_TYPE_OPTIONS,
  getEligibleVisaTypes,
  getVisaProgramsForType,
  getVisaTypeForNationality,
  isVisaType,
} from "../utils/visaTypes.js";
import {
  getCountryDisplayName,
  getNationalityCountryOptions,
  normalizeNationalityCountryCode,
} from "../pages/countryDropdownUtils.js";
import { countryFlagAsset } from "../utils/countryFlags.js";
import {
  genderForVisaCodeChange,
  isChinaVisaCode,
  isValidApplicantGender,
} from "../utils/applicationGender.js";
import {
  applicableDocumentRequirements,
  calculateApplicantAge,
  requiredApplicantConditionFieldsForApplicant,
} from "../utils/documentApplicability.js";
import CalendarDatePicker from "./CalendarDatePicker.jsx";
import CountrySelect from "./CountrySelect.jsx";
import {
  getApplicationReviewSections,
  getApplicationReviewSummary,
  getDocumentUploadPreviewItems,
  getSelectedFilePreviewDetails,
  getUploadedDocumentReviewSections,
} from "./documentPreview";
import { getChecklistDisplayStatus } from "./applicationReviewStatus";
import InlineDocumentPreview from "./InlineDocumentPreview";
import {
  configuredApplicantFieldValues,
  canAddBankStatementFiles,
  DOCUMENT_CATEGORY_SECTIONS,
  fetchRequirementsForSelection,
  getDocumentCategoryView,
  filterVerificationResultsByRequirements,
  getRequirementBadgeLabel,
  getRequirementClassification,
  getRequirementUploadStatus,
  getApplicantEmploymentSubcategory,
  getEmploymentTypeField,
  groupRequirementsByCategory,
  getApplicableDocumentProgress,
  isRequirementComplete,
  recordUploadedRequirementDocument,
  removeRequirementDocumentRecord,
  reconcileRequirementFiles,
  toggleExpandedRequirement,
  employmentTypeValueForSubcategory,
  updateEmploymentTypeSelection,
  validateConfiguredApplicantFields,
  validateRequirementFile,
} from "./requirementSelection";

const CAMBODIA_FLAG = countryFlagAsset("KH");

function ApplicationVisaTypeMark({ visaType }) {
  return visaType === "KHMER_VISA" ? (
    <img
      src={CAMBODIA_FLAG}
      alt=""
      aria-hidden="true"
      draggable="false"
      className="h-[18px] w-6 shrink-0 rounded-[2px] border border-slate-200 object-contain"
    />
  ) : (
    <span className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-sky-600 text-white">
      <Globe2 size={16} aria-hidden="true" />
    </span>
  );
}

const EMPTY_APPLICANT = {
  fullName: "",
  email: "",
  phone: "",
  nationality: "",
  passportNumber: "",
  dateOfBirth: "",
  address: "",
};

// These fields identify the applicant and are required before an application
// can advance. The remaining fields are useful, but deliberately optional.
const REQUIRED_APPLICANT_FIELDS = [
  "fullName",
  "nationality",
  "passportNumber",
  "dateOfBirth",
];
const APPLICANT_FIELDS = Object.keys(EMPTY_APPLICANT);
const MAX_FILE_SIZE = 10 * 1024 * 1024;
const ADDITIONAL_DOCUMENT_FORMATS = ["pdf", "jpg", "jpeg", "png"];
const EMPLOYMENT_TYPES = [
  { key: "employee", labelKey: "employmentSubcategoryEmployee" },
  { key: "company", labelKey: "employmentSubcategoryCompany" },
  { key: "businessOwner", labelKey: "employmentSubcategoryBusinessOwner" },
];
const DOCUMENT_CATEGORY_TRANSLATION_KEYS = {
  personal: "documentCategoryPersonal",
  employment: "documentCategoryEmployment",
  family: "documentCategoryFamily",
  other: "documentCategoryOther",
};
const MAX_DATE = new Date().toISOString().slice(0, 10);
const humanSize = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

const UPLOAD_STATUS_TRANSLATION_KEYS = {
  NOT_UPLOADED: "notUploaded",
  READY_TO_UPLOAD: "readyToUpload",
  UPLOADING: "uploading",
  UPLOAD_FAILED: "uploadFailedStatus",
  UPLOADED: "uploaded",
};
const isBankStatementRequirement = (requirement) =>
  String(requirement.documentType || "").toUpperCase() === "BANK_STATEMENT" ||
  /bank.?statement/i.test(
    `${requirement.code || ""} ${requirement.name || ""}`,
  );
const requirementDocuments = (fileState) => {
  if (Array.isArray(fileState?.documents)) {
    return fileState.documents.filter(
      (document) =>
        !["DELETED", "REPLACED"].includes(
          String(document.status || "").toUpperCase(),
        ),
    );
  }
  return fileState?.documentId
    ? [
        {
          _id: fileState.documentId,
          fileName: fileState.fileName,
          size: fileState.size,
          status: fileState.status,
          ocrStatus: fileState.ocrStatus,
          ocrError: fileState.error,
        },
      ]
    : [];
};
const requirementPendingFiles = (fileState) =>
  Array.isArray(fileState?.pendingFiles)
    ? fileState.pendingFiles
    : fileState?.file
      ? [
          {
            file: fileState.file,
            replaceDocumentId: fileState.replaceDocumentId,
          },
        ]
      : [];
const formatPoints = (points) => Number(points.toFixed(1));
const KHMER_DIGITS = "០១២៣៤៥៦៧៨៩";

function normalizeDateDigits(value) {
  return String(value)
    .replace(/[០-៩]/g, (digit) => String(KHMER_DIGITS.indexOf(digit)))
    .replace(/\D/g, "")
    .slice(0, 8);
}

function formatDateDigits(digits, language) {
  let formatted = digits;
  if (digits.length >= 4) {
    formatted = `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
  } else if (digits.length >= 2) {
    formatted = `${digits.slice(0, 2)}/${digits.slice(2)}`;
  }
  return language === "kh"
    ? formatted.replace(/\d/g, (digit) => KHMER_DIGITS[Number(digit)])
    : formatted;
}

function dateComponentsAreValid(digits) {
  if (digits.length >= 1 && Number(digits[0]) > 3) return false;
  if (digits.length >= 2) {
    const day = Number(digits.slice(0, 2));
    if (day < 1 || day > 31) return false;
  }
  if (digits.length >= 3 && Number(digits[2]) > 1) return false;
  if (digits.length >= 4) {
    const month = Number(digits.slice(2, 4));
    if (month < 1 || month > 12) return false;
  }
  return true;
}

function updateDateInput(
  event,
  language,
  setDraft,
  setDate,
  setDateInputError,
  currentDraft,
  componentRangeError,
  calendarDateError,
) {
  const input = event.currentTarget;
  const value = input.value;
  const cursor = input.selectionStart ?? value.length;
  const digits = normalizeDateDigits(value);
  if (!dateComponentsAreValid(digits)) {
    const previousValue = formatDateDigits(
      normalizeDateDigits(currentDraft),
      language,
    );
    input.value = previousValue;
    const position = Math.min(cursor, previousValue.length);
    input.setSelectionRange(position, position);
    setDateInputError(componentRangeError);
    return;
  }
  const digitsBeforeCursor = normalizeDateDigits(value.slice(0, cursor)).length;
  const formatted = formatDateDigits(digits, language);
  const date = isoDateFromDigits(digits);
  setDraft(formatted);
  setDate(date);
  setDateInputError(digits.length === 8 && !date ? calendarDateError : "");

  window.requestAnimationFrame(() => {
    if (document.activeElement !== input) return;
    let position = 0;
    let digitCount = 0;
    while (position < formatted.length && digitCount < digitsBeforeCursor) {
      if (/[0-9០-៩]/.test(formatted[position])) digitCount += 1;
      position += 1;
    }
    if (digitsBeforeCursor > 0 && formatted[position] === "/") {
      position += 1;
    }
    input.setSelectionRange(position, position);
  });
}

function dateDigitsFromIso(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || "");
  return match ? `${match[3]}${match[2]}${match[1]}` : "";
}

function isoDateFromDigits(digits) {
  if (digits.length !== 8) return "";
  const day = digits.slice(0, 2);
  const month = digits.slice(2, 4);
  const year = digits.slice(4);
  if (Number(year) < 1) return "";
  const value = `${year}-${month}-${day}`;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === value
    ? value
    : "";
}

function formatTravelDate(value, language) {
  const digits = dateDigitsFromIso(value);
  return digits ? formatDateDigits(digits, language) : value || "—";
}

function VerificationResultPanel({
  verifying,
  verificationResult,
  applicableRequirements,
  applicationId,
  onViewReport,
  onViewDocument,
}) {
  const { t } = useTranslation();
  const rawReadinessScore =
    verificationResult?.completenessScore ??
    verificationResult?.documentAssessmentScore ??
    verificationResult?.documentReadiness;
  const readinessScore = Number(rawReadinessScore);
  const hasReadinessScore =
    rawReadinessScore != null && Number.isFinite(readinessScore);
  const earnedPoints = verificationResult?.earnedPoints;
  const maximumPoints =
    verificationResult?.maximumPoints ?? verificationResult?.totalPoints;
  const hasPointsSummary =
    earnedPoints != null &&
    maximumPoints != null &&
    Number.isFinite(Number(earnedPoints)) &&
    Number.isFinite(Number(maximumPoints)) &&
    Number(maximumPoints) > 0;
  const pointsSummary = hasPointsSummary
    ? `${formatPoints(Number(earnedPoints))} / ${formatPoints(Number(maximumPoints))} ${t("points")}`
    : "";
  const visibleResults = filterVerificationResultsByRequirements(
    verificationResult?.results,
    applicableRequirements,
  );
  const reviewItems = visibleResults.filter((item) => {
    const displayStatus = getChecklistDisplayStatus(item);
    const automatedStatus = String(item.status || "").toUpperCase();
    return (
      !["PASS", "NOT_APPLICABLE"].includes(displayStatus) ||
      (item.documentIds?.length > 0 &&
        !["PASS", "VERIFIED"].includes(automatedStatus))
    );
  });
  if (!verifying && !verificationResult) return null;

  return (
    <section
      aria-live="polite"
      className="space-y-4 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h4 className="font-semibold text-slate-900">
            {t("verificationOutcome")}
          </h4>
        </div>
      </div>
      {verifying ? (
        <p role="status" className="text-sm font-medium text-blue-700">
          {t("verificationRunning")}
        </p>
      ) : verificationResult ? (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 bg-slate-50 px-4 py-3">
            <div>
              <p className="text-sm font-semibold text-slate-900">
                {t("documentChecklist")}
              </p>
              <p className="text-xs text-slate-600">
                {reviewItems.length
                  ? t("checksToReview")
                  : t("allChecksPassed")}
              </p>
            </div>
            <div className="text-right">
              <p className="text-xs font-medium text-slate-600">
                {t("readinessScore")}
              </p>
              <p className="text-lg font-bold text-slate-900">
                {hasReadinessScore ? `${readinessScore}%` : t("unavailable")}
                {hasPointsSummary && (
                  <span className="ml-2 text-xs font-medium text-slate-600">
                    {pointsSummary}
                  </span>
                )}
              </p>
            </div>
            {hasReadinessScore && (
              <div
                className="h-2 basis-full overflow-hidden rounded-full bg-slate-200"
                role="progressbar"
                aria-valuenow={readinessScore}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={t("readinessScore")}
              >
                <div
                  className={`h-full rounded-full transition-all ${
                    verificationResult.status === "VERIFIED"
                      ? "bg-emerald-500"
                      : verificationResult.status === "REJECTED"
                        ? "bg-red-500"
                        : "bg-amber-500"
                  }`}
                  style={{
                    width: `${Math.min(100, Math.max(0, readinessScore))}%`,
                  }}
                />
              </div>
            )}
          </div>
          <ul className="divide-y divide-slate-200">
            {visibleResults
              .filter(
                (item) =>
                  !item.bankStatements?.length &&
                  !item.bankStatementRequirementChecks?.length,
              )
              .map((item) => {
                const displayStatus = getChecklistDisplayStatus(item);
                const isComplete = ["PASS", "NOT_APPLICABLE"].includes(
                  displayStatus,
                );
                const needsAttention = ["FAIL", "MISSING"].includes(
                  displayStatus,
                );
                return (
                  <li key={item.requirementId}>
                    <button
                      type="button"
                      onClick={() =>
                        onViewDocument?.(applicationId, item.documentIds?.[0])
                      }
                      className="flex w-full gap-3 px-4 py-3 text-left hover:bg-slate-50"
                    >
                      {isComplete ? (
                        <CheckCircle2
                          className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600"
                          aria-hidden="true"
                        />
                      ) : (
                        <AlertCircle
                          className={`mt-0.5 h-5 w-5 shrink-0 ${needsAttention ? "text-red-600" : "text-amber-600"}`}
                          aria-hidden="true"
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                          <span className="font-medium text-slate-900">
                            {item.requirementName}
                          </span>
                          <span
                            className={`text-xs font-semibold ${isComplete ? "text-emerald-700" : needsAttention ? "text-red-700" : "text-amber-800"}`}
                          >
                            {t(
                              { NOT_APPLICABLE: "statusNotApplicable" }[
                                displayStatus
                              ] || displayStatus,
                            )}
                          </span>
                        </div>
                      </div>
                    </button>
                  </li>
                );
              })}
          </ul>
          <div className="border-t border-slate-200">
            {visibleResults
              .flatMap((item) => {
                const analyses = item.bankStatements || [];
                const analysesByDocumentId = new Map(
                  analyses.map((statement) => [
                    String(statement.documentId),
                    statement.analysis,
                  ]),
                );
                const reviewDocuments =
                  item.bankStatementRequirementChecks || [];
                return (
                  reviewDocuments.length ? reviewDocuments : analyses
                ).map((statement) => ({
                  ...statement,
                  analysis:
                    statement.analysis ||
                    analysesByDocumentId.get(String(statement.documentId)),
                }));
              })
              .map(({ documentId, documentReference, analysis }) => {
                const score =
                  analysis?.computedBankScore ?? analysis?.bankStatementScore;
                const scoreAvailable =
                  score?.available &&
                  score.points != null &&
                  Number.isFinite(Number(score.points)) &&
                  Number(score.maximum) > 0;
                const percentage = scoreAvailable
                  ? (
                      (Number(score.points) / Number(score.maximum)) *
                      100
                    ).toFixed(2)
                  : null;
                return (
                  <button
                    key={documentId}
                    type="button"
                    onClick={() => onViewDocument?.(applicationId, documentId)}
                    className="flex w-full flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-4 py-3 text-left hover:bg-slate-50"
                  >
                    <span className="flex flex-col gap-1">
                      <span className="font-medium text-slate-900">
                        Bank statement · {documentReference}
                      </span>
                      <span className="text-xs font-semibold text-amber-800">
                        {t("bankPendingReview")}
                      </span>
                    </span>
                    <span className="text-xs font-semibold text-slate-600">
                      {scoreAvailable
                        ? t("bankScore", {
                            points: Number(score.points).toFixed(2),
                            maximum: score.maximum,
                            percentage,
                          })
                        : t("bankScoreUnavailable", {
                            maximum: score?.maximum ?? 45,
                          })}
                    </span>
                  </button>
                );
              })}
          </div>
        </div>
      ) : null}
      {verificationResult && applicationId && onViewReport && (
        <button
          type="button"
          onClick={() => onViewReport(applicationId)}
          className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white transition hover:bg-teal-800"
        >
          {t("viewReport")}
          <span aria-hidden="true">→</span>
        </button>
      )}
    </section>
  );
}

function ApplicationVisaTypeDropdown({
  label,
  options,
  value,
  onChange,
  disabled,
  t,
  loading,
  error,
  onRetry,
  loadingMessage,
  retryLabel,
  emptyMessage,
  onOpenChange,
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const dropdownRef = useRef(null);
  const triggerRef = useRef(null);
  const searchInputRef = useRef(null);
  const onOpenChangeRef = useRef(onOpenChange);
  useEffect(() => {
    onOpenChangeRef.current = onOpenChange;
  }, [onOpenChange]);
  const optionRefs = useRef([]);
  const listboxId = useId();
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredOptions = useMemo(
    () =>
      !normalizedQuery
        ? options
        : options.filter((visa) =>
            [
              visa.visa_code,
              visa.visaTypeCode,
              getCountryDisplayName(visa, "en"),
              visa.travel_purpose,
              visa.travelPurpose,
              visa.category,
              visa.visa_description,
              visa.description,
              visa.additionalNotes,
            ]
              .filter(Boolean)
              .some((value) =>
                String(value).toLowerCase().includes(normalizedQuery),
              ),
          ),
    [normalizedQuery, options],
  );
  const menuOptions = filteredOptions.length
    ? normalizedQuery
      ? filteredOptions
      : [null, ...filteredOptions]
    : [];
  const selectedVisa = options.find((visa) => visa._id === value);
  const visaCode = (visa) => visa.visa_code || visa.visaTypeCode || "";
  const visaCountry = (visa) => getCountryDisplayName(visa, "en");
  const visaPurpose = (visa) =>
    visa.travel_purpose || visa.travelPurpose || visa.category || "";
  const visaDescription = (visa) =>
    visa.visa_description || visa.description || visa.additionalNotes || "";
  const visaCountryFlag = (visa) =>
    countryFlagAsset(visa.country_code || visa.countryCode);
  const visaTypeLabel = (visa) =>
    t(
      VISA_TYPE_OPTIONS.find(
        (option) => option.value === String(visa.visa_type || "").toUpperCase(),
      )?.labelKey || "visaTypeLabel",
    );

  useEffect(() => {
    if (!isOpen) return undefined;
    onOpenChangeRef.current?.(true);
    window.requestAnimationFrame(() => searchInputRef.current?.focus());
    const closeOnOutsidePointer = (event) => {
      if (!dropdownRef.current?.contains(event.target)) setIsOpen(false);
    };
    const closeOnEscape = (event) => {
      if (event.key !== "Escape") return;
      setIsOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", closeOnOutsidePointer);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePointer);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) onOpenChangeRef.current?.(false);
  }, [isOpen]);

  const focusOption = (index) => {
    if (!menuOptions.length) return;
    const nextIndex = (index + menuOptions.length) % menuOptions.length;
    window.requestAnimationFrame(() => optionRefs.current[nextIndex]?.focus());
  };
  const openDropdown = () => {
    if (disabled) return;
    setSearchQuery("");
    setIsOpen(true);
  };
  const handleTriggerKeyDown = (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    openDropdown();
  };
  const handleOptionKeyDown = (event, index) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      focusOption(index + (event.key === "ArrowDown" ? 1 : -1));
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      focusOption(event.key === "Home" ? 0 : menuOptions.length - 1);
    } else if (event.key === "Tab") {
      setIsOpen(false);
    }
  };
  const renderVisaLabel = (visa, showDescription = true) => (
    <>
      {visaCountryFlag(visa) ? (
        <img
          src={visaCountryFlag(visa)}
          alt=""
          aria-hidden="true"
          className="h-[18px] w-6 shrink-0 rounded-[2px] border border-slate-200 object-contain"
        />
      ) : (
        <MapPin
          size={17}
          aria-hidden="true"
          className="shrink-0 text-slate-400"
        />
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold text-slate-900">
          {visaCode(visa)}
        </span>
        <span className="mt-1 block truncate text-xs text-slate-500">
          {visaCountry(visa)} · {visaPurpose(visa)}
        </span>
        {showDescription && visaDescription(visa) && (
          <span className="mt-0.5 block truncate text-xs text-slate-500">
            {visaDescription(visa)}
          </span>
        )}
      </span>
    </>
  );

  return (
    <div className="relative mt-2" ref={dropdownRef}>
      {isOpen ? (
        <div className="flex min-h-[48px] w-full items-center gap-2 bg-white px-3 py-2">
          <input
            ref={searchInputRef}
            type="search"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                focusOption(normalizedQuery ? 0 : 1);
              } else if (event.key === "Escape") {
                setIsOpen(false);
                triggerRef.current?.focus();
              } else if (event.key === "Enter" && filteredOptions.length) {
                event.preventDefault();
                onChange(filteredOptions[0]._id || "");
                setIsOpen(false);
                triggerRef.current?.focus();
              }
            }}
            placeholder={t("searchVisaCode")}
            aria-label={t("searchVisaCode")}
            aria-haspopup="listbox"
            aria-controls={listboxId}
            className="min-w-0 flex-1 rounded-lg border-0 bg-transparent p-0 text-sm text-slate-900 outline-none placeholder:text-slate-400"
          />
          <button
            ref={triggerRef}
            type="button"
            aria-label={t("close")}
            className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-slate-500 hover:bg-slate-100"
            onClick={() => setIsOpen(false)}
          >
            <ChevronDown size={17} aria-hidden="true" className="rotate-180" />
          </button>
        </div>
      ) : (
        <button
          ref={triggerRef}
          type="button"
          aria-label={`${label}: ${
            selectedVisa
              ? `${visaTypeLabel(selectedVisa)} · ${visaCode(selectedVisa)} · ${visaCountry(selectedVisa)}`
              : label
          }`}
          aria-haspopup="listbox"
          aria-expanded={isOpen}
          aria-controls={listboxId}
          aria-required="true"
          disabled={disabled}
          className="flex min-h-[48px] w-full items-center gap-3 rounded-lg border border-slate-300 bg-white px-3 py-2 text-left text-slate-900 shadow-sm outline-none transition hover:border-teal-500 focus:border-teal-600 focus:ring-4 focus:ring-teal-100 disabled:cursor-not-allowed disabled:bg-slate-50"
          onClick={() => openDropdown()}
          onKeyDown={handleTriggerKeyDown}
        >
          {selectedVisa ? (
            renderVisaLabel(selectedVisa, false)
          ) : (
            <span className="min-w-0 flex-1 text-slate-400">{label}</span>
          )}
          <ChevronDown
            size={17}
            aria-hidden="true"
            className="shrink-0 text-slate-500"
          />
        </button>
      )}
      {isOpen && (
        <div className="absolute left-0 right-0 top-[calc(100%+5px)] z-[60] rounded-lg border border-slate-200 bg-white p-1.5 shadow-xl">
          {loading ? (
            <p role="status" className="px-3 py-4 text-sm text-slate-500">
              {loadingMessage}
            </p>
          ) : error ? (
            <div role="alert" className="px-3 py-3 text-sm text-red-700">
              <p>{error}</p>
              <button
                type="button"
                onClick={onRetry}
                className="mt-2 font-semibold underline"
              >
                {retryLabel}
              </button>
            </div>
          ) : !options.length ? (
            <p role="status" className="px-3 py-4 text-sm text-slate-500">
              {emptyMessage}
            </p>
          ) : (
            <>
              {filteredOptions.length ? (
                <div
                  id={listboxId}
                  role="listbox"
                  aria-label={label}
                  className="max-h-64 overflow-y-auto"
                >
                  {menuOptions.map((visa, index) => (
                    <button
                      key={visa?._id || "placeholder"}
                      ref={(element) => {
                        optionRefs.current[index] = element;
                      }}
                      type="button"
                      role="option"
                      aria-selected={(visa?._id || "") === value}
                      tabIndex={-1}
                      className="flex min-h-[54px] w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left text-slate-800 hover:bg-sky-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-300 aria-selected:bg-sky-50"
                      onClick={() => {
                        onChange(visa?._id || "");
                        setIsOpen(false);
                        triggerRef.current?.focus();
                      }}
                      onKeyDown={(event) => handleOptionKeyDown(event, index)}
                    >
                      {visa ? (
                        renderVisaLabel(visa)
                      ) : (
                        <span className="min-w-0 flex-1 text-sm text-slate-500">
                          {label}
                        </span>
                      )}
                      {visa?._id === value && (
                        <CheckCircle2
                          size={16}
                          className="shrink-0 text-teal-600"
                          aria-hidden="true"
                        />
                      )}
                    </button>
                  ))}
                </div>
              ) : (
                <p role="status" className="px-3 py-4 text-sm text-slate-500">
                  {t("noMatchingVisaCodes")}
                </p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

const getAllowedStaySummary = (visaType, t) => {
  if (!visaType) return "";
  const stayCode = String(visaType.allowedStayCode || "")
    .trim()
    .toUpperCase();
  const stayUnit = String(visaType.allowedStayUnit || "")
    .trim()
    .toUpperCase();
  if (
    stayCode === "DIS" ||
    stayUnit === "EMBASSY_DETERMINED" ||
    visaType.allowedStayType === "DISCRETIONARY"
  ) {
    return t("embassyDeterminedDuration");
  }

  const codeMatch = /^(\d+)([DMY])$/.exec(stayCode);
  const legacyUnit =
    visaType.allowedStayDays != null
      ? "D"
      : visaType.allowedStayMonths != null
        ? "M"
        : "";
  const unit = stayUnit || codeMatch?.[2] || legacyUnit;
  const value =
    visaType.allowedStayValue ??
    codeMatch?.[1] ??
    (unit === "D"
      ? visaType.allowedStayDays
      : unit === "M"
        ? visaType.allowedStayMonths
        : null);
  if (
    !["D", "M", "Y"].includes(unit) ||
    !Number.isSafeInteger(Number(value)) ||
    Number(value) < 1
  ) {
    return "";
  }
  const unitKey =
    unit === "D"
      ? "days"
      : unit === "M"
        ? "months"
        : Number(value) === 1
          ? "year"
          : "years";
  return `${value} ${t(unitKey)}`;
};

export default function ApplicationCreator({
  customers,
  visaTypes,
  visaTypesLoading,
  visaTypesError,
  onRetryVisaTypes,
  api,
  onApplicationCreated,
  onDocumentUploaded,
  onVisaTypeChange,
  onViewReport,
  onViewDocument,
  onApplicationSubmitted,
}) {
  const { t, i18n } = useTranslation();
  const nationalityCountries = useMemo(
    () => getNationalityCountryOptions(i18n.language),
    [i18n.language],
  );
  const [customerId, setCustomerId] = useState("");
  const [applicant, setApplicant] = useState(EMPTY_APPLICANT);
  const [dateOfBirthDraft, setDateOfBirthDraft] = useState("");
  const [dateOfBirthError, setDateOfBirthError] = useState("");
  const [dateOfBirthCalendarOpen, setDateOfBirthCalendarOpen] = useState(false);
  const [customApplicantData, setCustomApplicantData] = useState({});
  const [employmentTypeSelection, setEmploymentTypeSelection] = useState(null);
  const [applicantFieldConfiguration, setApplicantFieldConfiguration] =
    useState([]);
  const [
    requirementsConfigurationVersion,
    setRequirementsConfigurationVersion,
  ] = useState(null);
  const [visaClassification, setVisaClassification] = useState("");
  const [visaTypeId, setVisaTypeId] = useState("");
  const [gender, setGender] = useState("");
  const [maritalStatus, setMaritalStatus] = useState("");
  const [previousTravelHistory, setPreviousTravelHistory] = useState("");
  const [travelStartDate, setTravelStartDate] = useState("");
  const [travelStartDateDraft, setTravelStartDateDraft] = useState("");
  const [travelStartCalendarOpen, setTravelStartCalendarOpen] = useState(false);
  const [returnDate, setReturnDate] = useState("");
  const [returnDateDraft, setReturnDateDraft] = useState("");
  const [returnCalendarOpen, setReturnCalendarOpen] = useState(false);
  const [dateInputError, setDateInputError] = useState("");
  const [requirements, setRequirements] = useState([]);
  const [requirementsLoading, setRequirementsLoading] = useState(false);
  const [requirementsError, setRequirementsError] = useState("");
  const [files, setFiles] = useState({});
  const [additionalDocuments, setAdditionalDocuments] = useState([]);
  const [previewDocument, setPreviewDocument] = useState(null);
  const additionalDocumentsRef = useRef(additionalDocuments);
  const additionalDocumentSequence = useRef(0);
  const uploadSequence = useRef(0);
  const [expandedRequirementId, setExpandedRequirementId] = useState("");
  const fileInputRefs = useRef({});
  const replacementTargets = useRef({});
  const [documentAvailable, setDocumentAvailable] = useState({});
  const lastLoadedRequirements = useRef([]);
  const filesRef = useRef(files);
  const documentAvailableRef = useRef(documentAvailable);
  const requirementRequestGeneration = useRef(0);
  const [application, setApplication] = useState(null);
  const applicationCreationPromiseRef = useRef(null);
  const activeUploadsRef = useRef(new Map());
  const reviewStartPromiseRef = useRef(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [creatingDraft, setCreatingDraft] = useState(false);
  const [activeUploadCount, setActiveUploadCount] = useState(0);
  const [activeStep, setActiveStep] = useState(0);
  const [reviewVerificationResult, setReviewVerificationResult] =
    useState(null);
  const [reviewVerifying, setReviewVerifying] = useState(false);
  const [reviewJobStatus, setReviewJobStatus] = useState("");
  const [reviewProgress, setReviewProgress] = useState(null);

  const updateFilesState = (updater) => {
    const nextFiles =
      typeof updater === "function" ? updater(filesRef.current) : updater;
    filesRef.current = nextFiles;
    setFiles(nextFiles);
    return nextFiles;
  };
  const updateAdditionalDocumentsState = (updater) => {
    const nextDocuments =
      typeof updater === "function"
        ? updater(additionalDocumentsRef.current)
        : updater;
    additionalDocumentsRef.current = nextDocuments;
    setAdditionalDocuments(nextDocuments);
    return nextDocuments;
  };

  const eligibleVisaTypes = useMemo(
    () => getEligibleVisaTypes(visaTypes, applicant.nationality),
    [applicant.nationality, visaTypes],
  );
  const expectedVisaType = getVisaTypeForNationality(applicant.nationality);
  const visaProgramsForSelectedType = useMemo(
    () => getVisaProgramsForType(eligibleVisaTypes, visaClassification),
    [eligibleVisaTypes, visaClassification],
  );
  const selectedVisaType = visaProgramsForSelectedType.find(
    (item) => item._id === visaTypeId,
  );
  const selectedVisaAllowedStay = getAllowedStaySummary(selectedVisaType, t);
  const requiresChinaGender = isChinaVisaCode(
    selectedVisaType?.visaTypeCode || selectedVisaType?.visa_code,
  );
  const applicantConditionValues = useMemo(
    () => ({
      gender,
      maritalStatus,
      previousTravelHistory,
      age: calculateApplicantAge(applicant.dateOfBirth),
    }),
    [applicant.dateOfBirth, gender, maritalStatus, previousTravelHistory],
  );
  const documentConditionFields = useMemo(
    () =>
      requiredApplicantConditionFieldsForApplicant(
        requirements,
        applicantConditionValues,
      ),
    [applicantConditionValues, requirements],
  );
  // Apply conditions synchronously from the complete API response. A prior
  // server-filtered response can be stale while the next request is pending,
  // which briefly shows documents for the previous applicant answers.
  const conditionFilteredRequirements = useMemo(
    () =>
      applicableDocumentRequirements(requirements, applicantConditionValues),
    [applicantConditionValues, requirements],
  );
  const hasApplicableEmploymentRequirements = useMemo(
    () =>
      conditionFilteredRequirements.some(
        (requirement) =>
          getRequirementClassification(requirement).category === "employment",
      ),
    [conditionFilteredRequirements],
  );
  const requestsGender =
    requiresChinaGender || documentConditionFields.has("gender");
  // VISA-CN's female workflow always needs these answers.  Do not derive
  // their visibility only from the currently matching requirements: before a
  // gender is selected, female-only rules intentionally do not match, which
  // would otherwise make the controls impossible to reach.
  const isFemaleChinaApplicant = requiresChinaGender && gender === "female";
  const requestsMaritalStatus =
    isFemaleChinaApplicant || documentConditionFields.has("maritalStatus");
  const requestsPreviousTravelHistory =
    isFemaleChinaApplicant ||
    documentConditionFields.has("previousTravelHistory");
  const hasUnclassifiedVisaTypes = visaTypes.some(
    (item) => !isVisaType(item.visa_type),
  );
  const selectedVisaCountryId = selectedVisaType?.countryId;
  const dateFormatHint =
    i18n.language === "kh"
      ? "សូមបញ្ចូលថ្ងៃ/ខែ/ឆ្នាំ (ឧ. ១២/០៣/២០២៦)"
      : "Enter day/month/year (e.g. 12/03/2026)";
  const calendarLabels = {
    month: t("calendarMonth"),
    year: t("calendarYear"),
    previousMonth: t("previousMonth"),
    nextMonth: t("nextMonth"),
    today: t("today"),
    confirm: t("confirm"),
    clear: t("clearDate"),
  };
  const employmentTypeField = getEmploymentTypeField(
    applicantFieldConfiguration,
  );
  const configuredEmploymentType = getApplicantEmploymentSubcategory(
    applicantFieldConfiguration,
    customApplicantData,
  );
  const defaultEmploymentTypes = useMemo(
    () => (configuredEmploymentType ? [configuredEmploymentType] : []),
    [configuredEmploymentType],
  );
  const selectedEmploymentTypes =
    employmentTypeSelection ?? defaultEmploymentTypes;
  const documentGroups = useMemo(
    () =>
      groupRequirementsByCategory(
        conditionFilteredRequirements,
        applicantFieldConfiguration,
        customApplicantData,
        selectedEmploymentTypes,
      ),
    [
      conditionFilteredRequirements,
      applicantFieldConfiguration,
      customApplicantData,
      selectedEmploymentTypes,
    ],
  );
  const applicableRequirements = useMemo(
    () => [
      ...documentGroups.personal,
      ...documentGroups.employment.employee,
      ...documentGroups.employment.company,
      ...documentGroups.employment.businessOwner,
      ...documentGroups.family,
      ...documentGroups.other,
    ],
    [documentGroups],
  );
  const hasRequirementFile = (requirement) => {
    return isRequirementComplete(files[requirement._id]);
  };
  const documentProgress = getApplicableDocumentProgress(
    applicableRequirements,
    files,
  );
  const readyCount = documentProgress.uploaded;
  const completion = documentProgress.completionPercentage;
  const personalCompletedCount = APPLICANT_FIELDS.filter((field) =>
    String(applicant[field] || "").trim(),
  ).length;
  const personalCompletion = Math.round(
    (personalCompletedCount / APPLICANT_FIELDS.length) * 100,
  );
  const missingApplicantFields = REQUIRED_APPLICANT_FIELDS.filter(
    (field) => !String(applicant[field] || "").trim(),
  );
  const visibleApplicantFields = applicantFieldConfiguration.filter(
    (field) => field.visible !== false,
  );
  const visaFields = [
    visaTypeId,
    travelStartDate,
    returnDate,
    ...(requestsGender ? [gender] : []),
    ...(requestsMaritalStatus ? [maritalStatus] : []),
    ...(requestsPreviousTravelHistory ? [previousTravelHistory] : []),
  ];
  const visaCompletion = Math.round(
    (visaFields.filter(Boolean).length / visaFields.length) * 100,
  );
  const documentCountLabel = t("documentsReadyCount", {
    count: readyCount,
    total: applicableRequirements.length,
  });
  useEffect(() => {
    filesRef.current = files;
    documentAvailableRef.current = documentAvailable;
    additionalDocumentsRef.current = additionalDocuments;
  }, [additionalDocuments, documentAvailable, files]);

  useEffect(() => {
    if (activeStep === 1) void onRetryVisaTypes?.();
  }, [activeStep, onRetryVisaTypes]);

  useEffect(() => {
    const generation = ++requirementRequestGeneration.current;
    const isCurrentSelection = () =>
      generation === requirementRequestGeneration.current;
    if (!visaTypeId) {
      return () => {
        if (isCurrentSelection()) requirementRequestGeneration.current += 1;
      };
    }

    fetchRequirementsForSelection(
      api,
      visaTypeId,
      isCurrentSelection,
      selectedVisaCountryId,
      applicantConditionValues,
    )
      .then((nextRequirements) => {
        if (!isCurrentSelection() || !nextRequirements) return;
        const reconciled = reconcileRequirementFiles(
          lastLoadedRequirements.current,
          nextRequirements.requirements,
          filesRef.current,
          documentAvailableRef.current,
          (requirement) =>
            getRequirementMaxFileSize(requirement, MAX_FILE_SIZE),
        );
        setFiles(reconciled.files);
        setDocumentAvailable(reconciled.documentAvailable);
        setRequirements(nextRequirements.requirements);
        setApplicantFieldConfiguration(
          nextRequirements.applicantFieldConfiguration,
        );
        setRequirementsConfigurationVersion(
          nextRequirements.requirementsConfigurationVersion,
        );
        lastLoadedRequirements.current = nextRequirements.requirements;
      })
      .catch((requestError) => {
        if (isCurrentSelection())
          setRequirementsError(
            requestError?.response?.data?.message ||
              t("unableLoadDocumentRequirements"),
          );
      })
      .finally(() => {
        if (isCurrentSelection()) setRequirementsLoading(false);
      });
    return () => {
      if (isCurrentSelection()) requirementRequestGeneration.current += 1;
    };
  }, [
    api,
    applicantConditionValues.age,
    applicantConditionValues.gender,
    applicantConditionValues.maritalStatus,
    applicantConditionValues.previousTravelHistory,
    selectedVisaCountryId,
    t,
    visaTypeId,
  ]);

  const resetVisaSelection = () => {
    onVisaTypeChange?.("");
    setVisaClassification("");
    setVisaTypeId("");
    setRequirements([]);
    setRequirementsError("");
    setRequirementsLoading(false);
    setApplicantFieldConfiguration([]);
    setRequirementsConfigurationVersion(null);
    setGender("");
    setMaritalStatus("");
    setPreviousTravelHistory("");
  };

  const selectCustomer = (id) => {
    resetVisaSelection();
    setCustomerId(id);
    setCustomApplicantData({});
    setEmploymentTypeSelection(null);
    const customer = customers.find((item) => item._id === id);
    const nextApplicant = customer
      ? Object.fromEntries(
          Object.keys(EMPTY_APPLICANT).map((field) => {
            const value =
              field === "nationality"
                ? normalizeNationalityCountryCode(customer[field] ?? "")
                : (customer[field] ?? "");
            return [field, value];
          }),
        )
      : EMPTY_APPLICANT;
    setApplicant(nextApplicant);
    setDateOfBirthDraft(
      formatDateDigits(
        dateDigitsFromIso(nextApplicant.dateOfBirth),
        i18n.language,
      ),
    );
    setDateOfBirthError("");
  };

  const selectVisaType = (id) => {
    const visa = visaProgramsForSelectedType.find((item) => item._id === id);
    setGender((current) =>
      genderForVisaCodeChange(
        current,
        selectedVisaType?.visaTypeCode || selectedVisaType?.visa_code,
        visa?.visaTypeCode || visa?.visa_code,
      ),
    );
    onVisaTypeChange?.(id);
    setEmploymentTypeSelection(null);
    setRequirements([]);
    setRequirementsError("");
    setApplicantFieldConfiguration([]);
    setRequirementsConfigurationVersion(null);
    setError("");
    setNotice("");
    setRequirementsLoading(Boolean(id));
    setVisaTypeId(id);
  };

  const selectVisaClassification = (visaType) => {
    if (!isVisaType(visaType) || visaType !== expectedVisaType) return;
    if (visaClassification === visaType) return;
    resetVisaSelection();
    setVisaClassification(visaType);
  };

  const handleEmploymentTypeChange = (subcategory, checked) => {
    const currentSelection = employmentTypeSelection ?? defaultEmploymentTypes;
    const nextSelection = updateEmploymentTypeSelection(
      currentSelection,
      subcategory,
      checked,
    );
    const mappedEmploymentType = nextSelection
      .map((type) =>
        employmentTypeValueForSubcategory(employmentTypeField, type),
      )
      .find((value) => value != null);
    if (employmentTypeField && mappedEmploymentType != null) {
      setCustomApplicantData((current) => ({
        ...current,
        [employmentTypeField.key]: mappedEmploymentType,
      }));
    }
    setEmploymentTypeSelection(nextSelection);
    setError("");
  };

  const updateCustomApplicantField = (field, value) => {
    setCustomApplicantData((current) => ({
      ...current,
      [field.key]: value,
    }));
  };

  const selectFile = (requirement, file, replaceDocumentId = "") => {
    const validationError = validateRequirementFile(
      requirement,
      file,
      getRequirementMaxFileSize(requirement, MAX_FILE_SIZE),
    );
    if (validationError?.kind === "format") {
      updateFilesState((current) => ({
        ...current,
        [requirement._id]: {
          ...current[requirement._id],
          error: `${t("useAcceptedFile")} (${validationError.formats.join(", ").toUpperCase()}).`,
        },
      }));
      return;
    }
    if (validationError?.kind === "size") {
      updateFilesState((current) => ({
        ...current,
        [requirement._id]: {
          ...current[requirement._id],
          file: null,
          error: `${t("fileExceeds")} ${humanSize(validationError.maxFileSize)}.`,
        },
      }));
      return;
    }
    const currentFiles = filesRef.current;
    const state = currentFiles[requirement._id] || {};
    const pending = requirementPendingFiles(state);
    if (isBankStatementRequirement(requirement)) {
      const maxFiles = requirement.maxFiles ?? 3;
      const uploaded = requirementDocuments(state);
      const remainingUploaded = uploaded.length - (replaceDocumentId ? 1 : 0);
      if (
        !canAddBankStatementFiles(
          remainingUploaded,
          pending.length,
          1,
          maxFiles,
        )
      ) {
        updateFilesState({
          ...currentFiles,
          [requirement._id]: {
            ...state,
            error: `A maximum of ${maxFiles} bank statement files is allowed.`,
          },
        });
        return;
      }
    }

    const pendingFile = {
      id: `upload-${++uploadSequence.current}`,
      file,
      replaceDocumentId,
      uploadStatus: "READY_TO_UPLOAD",
    };
    const nextPending = isBankStatementRequirement(requirement)
      ? [...pending, pendingFile]
      : [pendingFile];
    updateFilesState({
      ...currentFiles,
      [requirement._id]: {
        ...state,
        file: nextPending[0]?.file || null,
        pendingFiles: nextPending,
        uploadStatus: "READY_TO_UPLOAD",
        status: "Ready to upload",
        error: "",
        validationError: null,
      },
    });
    void uploadRequirementFile(requirement, pendingFile);
  };

  const addAdditionalDocument = (employmentType) => {
    const id = `additional-document-${++additionalDocumentSequence.current}`;
    updateAdditionalDocumentsState((items) => [
      ...items,
      {
        id,
        employmentType,
        name: "",
        file: null,
        document: null,
        status: "Not uploaded",
        uploadStatus: "NOT_UPLOADED",
        error: "",
      },
    ]);
  };

  const updateAdditionalDocumentName = (id, name) => {
    updateAdditionalDocumentsState((items) =>
      items.map((item) =>
        item.id === id
          ? {
              ...item,
              name,
              error:
                item.file && !name.trim()
                  ? "Enter a document name before uploading."
                  : item.error,
            }
          : item,
      ),
    );
  };

  const uploadNamedAdditionalDocument = (id) => {
    const item = additionalDocumentsRef.current.find(
      (current) => current.id === id,
    );
    if (item?.file && item.name.trim()) {
      void uploadAdditionalDocument(item);
    }
  };

  const selectAdditionalDocumentFile = (id, file) => {
    const validationError = validateRequirementFile(
      { acceptedFormats: ADDITIONAL_DOCUMENT_FORMATS },
      file,
      MAX_FILE_SIZE,
    );
    if (validationError) {
      const message =
        validationError.kind === "size"
          ? `${t("fileExceeds")} ${humanSize(validationError.maxFileSize)}.`
          : `${t("useAcceptedFile")} (${validationError.formats.join(", ").toUpperCase()}).`;
      updateAdditionalDocumentsState((items) =>
        items.map((item) =>
          item.id === id ? { ...item, file: null, error: message } : item,
        ),
      );
      return;
    }
    const item = additionalDocumentsRef.current.find(
      (current) => current.id === id,
    );
    const nextItem = {
      ...item,
      file,
      status: "Ready to upload",
      uploadStatus: "READY_TO_UPLOAD",
      error: item?.name.trim() ? "" : "Enter a document name before uploading.",
    };
    updateAdditionalDocumentsState((items) =>
      items.map((item) => (item.id === id ? nextItem : item)),
    );
    if (nextItem.name.trim()) {
      void uploadAdditionalDocument(nextItem);
    }
  };

  const removeUploadedDocument = async (requirement, document) => {
    try {
      await api.delete(`/documents/${document._id}`);
      onDocumentUploaded?.({ ...document, status: "DELETED" });
      updateFilesState((items) => {
        const state = items[requirement._id] || {};
        return {
          ...items,
          [requirement._id]: {
            ...removeRequirementDocumentRecord(state, document._id),
            error: "",
          },
        };
      });
    } catch (requestError) {
      updateFilesState((items) => ({
        ...items,
        [requirement._id]: {
          ...items[requirement._id],
          error:
            requestError?.response?.data?.message ||
            requestError?.message ||
            t("uploadFailed"),
        },
      }));
    }
  };

  const removeAdditionalDocument = async (item) => {
    if (item.document?._id) {
      try {
        await api.delete(`/documents/${item.document._id}`);
        onDocumentUploaded?.({ ...item.document, status: "DELETED" });
      } catch (requestError) {
        setAdditionalDocuments((items) =>
          items.map((current) =>
            current.id === item.id
              ? {
                  ...current,
                  error:
                    requestError?.response?.data?.message ||
                    requestError?.message ||
                    t("uploadFailed"),
                }
              : current,
          ),
        );
        return;
      }
    }
    setAdditionalDocuments((items) =>
      items.filter((current) => current.id !== item.id),
    );
  };

  const removePendingFile = (requirement, file) => {
    updateFilesState((items) => {
      const state = items[requirement._id] || {};
      const pending = requirementPendingFiles(state).filter(
        (item) => item.file !== file,
      );
      return {
        ...items,
        [requirement._id]: {
          ...state,
          pendingFiles: pending,
          file: pending[0]?.file || null,
          status: pending.length
            ? pending[0].uploadStatus === "UPLOAD_FAILED"
              ? "Upload failed"
              : pending[0].uploadStatus === "UPLOADING"
                ? "Uploading"
                : "Ready to upload"
            : requirementDocuments(state).length
              ? "Uploaded"
              : "Not uploaded",
          uploadStatus: requirementDocuments(state).length
            ? "UPLOADED"
            : pending.length
              ? pending[0].uploadStatus || "READY_TO_UPLOAD"
              : "NOT_UPLOADED",
          error: "",
        },
      };
    });
  };

  const openFilePicker = (requirement, replaceDocumentId = "") => {
    replacementTargets.current[requirement._id] = replaceDocumentId;
    fileInputRefs.current[requirement._id]?.click();
  };

  const ensureDraftApplication = async () => {
    if (application) {
      return {
        application,
        customer: customers.find((item) => item._id === customerId) || null,
      };
    }
    if (applicationCreationPromiseRef.current) {
      return applicationCreationPromiseRef.current;
    }

    setCreatingDraft(true);
    const creationPromise = (async () => {
      if (!validateApplicant() || !validateVisaDetails()) {
        throw new Error("Complete the applicant and visa details first.");
      }

      const applicantPayload = { ...applicant };
      const customerResponse = customerId
        ? await api.put(`/customers/${customerId}`, applicantPayload)
        : await api.post("/customers", {
            ...applicantPayload,
            allowIncomplete: true,
          });
      const savedCustomer = customerResponse.data.customer;
      if (!customerId) setCustomerId(savedCustomer._id);

      const applicationResponse = await api.post("/visa-types/applications", {
        customer: savedCustomer._id,
        visaType: visaTypeId,
        countryId: selectedVisaType?.countryId,
        visa_type: selectedVisaType?.visa_type,
        ...(requiresChinaGender ? { gender } : {}),
        applicantContext: {
          dateOfBirth: savedCustomer.dateOfBirth,
          gender,
          maritalStatus,
          previousTravelHistory,
        },
        travelStartDate,
        returnDate,
        applicableRequirementIds: applicableRequirements.map(
          (requirement) => requirement._id,
        ),
        requirementsConfigurationVersion,
        applicantFieldValues: configuredApplicantFieldValues(
          visibleApplicantFields,
          customApplicantData,
        ),
      });
      const savedApplication = applicationResponse.data.application;
      setApplication(savedApplication);
      setGender(savedApplication.gender || "");
      await onApplicationCreated?.(savedApplication, savedCustomer);
      return { application: savedApplication, customer: savedCustomer };
    })();
    applicationCreationPromiseRef.current = creationPromise;
    try {
      return await creationPromise;
    } finally {
      if (applicationCreationPromiseRef.current === creationPromise) {
        applicationCreationPromiseRef.current = null;
      }
      setCreatingDraft(false);
    }
  };

  const saveDraftApplicationDetails = async (
    targetApplication,
    targetCustomer,
  ) => {
    const targetCustomerId =
      targetCustomer?._id ||
      customerId ||
      targetApplication.customer?._id ||
      targetApplication.customer;
    if (!targetCustomerId) {
      throw new Error("The application applicant could not be identified.");
    }

    const customerResponse = await api.put(
      `/customers/${encodeURIComponent(targetCustomerId)}`,
      { ...applicant },
    );
    const savedCustomer = customerResponse.data.customer;
    const response = await api.put(
      `/applications/${encodeURIComponent(targetApplication._id)}`,
      {
        applicantFieldValues: configuredApplicantFieldValues(
          visibleApplicantFields,
          customApplicantData,
        ),
        applicableRequirementIds: applicableRequirements.map(
          (requirement) => requirement._id,
        ),
        returnDate,
        applicantContext: {
          dateOfBirth: savedCustomer.dateOfBirth,
          gender,
          maritalStatus,
          previousTravelHistory,
        },
        gender: requiresChinaGender ? gender : "",
        travelStartDate,
      },
    );
    setApplication(response.data.application);
    setGender(response.data.application.gender || "");
    return {
      application: response.data.application,
      customer: savedCustomer,
    };
  };

  const uploadRequirementFile = (
    requirement,
    pendingFile,
    targetApplication,
  ) => {
    const uploadId = pendingFile.id || pendingFile.file;
    const activeUpload = activeUploadsRef.current.get(uploadId);
    if (activeUpload) return activeUpload;

    const uploadTask = (async () => {
      let savedDocument = null;
      try {
        const draft = targetApplication
          ? { application: targetApplication }
          : await ensureDraftApplication();
        const applicationToUpload = draft.application;
        updateFilesState((items) => {
          const state = items[requirement._id] || {};
          const pendingFiles = requirementPendingFiles(state).map((item) =>
            item.file === pendingFile.file
              ? { ...item, uploadStatus: "UPLOADING" }
              : item,
          );
          return {
            ...items,
            [requirement._id]: {
              ...state,
              pendingFiles,
              status: "Uploading",
              uploadStatus: requirementDocuments(state).length
                ? "UPLOADED"
                : "UPLOADING",
              error: "",
            },
          };
        });

        const payload = new FormData();
        payload.append("file", pendingFile.file);
        payload.append("applicationId", applicationToUpload._id);
        payload.append("requirementId", requirement._id);
        payload.append("deferProcessing", "true");
        if (pendingFile.replaceDocumentId) {
          payload.append("replaceDocumentId", pendingFile.replaceDocumentId);
        }
        const response = await api.post("/documents/upload", payload);
        savedDocument = response.data.document;
        const previousDocument = pendingFile.replaceDocumentId
          ? requirementDocuments(filesRef.current[requirement._id]).find(
              (document) => document._id === pendingFile.replaceDocumentId,
            )
          : null;
        updateFilesState((items) => ({
          ...items,
          [requirement._id]: recordUploadedRequirementDocument(
            items[requirement._id] || {},
            savedDocument,
            pendingFile.file,
            pendingFile.replaceDocumentId,
          ),
        }));
        if (previousDocument) {
          onDocumentUploaded?.({
            ...previousDocument,
            status: "REPLACED",
          });
        }
        onDocumentUploaded?.(savedDocument);
        return true;
      } catch (requestError) {
        const message =
          requestError?.response?.data?.message ||
          requestError?.message ||
          t("uploadFailed");
        updateFilesState((items) => {
          const state = items[requirement._id] || {};
          if (savedDocument?._id) {
            return {
              ...items,
              [requirement._id]: {
                ...state,
                error: message,
              },
            };
          }
          const pendingFiles = requirementPendingFiles(state).map((item) =>
            item.file === pendingFile.file
              ? { ...item, uploadStatus: "UPLOAD_FAILED" }
              : item,
          );
          const hasSavedDocuments = requirementDocuments(state).length > 0;
          return {
            ...items,
            [requirement._id]: {
              ...state,
              pendingFiles,
              file: pendingFiles[0]?.file || null,
              status: hasSavedDocuments ? "Uploaded" : "Upload failed",
              uploadStatus: hasSavedDocuments ? "UPLOADED" : "UPLOAD_FAILED",
              error: message,
            },
          };
        });
        return Boolean(savedDocument?._id);
      }
    })();

    const trackedUpload = uploadTask.finally(() => {
      if (activeUploadsRef.current.get(uploadId) === trackedUpload) {
        activeUploadsRef.current.delete(uploadId);
        setActiveUploadCount((count) => Math.max(0, count - 1));
      }
    });
    activeUploadsRef.current.set(uploadId, trackedUpload);
    setActiveUploadCount((count) => count + 1);
    return trackedUpload;
  };

  const uploadAdditionalDocument = (additionalDocument, targetApplication) => {
    const uploadId = additionalDocument.id;
    const activeUpload = activeUploadsRef.current.get(uploadId);
    if (activeUpload) return activeUpload;

    const uploadTask = (async () => {
      let savedDocument = null;
      try {
        const draft = targetApplication
          ? { application: targetApplication }
          : await ensureDraftApplication();
        updateAdditionalDocumentsState((items) =>
          items.map((item) =>
            item.id === additionalDocument.id
              ? {
                  ...item,
                  status: "Uploading",
                  uploadStatus: "UPLOADING",
                  error: "",
                }
              : item,
          ),
        );
        const payload = new FormData();
        payload.append("file", additionalDocument.file);
        payload.append("applicationId", draft.application._id);
        payload.append(
          "additionalDocumentName",
          additionalDocument.name.trim(),
        );
        payload.append("employmentType", additionalDocument.employmentType);
        payload.append("deferProcessing", "true");
        const response = await api.post("/documents/upload", payload);
        savedDocument = response.data.document;
        updateAdditionalDocumentsState((items) =>
          items.map((item) =>
            item.id === additionalDocument.id
              ? {
                  ...item,
                  file: null,
                  document: savedDocument,
                  status: "Uploaded",
                  uploadStatus: "UPLOADED",
                  error: "",
                }
              : item,
          ),
        );
        onDocumentUploaded?.(savedDocument);
      } catch (requestError) {
        const message =
          requestError?.response?.data?.message ||
          requestError?.message ||
          t("uploadFailed");
        updateAdditionalDocumentsState((items) =>
          items.map((item) =>
            item.id === additionalDocument.id
              ? savedDocument?._id
                ? {
                    ...item,
                    file: null,
                    document: savedDocument,
                    status: "Uploaded",
                    uploadStatus: "UPLOADED",
                    error: message,
                  }
                : {
                    ...item,
                    status: "Upload failed",
                    uploadStatus: "UPLOAD_FAILED",
                    error: message,
                  }
              : item,
          ),
        );
        return Boolean(savedDocument?._id);
      }
      return true;
    })();

    const trackedUpload = uploadTask.finally(() => {
      if (activeUploadsRef.current.get(uploadId) === trackedUpload) {
        activeUploadsRef.current.delete(uploadId);
        setActiveUploadCount((count) => Math.max(0, count - 1));
      }
    });
    activeUploadsRef.current.set(uploadId, trackedUpload);
    setActiveUploadCount((count) => count + 1);
    return trackedUpload;
  };

  const uploadPendingFiles = async (targetApplication) => {
    const activeUploads = [...activeUploadsRef.current.values()];
    if (activeUploads.length) await Promise.all(activeUploads);

    const uploadTasks = [];
    for (const requirement of applicableRequirements) {
      const current = filesRef.current[requirement._id];
      const pendingFiles = requirementPendingFiles(current);
      if (
        !documentAvailableRef.current[requirement._id] ||
        !pendingFiles.length ||
        current?.validationError
      ) {
        continue;
      }
      uploadTasks.push(
        ...pendingFiles.map((pendingFile) =>
          uploadRequirementFile(requirement, pendingFile, targetApplication),
        ),
      );
    }
    for (const item of additionalDocumentsRef.current) {
      if (item.file && !item.document?._id && item.name.trim()) {
        uploadTasks.push(uploadAdditionalDocument(item, targetApplication));
      }
    }
    const uploadResults = await Promise.all(uploadTasks);
    const hasPendingFailures =
      applicableRequirements.some((requirement) =>
        requirementPendingFiles(filesRef.current[requirement._id]).some(
          (pendingFile) => pendingFile.uploadStatus === "UPLOAD_FAILED",
        ),
      ) ||
      additionalDocumentsRef.current.some(
        (item) => item.file && item.uploadStatus === "UPLOAD_FAILED",
      );
    if (uploadResults.some((result) => !result) || hasPendingFailures) {
      setError(t("someUploadsFailed"));
      return false;
    }
    setError("");
    setNotice(
      targetApplication
        ? t("applicationCreatedFilesUploaded")
        : t("documentsUploaded"),
    );
    return true;
  };

  const validateApplicant = () => {
    if (missingApplicantFields.length) {
      setError(
        "Complete the required applicant fields (full name, nationality, passport number, and date of birth) before continuing.",
      );
      return false;
    }
    if (
      applicant.email.trim() &&
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(applicant.email.trim())
    ) {
      setError("Enter a valid email address before continuing.");
      return false;
    }
    if (applicant.dateOfBirth && applicant.dateOfBirth > MAX_DATE) {
      setError("Date of birth cannot be in the future.");
      return false;
    }
    return true;
  };

  const loadReviewResults = async (targetApplication) => {
    const [documentsResponse, verificationsResponse] = await Promise.all([
      api.get("/documents", {
        params: { applicationId: targetApplication._id },
      }),
      api.get("/verification", {
        params: { applicationId: targetApplication._id },
      }),
    ]);
    const savedDocuments = documentsResponse.data.documents || [];
    const documentsByRequirement = new Map();
    for (const document of savedDocuments) {
      if (!document.requirementId) continue;
      const current = documentsByRequirement.get(document.requirementId) || [];
      documentsByRequirement.set(document.requirementId, [
        ...current,
        document,
      ]);
      onDocumentUploaded?.(document);
    }

    updateFilesState((current) => {
      const next = { ...current };
      for (const requirement of applicableRequirements) {
        const documents = documentsByRequirement.get(requirement._id) || [];
        let state = {
          ...(current[requirement._id] || {}),
          documents: [],
        };
        for (const document of documents) {
          state = recordUploadedRequirementDocument(state, document);
        }
        next[requirement._id] = state;
      }
      return next;
    });
    updateAdditionalDocumentsState((current) =>
      current.map((item) => {
        const document = savedDocuments.find(
          (saved) =>
            saved._id === item.document?._id ||
            (saved.isAdditionalDocument &&
              saved.additionalDocumentName === item.name &&
              saved.employmentType === item.employmentType),
        );
        return document
          ? {
              ...item,
              file: null,
              document,
              status: "Uploaded",
              uploadStatus: "UPLOADED",
            }
          : item;
      }),
    );

    const verifications = verificationsResponse.data.verifications || [];
    verifications.sort(
      (left, right) =>
        new Date(right.createdAt).getTime() -
        new Date(left.createdAt).getTime(),
    );
    setReviewVerificationResult(verifications[0] || null);
  };

  const startApplicationReview = () => {
    if (reviewStartPromiseRef.current) {
      return reviewStartPromiseRef.current;
    }
    const reviewPromise = (async () => {
      setError("");
      setNotice("");
      setReviewVerifying(true);

      const draft = await ensureDraftApplication();
      const uploadsComplete = await uploadPendingFiles(draft.application);
      if (!uploadsComplete) {
        setActiveStep(2);
        return null;
      }
      const savedDraft = await saveDraftApplicationDetails(
        draft.application,
        draft.customer,
      );
      const savedApplication = savedDraft.application;
      setNotice("");
      const response = await api.post("/verification/auto", {
        applicationId: savedApplication._id,
      });
      let jobStatus = String(
        response.data.verificationJobStatus || "",
      ).toUpperCase();
      if (jobStatus === "QUEUED") {
        setReviewVerificationResult(null);
      }
      setReviewJobStatus(jobStatus);
      setReviewProgress(response.data.verificationProgress || null);
      for (
        let attempt = 0;
        ["QUEUED", "PROCESSING"].includes(jobStatus);
        attempt += 1
      ) {
        if (attempt >= 300) {
          throw new Error(
            "Automatic verification is still running. Return to this review to check its status.",
          );
        }

        await new Promise((resolve) => window.setTimeout(resolve, 1000));

        const statusResponse = await api.get(
          `/verification/status/${encodeURIComponent(savedApplication._id)}`,
        );
        const currentStatus = statusResponse.data;

        jobStatus = String(
          currentStatus.verificationJobStatus || "",
        ).toUpperCase();

        setReviewJobStatus(jobStatus);
        setReviewProgress(currentStatus.verificationProgress || null);

        if (currentStatus.verificationError) {
          console.warn(
            "Application verification status:",
            currentStatus.verificationError,
          );
        }
      }

      await loadReviewResults(savedApplication);

      const finalApplicationResponse = await api.get(
        `/applications/${encodeURIComponent(savedApplication._id)}`,
      );
      const finalApplication = finalApplicationResponse.data.application;
      setApplication(finalApplication);
      setReviewJobStatus(
        String(
          finalApplication.verificationJobStatus || jobStatus,
        ).toUpperCase(),
      );
      setReviewProgress(finalApplication.verificationProgress || null);
      return {
        application: finalApplication,
        customer: savedDraft.customer,
      };
    })();

    reviewStartPromiseRef.current = reviewPromise;
    return reviewPromise
      .catch((requestError) => {
        setError(
          requestError?.response?.data?.message ||
            requestError?.message ||
            t("unableSubmitVerification"),
        );
        return null;
      })
      .finally(() => {
        if (reviewStartPromiseRef.current === reviewPromise) {
          reviewStartPromiseRef.current = null;
        }
        setReviewVerifying(false);
      });
  };

  const validateVisaDetails = () => {
    if (!visaClassification) {
      setError(t("visaTypeRequired"));
      return false;
    }
    if (visaClassification !== expectedVisaType) {
      setError(t("visaProgramNotEligible"));
      return false;
    }
    if (visaTypesLoading || visaTypesError) {
      setError(visaTypesError || t("loadingVisaPrograms"));
      return false;
    }
    if (!visaTypeId) {
      setError(t("selectVisaCode"));
      return false;
    }
    if (!visaProgramsForSelectedType.some((visa) => visa._id === visaTypeId)) {
      setError(t("visaProgramNotEligible"));
      return false;
    }
    if (requiresChinaGender && !isValidApplicantGender(gender)) {
      setError(t("genderRequiredForChinaVisa"));
      return false;
    }
    if (
      documentConditionFields.has("gender") &&
      !isValidApplicantGender(gender)
    ) {
      setError(t("applicantConditionRequired"));
      return false;
    }
    if (
      requestsMaritalStatus &&
      !["single", "married"].includes(maritalStatus)
    ) {
      setError(t("applicantConditionRequired"));
      return false;
    }
    if (
      requestsPreviousTravelHistory &&
      !["yes", "no"].includes(previousTravelHistory)
    ) {
      setError(t("applicantConditionRequired"));
      return false;
    }
    if (travelStartDate && returnDate && returnDate <= travelStartDate) {
      setError(t("returnDateAfterDeparture"));
      return false;
    }
    if (requirementsLoading || requirementsError) {
      setError(requirementsError || t("loadingRequirements"));
      return false;
    }
    const applicantFieldError = validateConfiguredApplicantFields(
      applicantFieldConfiguration,
      customApplicantData,
    );
    if (applicantFieldError) {
      setError(applicantFieldError);
      return false;
    }
    return true;
  };

  const validateDocuments = () => {
    if (requirementsLoading || requirementsError) {
      setError(requirementsError || t("loadingRequirements"));
      return false;
    }
    if (!requirements.length) {
      setError(t("adminMustConfigure"));
      return false;
    }
    if (
      applicableRequirements.some(
        (requirement) =>
          requirement.required && files[requirement._id]?.validationError,
      )
    ) {
      setError(
        "A selected file does not meet the current VISA requirement. Choose a valid file before continuing.",
      );
      return false;
    }
    if (
      additionalDocuments.some(
        (item) => !item.document?._id && (!item.name.trim() || !item.file),
      )
    ) {
      setError(
        "Enter a document name and choose a file for each additional document, or remove the empty row.",
      );
      return false;
    }
    // Incomplete evidence may be saved as a draft; final assessment enforces its gates.
    return true;
  };

  const goToStep = (nextStep) => {
    setError("");
    if (nextStep > 0 && !validateApplicant()) {
      setActiveStep(0);
      return;
    }
    if (nextStep > 1 && !validateVisaDetails()) {
      setActiveStep(1);
      return;
    }
    if (nextStep > 2 && !validateDocuments()) {
      setActiveStep(2);
      return;
    }
    setActiveStep(nextStep);
  };

  const submitApplication = async () => {
    setError("");
    setNotice("");
    if (!validateApplicant()) {
      setActiveStep(0);
      return;
    }
    if (!validateVisaDetails()) {
      setActiveStep(1);
      return;
    }
    if (!validateDocuments()) {
      setActiveStep(2);
      return;
    }
    setSubmitting(true);
    try {
      let jobStatus = reviewJobStatus;
      let reviewedDraft = null;
      if (!["COMPLETED", "FAILED"].includes(jobStatus)) {
        reviewedDraft = await startApplicationReview();
        if (!reviewedDraft) return;
        jobStatus = String(
          reviewedDraft.application.verificationJobStatus || "",
        ).toUpperCase();
      }
      if (!["COMPLETED", "FAILED"].includes(jobStatus)) {
        setError(t("verificationRunning"));
        return;
      }

      const { application: targetApplication, customer: targetCustomer } =
        reviewedDraft || (await ensureDraftApplication());
      const uploadsComplete = await uploadPendingFiles(targetApplication);
      if (!uploadsComplete) {
        setActiveStep(2);
        return;
      }
      const { application: currentApplication, customer: updatedCustomer } =
        await saveDraftApplicationDetails(targetApplication, targetCustomer);
      const applicationResponse = await api.put(
        `/applications/${encodeURIComponent(currentApplication._id)}`,
        {
          status: "SUBMITTED",
        },
      );
      const submittedApplication = applicationResponse.data.application;
      setApplication(submittedApplication);
      setNotice(t("applicationSubmitted"));
      await onApplicationSubmitted?.(submittedApplication, updatedCustomer);
    } catch (requestError) {
      if (
        requestError?.response?.status === 409 &&
        Array.isArray(requestError?.response?.data?.missingDocuments)
      ) {
        setActiveStep(2);
      }
      setError(
        requestError?.response?.data?.message ||
          requestError?.message ||
          t("unableCreateVisaApplication"),
      );
    } finally {
      setSubmitting(false);
    }
  };

  const retryPendingUploads = async () => {
    setError("");
    setNotice("");
    if (
      !validateApplicant() ||
      !validateVisaDetails() ||
      !validateDocuments()
    ) {
      return;
    }

    setSubmitting(true);
    try {
      const { application: targetApplication } = await ensureDraftApplication();
      await uploadPendingFiles(targetApplication);
    } catch (requestError) {
      setError(
        requestError?.response?.data?.message ||
          requestError?.message ||
          t("uploadFailed"),
      );
    } finally {
      setSubmitting(false);
    }
  };

  const reset = () => {
    if (
      activeUploadsRef.current.size ||
      creatingDraft ||
      submitting ||
      reviewVerifying
    ) {
      return;
    }
    onVisaTypeChange?.("");
    setCustomerId("");
    setApplicant(EMPTY_APPLICANT);
    setDateOfBirthDraft("");
    setDateOfBirthError("");
    setCustomApplicantData({});
    setEmploymentTypeSelection(null);
    setVisaTypeId("");
    setGender("");
    setTravelStartDate("");
    setTravelStartDateDraft("");
    setReturnDate("");
    setReturnDateDraft("");
    setDateInputError("");
    setRequirements([]);
    setApplicantFieldConfiguration([]);
    setRequirementsConfigurationVersion(null);
    setFiles({});
    filesRef.current = {};
    setAdditionalDocuments([]);
    additionalDocumentsRef.current = [];
    setPreviewDocument(null);
    additionalDocumentSequence.current = 0;
    uploadSequence.current = 0;
    applicationCreationPromiseRef.current = null;
    setExpandedRequirementId("");
    setDocumentAvailable({});
    lastLoadedRequirements.current = [];
    setRequirementsLoading(false);
    setRequirementsError("");
    setApplication(null);
    setError("");
    setNotice("");
    setActiveStep(0);
    setReviewVerificationResult(null);
    setReviewVerifying(false);
    setReviewJobStatus("");
    setReviewProgress(null);
  };

  const openDocumentPreview = (document, file) => {
    setPreviewDocument({ document, file });
  };

  const renderAdditionalDocuments = (employmentType) => (
    <div className="space-y-3 rounded-xl border border-blue-100 bg-blue-50/40 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h6 className="text-sm font-semibold text-slate-800">
            {t("additionalDocuments")}
          </h6>
          <p className="mt-1 text-xs text-slate-500">
            {t("additionalDocumentsDescription")}
          </p>
        </div>
        <button
          type="button"
          disabled={submitting}
          onClick={() => addAdditionalDocument(employmentType)}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-blue-200 bg-white px-3 py-1.5 text-sm font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-50"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          {t("addDocument")}
        </button>
      </div>
      {additionalDocuments
        .filter((item) => item.employmentType === employmentType)
        .map((item) => {
          const isUploaded = Boolean(item.document?._id);
          const previewSource = item.file || item.document;
          const previewDetails = getSelectedFilePreviewDetails(previewSource);
          const uploadStatusKey =
            item.uploadStatus === "READY_TO_UPLOAD"
              ? "selected"
              : UPLOAD_STATUS_TRANSLATION_KEYS[
                  item.uploadStatus || "NOT_UPLOADED"
                ];
          return (
            <div
              key={item.id}
              className="grid gap-3 rounded-lg border border-slate-200 bg-white p-3 sm:grid-cols-2"
            >
              <label className="space-y-1 text-xs font-medium text-slate-700">
                <span>
                  {t("documentName")} <span className="text-red-600">*</span>
                </span>
                <input
                  type="text"
                  required
                  maxLength={120}
                  value={item.name}
                  disabled={submitting || Boolean(item.document?._id)}
                  onChange={(event) =>
                    updateAdditionalDocumentName(item.id, event.target.value)
                  }
                  onBlur={() => uploadNamedAdditionalDocument(item.id)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-normal text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100 disabled:bg-slate-100"
                  placeholder={t("enterDocumentName")}
                />
              </label>
              <label className="space-y-1 text-xs font-medium text-slate-700">
                <span>
                  {t("uploadFile")} <span className="text-red-600">*</span>
                </span>
                <input
                  type="file"
                  accept={ADDITIONAL_DOCUMENT_FORMATS.map(
                    (format) => `.${format}`,
                  ).join(",")}
                  disabled={
                    submitting ||
                    Boolean(item.document?._id) ||
                    item.status === "Uploading"
                  }
                  onChange={(event) => {
                    const [file] = Array.from(event.target.files || []);
                    event.target.value = "";
                    if (file) selectAdditionalDocumentFile(item.id, file);
                  }}
                  className="block w-full text-sm text-slate-600 file:mr-3 file:rounded-md file:border-0 file:bg-blue-50 file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-blue-800 hover:file:bg-blue-100 disabled:opacity-50"
                />
              </label>
              <div className="flex flex-wrap items-start gap-3 text-xs text-slate-600 sm:col-span-2">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                  {isUploaded && (
                    <span className="rounded-full bg-emerald-100 px-2 py-1 font-semibold text-emerald-800">
                      {t("uploaded")} · {t("completed")}
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={submitting || item.status === "Uploading"}
                    onClick={() => removeAdditionalDocument(item)}
                    className="font-semibold text-red-700 underline disabled:opacity-50"
                  >
                    {t("remove")}
                  </button>
                  {item.error && (
                    <p role="alert" className="w-full text-red-700">
                      {item.error}
                    </p>
                  )}
                </div>
                {previewDetails && (
                  <div className="ml-auto flex w-full max-w-[300px] items-center gap-2 rounded-lg border border-slate-200 bg-white p-2 sm:w-auto">
                    <div className="h-[128px] w-[108px] shrink-0 overflow-hidden rounded border border-slate-200 bg-slate-50">
                      <InlineDocumentPreview
                        document={item.document || item.file}
                        file={item.file}
                        api={api}
                        compact
                        onClick={() =>
                          openDocumentPreview(
                            item.document || item.file,
                            item.file,
                          )
                        }
                        clickLabel={`${t("previewDocument")}: ${previewDetails.fileName}`}
                      />
                    </div>
                    <div className="min-w-0 text-xs">
                      <p
                        className="truncate font-medium text-slate-800"
                        title={previewDetails.fileName}
                      >
                        {previewDetails.fileName}
                      </p>
                      <p className="text-slate-500">
                        {previewDetails.fileSizeLabel} ·{" "}
                        {previewDetails.fileType}
                      </p>
                    </div>
                    <p
                      role={
                        item.uploadStatus === "UPLOAD_FAILED"
                          ? "alert"
                          : item.uploadStatus === "UPLOADING"
                            ? "status"
                            : undefined
                      }
                      className={`mt-1 w-full text-xs font-medium ${
                        item.uploadStatus === "UPLOAD_FAILED"
                          ? "text-red-700"
                          : item.uploadStatus === "UPLOADING"
                            ? "text-blue-700"
                            : item.uploadStatus === "UPLOADED"
                              ? "text-emerald-700"
                              : "text-slate-600"
                      }`}
                    >
                      {t("uploadStatus")}: {t(uploadStatusKey)}
                    </p>
                  </div>
                )}
              </div>
            </div>
          );
        })}
    </div>
  );

  const renderDocumentRequirement = (requirement) => {
    const fileState = files[requirement._id] || {};
    const formats = requirement.acceptedFormats || [
      "pdf",
      "jpg",
      "jpeg",
      "png",
    ];
    const maxFileSize = getRequirementMaxFileSize(requirement, MAX_FILE_SIZE);
    const uploadedDocuments = requirementDocuments(fileState);
    const pendingFiles = requirementPendingFiles(fileState);
    const uploadStatus = getRequirementUploadStatus(fileState);
    const bankStatement = isBankStatementRequirement(requirement);
    const maxBankStatementFiles = requirement.maxFiles ?? 3;
    const isAvailable =
      Boolean(documentAvailable[requirement._id]) ||
      hasRequirementFile(requirement);
    const isUploading =
      fileState.status === "Uploading" ||
      pendingFiles.some((pending) => pending.uploadStatus === "UPLOADING");
    const bankFileLimitReached =
      bankStatement &&
      !canAddBankStatementFiles(
        uploadedDocuments.length,
        pendingFiles.length,
        1,
        maxBankStatementFiles,
      );
    const validationMessage =
      fileState.validationError?.kind === "format"
        ? `${t("useAcceptedFile")} (${fileState.validationError.formats.join(", ").toUpperCase()}).`
        : fileState.validationError?.kind === "size"
          ? `${t("fileExceeds")} ${humanSize(fileState.validationError.maxFileSize)}.`
          : "";
    const description =
      typeof requirement.description === "string"
        ? requirement.description
        : requirement.description?.[i18n.language] ||
          requirement.description?.en;
    const isExpanded = expandedRequirementId === requirement._id;
    const rowStatus =
      uploadStatus === "UPLOADED" && requirement.required
        ? t("completed")
        : uploadStatus === "UPLOADED" && uploadedDocuments.length > 1
          ? `${uploadedDocuments.length} uploaded`
          : t(UPLOAD_STATUS_TRANSLATION_KEYS[uploadStatus]);
    const requirementBadgeLabel = getRequirementBadgeLabel(
      requirement,
      uploadStatus === "UPLOADED",
    );
    const uploadPreviewItems = getDocumentUploadPreviewItems(
      pendingFiles,
      uploadedDocuments,
    );

    return (
      <article
        key={requirement._id}
        className="overflow-hidden rounded-xl border border-slate-200 bg-white"
      >
        <button
          type="button"
          aria-expanded={isExpanded}
          aria-controls={
            isExpanded ? `document-upload-${requirement._id}` : undefined
          }
          onClick={() =>
            setExpandedRequirementId((current) =>
              toggleExpandedRequirement(current, requirement._id),
            )
          }
          className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-slate-50"
        >
          <span className="min-w-0">
            <span className="block truncate font-semibold text-slate-900">
              {requirement.name}
              {requirementBadgeLabel === "required" ? (
                <span
                  aria-label={t("required")}
                  title={t("required")}
                  className="ml-1 font-bold text-red-600"
                >
                  *
                </span>
              ) : requirementBadgeLabel === "optional" ? (
                <span className="ml-1 text-xs font-normal text-teal-700">
                  {t("optional")}
                </span>
              ) : (
                <span
                  className={`ml-2 rounded-full px-2 py-0.5 text-xs ${
                    uploadStatus === "UPLOADED"
                      ? "bg-emerald-50 text-emerald-700"
                      : "bg-slate-100 text-slate-700"
                  }`}
                >
                  {t(requirementBadgeLabel)}
                </span>
              )}
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-3">
            <CloudUpload
              className="h-4 w-4 text-slate-500"
              aria-hidden="true"
            />
            <span
              className={`text-xs ${
                uploadStatus === "UPLOADED"
                  ? "font-medium text-emerald-700"
                  : "text-slate-500"
              }`}
            >
              {rowStatus}
            </span>
            <ChevronDown
              className={`h-4 w-4 text-slate-500 transition-transform ${
                isExpanded ? "rotate-180" : ""
              }`}
              aria-hidden="true"
            />
          </span>
        </button>
        {isExpanded && (
          <div
            id={`document-upload-${requirement._id}`}
            className="space-y-3 border-t border-slate-100 p-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                {description && (
                  <p className="mt-1 text-sm text-slate-600">{description}</p>
                )}
                <p className="mt-1 text-xs text-slate-500">
                  {formats.join(", ").toUpperCase()} · {t("maximum")}{" "}
                  {humanSize(maxFileSize)}
                  {bankStatement &&
                    ` · Up to ${maxBankStatementFiles} file${
                      maxBankStatementFiles === 1 ? "" : "s"
                    }`}
                </p>
                {bankStatement &&
                  requirement.documentConfiguration?.minimumBalanceUsd !=
                    null && (
                    <p className="mt-1 text-xs font-medium text-blue-800">
                      Minimum balance: USD{" "}
                      {Number(
                        requirement.documentConfiguration.minimumBalanceUsd,
                      ).toLocaleString(
                        i18n.language === "kh" ? "km-KH" : "en-US",
                      )}
                    </p>
                  )}
                {requirement.documentType === "FIXED_DEPOSIT" &&
                  requirement.documentConfiguration?.minimumDepositAmountUsd !=
                    null && (
                    <p className="mt-1 text-xs font-medium text-blue-800">
                      Minimum deposit amount: USD{" "}
                      {Number(
                        requirement.documentConfiguration
                          .minimumDepositAmountUsd,
                      ).toLocaleString(
                        i18n.language === "kh" ? "km-KH" : "en-US",
                      )}
                    </p>
                  )}
              </div>
              <input
                ref={(element) => {
                  fileInputRefs.current[requirement._id] = element;
                }}
                type="file"
                className="hidden"
                accept={formats.map((format) => `.${format}`).join(",")}
                multiple={bankStatement}
                disabled={submitting || creatingDraft || !isAvailable}
                aria-label={`${t("uploadDocument")}: ${requirement.name}`}
                onChange={(event) => {
                  const selectedFiles = Array.from(event.target.files || []);
                  const replaceDocumentId =
                    replacementTargets.current[requirement._id] || "";
                  replacementTargets.current[requirement._id] = "";
                  event.target.value = "";
                  (replaceDocumentId
                    ? selectedFiles.slice(0, 1)
                    : selectedFiles
                  ).forEach((file) =>
                    selectFile(requirement, file, replaceDocumentId),
                  );
                }}
              />
              <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  checked={isAvailable}
                  disabled={
                    submitting ||
                    creatingDraft ||
                    uploadedDocuments.length > 0 ||
                    pendingFiles.length > 0
                  }
                  className="h-4 w-4 rounded border-slate-300 accent-blue-600"
                  onChange={(event) => {
                    const available = event.target.checked;
                    setDocumentAvailable((current) => ({
                      ...current,
                      [requirement._id]: available,
                    }));
                    if (!available) {
                      setFiles((current) => {
                        const next = { ...current };
                        delete next[requirement._id];
                        return next;
                      });
                    }
                  }}
                />
                {t("iHaveThisDocument")}
              </label>
            </div>

            <div
              aria-disabled={!isAvailable || submitting}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                if (
                  !isAvailable ||
                  submitting ||
                  creatingDraft ||
                  isUploading
                ) {
                  return;
                }
                const droppedFiles = Array.from(event.dataTransfer.files || []);
                const replaceDocumentId =
                  !bankStatement && uploadedDocuments.length
                    ? uploadedDocuments[uploadedDocuments.length - 1]._id
                    : "";
                (bankStatement
                  ? droppedFiles
                  : droppedFiles.slice(0, 1)
                ).forEach((file) =>
                  selectFile(requirement, file, replaceDocumentId),
                );
              }}
              className={`rounded-lg border border-dashed border-slate-300 p-4 pr-6 ${
                !isAvailable || submitting ? "opacity-60" : ""
              }`}
            >
              <div className="flex flex-col justify-between gap-4 pr-1 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <p className="mb-3 text-left text-sm text-slate-600">
                    {t("dragDropFilesPrompt")}
                  </p>
                  <div className="flex flex-wrap items-center justify-start gap-2">
                    <button
                      type="button"
                      disabled={
                        submitting ||
                        creatingDraft ||
                        !isAvailable ||
                        isUploading ||
                        (bankStatement && bankFileLimitReached)
                      }
                      onClick={() =>
                        openFilePicker(
                          requirement,
                          !bankStatement && uploadedDocuments.length
                            ? uploadedDocuments[uploadedDocuments.length - 1]
                                ._id
                            : "",
                        )
                      }
                      className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {bankStatement && uploadedDocuments.length ? (
                        <Plus className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <CloudUpload className="h-4 w-4" aria-hidden="true" />
                      )}
                      {bankStatement && uploadedDocuments.length
                        ? "Add file"
                        : fileState.file || uploadedDocuments.length
                          ? t("replace")
                          : "Choose File"}
                    </button>
                  </div>
                </div>

                <div className="ml-auto flex w-full flex-wrap justify-end gap-3 sm:w-auto sm:max-w-[70%]">
                  {uploadPreviewItems.map((item) => {
                    const sourceFile = item.file || item.document;
                    const details = getSelectedFilePreviewDetails(
                      sourceFile,
                      item.replaceDocumentId,
                    );
                    const statusKey =
                      item.status === "READY_TO_UPLOAD"
                        ? "selected"
                        : UPLOAD_STATUS_TRANSLATION_KEYS[item.status];
                    const uploaded = item.status === "UPLOADED";

                    return (
                      <div
                        key={item.key}
                        className={`flex w-full min-w-0 items-center gap-2 rounded-lg border p-2 text-left sm:w-auto ${
                          uploaded
                            ? "border-emerald-200 bg-white"
                            : "max-w-[300px] border-slate-200 bg-white"
                        }`}
                      >
                        <div
                          className={`h-[128px] w-[108px] shrink-0 overflow-hidden rounded border bg-slate-50 ${
                            uploaded ? "border-emerald-100" : "border-slate-200"
                          }`}
                        >
                          <InlineDocumentPreview
                            document={item.document || item.file}
                            file={item.file}
                            api={api}
                            compact
                            onClick={() =>
                              openDocumentPreview(
                                item.document || item.file,
                                item.file,
                              )
                            }
                            clickLabel={`${t("previewDocument")}: ${details.fileName}`}
                          />
                        </div>
                        <div className="min-w-0 text-xs">
                          {details.isReplacement && (
                            <p className="mb-1 font-semibold text-amber-800">
                              {t("replacementSelected")}
                            </p>
                          )}
                          <p
                            className="truncate font-medium text-slate-800"
                            title={details.fileName}
                          >
                            {details.fileName}
                          </p>
                          <p className="text-slate-500">
                            {details.fileSizeLabel} · {details.fileType}
                          </p>
                          <p
                            role={
                              item.status === "UPLOAD_FAILED"
                                ? "alert"
                                : item.status === "UPLOADING"
                                  ? "status"
                                  : undefined
                            }
                            className={`mt-1 font-medium ${
                              item.status === "UPLOAD_FAILED"
                                ? "text-red-700"
                                : item.status === "UPLOADING"
                                  ? "text-blue-700"
                                  : uploaded
                                    ? "text-emerald-700"
                                    : "text-slate-600"
                            }`}
                          >
                            {t("uploadStatus")}: {t(statusKey)}
                          </p>
                          {item.status === "UPLOAD_FAILED" &&
                            fileState.error && (
                              <p className="mt-1 text-red-700">
                                {fileState.error}
                              </p>
                            )}
                          {item.status === "UPLOAD_FAILED" && (
                            <button
                              type="button"
                              disabled={submitting || creatingDraft}
                              onClick={() =>
                                void uploadRequirementFile(
                                  requirement,
                                  item.pending,
                                )
                              }
                              className="mt-1 font-semibold text-blue-700 underline disabled:opacity-50"
                            >
                              {t("retry")}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="space-y-2">
              {uploadedDocuments.map((document) => (
                <div
                  key={document._id}
                  className="flex flex-wrap items-center justify-end gap-3"
                >
                  <button
                    type="button"
                    disabled={submitting || creatingDraft || isUploading}
                    onClick={() =>
                      removeUploadedDocument(requirement, document)
                    }
                    className="inline-flex items-center gap-1 text-xs font-semibold text-red-700 hover:text-red-900 disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    {t("remove")}
                  </button>
                </div>
              ))}
              {!uploadedDocuments.length && !pendingFiles.length && (
                <p className="rounded-lg border border-dashed border-slate-300 px-3 py-2 text-sm text-slate-500">
                  {t("noFilesUploadedYet")}
                </p>
              )}
              {pendingFiles.map((pending) => (
                <div
                  key={
                    pending.id ||
                    `${requirement._id}-${pending.file.name}-${pending.file.lastModified}`
                  }
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-blue-50 px-3 py-2 text-sm"
                >
                  <span className="min-w-0 break-all text-slate-700">
                    {pending.file.name} · {humanSize(pending.file.size)} ·{" "}
                    {t(
                      UPLOAD_STATUS_TRANSLATION_KEYS[
                        getRequirementUploadStatus({
                          uploadStatus: pending.uploadStatus,
                          file: pending.file,
                        })
                      ],
                    )}
                  </span>
                  <button
                    type="button"
                    disabled={
                      submitting || pending.uploadStatus === "UPLOADING"
                    }
                    onClick={() => removePendingFile(requirement, pending.file)}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-red-700 disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    {t("remove")}
                  </button>
                </div>
              ))}
            </div>
            {(fileState.error || validationMessage) && (
              <p role="alert" className="text-sm text-red-700">
                {fileState.error || validationMessage}
              </p>
            )}
          </div>
        )}
      </article>
    );
  };

  const reviewSections = getApplicationReviewSections({
    documentGroups,
    fileStates: files,
    employmentTypes: selectedEmploymentTypes,
    additionalDocuments,
  }).map((section) => ({
    ...section,
    items: section.items?.map((item) => ({
      ...item,
      documentName: item.documentName || item.requirement.name,
    })),
    subcategories: section.subcategories?.map((subcategory) => ({
      ...subcategory,
      items: subcategory.items.map((item) => ({
        ...item,
        documentName: item.documentName || item.requirement.name,
      })),
    })),
  }));
  const applicantInformationGroups = visibleApplicantFields.reduce(
    (groups, field) => {
      const fieldContext = `${field.category || ""} ${field.section || ""} ${field.key} ${field.label}`;
      if (/family|spouse|child|dependent|relative/i.test(fieldContext)) {
        groups.family.push(field);
      } else if (
        /employment|employer|occupation|company|business/i.test(fieldContext)
      ) {
        groups.employment.push(field);
      } else {
        groups.personal.push(field);
      }
      return groups;
    },
    { personal: [], employment: [], family: [] },
  );
  const getApplicantFieldValue = (field) =>
    customApplicantData[field.key] || "—";
  const reviewDocumentItems = reviewSections.flatMap((section) =>
    section.key === "employment"
      ? section.subcategories.flatMap((subcategory) => subcategory.items)
      : section.items,
  );
  const reviewSummary = getApplicationReviewSummary(reviewDocumentItems);
  const visibleReviewSections =
    getUploadedDocumentReviewSections(reviewSections);
  const renderReviewDocument = (item) => {
    if (!item.document) {
      const missing = item.status === "MISSING";
      return (
        <article
          key={item.key}
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3"
        >
          <span className="font-medium text-slate-800">
            {item.documentName}
          </span>
          <span
            className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
              missing
                ? "bg-red-100 text-red-800"
                : "bg-slate-200 text-slate-700"
            }`}
          >
            {missing ? t("missingDocument") : t("optional")}
          </span>
        </article>
      );
    }

    const document = item.document;
    const details = getSelectedFilePreviewDetails(document);
    return (
      <article
        key={item.key}
        className="flex flex-col gap-4 rounded-xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center"
      >
        <div className="h-[200px] w-[150px] shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-white">
          <InlineDocumentPreview
            document={document}
            api={api}
            compact
            onClick={() => openDocumentPreview(document, undefined)}
            clickLabel={`${t("previewDocument")}: ${details?.fileName || item.documentName}`}
          />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h6 className="text-base font-semibold text-slate-900">
              {item.documentName}
            </h6>
            <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-semibold text-emerald-800">
              {t("uploaded")}
            </span>
          </div>
          <p className="mt-1 break-all text-sm text-slate-600">
            {t("fileNameLabel")}: {details?.fileName || t("uploadedDocuments")}
          </p>
          <p className="mt-1 text-sm text-slate-600">
            {t("fileSizeLabel")}:{" "}
            {details
              ? details.fileSizeLabel
              : Number.isFinite(Number(document.size))
                ? humanSize(Number(document.size))
                : "—"}
          </p>
        </div>
      </article>
    );
  };

  const steps = [
    {
      key: "personal",
      labelKey: "personalInfo",
      completion: personalCompletion,
    },
    { key: "visa", labelKey: "visaAndTravel", completion: visaCompletion },
    { key: "documents", labelKey: "documents", completion },
    { key: "review", labelKey: "reviewAndSubmit", completion: 0 },
  ];
  const hasFailedUploads =
    Object.values(files).some((item) =>
      item.pendingFiles?.some(
        (pending) => pending.uploadStatus === "UPLOAD_FAILED",
      ),
    ) ||
    additionalDocuments.some(
      (item) => item.file && item.uploadStatus === "UPLOAD_FAILED",
    );

  return (
    <form
      noValidate
      onSubmit={(event) => event.preventDefault()}
      className="application-creator rounded-2xl border border-slate-200 bg-white shadow-sm"
    >
      <header className="application-form-heading flex flex-wrap items-center justify-between gap-3 rounded-t-2xl">
        <h2>{t("newApplication")}</h2>
        {(application?.applicationNumber || application?.application_id) && (
          <div className="flex flex-col rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 sm:items-end">
            <span className="text-xs font-medium text-slate-500">
              {t("reportApplicationId", { defaultValue: "Application ID" })}
            </span>
            <strong className="font-mono text-sm font-semibold text-slate-900">
              {application.applicationNumber || application.application_id}
            </strong>
          </div>
        )}
      </header>

      <div className="px-4 pt-5 sm:px-8 sm:pt-6">
        <nav
          aria-label={t("applicationSteps")}
          className="grid w-full grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-1"
        >
          {steps.map((step, index) => {
            const isActive = activeStep === index;
            const isComplete =
              index === 2
                ? reviewSummary.documentsComplete
                : activeStep > index;
            return (
              <button
                key={step.key}
                type="button"
                aria-current={isActive ? "step" : undefined}
                disabled={creatingDraft || submitting || activeUploadCount > 0}
                onClick={() => goToStep(index)}
                className={`group relative flex min-h-12 items-center gap-2 rounded-lg px-2 py-2 text-left transition sm:px-3 ${
                  isActive ? "" : "hover:bg-slate-50"
                }`}
              >
                {index > 0 && (
                  <span className="absolute -left-1 top-1/2 hidden h-px w-3 bg-slate-200 sm:block" />
                )}
                <span
                  className={`z-10 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-bold ${
                    isActive
                      ? "bg-teal-700 text-white"
                      : isComplete
                        ? "bg-emerald-500 text-white"
                        : "bg-slate-200 text-slate-600"
                  }`}
                >
                  {index + 1}
                </span>
                <span
                  className={`text-xs font-semibold sm:text-sm ${
                    isActive ? "text-teal-800" : "text-slate-500"
                  }`}
                >
                  {t(step.labelKey)} {index < 3 && `(${step.completion}%)`}
                </span>
                {index < steps.length - 1 && (
                  <span className="ml-auto hidden text-xl text-slate-300 sm:block">
                    ›
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      <div className="px-4 pb-5 pt-5 sm:px-8 sm:pb-8">
        <div className="w-full min-w-0">
          {activeStep === 0 && (
            <section className="space-y-5 rounded-xl border border-slate-200 bg-white shadow-sm">
              <div className="application-section-heading border-b border-slate-100 pb-4">
                <p className="text-xs font-semibold uppercase tracking-wide text-teal-700">
                  {t("stepNumber", { number: 1 })}
                </p>
                <h3 className="mt-1 font-bold">{t("applicantInformation")}</h3>
              </div>
              <div className="application-applicant-fields space-y-5 p-4 sm:p-5">
                <div className="grid gap-x-3 gap-y-4 sm:grid-cols-2">
                  {[
                    ["fullName", "fullNameTitle", "text"],
                    ["nationality", "nationalityTitle", "text"],
                    ["passportNumber", "passportNumberTitle", "text"],
                    ["dateOfBirth", "dateOfBirthTitle", "date"],
                    ["email", "emailTitle", "email"],
                    ["phone", "phoneTitle", "tel"],
                  ].map(([field, label, type]) => {
                    const isRequired =
                      REQUIRED_APPLICANT_FIELDS.includes(field);
                    return (
                      <label
                        key={field}
                        className="min-w-0 text-sm font-medium text-slate-700"
                      >
                        {t(label)}
                        {isRequired ? (
                          <span className="ml-1 text-red-600">*</span>
                        ) : (
                          <span className="ml-1 text-xs font-normal text-teal-700">
                            {t("optional")}
                          </span>
                        )}
                        {field === "nationality" ? (
                          <CountrySelect
                            countries={nationalityCountries}
                            language={i18n.language}
                            value={applicant.nationality}
                            onChange={(value) => {
                              if (value !== applicant.nationality) {
                                resetVisaSelection();
                              }
                              setApplicant((current) => ({
                                ...current,
                                nationality: value,
                              }));
                            }}
                            label={t(label)}
                            placeholder={t("selectCountry")}
                            searchLabel={t("searchCountries")}
                            noResultsLabel={t("noCountriesFound")}
                          />
                        ) : type === "date" ? (
                          <>
                            <div className="relative mt-1.5">
                              <input
                                type="text"
                                inputMode="numeric"
                                maxLength={10}
                                aria-required={isRequired}
                                aria-describedby={
                                  dateOfBirthError
                                    ? "date-of-birth-format date-of-birth-error"
                                    : "date-of-birth-format"
                                }
                                placeholder={
                                  i18n.language === "kh"
                                    ? "ថ្ងៃ/ខែ/ឆ្នាំ"
                                    : "dd/mm/yyyy"
                                }
                                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 pr-12 text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-teal-600 focus:ring-4 focus:ring-teal-100"
                                value={formatDateDigits(
                                  normalizeDateDigits(dateOfBirthDraft),
                                  i18n.language,
                                )}
                                onFocus={() => setDateOfBirthCalendarOpen(true)}
                                onClick={() => setDateOfBirthCalendarOpen(true)}
                                onChange={(event) =>
                                  updateDateInput(
                                    event,
                                    i18n.language,
                                    setDateOfBirthDraft,
                                    (date) =>
                                      setApplicant((current) => ({
                                        ...current,
                                        dateOfBirth: date,
                                      })),
                                    setDateOfBirthError,
                                    dateOfBirthDraft,
                                    t("dateComponentsOutOfRange"),
                                    t("invalidCalendarDate"),
                                  )
                                }
                                onBlur={(event) => {
                                  const digits = normalizeDateDigits(
                                    event.currentTarget.value,
                                  );
                                  const date = isoDateFromDigits(digits);
                                  if (date) {
                                    setApplicant((current) => ({
                                      ...current,
                                      dateOfBirth: date,
                                    }));
                                    setDateOfBirthDraft(
                                      formatDateDigits(digits, i18n.language),
                                    );
                                    setDateOfBirthError("");
                                  } else if (digits.length === 8) {
                                    setDateOfBirthError(
                                      t("invalidCalendarDate"),
                                    );
                                  }
                                }}
                              />
                              <CalendarDatePicker
                                value={applicant.dateOfBirth}
                                open={dateOfBirthCalendarOpen}
                                onOpenChange={setDateOfBirthCalendarOpen}
                                confirmSelection
                                locale={i18n.language}
                                label={t("dateOfBirthTitle")}
                                maxDate={MAX_DATE}
                                monthLabel={calendarLabels.month}
                                yearLabel={calendarLabels.year}
                                previousMonthLabel={
                                  calendarLabels.previousMonth
                                }
                                nextMonthLabel={calendarLabels.nextMonth}
                                confirmLabel={calendarLabels.confirm}
                                clearLabel={calendarLabels.clear}
                                onChange={(value) => {
                                  setApplicant((current) => ({
                                    ...current,
                                    dateOfBirth: value,
                                  }));
                                  setDateOfBirthDraft(
                                    formatDateDigits(
                                      dateDigitsFromIso(value),
                                      i18n.language,
                                    ),
                                  );
                                  setDateOfBirthError("");
                                }}
                              />
                            </div>
                            <span id="date-of-birth-format" className="sr-only">
                              {dateFormatHint}
                            </span>
                            {dateOfBirthError && (
                              <p
                                id="date-of-birth-error"
                                role="alert"
                                className="mt-1 text-xs font-normal text-red-600"
                              >
                                {dateOfBirthError}
                              </p>
                            )}
                          </>
                        ) : (
                          <input
                            type={type}
                            aria-required={isRequired}
                            autoComplete={
                              field === "fullName"
                                ? "name"
                                : field === "email"
                                  ? "email"
                                  : field === "phone"
                                    ? "tel"
                                    : undefined
                            }
                            className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-teal-600 focus:ring-4 focus:ring-teal-100 disabled:bg-slate-50"
                            value={applicant[field]}
                            onChange={(event) => {
                              if (
                                field === "nationality" &&
                                event.target.value !== applicant.nationality
                              ) {
                                resetVisaSelection();
                              }
                              setApplicant((current) => ({
                                ...current,
                                [field]: event.target.value,
                              }));
                            }}
                          />
                        )}
                      </label>
                    );
                  })}
                </div>
                <label className="block text-sm font-medium text-slate-700">
                  <span className="inline-flex items-center gap-1.5">
                    {t("useExistingCustomer")}
                    <span className="text-xs font-normal text-teal-700">
                      {t("optional")}
                    </span>
                  </span>
                  <select
                    aria-label={t("existingCustomer")}
                    className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 outline-none transition focus:border-teal-600 focus:ring-4 focus:ring-teal-100"
                    value={customerId}
                    disabled={Boolean(application)}
                    onChange={(event) => selectCustomer(event.target.value)}
                  >
                    <option value="">{t("enterNewApplicant")}</option>
                    {customers.map((customer) => (
                      <option key={customer._id} value={customer._id}>
                        {customer.fullName} ·{" "}
                        {customer.passportNumber || customer.email}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </section>
          )}

          {activeStep === 1 && (
            <section className="space-y-5 rounded-xl border border-slate-200 bg-white shadow-sm">
              <div className="application-section-heading">
                <h3 className="font-bold">2. Visa &amp; Travel Details</h3>
              </div>
              <div className="space-y-5 p-4 sm:p-5">
                <div>
                  <label className="block text-sm font-semibold text-slate-700">
                    {t("visaTypeLabel")} *
                  </label>
                  <div
                    role="radiogroup"
                    aria-label={t("visaTypeLabel")}
                    className="mt-2 grid gap-3 sm:grid-cols-2"
                  >
                    {VISA_TYPE_OPTIONS.map((option) => {
                      const isCompatible = option.value === expectedVisaType;
                      const isSelected = visaClassification === option.value;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          role="radio"
                          aria-checked={isSelected}
                          disabled={
                            Boolean(application) ||
                            submitting ||
                            visaTypesLoading ||
                            Boolean(visaTypesError) ||
                            !isCompatible
                          }
                          onClick={() => selectVisaClassification(option.value)}
                          className={`flex min-h-[86px] items-center gap-3 rounded-xl border p-4 text-left transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-600 disabled:cursor-not-allowed disabled:opacity-50 ${
                            isSelected
                              ? "border-teal-600 bg-teal-50 ring-2 ring-teal-100"
                              : "border-slate-200 bg-white hover:border-teal-300 hover:bg-teal-50/40"
                          }`}
                        >
                          <ApplicationVisaTypeMark visaType={option.value} />
                          <span className="min-w-0 flex-1">
                            <span className="block font-semibold text-slate-900">
                              {t(option.labelKey)}
                            </span>
                            <span className="mt-1 block text-xs font-normal text-slate-600">
                              {t(option.descriptionKey)}
                            </span>
                          </span>
                          <span
                            aria-hidden="true"
                            className={`grid h-5 w-5 shrink-0 place-items-center rounded-full border ${
                              isSelected
                                ? "border-teal-600 bg-teal-600"
                                : "border-slate-300 bg-white"
                            }`}
                          >
                            {isSelected && (
                              <span className="h-2 w-2 rounded-full bg-white" />
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  {!expectedVisaType && (
                    <p role="status" className="mt-2 text-sm text-amber-700">
                      {t("applicantNationalityRequiredForVisaType")}
                    </p>
                  )}
                  {visaTypesLoading && (
                    <p role="status" className="mt-3 text-sm text-slate-500">
                      {t("loadingVisaPrograms")}
                    </p>
                  )}
                  {visaTypesError && (
                    <div
                      role="alert"
                      className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700"
                    >
                      <p>{visaTypesError}</p>
                      <button
                        type="button"
                        onClick={onRetryVisaTypes}
                        className="mt-2 font-semibold underline"
                      >
                        {t("retry")}
                      </button>
                    </div>
                  )}
                </div>
                {visaClassification && (
                  <div>
                    <label className="block text-sm font-semibold text-slate-700">
                      {t("selectVisaCode")} *
                    </label>
                    <ApplicationVisaTypeDropdown
                      label={t("selectVisaCode")}
                      options={visaProgramsForSelectedType}
                      value={visaTypeId}
                      disabled={Boolean(application) || submitting}
                      onChange={selectVisaType}
                      t={t}
                      loading={false}
                      error=""
                      onRetry={onRetryVisaTypes}
                      loadingMessage={t("loadingVisaPrograms")}
                      retryLabel={t("retry")}
                      emptyMessage={t("noVisaCodesForType")}
                      onOpenChange={(open) => {
                        if (!open) return;
                        setDateOfBirthCalendarOpen(false);
                        setTravelStartCalendarOpen(false);
                        setReturnCalendarOpen(false);
                      }}
                    />
                  </div>
                )}
                {requestsGender && (
                  <fieldset>
                    <legend className="text-sm font-semibold text-slate-700">
                      {t("gender")} *
                    </legend>
                    <div className="mt-2 grid gap-3 sm:grid-cols-2">
                      {[
                        { value: "male", label: t("maleGender"), icon: Mars },
                        {
                          value: "female",
                          label: t("femaleGender"),
                          icon: Venus,
                        },
                      ].map((option) => {
                        const selected = gender === option.value;
                        return (
                          <label
                            key={option.value}
                            className={`flex min-h-[68px] cursor-pointer items-center gap-3 rounded-xl border p-4 text-left transition focus-within:outline focus-within:outline-2 focus-within:outline-teal-600 ${
                              selected
                                ? "border-teal-600 bg-teal-50 ring-2 ring-teal-100"
                                : "border-slate-200 bg-white hover:border-teal-300 hover:bg-teal-50/40"
                            }`}
                          >
                            <input
                              className="sr-only"
                              type="radio"
                              name="applicant-gender"
                              value={option.value}
                              checked={selected}
                              required
                              onChange={() => {
                                setGender(option.value);
                                setError("");
                              }}
                            />
                            <span
                              aria-hidden="true"
                              className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl transition ${
                                selected
                                  ? "bg-teal-100 text-teal-700"
                                  : "bg-slate-100 text-slate-500"
                              }`}
                            >
                              <option.icon size={21} strokeWidth={1.9} />
                            </span>
                            <span className="font-semibold text-slate-900">
                              {option.label}
                            </span>
                            <span
                              aria-hidden="true"
                              className={`ml-auto grid h-5 w-5 place-items-center rounded-full border ${
                                selected
                                  ? "border-teal-600 bg-teal-600"
                                  : "border-slate-300 bg-white"
                              }`}
                            >
                              {selected && (
                                <span className="h-2 w-2 rounded-full bg-white" />
                              )}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </fieldset>
                )}
                {requestsMaritalStatus && (
                  <label className="block text-sm font-medium text-slate-700">
                    {t("maritalStatus")} *
                    <select
                      required
                      aria-label={t("maritalStatus")}
                      className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5"
                      value={maritalStatus}
                      onChange={(event) => {
                        setMaritalStatus(event.target.value);
                        setError("");
                      }}
                    >
                      <option value="">{t("selectAnOption")}</option>
                      <option value="single">{t("maritalSingle")}</option>
                      <option value="married">{t("maritalMarried")}</option>
                    </select>
                  </label>
                )}
                {requestsPreviousTravelHistory && (
                  <label className="block text-sm font-medium text-slate-700">
                    {t("previousTravelHistory")} *
                    <select
                      required
                      aria-label={t("previousTravelHistory")}
                      className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5"
                      value={previousTravelHistory}
                      onChange={(event) => {
                        setPreviousTravelHistory(event.target.value);
                        setError("");
                      }}
                    >
                      <option value="">{t("selectAnOption")}</option>
                      <option value="yes">{t("yes")}</option>
                      <option value="no">{t("no")}</option>
                    </select>
                  </label>
                )}
                {hasUnclassifiedVisaTypes && (
                  <p
                    role="status"
                    className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800"
                  >
                    {t("unclassifiedVisaProgramsHidden")}
                  </p>
                )}
                {visaTypeId && visibleApplicantFields.length > 0 && (
                  <section className="rounded-xl border border-blue-100 bg-blue-50/50 p-4">
                    <h4 className="mb-3 font-semibold text-slate-800">
                      {t("additionalApplicantInformation")}
                    </h4>
                    <div className="grid gap-3 sm:grid-cols-2">
                      {visibleApplicantFields.map((field) => {
                        const validation = field.validation || {};
                        const value = customApplicantData[field.key] ?? "";
                        return (
                          <label
                            key={field.key}
                            className="text-sm font-medium text-slate-700"
                          >
                            {field.label}
                            {field.required ? " *" : ""}
                            {field.inputType === "textarea" ? (
                              <textarea
                                aria-label={field.label}
                                required={field.required}
                                minLength={validation.minLength ?? undefined}
                                maxLength={validation.maxLength ?? undefined}
                                className="mt-1.5 w-full rounded-xl border border-slate-300 px-3 py-2.5"
                                value={value}
                                onChange={(event) =>
                                  updateCustomApplicantField(
                                    field,
                                    event.target.value,
                                  )
                                }
                              />
                            ) : field.inputType === "select" ? (
                              <select
                                aria-label={field.label}
                                required={field.required}
                                className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5"
                                value={value}
                                onChange={(event) =>
                                  updateCustomApplicantField(
                                    field,
                                    event.target.value,
                                  )
                                }
                              >
                                <option value="">{t("selectAnOption")}</option>
                                {(field.options || []).map((option) => (
                                  <option key={option} value={option}>
                                    {option}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <input
                                type={field.inputType}
                                aria-label={field.label}
                                required={field.required}
                                minLength={validation.minLength ?? undefined}
                                maxLength={validation.maxLength ?? undefined}
                                min={
                                  field.inputType === "number"
                                    ? (validation.min ?? undefined)
                                    : undefined
                                }
                                max={
                                  field.inputType === "number"
                                    ? (validation.max ?? undefined)
                                    : undefined
                                }
                                step={
                                  field.inputType === "number"
                                    ? "any"
                                    : undefined
                                }
                                className="mt-1.5 w-full rounded-xl border border-slate-300 px-3 py-2.5"
                                value={value}
                                onChange={(event) =>
                                  updateCustomApplicantField(
                                    field,
                                    event.target.value,
                                  )
                                }
                              />
                            )}
                          </label>
                        );
                      })}
                    </div>
                  </section>
                )}
                {visaTypeId && (
                  <section className="grid gap-4 sm:grid-cols-2">
                    <label className="text-sm font-medium text-slate-700">
                      {t("travelStartDate")}
                      <span className="ml-1 text-xs font-normal text-teal-700">
                        {t("optional")}
                      </span>
                      <div className="relative mt-1.5">
                        <input
                          type="text"
                          inputMode="numeric"
                          maxLength={10}
                          aria-describedby="travel-start-date-format"
                          placeholder={
                            i18n.language === "kh"
                              ? "ថ្ងៃ/ខែ/ឆ្នាំ"
                              : "DD/MM/YYYY"
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-3 pr-12 text-slate-900 outline-none transition focus:border-blue-500 focus:ring-4 focus:ring-blue-100 disabled:bg-slate-50"
                          value={formatDateDigits(
                            normalizeDateDigits(travelStartDateDraft),
                            i18n.language,
                          )}
                          onFocus={() => setTravelStartCalendarOpen(true)}
                          onClick={() => setTravelStartCalendarOpen(true)}
                          onChange={(event) =>
                            updateDateInput(
                              event,
                              i18n.language,
                              setTravelStartDateDraft,
                              setTravelStartDate,
                              setDateInputError,
                              travelStartDateDraft,
                              t("dateComponentsOutOfRange"),
                              t("invalidCalendarDate"),
                            )
                          }
                          onBlur={() => {
                            const date = isoDateFromDigits(
                              normalizeDateDigits(travelStartDateDraft),
                            );
                            if (date) {
                              setTravelStartDate(date);
                              setTravelStartDateDraft(
                                formatDateDigits(
                                  dateDigitsFromIso(date),
                                  i18n.language,
                                ),
                              );
                              setDateInputError("");
                            }
                          }}
                        />
                        <CalendarDatePicker
                          value={travelStartDate}
                          open={travelStartCalendarOpen}
                          onOpenChange={setTravelStartCalendarOpen}
                          confirmSelection
                          locale={i18n.language}
                          label={t("travelStartDate")}
                          monthLabel={calendarLabels.month}
                          yearLabel={calendarLabels.year}
                          previousMonthLabel={calendarLabels.previousMonth}
                          nextMonthLabel={calendarLabels.nextMonth}
                          confirmLabel={calendarLabels.confirm}
                          clearLabel={calendarLabels.clear}
                          onChange={(value) => {
                            setTravelStartDate(value);
                            setTravelStartDateDraft(
                              formatDateDigits(
                                dateDigitsFromIso(value),
                                i18n.language,
                              ),
                            );
                            setDateInputError("");
                          }}
                        />
                      </div>
                      <span
                        id="travel-start-date-format"
                        className="mt-1.5 block text-xs font-normal text-slate-500"
                      >
                        {dateFormatHint}
                      </span>
                    </label>
                    <label className="text-sm font-medium text-slate-700">
                      {t("returnDate")}
                      <span className="ml-1 text-xs font-normal text-teal-700">
                        {t("optional")}
                      </span>
                      <div className="relative mt-1.5">
                        <input
                          type="text"
                          inputMode="numeric"
                          maxLength={10}
                          aria-describedby="return-date-format"
                          placeholder={
                            i18n.language === "kh"
                              ? "ថ្ងៃ/ខែ/ឆ្នាំ"
                              : "DD/MM/YYYY"
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-3 pr-12 text-slate-900 outline-none transition focus:border-blue-500 focus:ring-4 focus:ring-blue-100 disabled:bg-slate-50"
                          value={formatDateDigits(
                            normalizeDateDigits(returnDateDraft),
                            i18n.language,
                          )}
                          onFocus={() => setReturnCalendarOpen(true)}
                          onClick={() => setReturnCalendarOpen(true)}
                          onChange={(event) =>
                            updateDateInput(
                              event,
                              i18n.language,
                              setReturnDateDraft,
                              setReturnDate,
                              setDateInputError,
                              returnDateDraft,
                              t("dateComponentsOutOfRange"),
                              t("invalidCalendarDate"),
                            )
                          }
                          onBlur={() => {
                            const date = isoDateFromDigits(
                              normalizeDateDigits(returnDateDraft),
                            );
                            if (date) {
                              setReturnDate(date);
                              setReturnDateDraft(
                                formatDateDigits(
                                  dateDigitsFromIso(date),
                                  i18n.language,
                                ),
                              );
                              setDateInputError("");
                            }
                          }}
                        />
                        <CalendarDatePicker
                          value={returnDate}
                          open={returnCalendarOpen}
                          onOpenChange={setReturnCalendarOpen}
                          confirmSelection
                          locale={i18n.language}
                          label={t("returnDate")}
                          minDate={travelStartDate || undefined}
                          monthLabel={calendarLabels.month}
                          yearLabel={calendarLabels.year}
                          previousMonthLabel={calendarLabels.previousMonth}
                          nextMonthLabel={calendarLabels.nextMonth}
                          confirmLabel={calendarLabels.confirm}
                          clearLabel={calendarLabels.clear}
                          onChange={(value) => {
                            setReturnDate(value);
                            setReturnDateDraft(
                              formatDateDigits(
                                dateDigitsFromIso(value),
                                i18n.language,
                              ),
                            );
                            setDateInputError("");
                          }}
                        />
                      </div>
                      <span
                        id="return-date-format"
                        className="mt-1.5 block text-xs font-normal text-slate-500"
                      >
                        {dateFormatHint}
                      </span>
                    </label>
                    {dateInputError && (
                      <p
                        role="alert"
                        className="sm:col-span-2 text-sm text-red-600"
                      >
                        {dateInputError}
                      </p>
                    )}
                  </section>
                )}
              </div>
            </section>
          )}

          {activeStep === 2 && (
            <section className="space-y-4 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
              <div className="application-section-heading flex flex-wrap items-center justify-between gap-3">
                <h3 className="font-bold text-teal-950">
                  3. {t("visaDocumentChecklist")}
                </h3>
                <span className="text-sm font-semibold text-blue-700">
                  {documentCountLabel}
                </span>
              </div>
              <div className="space-y-5 p-4 sm:p-5">
                {selectedVisaType && (
                  <p className="text-sm text-slate-500">
                    {selectedVisaType.visaTypeCode} ·{" "}
                    {getCountryDisplayName(selectedVisaType, "en")}
                  </p>
                )}
                <div className="space-y-2">
                  <div className="flex flex-wrap justify-between gap-2 text-sm">
                    <span className="font-semibold text-slate-800">
                      {t("overallDocumentProgress")}
                    </span>
                    <span className="text-slate-600">
                      {t("requiredDocumentsProgress", {
                        completed: documentProgress.uploaded,
                        total: documentProgress.totalApplicable,
                        percent: completion,
                      })}
                    </span>
                  </div>
                  <div
                    className="h-2 overflow-hidden rounded-full bg-slate-100"
                    role="progressbar"
                    aria-valuenow={completion}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label={t("requiredDocumentCompletion")}
                  >
                    <div
                      className="h-full bg-blue-600 transition-all"
                      style={{ width: `${completion}%` }}
                    />
                  </div>
                  <p className="text-sm text-slate-600">
                    {t("requiredDocumentsCompleted", {
                      completed: documentProgress.uploaded,
                      total: documentProgress.totalApplicable,
                      remaining: documentProgress.remainingRequired,
                    })}
                  </p>
                </div>

                {requirementsLoading && (
                  <p className="text-sm text-slate-500">
                    {t("loadingRequirements")}
                  </p>
                )}
                {requirementsError && (
                  <p
                    role="alert"
                    className="rounded-xl bg-red-50 p-3 text-sm text-red-700"
                  >
                    {requirementsError}
                  </p>
                )}
                {!requirementsLoading &&
                  !requirementsError &&
                  requirements.length === 0 && (
                    <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800">
                      {t("noVisaRequirements")}
                    </p>
                  )}

                {!requirementsLoading && !requirementsError && visaTypeId && (
                  <div className="divide-y divide-slate-200">
                    {DOCUMENT_CATEGORY_SECTIONS.map((category) => {
                      const categoryView = getDocumentCategoryView(
                        documentGroups,
                        category.key,
                        selectedEmploymentTypes,
                      );
                      const isEmployment = category.key === "employment";
                      const hasDocuments = isEmployment
                        ? categoryView.subcategories.length > 0
                        : categoryView.requirements.length > 0;

                      if (
                        !hasDocuments &&
                        !(isEmployment && hasApplicableEmploymentRequirements)
                      ) {
                        return null;
                      }

                      return (
                        <section
                          key={category.key}
                          className="space-y-3 py-4 first:pt-0 last:pb-0"
                        >
                          <h4 className="text-base font-semibold text-slate-900">
                            {category.romanNumeral}.{" "}
                            {t(
                              DOCUMENT_CATEGORY_TRANSLATION_KEYS[
                                category.key
                              ] || "documentCategoryOther",
                            )}
                          </h4>
                          {isEmployment ? (
                            <div className="space-y-4">
                              <fieldset className="space-y-2">
                                <legend className="text-sm font-medium text-slate-700">
                                  {t("employmentType")}
                                </legend>
                                <div className="flex flex-wrap gap-x-5 gap-y-2">
                                  {EMPLOYMENT_TYPES.map((type) => {
                                    return (
                                      <label
                                        key={type.key}
                                        className="inline-flex cursor-pointer items-center gap-2 text-sm text-slate-700"
                                      >
                                        <input
                                          type="checkbox"
                                          checked={selectedEmploymentTypes.includes(
                                            type.key,
                                          )}
                                          onChange={(event) =>
                                            handleEmploymentTypeChange(
                                              type.key,
                                              event.target.checked,
                                            )
                                          }
                                          className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                                        />
                                        {t(type.labelKey)}
                                      </label>
                                    );
                                  })}
                                </div>
                                <p className="text-xs text-slate-500">
                                  {t("selectEmploymentTypes")}
                                </p>
                              </fieldset>
                              {!selectedEmploymentTypes.length ? (
                                <p className="text-sm text-slate-500">
                                  {t("selectEmploymentTypeForDocuments")}
                                </p>
                              ) : hasDocuments ? (
                                <div className="space-y-4">
                                  {categoryView.subcategories.map(
                                    (subcategory) => (
                                      <section
                                        key={subcategory.key}
                                        className="space-y-2"
                                      >
                                        <h5 className="text-sm font-medium text-slate-700">
                                          {t(
                                            `employmentSubcategory${subcategory.key[0].toUpperCase()}${subcategory.key.slice(1)}`,
                                          )}
                                        </h5>
                                        <div className="space-y-2">
                                          {subcategory.requirements.map(
                                            renderDocumentRequirement,
                                          )}
                                        </div>
                                        {renderAdditionalDocuments(
                                          subcategory.key,
                                        )}
                                      </section>
                                    ),
                                  )}
                                </div>
                              ) : (
                                <p className="text-sm text-slate-500">
                                  {t("noDocumentsForCategory")}
                                </p>
                              )}
                            </div>
                          ) : categoryView.requirements.length ? (
                            <div className="space-y-2">
                              {categoryView.requirements.map(
                                renderDocumentRequirement,
                              )}
                            </div>
                          ) : (
                            <p className="text-sm text-slate-500">
                              {t("noDocumentsForCategory")}
                            </p>
                          )}
                        </section>
                      );
                    })}
                  </div>
                )}
              </div>
            </section>
          )}

          {activeStep === 3 && (
            <section className="space-y-5 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
              <div className="grid px-4 py-5 sm:px-6">
                <div className="grid gap-6 border-b border-slate-200 py-5 lg:grid-cols-2">
                  <div className="lg:border-r lg:border-slate-200 lg:pr-6">
                    <div className="mb-4 flex items-center justify-between gap-3">
                      <h4 className="font-bold text-slate-900">
                        {t("applicantInformation")}
                      </h4>
                      <button
                        type="button"
                        onClick={() => goToStep(0)}
                        className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-blue-700 shadow-sm hover:border-blue-200 hover:bg-blue-50"
                      >
                        {t("edit")}
                      </button>
                    </div>
                    <dl className="grid gap-x-5 gap-y-3 text-sm sm:grid-cols-2">
                      <div>
                        <dt className="text-xs font-medium text-slate-500">
                          {t("fullNameTitle")}
                        </dt>
                        <dd className="mt-0.5 font-semibold text-slate-800">
                          {applicant.fullName || "—"}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs font-medium text-slate-500">
                          {t("emailTitle")}
                        </dt>
                        <dd className="mt-0.5 break-all text-slate-800">
                          {applicant.email || "—"}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs font-medium text-slate-500">
                          {t("phoneTitle")}
                        </dt>
                        <dd className="mt-0.5 text-slate-800">
                          {applicant.phone || "—"}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs font-medium text-slate-500">
                          {t("nationalityTitle")}
                        </dt>
                        <dd className="mt-0.5 text-slate-800">
                          {nationalityCountries.find(
                            (country) =>
                              country.isoCode === applicant.nationality,
                          )?.displayName ||
                            applicant.nationality ||
                            "—"}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs font-medium text-slate-500">
                          {t("passportNumberTitle")}
                        </dt>
                        <dd className="mt-0.5 text-slate-800">
                          {applicant.passportNumber || "—"}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs font-medium text-slate-500">
                          {t("dateOfBirthTitle")}
                        </dt>
                        <dd className="mt-0.5 text-slate-800">
                          {formatTravelDate(
                            applicant.dateOfBirth,
                            i18n.language,
                          )}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs font-medium text-slate-500">
                          {t("addressTitle")}
                        </dt>
                        <dd className="mt-0.5 text-slate-800">
                          {applicant.address || "—"}
                        </dd>
                      </div>
                      {applicantInformationGroups.personal.map((field) => (
                        <div key={field.key}>
                          <dt className="text-xs font-medium text-slate-500">
                            {field.label}
                          </dt>
                          <dd className="mt-0.5 text-slate-800">
                            {getApplicantFieldValue(field)}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                  <div>
                    <div className="mb-4 flex items-center justify-between gap-3">
                      <h4 className="font-bold text-slate-900">
                        {t("visaAndTravel")}
                      </h4>
                      <button
                        type="button"
                        onClick={() => goToStep(1)}
                        className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-blue-700 shadow-sm hover:border-blue-200 hover:bg-blue-50"
                      >
                        {t("edit")}
                      </button>
                    </div>
                    <dl className="grid gap-x-5 gap-y-3 text-sm sm:grid-cols-2">
                      <div>
                        <dt className="text-xs font-medium text-slate-500">
                          {t("visaType")}
                        </dt>
                        <dd className="mt-0.5 font-semibold text-slate-800">
                          {selectedVisaType?.visaTypeCode || "—"}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs font-medium text-slate-500">
                          {t("country")}
                        </dt>
                        <dd className="mt-0.5 text-slate-800">
                          {selectedVisaType
                            ? getCountryDisplayName(selectedVisaType, "en")
                            : "—"}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs font-medium text-slate-500">
                          {t("visaCategory")}
                        </dt>
                        <dd className="mt-0.5 text-slate-800">
                          {selectedVisaType?.category || "—"}
                        </dd>
                      </div>
                      {requestsGender && (
                        <div>
                          <dt className="text-xs font-medium text-slate-500">
                            {t("gender")}
                          </dt>
                          <dd className="mt-0.5 text-slate-800">
                            {gender === "male"
                              ? t("maleGender")
                              : gender === "female"
                                ? t("femaleGender")
                                : "—"}
                          </dd>
                        </div>
                      )}
                      {requestsMaritalStatus && (
                        <div>
                          <dt className="text-xs font-medium text-slate-500">
                            {t("maritalStatus")}
                          </dt>
                          <dd className="mt-0.5 text-slate-800">
                            {maritalStatus === "single"
                              ? t("maritalSingle")
                              : maritalStatus === "married"
                                ? t("maritalMarried")
                                : "—"}
                          </dd>
                        </div>
                      )}
                      {requestsPreviousTravelHistory && (
                        <div>
                          <dt className="text-xs font-medium text-slate-500">
                            {t("previousTravelHistory")}
                          </dt>
                          <dd className="mt-0.5 text-slate-800">
                            {previousTravelHistory === "yes"
                              ? t("yes")
                              : previousTravelHistory === "no"
                                ? t("no")
                                : "—"}
                          </dd>
                        </div>
                      )}
                      <div>
                        <dt className="text-xs font-medium text-slate-500">
                          {t("travelStartDate")}
                        </dt>
                        <dd className="mt-0.5 text-slate-800">
                          {formatTravelDate(travelStartDate, i18n.language)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs font-medium text-slate-500">
                          {t("returnDate")}
                        </dt>
                        <dd className="mt-0.5 text-slate-800">
                          {formatTravelDate(returnDate, i18n.language)}
                        </dd>
                      </div>
                      {selectedVisaType?.entryType && (
                        <div>
                          <dt className="text-xs font-medium text-slate-500">
                            {t("entryType")}
                          </dt>
                          <dd className="mt-0.5 text-slate-800">
                            {selectedVisaType.entryType}
                          </dd>
                        </div>
                      )}
                      {selectedVisaAllowedStay && (
                        <div>
                          <dt className="text-xs font-medium text-slate-500">
                            {t("allowedStay")}
                          </dt>
                          <dd className="mt-0.5 text-slate-800">
                            {selectedVisaAllowedStay}
                          </dd>
                        </div>
                      )}
                    </dl>
                  </div>
                </div>
                <div className="pt-5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h4 className="font-bold text-slate-900">
                        {t("visaDocumentChecklist")}
                      </h4>
                      <p className="mt-1 text-sm text-slate-500">
                        {documentCountLabel}
                      </p>
                    </div>
                    <span
                      className={`rounded-full px-3 py-1.5 text-xs font-bold ${
                        reviewSummary.documentsComplete
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-amber-100 text-amber-800"
                      }`}
                    >
                      {reviewSummary.completedRequiredCount}/
                      {reviewSummary.requiredCount}{" "}
                      {t("requiredDocumentsReady")}
                    </span>
                  </div>
                  <div className="mt-5 space-y-5">
                    {visibleReviewSections.map((section) => (
                      <section
                        key={section.key}
                        className="space-y-3 rounded-xl border border-slate-200 p-4"
                      >
                        <div className="flex items-center justify-between gap-3">
                          <h5 className="font-semibold text-slate-900">
                            {t(`${section.key}Documents`)}
                          </h5>
                          <button
                            type="button"
                            onClick={() => goToStep(2)}
                            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-50"
                          >
                            {t("edit")}
                          </button>
                        </div>
                        {section.key === "employment" ? (
                          section.subcategories.length ? (
                            section.subcategories.map((subcategory) => {
                              const labelKey =
                                subcategory.key === "company"
                                  ? "companyOwner"
                                  : subcategory.key;
                              return (
                                <div
                                  key={subcategory.key}
                                  className="space-y-2 border-t border-slate-100 pt-3 first:border-0 first:pt-0"
                                >
                                  <h6 className="text-sm font-medium text-slate-700">
                                    {t(labelKey)}
                                  </h6>
                                  {subcategory.items.length ? (
                                    subcategory.items.map(renderReviewDocument)
                                  ) : (
                                    <p className="text-sm text-slate-500">
                                      {t("noDocumentsForCategory")}
                                    </p>
                                  )}
                                </div>
                              );
                            })
                          ) : (
                            <p className="text-sm text-slate-500">
                              {t("noDocumentsForCategory")}
                            </p>
                          )
                        ) : section.items.length ? (
                          section.items.map(renderReviewDocument)
                        ) : (
                          <p className="text-sm text-slate-500">
                            {t("noDocumentsForCategory")}
                          </p>
                        )}
                      </section>
                    ))}
                  </div>
                  {(application?.applicableFinancialInstructions || []).length >
                    0 && (
                    <section className="mt-5 space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-4">
                      <h5 className="font-semibold text-amber-950">
                        {t("financialConditionsAndInstructions")}
                      </h5>
                      {(application.applicableFinancialInstructions || []).map(
                        (item) => (
                          <div
                            key={item.ruleId}
                            className="text-sm text-amber-900"
                          >
                            <p className="font-medium">{item.title}</p>
                            {item.instructions && (
                              <p className="mt-1 whitespace-pre-line">
                                {item.instructions}
                              </p>
                            )}
                          </div>
                        ),
                      )}
                    </section>
                  )}
                  <section className="mt-5 space-y-3 rounded-xl border border-blue-100 bg-blue-50/40 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <h5 className="font-semibold text-slate-900">
                        {t("verificationSummary")}
                      </h5>
                      <span className="text-sm font-medium text-slate-700">
                        {reviewSummary.completedRequiredCount}/
                        {reviewSummary.requiredCount}{" "}
                        {t("requiredDocumentsReady")}
                      </span>
                    </div>
                    {!reviewSummary.documentsComplete && (
                      <div
                        role="status"
                        className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950"
                      >
                        <p className="font-semibold">
                          {t("missingRequiredDocuments")}
                        </p>
                        <ul className="list-inside list-disc text-amber-900">
                          {reviewSummary.missingRequiredItems.map((item) => (
                            <li key={item.key}>{item.documentName}</li>
                          ))}
                        </ul>
                        <button
                          type="button"
                          onClick={() => goToStep(2)}
                          className="font-semibold underline"
                        >
                          {t("editDocuments")}
                        </button>
                      </div>
                    )}
                  </section>
                </div>
              </div>
              {application?.status === "SUBMITTED" && (
                <VerificationResultPanel
                  verifying={reviewVerifying}
                  verificationResult={reviewVerificationResult}
                  applicableRequirements={applicableRequirements}
                  applicationId={application?._id}
                  onViewReport={onViewReport}
                  onViewDocument={onViewDocument}
                />
              )}
              {reviewJobStatus && (
                <div
                  role={reviewJobStatus === "FAILED" ? "alert" : "status"}
                  className={`rounded-xl p-4 text-sm ${
                    reviewJobStatus === "FAILED"
                      ? "bg-amber-50 text-amber-900"
                      : "bg-blue-50 text-blue-900"
                  }`}
                >
                  <p className="font-semibold">
                    Verification job: {reviewJobStatus.replaceAll("_", " ")}
                  </p>
                  {reviewProgress && (
                    <p className="mt-1">
                      {reviewProgress.stage?.replaceAll("_", " ") || ""}
                      {Number.isFinite(Number(reviewProgress.percent))
                        ? ` · ${Number(reviewProgress.percent)}%`
                        : ""}
                    </p>
                  )}
                  {application?.verificationError && (
                    <p className="mt-1">{application.verificationError}</p>
                  )}
                </div>
              )}
            </section>
          )}

          {previewDocument && (
            <div
              className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 p-3 sm:p-6"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) {
                  setPreviewDocument(null);
                }
              }}
            >
              <section
                role="dialog"
                aria-modal="true"
                aria-labelledby="document-preview-title"
                className="max-h-[94vh] w-full max-w-5xl overflow-y-auto rounded-2xl bg-white shadow-2xl"
              >
                <header className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3">
                  <h3
                    id="document-preview-title"
                    className="min-w-0 truncate font-semibold text-slate-900"
                  >
                    {previewDocument.file?.name ||
                      previewDocument.document?.fileName ||
                      t("documentReview")}
                  </h3>
                  <button
                    type="button"
                    aria-label={t("closePreview")}
                    onClick={() => setPreviewDocument(null)}
                    className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-100"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </header>
                <div className="p-3 sm:p-5">
                  <InlineDocumentPreview
                    key={
                      previewDocument.document?._id ||
                      previewDocument.file?.name ||
                      "document-preview"
                    }
                    document={previewDocument.document}
                    file={previewDocument.file}
                    api={api}
                  />
                </div>
              </section>
            </div>
          )}

          {error && (
            <p
              role="alert"
              className="mt-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700"
            >
              {error}
            </p>
          )}
          {notice && (
            <p
              role="status"
              className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800"
            >
              {notice}
            </p>
          )}
          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={() => goToStep(Math.max(0, activeStep - 1))}
              disabled={
                activeStep === 0 ||
                creatingDraft ||
                submitting ||
                activeUploadCount > 0
              }
              className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:invisible"
            >
              {t("back")}
            </button>
            <div className="flex flex-wrap items-center justify-end gap-3">
              {application && (
                <button
                  type="button"
                  onClick={reset}
                  disabled={
                    creatingDraft ||
                    submitting ||
                    reviewVerifying ||
                    activeUploadCount > 0
                  }
                  className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700"
                >
                  {t("startAnotherApplication")}
                </button>
              )}
              {activeStep === 2 && hasFailedUploads && (
                <button
                  type="button"
                  onClick={() => void retryPendingUploads()}
                  disabled={
                    creatingDraft || submitting || activeUploadCount > 0
                  }
                  className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-2.5 font-semibold text-amber-900 disabled:opacity-50"
                >
                  {t("retryFailedUploads")}
                </button>
              )}
              {activeStep < steps.length - 1 && (
                <button
                  type="button"
                  onClick={() => goToStep(activeStep + 1)}
                  disabled={
                    creatingDraft || submitting || activeUploadCount > 0
                  }
                  className="rounded-lg bg-teal-700 px-5 py-2.5 font-semibold text-white shadow-sm transition hover:bg-teal-800 focus:outline-none focus:ring-4 focus:ring-teal-200"
                >
                  {activeStep === 2 ? (
                    t("continueToReviewAndVerify")
                  ) : (
                    <>
                      {t("continue")} <span aria-hidden="true">→</span>
                    </>
                  )}
                </button>
              )}
              {activeStep === steps.length - 1 &&
                application?.status !== "SUBMITTED" && (
                  <button
                    type="button"
                    onClick={() => void submitApplication()}
                    disabled={
                      submitting ||
                      creatingDraft ||
                      activeUploadCount > 0 ||
                      requirementsLoading ||
                      Boolean(requirementsError)
                    }
                    className="rounded-lg bg-emerald-600 px-5 py-2.5 font-semibold text-white shadow-sm transition hover:bg-emerald-700 focus:outline-none focus:ring-4 focus:ring-emerald-200 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {submitting
                      ? t("submittingApplication")
                      : t("submitApplication")}
                  </button>
                )}
            </div>
          </div>
        </div>
      </div>
    </form>
  );
}
