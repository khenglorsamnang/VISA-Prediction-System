import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleAlert,
  Copy,
  Ellipsis,
  FileCheck2,
  FileText,
  Filter,
  Globe2,
  History,
  Info,
  ListFilter,
  Pencil,
  Plus,
  Search,
  ShieldCheck,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { api } from "./pageUtils";
import { useTranslation } from "react-i18next";
import {
  DOCUMENT_CATEGORY_SECTIONS,
  EMPLOYMENT_DOCUMENT_SUBCATEGORIES,
  getRequirementClassification,
} from "../components/requirementSelection.js";
import {
  createRequirementDraft,
  createRequirementDraftState,
  requirementDraftReducer,
} from "../utils/requirementDrafts.js";
import {
  filterCountryOptions,
  getCountryDisplayName,
  getVisaDestinationFilterOptions,
  getVisaDestinationForCountryId,
  getVisaDestinationOptions,
  resolveVisaCodeCountrySelection,
  visaMatchesDestination,
} from "./countryDropdownUtils.js";
import {
  applyVisaCodeInputToConfiguration,
  applyVisaCodeToConfiguration,
  DISCRETIONARY_DURATION_LABEL,
  DISCRETIONARY_DURATION_TYPE,
  durationCode,
  extractVisaCodeCountryCode,
  findVisaCodeCountry,
  generateSuggestedVisaCode,
  getVisaCodeConfigurationMismatch,
  getVisaPurposeFromCode,
  getVisaCodeValidationError,
  normalizeVisaFormat,
  parseVisaCodeConfiguration,
  replaceVisaCodeCountryPrefix,
} from "../utils/visaCode.js";
import { VISA_TYPE_OPTIONS, isVisaType } from "../utils/visaTypes.js";
import { countryFlagAsset } from "../utils/countryFlags.js";
import "./RequirementsPage.css";

const EMPTY_VISA = {
  visaTypeCode: "",
  countryId: "",
  destination: "",
  visa_type: "",
  category: "Tourist",
  entryType: "Single",
  durationType: "FIXED",
  validity: "90 Days",
  allowedStayType: "FIXED",
  allowedStayValue: 15,
  allowedStayUnit: "D",
  allowedStayCode: "15D",
  allowedStayMonths: "",
  allowedStayDays: "15",
  visaFormat: "S",
  visaClass: "S",
  applicantNationality: "KHM",
  additionalNotes: "",
  applicantFieldConfiguration: [],
};

const EMPTY_REQUIREMENT = {
  name: "",
  required: true,
  conditional: false,
  weight: "",
  category: "",
  employmentSubcategory: "",
  documentType: "OTHER_SUPPORTING_DOCUMENTS",
  maxFiles: 3,
  documentConfiguration: {},
  applicabilityConditions: {},
  description: "",
  acceptedFormats: "pdf,jpg,jpeg,png",
  maxFileSize: 10485760,
  displayOrder: 0,
  allowMultiple: false,
  status: "ACTIVE",
};

const DOCUMENT_TYPES = [
  ["PASSPORT", "Passport"],
  ["PHOTO", "Photo"],
  ["NATIONAL_ID", "National ID"],
  ["BANK_STATEMENT", "Bank Statement"],
  ["FIXED_DEPOSIT", "Fixed Deposit"],
  ["EMPLOYMENT_CERTIFICATE", "Employment Certificate"],
  ["BUSINESS_DOCUMENTS", "Business Documents"],
  ["TRAVEL_ITINERARY", "Travel Itinerary"],
  ["ACCOMMODATION", "Accommodation"],
  ["OTHER_SUPPORTING_DOCUMENTS", "Other Supporting Documents"],
];

const documentTypeFromName = (item) => {
  const identity = `${item.code || ""} ${item.name || ""}`.toLowerCase();
  if (/bank.?statement/.test(identity)) return "BANK_STATEMENT";
  if (/fixed.?deposit/.test(identity)) return "FIXED_DEPOSIT";
  if (/passport/.test(identity)) return "PASSPORT";
  if (/photo|photograph/.test(identity)) return "PHOTO";
  if (/national.?id|identity.?card/.test(identity)) return "NATIONAL_ID";
  if (/employment/.test(identity)) return "EMPLOYMENT_CERTIFICATE";
  if (/business/.test(identity)) return "BUSINESS_DOCUMENTS";
  if (/itinerary|flight.?booking/.test(identity)) return "TRAVEL_ITINERARY";
  if (/accommodation|hotel/.test(identity)) return "ACCOMMODATION";
  return "";
};

const inferDocumentType = (item) => {
  const inferredType = documentTypeFromName(item);
  if (inferredType) return inferredType;
  if (item.documentType) return item.documentType;
  return "OTHER_SUPPORTING_DOCUMENTS";
};

const POINTS_VALIDATION_MESSAGE = "Points must be between 0 and 100.";
const VISA_CODE_SEGMENT_ERROR_KEYS = Object.freeze({
  travelPurpose: "visaCodeInvalidPurpose",
  entryType: "visaCodeInvalidEntryType",
  visaDuration: "visaCodeInvalidDuration",
  allowedStay: "visaCodeInvalidStay",
  visaFormat: "visaCodeInvalidFormat",
  nationality: "visaCodeInvalidNationality",
  codeFormat: "visaCodeInvalidStructure",
});
const displayVisaCode = (visa) => {
  const options = visa.category ? { purposes: [visa.category] } : {};
  return (
    parseVisaCodeConfiguration(visa.visaTypeCode, options)?.canonicalCode ||
    visa.visaTypeCode
  );
};

const isValidPoints = (value) =>
  String(value).trim() !== "" &&
  Number.isFinite(Number(value)) &&
  Number(value) >= 0 &&
  Number(value) <= 100;

const PAGE_SIZE = 8;
const formatDate = (value, language) =>
  value
    ? new Intl.DateTimeFormat(language === "kh" ? "km-KH" : "en-US", {
        year: "numeric",
        month: "short",
        day: "numeric",
      }).format(new Date(value))
    : language === "kh"
      ? "មិនមានកំណត់ត្រា"
      : "Not recorded";
const isEmbassyDetermined = (value) => {
  const normalized = String(value || "")
    .trim()
    .toUpperCase();
  return (
    normalized === "DIS" ||
    normalized === DISCRETIONARY_DURATION_TYPE ||
    normalized === DISCRETIONARY_DURATION_LABEL.toUpperCase()
  );
};
const translateDuration = (value, t) => {
  if (isEmbassyDetermined(value)) return translateEmbassyValue(t);
  const match = String(value || "").match(/^(\d+)\s+(Days?|Years?)$/i);
  if (!match) return value;
  const isYear = match[2].toLowerCase().startsWith("y");
  const key = `${match[1]}${isYear ? (Number(match[1]) === 1 ? "Year" : "Years") : "Days"}`;
  return t(key, { defaultValue: value });
};
const translateVisaDuration = (visa, t, purposes = []) => {
  const parsed = parseVisaCodeConfiguration(visa.visaTypeCode, { purposes });
  const value = parsed?.complete
    ? parsed.validity
    : visa.validity || parsed?.validity;
  return translateDuration(value, t);
};
const translateEmbassyValue = (t) =>
  t("embassyDeterminedDuration", {
    defaultValue: DISCRETIONARY_DURATION_LABEL,
  });
const translateEntryType = (entryType, visaCode, t, purposes = []) => {
  const parsed = parseVisaCodeConfiguration(visaCode, { purposes });
  const value = parsed?.complete
    ? parsed.entryType
    : entryType || parsed?.entryType;
  if (isEmbassyDetermined(value)) {
    return translateEmbassyValue(t);
  }
  return value ? `${t(value.toLowerCase())} ${t("entryLabel")}` : "—";
};
const visaPurposeFromCode = (visa, purposes) => {
  const parsed = parseVisaCodeConfiguration(visa.visaTypeCode, { purposes });
  return parsed?.complete
    ? getVisaPurposeFromCode(parsed.purposeCode, purposes) || visa.category
    : visa.category;
};
const translateVisaPurpose = (visa, purposes, t) => {
  const purpose = visaPurposeFromCode(visa, purposes);
  if (!purpose) return "—";
  const parsed = parseVisaCodeConfiguration(visa.visaTypeCode, { purposes });
  const translatedPurpose = t(purpose.toLowerCase(), { defaultValue: purpose });
  return parsed?.purposeSubCode
    ? `${translatedPurpose} (${parsed.purposeSubCode})`
    : translatedPurpose;
};
const translateVisaFormat = (visa, t, purposes = []) => {
  const parsed = parseVisaCodeConfiguration(visa.visaTypeCode, { purposes });
  const format = parsed?.complete
    ? parsed.visaFormat
    : visa.visaFormat || visa.visaClass;
  return format
    ? t(String(format).toUpperCase() === "E" ? "electronicVisa" : "stickerVisa")
    : "—";
};
const translateAllowedStay = (visa, t, purposes = []) => {
  const parsed = parseVisaCodeConfiguration(visa.visaTypeCode, { purposes });
  const parsedStayType = parsed?.allowedStayType;
  const stayType = parsed?.complete
    ? parsedStayType
    : visa.allowedStayType || parsedStayType;
  if (isEmbassyDetermined(stayType)) {
    return translateEmbassyValue(t);
  }
  const stay = parsed?.complete ? parsed : visa;
  const stayCode = stay.allowedStayCode || parsed?.allowedStayCode;
  const codeMatch = /^(\d+)([DMY])$/i.exec(String(stayCode || "").trim());
  const stayValue = stay.allowedStayValue ?? codeMatch?.[1];
  const stayUnit = String(
    stay.allowedStayUnit || codeMatch?.[2] || "",
  ).toUpperCase();
  if (stayValue != null && stayUnit) {
    const unitKey =
      stayUnit === "D"
        ? "days"
        : stayUnit === "M"
          ? "months"
          : Number(stayValue) === 1
            ? "year"
            : "years";
    return `${stayValue} ${t(unitKey)}`;
  }
  const months = parsed?.complete
    ? parsed.allowedStayMonths
    : (visa.allowedStayMonths ?? parsed?.allowedStayMonths);
  if (months != null && months !== "") {
    return `${months} ${t("months")}`;
  }
  const days = parsed?.complete
    ? parsed.allowedStayDays
    : (visa.allowedStayDays ?? parsed?.allowedStayDays);
  return days == null || days === "" ? "—" : `${days} ${t("days")}`;
};
const CAMBODIA_FLAG = countryFlagAsset("KH");
function Toast({ message, type, onClose }) {
  const { t } = useTranslation();
  useEffect(() => {
    const timer = window.setTimeout(onClose, 4500);
    return () => window.clearTimeout(timer);
  }, [message, onClose]);
  return (
    <div
      className={`vreq-toast vreq-toast-${type}`}
      role={type === "error" ? "alert" : "status"}
    >
      {type === "error" ? <CircleAlert size={18} /> : <Check size={18} />}
      <span>{message}</span>
      <button
        type="button"
        aria-label={t("dismissNotification")}
        onClick={onClose}
      >
        <X size={16} />
      </button>
    </div>
  );
}

function Field({ label, children, className = "" }) {
  return (
    <label className={`vreq-field ${className}`}>
      <span>{label}</span>
      {children}
    </label>
  );
}

function RequirementEditor({
  item,
  index,
  expanded,
  cardRef,
  nameInputRef,
  onFocus,
  onChange,
  onExpandedChange,
  onRemove,
  canRemove,
  showApplicabilityConditions,
}) {
  const { t } = useTranslation();
  const configuration = item.documentConfiguration || {};
  const applicabilityConditions = item.applicabilityConditions || {};
  const isCollapsed = !expanded;
  const changeName = (name) => {
    const detectedType = documentTypeFromName({ ...item, name });
    const currentType = inferDocumentType(item);
    const nextType = detectedType || currentType;
    onChange({
      ...item,
      name,
      ...(detectedType ? { documentType: detectedType } : {}),
      ...(nextType !== currentType ? { documentConfiguration: {} } : {}),
    });
  };
  const category = DOCUMENT_CATEGORY_SECTIONS.find(
    (option) => option.key === item.category,
  );
  const employmentSubcategory = EMPLOYMENT_DOCUMENT_SUBCATEGORIES.find(
    (option) => option.key === item.employmentSubcategory,
  );
  const updateApplicabilityCondition = (field, value) => {
    const nextConditions = { ...applicabilityConditions };
    if (value === "") {
      delete nextConditions[field];
    } else {
      nextConditions[field] = value;
    }
    onChange({ ...item, applicabilityConditions: nextConditions });
  };

  return (
    <article
      ref={cardRef}
      className="vreq-requirement-editor"
      onFocusCapture={onFocus}
    >
      <div className="vreq-requirement-number">
        {String(index + 1).padStart(2, "0")}
      </div>
      <fieldset
        className="vreq-requirement-fields vreq-requirement-fields-simple"
        disabled={isCollapsed}
        hidden={isCollapsed}
      >
        <Field label={t("requirementName")}>
          <div className="vreq-input-icon">
            <FileText size={16} aria-hidden="true" />
            <input
              ref={nameInputRef}
              type="text"
              required
              maxLength={120}
              aria-label={t("requirementName")}
              value={item.name}
              placeholder={t("validPassportPlaceholder")}
              onChange={(event) => {
                onExpandedChange(true);
                changeName(event.target.value);
              }}
            />
          </div>
        </Field>
        <Field label={t("points")}>
          <div className="vreq-input-icon">
            <Star size={16} aria-hidden="true" />
            <input
              type="number"
              min="0"
              max="100"
              step="0.01"
              required
              aria-label={t("points")}
              value={item.weight}
              onChange={(event) => {
                const value = event.target.value;
                onChange({
                  ...item,
                  weight:
                    value === ""
                      ? ""
                      : String(Math.min(100, Math.max(0, Number(value)))),
                });
              }}
            />
          </div>
        </Field>
        <div className="vreq-requirement-card-actions">
          <button
            type="button"
            className="vreq-icon-button"
            aria-expanded="true"
            aria-label={`Collapse ${item.name || t("requirementName")}`}
            onClick={() => onExpandedChange(false)}
          >
            <ChevronUp size={16} aria-hidden="true" />
          </button>
          {canRemove && (
            <button
              type="button"
              className="vreq-icon-button vreq-remove-requirement"
              aria-label={`${t("remove")} ${item.name || t("requirementName")}`}
              onClick={onRemove}
            >
              <Trash2 size={16} />
            </button>
          )}
        </div>
      </fieldset>
      <fieldset
        className="vreq-requirement-details"
        disabled={isCollapsed}
        hidden={isCollapsed}
      >
        <Field label={t("reqDocumentSection")}>
          <select
            required
            value={category?.key || ""}
            onChange={(event) => {
              const nextCategory = event.target.value;
              onChange({
                ...item,
                category: nextCategory,
                employmentSubcategory:
                  nextCategory === "employment"
                    ? item.employmentSubcategory || ""
                    : "",
              });
            }}
          >
            <option value="">{t("reqSelectDocumentSection")}</option>
            {DOCUMENT_CATEGORY_SECTIONS.map((option) => (
              <option key={option.key} value={option.key}>
                {t(
                  `documentCategory${option.key[0].toUpperCase()}${option.key.slice(1)}`,
                )}
              </option>
            ))}
          </select>
        </Field>
        {item.category === "employment" && (
          <Field label={t("reqEmploymentSubcategory")}>
            <select
              required
              value={item.employmentSubcategory || ""}
              onChange={(event) =>
                onChange({
                  ...item,
                  employmentSubcategory: event.target.value,
                })
              }
            >
              <option value="">{t("reqSelectEmploymentSubcategory")}</option>
              {EMPLOYMENT_DOCUMENT_SUBCATEGORIES.map((subcategory) => (
                <option key={subcategory.key} value={subcategory.key}>
                  {t(
                    `employmentSubcategory${subcategory.key[0].toUpperCase()}${subcategory.key.slice(1)}`,
                  )}
                </option>
              ))}
            </select>
          </Field>
        )}
        {inferDocumentType(item) === "BANK_STATEMENT" && (
          <>
            <Field label={t("reqDocumentCategoryType")}>
              <select value="BANK_STATEMENT" disabled>
                <option value="BANK_STATEMENT">{t("reqBankStatement")}</option>
              </select>
            </Field>
            <Field label={t("reqMaximumBankFiles")}>
              <input
                type="number"
                min="1"
                max="3"
                step="1"
                required
                value={item.maxFiles ?? 3}
                onChange={(event) =>
                  onChange({
                    ...item,
                    maxFiles:
                      event.target.value === ""
                        ? ""
                        : Number(event.target.value),
                  })
                }
              />
            </Field>
            <Field label="Minimum Balance (USD)">
              <input
                type="number"
                min="0"
                step="0.01"
                required
                value={configuration.minimumBalanceUsd ?? ""}
                onChange={(event) =>
                  onChange({
                    ...item,
                    documentConfiguration: {
                      ...configuration,
                      minimumBalanceUsd: event.target.value,
                    },
                  })
                }
              />
            </Field>
            <section
              className="vreq-transaction-review-thresholds"
              aria-label={t("reqTransactionReviewThresholds")}
            >
              <div>
                <h4>{t("reqTransactionReviewThresholds")}</h4>
                <p>{t("reqTransactionReviewHelp")}</p>
              </div>
              <div className="vreq-transaction-review-threshold-fields">
                <Field label={t("reqMoneyInThreshold")}>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={configuration.moneyInThresholdUsd ?? ""}
                    onChange={(event) =>
                      onChange({
                        ...item,
                        documentConfiguration: {
                          ...configuration,
                          moneyInThresholdUsd: event.target.value,
                        },
                      })
                    }
                  />
                </Field>
                <Field label={t("reqMoneyOutThreshold")}>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={configuration.moneyOutThresholdUsd ?? ""}
                    onChange={(event) =>
                      onChange({
                        ...item,
                        documentConfiguration: {
                          ...configuration,
                          moneyOutThresholdUsd: event.target.value,
                        },
                      })
                    }
                  />
                </Field>
                <Field label={t("reqLowBalanceThreshold")}>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={configuration.lowBalanceThresholdUsd ?? ""}
                    onChange={(event) =>
                      onChange({
                        ...item,
                        documentConfiguration: {
                          ...configuration,
                          lowBalanceThresholdUsd: event.target.value,
                        },
                      })
                    }
                  />
                </Field>
              </div>
            </section>
          </>
        )}
        {inferDocumentType(item) === "FIXED_DEPOSIT" && (
          <Field label={t("reqMinimumDepositAmountUsd")}>
            <input
              type="number"
              min="0"
              step="0.01"
              required
              value={configuration.minimumDepositAmountUsd ?? ""}
              onChange={(event) =>
                onChange({
                  ...item,
                  documentConfiguration: {
                    ...configuration,
                    minimumDepositAmountUsd: event.target.value,
                  },
                })
              }
            />
          </Field>
        )}
        {showApplicabilityConditions && (
          <section
            className="vreq-applicability-conditions"
            aria-label={t("documentApplicability")}
          >
            <div>
              <h4>{t("documentApplicability")}</h4>
              <p>{t("documentApplicabilityDescription")}</p>
            </div>
            <Field label={t("gender")}>
              <select
                value={applicabilityConditions.gender || ""}
                onChange={(event) =>
                  updateApplicabilityCondition("gender", event.target.value)
                }
              >
                <option value="">{t("allApplicants")}</option>
                <option value="male">{t("maleGender")}</option>
                <option value="female">{t("femaleGender")}</option>
              </select>
            </Field>
            <Field label={t("maritalStatus")}>
              <select
                value={applicabilityConditions.maritalStatus || ""}
                onChange={(event) =>
                  updateApplicabilityCondition(
                    "maritalStatus",
                    event.target.value,
                  )
                }
              >
                <option value="">{t("allApplicants")}</option>
                <option value="single">{t("maritalSingle")}</option>
                <option value="married">{t("maritalMarried")}</option>
              </select>
            </Field>
            <Field label={t("previousTravelHistory")}>
              <select
                value={applicabilityConditions.previousTravelHistory || ""}
                onChange={(event) =>
                  updateApplicabilityCondition(
                    "previousTravelHistory",
                    event.target.value,
                  )
                }
              >
                <option value="">{t("allApplicants")}</option>
                <option value="yes">{t("yes")}</option>
                <option value="no">{t("no")}</option>
              </select>
            </Field>
          </section>
        )}
        <Field label="Requirement status">
          <select
            value={item.status || "ACTIVE"}
            onChange={(event) =>
              onChange({ ...item, status: event.target.value })
            }
          >
            <option value="ACTIVE">{t("reqActive")}</option>
            <option value="INACTIVE">{t("reqInactive")}</option>
          </select>
        </Field>
        <Field label="Requirement type">
          <select
            value={item.required ? "required" : "optional"}
            onChange={(event) => {
              const required = event.target.value === "required";
              onChange({
                ...item,
                required,
                requiredForFinalAssessment: required,
              });
            }}
          >
            <option value="required">{t("reqRequired")}</option>
            <option value="optional">{t("reqOptional")}</option>
          </select>
        </Field>
      </fieldset>
      {isCollapsed && (
        <button
          type="button"
          className="vreq-requirement-collapsed"
          aria-expanded="false"
          onClick={() => onExpandedChange(true)}
        >
          <span className="vreq-requirement-collapsed-name">
            {item.name || t("requirementName")}
          </span>
          <span className="vreq-requirement-collapsed-section">
            {category
              ? t(
                  `documentCategory${category.key[0].toUpperCase()}${category.key.slice(1)}`,
                )
              : t("reqNoSectionSelected")}
            {item.category === "employment" && employmentSubcategory
              ? ` · ${t(`employmentSubcategory${employmentSubcategory.key[0].toUpperCase()}${employmentSubcategory.key.slice(1)}`)}`
              : ""}
          </span>
          <span className="vreq-requirement-collapsed-points">
            {item.weight || "0"} {t("points")}
          </span>
          <ChevronDown size={16} aria-hidden="true" />
        </button>
      )}
    </article>
  );
}

function VisaFilterDropdown({ icon: Icon, label, value, options, onChange }) {
  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef(null);
  const triggerRef = useRef(null);
  const optionRefs = useRef([]);
  const menuId = useId();
  const selectedOption =
    options.find((option) => option.value === value) || options[0];

  useEffect(() => {
    if (!isOpen) return undefined;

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

  const focusOption = (index) => {
    window.requestAnimationFrame(() => optionRefs.current[index]?.focus());
  };

  const handleTriggerKeyDown = (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    setIsOpen(true);
    focusOption(event.key === "ArrowDown" ? 0 : options.length - 1);
  };

  const handleOptionKeyDown = (event, index) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const direction = event.key === "ArrowDown" ? 1 : -1;
    const nextIndex = (index + direction + options.length) % options.length;
    focusOption(nextIndex);
  };

  return (
    <div
      className={`vreq-filter-dropdown${isOpen ? " is-open" : ""}`}
      ref={dropdownRef}
    >
      <Icon
        className="vreq-filter-dropdown-icon"
        size={15}
        aria-hidden="true"
      />
      <button
        ref={triggerRef}
        type="button"
        className="vreq-filter-trigger"
        aria-label={`${label}: ${selectedOption.label}`}
        aria-expanded={isOpen}
        aria-controls={menuId}
        onClick={() => setIsOpen((current) => !current)}
        onKeyDown={handleTriggerKeyDown}
      >
        <span className="vreq-filter-selection">
          {selectedOption.icon}
          <span>{selectedOption.label}</span>
        </span>
        <ChevronDown
          className="vreq-filter-chevron"
          size={14}
          aria-hidden="true"
        />
      </button>
      {isOpen && (
        <div
          id={menuId}
          className="vreq-filter-menu"
          role="group"
          aria-label={label}
        >
          {options.map((option, index) => (
            <button
              key={option.value || "all"}
              ref={(element) => {
                optionRefs.current[index] = element;
              }}
              type="button"
              className="vreq-filter-option"
              aria-pressed={option.value === value}
              onClick={() => {
                onChange(option.value);
                setIsOpen(false);
                triggerRef.current?.focus();
              }}
              onKeyDown={(event) => handleOptionKeyDown(event, index)}
            >
              <span className="vreq-filter-option-content">
                {option.icon}
                <span>{option.label}</span>
              </span>
              {option.value === value && <Check size={15} aria-hidden="true" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function VisaClassificationBadge({ visaType, t }) {
  if (!isVisaType(visaType)) {
    return (
      <span className="vreq-visa-classification is-unclassified">
        <CircleAlert size={14} aria-hidden="true" />
        {t("classificationRequired")}
      </span>
    );
  }

  const isKhmer = visaType === "KHMER_VISA";
  return (
    <span
      className={`vreq-visa-classification ${isKhmer ? "is-khmer" : "is-foreign"}`}
    >
      {isKhmer ? (
        <img
          className="vreq-country-flag"
          src={CAMBODIA_FLAG}
          alt=""
          aria-hidden="true"
          draggable="false"
        />
      ) : (
        <span aria-hidden="true">🌐</span>
      )}
      {t(isKhmer ? "khmerVisa" : "foreignVisa")}
    </span>
  );
}

function CountryDropdown({
  countries,
  visaType,
  language,
  value,
  onChange,
  label,
  placeholder,
  disabled = false,
  triggerRef,
}) {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [searchQuery, setSearchQuery] = useState("");
  const dropdownRef = useRef(null);
  const searchInputRef = useRef(null);
  const optionRefs = useRef([]);
  const listboxId = useId();
  const options = useMemo(
    () =>
      getVisaDestinationOptions(countries, visaType, language).map(
        (country) => ({
          ...country,
          flagSrc: countryFlagAsset(country),
        }),
      ),
    [countries, language, visaType],
  );
  const filteredOptions = useMemo(() => {
    return filterCountryOptions(options, searchQuery, language);
  }, [language, options, searchQuery]);
  const selectedCountry = options.find(
    (country) => String(country._id) === String(value),
  );

  useEffect(() => {
    if (!isOpen) return undefined;

    const closeOnOutsideInteraction = (event) => {
      if (!dropdownRef.current?.contains(event.target)) {
        setIsOpen(false);
        setSearchQuery("");
      }
    };

    document.addEventListener("pointerdown", closeOnOutsideInteraction);
    document.addEventListener("focusin", closeOnOutsideInteraction);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsideInteraction);
      document.removeEventListener("focusin", closeOnOutsideInteraction);
    };
  }, [isOpen]);

  const focusOption = (index) => {
    if (!filteredOptions.length) return;
    const nextIndex = (index + filteredOptions.length) % filteredOptions.length;
    setActiveIndex(nextIndex);
    window.requestAnimationFrame(() => optionRefs.current[nextIndex]?.focus());
  };

  const openDropdown = (index) => {
    if (disabled || !options.length) return;
    const nextIndex = (index + options.length) % options.length;
    setSearchQuery("");
    setActiveIndex(nextIndex);
    setIsOpen(true);
    window.requestAnimationFrame(() => searchInputRef.current?.focus());
  };

  const handleTriggerKeyDown = (event) => {
    if (event.key === "Escape" && isOpen) {
      event.preventDefault();
      setIsOpen(false);
      setSearchQuery("");
      triggerRef.current?.focus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const selectedIndex = options.findIndex(
        (country) => String(country._id) === String(value),
      );
      openDropdown(
        selectedIndex >= 0
          ? selectedIndex + (event.key === "ArrowDown" ? 1 : -1)
          : event.key === "ArrowDown"
            ? 0
            : options.length - 1,
      );
    }
  };

  const handleSearchKeyDown = (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      focusOption(activeIndex + (event.key === "ArrowDown" ? 0 : -1));
    } else if (event.key === "Enter" && filteredOptions[activeIndex]) {
      event.preventDefault();
      selectCountry(filteredOptions[activeIndex]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      setIsOpen(false);
      setSearchQuery("");
      triggerRef.current?.focus();
    } else if (event.key === "Tab") {
      setIsOpen(false);
      setSearchQuery("");
    }
  };

  const handleOptionKeyDown = (event, index) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      focusOption(index + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      focusOption(index - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      focusOption(0);
    } else if (event.key === "End") {
      event.preventDefault();
      focusOption(filteredOptions.length - 1);
    } else if (event.key === "Escape") {
      event.preventDefault();
      setIsOpen(false);
      setSearchQuery("");
      triggerRef.current?.focus();
    } else if (event.key === "Tab") {
      setIsOpen(false);
      setSearchQuery("");
    }
  };

  const selectCountry = (country) => {
    onChange(country._id);
    setIsOpen(false);
    setSearchQuery("");
    triggerRef.current?.focus();
  };

  const renderCountry = (country) => (
    <span className="vreq-country-option-content">
      {country.flagSrc ? (
        <img
          className="vreq-country-flag"
          src={country.flagSrc}
          alt=""
          aria-hidden="true"
          draggable="false"
        />
      ) : (
        <Globe2
          className="vreq-country-flag-fallback"
          size={18}
          aria-hidden="true"
        />
      )}
      <span className="vreq-country-name">{country.displayName}</span>
    </span>
  );

  return (
    <div
      className={`vreq-country-select${isOpen ? " is-open" : ""}`}
      ref={dropdownRef}
    >
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        className="vreq-country-select-trigger"
        aria-label={`${label}: ${
          selectedCountry ? selectedCountry.displayName : placeholder
        }`}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={listboxId}
        aria-required="true"
        onClick={() => {
          if (isOpen) {
            setIsOpen(false);
            setSearchQuery("");
          } else {
            const selectedIndex = options.findIndex(
              (country) => String(country._id) === String(value),
            );
            openDropdown(selectedIndex >= 0 ? selectedIndex : 0);
          }
        }}
        onKeyDown={handleTriggerKeyDown}
      >
        {selectedCountry ? (
          renderCountry(selectedCountry)
        ) : (
          <span className="vreq-country-placeholder">{placeholder}</span>
        )}
        <ChevronDown
          className="vreq-country-chevron"
          size={16}
          aria-hidden="true"
        />
      </button>
      {isOpen && (
        <div className="vreq-country-menu">
          <input
            ref={searchInputRef}
            className="vreq-country-search"
            type="search"
            role="combobox"
            aria-label={t("searchCountries")}
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls={listboxId}
            aria-activedescendant={
              filteredOptions[activeIndex]
                ? `${listboxId}-option-${activeIndex}`
                : undefined
            }
            placeholder={t("searchCountries")}
            value={searchQuery}
            onChange={(event) => {
              setSearchQuery(event.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={handleSearchKeyDown}
          />
          <div
            id={listboxId}
            className="vreq-country-listbox"
            role="listbox"
            aria-label={label}
          >
            {filteredOptions.map((country, index) => (
              <button
                key={country._id}
                id={`${listboxId}-option-${index}`}
                ref={(element) => {
                  optionRefs.current[index] = element;
                }}
                type="button"
                role="option"
                className="vreq-country-option"
                aria-selected={String(country._id) === String(value)}
                tabIndex={-1}
                onClick={() => selectCountry(country)}
                onKeyDown={(event) => handleOptionKeyDown(event, index)}
              >
                {renderCountry(country)}
                {String(country._id) === String(value) && (
                  <Check size={15} aria-hidden="true" />
                )}
              </button>
            ))}
          </div>
          {filteredOptions.length === 0 && (
            <div className="vreq-country-no-results" role="status">
              {t("noCountriesFound")}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function VisaTypeDropdown({ value, onChange, error, id = "vreq-visa-type" }) {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef(null);
  const triggerRef = useRef(null);
  const optionRefs = useRef([]);
  const listboxId = useId();
  const selectedOption = VISA_TYPE_OPTIONS.find(
    (option) => option.value === value,
  );

  useEffect(() => {
    if (!isOpen) return undefined;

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

  const focusOption = (index) => {
    const nextIndex =
      (index + VISA_TYPE_OPTIONS.length) % VISA_TYPE_OPTIONS.length;
    window.requestAnimationFrame(() => optionRefs.current[nextIndex]?.focus());
  };

  const openDropdown = (index) => {
    setIsOpen(true);
    focusOption(index);
  };

  const handleTriggerKeyDown = (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const selectedIndex = VISA_TYPE_OPTIONS.findIndex(
      (option) => option.value === value,
    );
    openDropdown(
      selectedIndex >= 0
        ? selectedIndex + (event.key === "ArrowDown" ? 1 : -1)
        : event.key === "ArrowDown"
          ? 0
          : VISA_TYPE_OPTIONS.length - 1,
    );
  };

  const handleOptionKeyDown = (event, index) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      focusOption(index + (event.key === "ArrowDown" ? 1 : -1));
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      focusOption(event.key === "Home" ? 0 : VISA_TYPE_OPTIONS.length - 1);
    } else if (event.key === "Tab") {
      setIsOpen(false);
    }
  };

  const renderIcon = (option) =>
    option.value === "KHMER_VISA" ? (
      <img
        className="vreq-country-flag"
        src={CAMBODIA_FLAG}
        alt=""
        aria-hidden="true"
        draggable="false"
      />
    ) : (
      <span className="vreq-visa-type-globe">
        <Globe2 size={16} aria-hidden="true" />
      </span>
    );

  return (
    <div
      className={`vreq-visa-type-select${isOpen ? " is-open" : ""}`}
      ref={dropdownRef}
    >
      <button
        id={id}
        ref={triggerRef}
        type="button"
        className="vreq-visa-type-trigger"
        aria-label={`${t("visaTypeLabel")}: ${
          selectedOption ? t(selectedOption.labelKey) : t("selectVisaType")
        }`}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={listboxId}
        aria-required="true"
        aria-invalid={Boolean(error)}
        aria-describedby={error ? "vreq-visa-type-error" : undefined}
        onClick={() => {
          if (isOpen) {
            setIsOpen(false);
            return;
          }
          const selectedIndex = VISA_TYPE_OPTIONS.findIndex(
            (option) => option.value === value,
          );
          openDropdown(selectedIndex >= 0 ? selectedIndex : 0);
        }}
        onKeyDown={handleTriggerKeyDown}
      >
        {selectedOption ? (
          <>
            {renderIcon(selectedOption)}
            <span className="vreq-visa-type-trigger-label">
              {t(selectedOption.labelKey)}
            </span>
          </>
        ) : (
          <span className="vreq-country-placeholder">
            {t("selectVisaType")}
          </span>
        )}
        <ChevronDown
          className="vreq-visa-type-chevron"
          size={18}
          strokeWidth={2.25}
          aria-hidden="true"
        />
      </button>
      {isOpen && (
        <div
          id={listboxId}
          className="vreq-visa-type-menu"
          role="listbox"
          aria-label={t("visaTypeLabel")}
        >
          {VISA_TYPE_OPTIONS.map((option, index) => (
            <button
              key={option.value}
              ref={(element) => {
                optionRefs.current[index] = element;
              }}
              type="button"
              role="option"
              className="vreq-visa-type-option"
              aria-selected={option.value === value}
              tabIndex={-1}
              onClick={() => {
                onChange(option.value);
                setIsOpen(false);
                triggerRef.current?.focus();
              }}
              onKeyDown={(event) => handleOptionKeyDown(event, index)}
            >
              {renderIcon(option)}
              <span className="vreq-visa-type-option-copy">
                <span className="vreq-visa-type-option-label">
                  {t(option.labelKey)}
                </span>
                <span className="vreq-visa-type-option-description">
                  {t(option.descriptionKey)}
                </span>
              </span>
              {option.value === value && <Check size={15} aria-hidden="true" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function PremiumRequirementsPage() {
  const { t, i18n } = useTranslation();
  const [countries, setCountries] = useState([]);
  const [visaTypes, setVisaTypes] = useState([]);
  const [requirements, setRequirements] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [visaForm, setVisaForm] = useState(EMPTY_VISA);
  const [visaCodeError, setVisaCodeError] = useState("");
  const [visaTypeError, setVisaTypeError] = useState("");
  const [requirementDraftState, dispatchRequirementDraft] = useReducer(
    requirementDraftReducer,
    [EMPTY_REQUIREMENT],
    createRequirementDraftState,
  );
  const { drafts: requirementDrafts, expandedIds: expandedRequirementIds } =
    requirementDraftState;
  const [newRequirementId, setNewRequirementId] = useState("");
  const newRequirementNameInputRef = useRef(null);
  const newRequirementCardRef = useRef(null);
  const activeRequirementIdRef = useRef("");
  const [editingRequirementIndex, setEditingRequirementIndex] = useState(null);
  const [editingId, setEditingId] = useState("");
  const [selectedVisa, setSelectedVisa] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [menuId, setMenuId] = useState("");
  const [query, setQuery] = useState("");
  const [countryFilter, setCountryFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [visaTypeFilter, setVisaTypeFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("active");
  const [classificationTarget, setClassificationTarget] = useState(null);
  const [classificationValue, setClassificationValue] = useState("");
  const [page, setPage] = useState(1);
  const [sortNewest, setSortNewest] = useState(true);
  const [toast, setToast] = useState(null);
  const [history, setHistory] = useState([]);
  const formRef = useRef(null);
  const countryDropdownRef = useRef(null);

  useLayoutEffect(() => {
    if (!newRequirementId) return;
    const card = newRequirementCardRef.current;
    const input = newRequirementNameInputRef.current;
    if (!card || !input) return;
    card.scrollIntoView({ behavior: "smooth", block: "center" });
    input.focus({ preventScroll: true });
  }, [newRequirementId]);

  const notify = (message, type = "success") => setToast({ message, type });
  const refresh = async () => {
    const [countryResponse, visaResponse, requirementResponse] =
      await Promise.all([
        api.get("/countries"),
        api.get("/visa-types"),
        api.get("/requirements", { params: { includeArchived: true } }),
      ]);
    setCountries(countryResponse.data.countries || []);
    setVisaTypes(visaResponse.data.visaTypes || []);
    setRequirements(requirementResponse.data.requirements || []);
    return {
      visaTypes: visaResponse.data.visaTypes || [],
      requirements: requirementResponse.data.requirements || [],
    };
  };

  useEffect(() => {
    let active = true;
    Promise.all([
      api.get("/countries"),
      api.get("/visa-types"),
      api.get("/requirements", { params: { includeArchived: true } }),
    ])
      .then(([countryResponse, visaResponse, requirementResponse]) => {
        if (!active) return;
        setCountries(countryResponse.data.countries || []);
        setVisaTypes(visaResponse.data.visaTypes || []);
        setRequirements(requirementResponse.data.requirements || []);
      })
      .catch((requestError) =>
        notify(
          requestError?.response?.data?.message ||
            t("unableLoadVisaRequirements"),
          "error",
        ),
      )
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [t]);

  useEffect(() => {
    if (!selectedVisa && !deleteTarget && !menuId && !classificationTarget) {
      return undefined;
    }
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        setSelectedVisa(null);
        setDeleteTarget(null);
        setMenuId("");
        setClassificationTarget(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [classificationTarget, deleteTarget, menuId, selectedVisa]);

  const countriesById = useMemo(
    () => new Map(countries.map((country) => [country._id, country])),
    [countries],
  );
  const activeCountries = useMemo(
    () => countries.filter((country) => country.active !== false),
    [countries],
  );
  const countryDestinationFilterOptions = useMemo(
    () => getVisaDestinationFilterOptions(countries, i18n.language),
    [countries, i18n.language],
  );
  const selectedCountryFilter = countryDestinationFilterOptions.find(
    (option) => option.value === countryFilter,
  );
  const detectedVisaCountry = useMemo(
    () => findVisaCodeCountry(visaForm.visaTypeCode, activeCountries),
    [activeCountries, visaForm.visaTypeCode],
  );
  const requirementsByVisa = useMemo(() => {
    const grouped = new Map();
    requirements.forEach((requirement) => {
      const visaId = String(
        requirement.visaTypeId?.toString?.() ||
          requirement.visaType?.toString?.() ||
          requirement.visaTypeId ||
          requirement.visaType ||
          "",
      );
      if (!grouped.has(visaId)) grouped.set(visaId, []);
      grouped.get(visaId).push(requirement);
    });
    return grouped;
  }, [requirements]);
  const visibleVisas = useMemo(() => {
    const search = query.trim().toLowerCase();
    return visaTypes
      .filter((visa) => {
        return (
          (statusFilter === "all" ||
            (statusFilter === "active" ? visa.active : !visa.active)) &&
          (!search ||
            `${displayVisaCode(visa)} ${visa.visaTypeCode} ${visa.name} ${visa.category} ${visa.destination} ${getCountryDisplayName({ name: visa.destination, isoCode: visa.countryCode }, "en")}`
              .toLowerCase()
              .includes(search)) &&
          (!countryFilter ||
            visaMatchesDestination(visa, selectedCountryFilter)) &&
          (!typeFilter || visa.category === typeFilter) &&
          (!visaTypeFilter || visa.visa_type === visaTypeFilter)
        );
      })
      .sort((left, right) => {
        const leftTime = new Date(
          left.updatedAt || left.createdAt || 0,
        ).getTime();
        const rightTime = new Date(
          right.updatedAt || right.createdAt || 0,
        ).getTime();
        return sortNewest ? rightTime - leftTime : leftTime - rightTime;
      });
  }, [
    countryFilter,
    selectedCountryFilter,
    query,
    sortNewest,
    statusFilter,
    typeFilter,
    visaTypeFilter,
    visaTypes,
  ]);
  const pageCount = Math.max(1, Math.ceil(visibleVisas.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const currentVisas = visibleVisas.slice(
    (currentPage - 1) * PAGE_SIZE,
    currentPage * PAGE_SIZE,
  );
  const visaCode = visaForm.visaTypeCode.trim();
  const isChinaVisa = visaCode.toUpperCase().startsWith("VISA-CN");
  const categories = [
    ...new Set(visaTypes.map((item) => item.category).filter(Boolean)),
  ];
  const purposeOptions = [
    ...new Set(
      [
        EMPTY_VISA.category,
        "Business",
        "Visit",
        ...categories,
        visaForm.category,
      ].filter(Boolean),
    ),
  ];
  const selectedCountry = countriesById.get(selectedVisa?.countryId);
  const selectedNationalityCountry = countries.find(
    (country) =>
      String(country.isoCode || country.iso_code || "").toUpperCase() ===
      String(selectedVisa?.applicantNationality || "").toUpperCase(),
  );
  const selectedRequirements = selectedVisa
    ? (requirementsByVisa.get(selectedVisa._id) || []).filter(
        (item) => item.status !== "ARCHIVED",
      )
    : [];
  const activeMaximumPoints = requirementDrafts
    .filter((item) => !["INACTIVE", "ARCHIVED"].includes(item.status))
    .reduce((total, item) => total + (Number(item.weight) || 0), 0);
  const liveRemainingPoints = Math.max(
    0,
    100 -
      requirementDrafts.reduce(
        (total, item, index) =>
          index === editingRequirementIndex ||
          ["INACTIVE", "ARCHIVED"].includes(item.status)
            ? total
            : total + (Number(item.weight) || 0),
        0,
      ),
  );

  const setDraft = (draftId, item) => {
    const index = requirementDrafts.findIndex(
      (requirement) => requirement._draftId === draftId,
    );
    if (index < 0) return;
    dispatchRequirementDraft({ type: "update", draftId, item });
    setEditingRequirementIndex(index);
    const previous = requirementDrafts[index];
    if (
      previous &&
      (previous.weight !== item.weight || previous.status !== item.status)
    ) {
      const next = requirementDrafts.map((requirement, itemIndex) =>
        itemIndex === index ? item : requirement,
      );
      const otherActivePoints = next.reduce(
        (total, requirement, itemIndex) =>
          itemIndex === index ||
          ["INACTIVE", "ARCHIVED"].includes(requirement.status)
            ? total
            : total + (Number(requirement.weight) || 0),
        0,
      );
      const remainingPoints = Math.max(0, 100 - otherActivePoints);
      if (!isValidPoints(item.weight)) {
        notify(POINTS_VALIDATION_MESSAGE, "error");
      } else if (
        ["INACTIVE", "ARCHIVED"].includes(item.status)
          ? false
          : Number(item.weight) > remainingPoints
      ) {
        notify(
          `Active requirements total cannot exceed 100 points. Remaining points: ${remainingPoints.toFixed(2).replace(/\.00$/, "")}.`,
          "error",
        );
      }
    }
  };

  const beginEdit = async (visa) => {
    setMenuId("");
    if (!visa.active) {
      notify(t("activateVisaBeforeEdit"), "error");
      return;
    }
    const items = (requirementsByVisa.get(visa._id) || [])
      .sort(
        (left, right) => (left.displayOrder || 0) - (right.displayOrder || 0),
      )
      .map((item) => {
        const documentType = inferDocumentType(item);
        const classification = getRequirementClassification(item);
        const documentConfiguration = {
          ...(item.documentConfiguration || {}),
        };
        delete documentConfiguration.minimumStatementPeriodMonths;
        return {
          ...item,
          documentType,
          maxFiles:
            documentType === "BANK_STATEMENT"
              ? (item.maxFiles ?? 3)
              : undefined,
          category: classification.category,
          employmentSubcategory:
            classification.category === "employment"
              ? item.employmentSubcategory || classification.subcategory
              : "",
          documentConfiguration,
          acceptedFormats: (item.acceptedFormats || []).join(","),
          maxFileSize: item.maxFileSize || 10485760,
          displayOrder: item.displayOrder || 0,
        };
      });
    setEditingId(visa._id);
    setVisaTypeError("");
    const countrySelection = resolveVisaCodeCountrySelection(
      visa.visaTypeCode || "",
      activeCountries,
      visa.visa_type,
      visa.countryId,
    );
    const parsedConfiguration = parseVisaCodeConfiguration(
      visa.visaTypeCode || "",
      { purposes: purposeOptions },
    );
    const parsedPurpose = getVisaPurposeFromCode(
      parsedConfiguration?.purposeCode,
      purposeOptions,
    );
    const useParsedConfiguration = Boolean(parsedConfiguration?.complete);
    const restoredVisaFormat =
      (useParsedConfiguration && parsedConfiguration?.visaFormat) ||
      normalizeVisaFormat(visa.visaFormat) ||
      normalizeVisaFormat(visa.visaClass) ||
      parsedConfiguration?.visaFormat ||
      EMPTY_VISA.visaFormat;
    const restoredAllowedStayType =
      (useParsedConfiguration && parsedConfiguration?.allowedStayType) ||
      visa.allowedStayType ||
      parsedConfiguration?.allowedStayType ||
      "FIXED";
    const legacyStayUnit =
      visa.allowedStayDays != null
        ? "D"
        : visa.allowedStayMonths != null
          ? "M"
          : "";
    const restoredAllowedStayValue = useParsedConfiguration
      ? parsedConfiguration?.allowedStayValue
      : (visa.allowedStayValue ??
        (legacyStayUnit
          ? Number(
              legacyStayUnit === "D"
                ? visa.allowedStayDays
                : visa.allowedStayMonths,
            )
          : null));
    const restoredAllowedStayUnit = useParsedConfiguration
      ? parsedConfiguration?.allowedStayUnit
      : visa.allowedStayUnit ||
        legacyStayUnit ||
        (restoredAllowedStayType === DISCRETIONARY_DURATION_TYPE
          ? "EMBASSY_DETERMINED"
          : "");
    const restoredAllowedStayCode = useParsedConfiguration
      ? parsedConfiguration?.allowedStayCode
      : visa.allowedStayCode ||
        (restoredAllowedStayUnit === "EMBASSY_DETERMINED"
          ? "DIS"
          : restoredAllowedStayValue != null && restoredAllowedStayUnit
            ? `${restoredAllowedStayValue}${restoredAllowedStayUnit}`
            : "");
    const restoredAllowedStayMonths =
      restoredAllowedStayUnit === "M"
        ? String(restoredAllowedStayValue ?? visa.allowedStayMonths ?? "")
        : "";
    const editVisaForm = {
      visaTypeCode:
        parsedConfiguration?.canonicalCode || visa.visaTypeCode || "",
      countryId: countrySelection.destination?._id || "",
      destination: countrySelection.prefix
        ? countrySelection.destination?.destinationName || ""
        : visa.destination ||
          countrySelection.destination?.destinationName ||
          "",
      visa_type: visa.visa_type || "",
      category:
        (useParsedConfiguration && parsedPurpose) ||
        visa.category ||
        parsedPurpose ||
        EMPTY_VISA.category,
      entryType:
        (useParsedConfiguration && parsedConfiguration?.entryType) ||
        visa.entryType ||
        parsedConfiguration?.entryType ||
        EMPTY_VISA.entryType,
      durationType:
        (useParsedConfiguration && parsedConfiguration?.durationType) ||
        visa.durationType ||
        (durationCode(visa.validity) === "DIS"
          ? DISCRETIONARY_DURATION_TYPE
          : "FIXED"),
      validity:
        (useParsedConfiguration && parsedConfiguration?.validity) ||
        visa.validity ||
        parsedConfiguration?.validity ||
        EMPTY_VISA.validity,
      allowedStayType: restoredAllowedStayType,
      allowedStayValue: restoredAllowedStayValue ?? null,
      allowedStayUnit: restoredAllowedStayUnit,
      allowedStayCode: restoredAllowedStayCode,
      allowedStayMonths: restoredAllowedStayMonths,
      allowedStayDays:
        restoredAllowedStayUnit === "D"
          ? String(
              restoredAllowedStayValue ??
                visa.allowedStayDays ??
                parsedConfiguration?.allowedStayDays ??
                EMPTY_VISA.allowedStayDays,
            )
          : "",
      visaFormat: restoredVisaFormat,
      visaClass: restoredVisaFormat,
      applicantNationality:
        (useParsedConfiguration && parsedConfiguration?.nationality) ||
        visa.applicantNationality ||
        parsedConfiguration?.nationality ||
        EMPTY_VISA.applicantNationality,
      additionalNotes: visa.additionalNotes || "",
      applicantFieldConfiguration: visa.applicantFieldConfiguration || [],
      effectiveDate: visa.effectiveDate?.slice(0, 10) || "",
      officialSourceUrl: visa.officialSourceUrl || "",
    };
    setVisaCodeError(
      visaCodeErrorMessage(
        visa.visaTypeCode || "",
        visa.visa_type,
        visa._id,
        countrySelection.destination?._id || "",
        false,
        editVisaForm,
      ),
    );
    setVisaForm(editVisaForm);
    dispatchRequirementDraft({
      type: "replace",
      items: items.length ? items : [EMPTY_REQUIREMENT],
    });
    setNewRequirementId("");
    activeRequirementIdRef.current = "";
    const invalidExistingPoints = items.filter(
      (item) => !isValidPoints(item.weight),
    );
    const existingActiveTotal = items
      .filter((item) => !["INACTIVE", "ARCHIVED"].includes(item.status))
      .reduce((total, item) => total + (Number(item.weight) || 0), 0);
    if (invalidExistingPoints.length) {
      notify(
        "Existing Active requirement points must be between 0 and 100. Please correct them before saving.",
        "error",
      );
    } else if (existingActiveTotal > 100) {
      notify(
        `Existing Active requirements exceed 100 points. Remaining points: ${Math.max(
          0,
          100 - existingActiveTotal,
        )
          .toFixed(2)
          .replace(/\.00$/, "")}. Please correct them before saving.`,
        "error",
      );
    }
    setSelectedVisa(null);
    window.setTimeout(
      () => formRef.current?.scrollIntoView({ behavior: "smooth" }),
      50,
    );
  };

  const resetForm = () => {
    setEditingId("");
    setEditingRequirementIndex(null);
    setVisaForm({ ...EMPTY_VISA, applicantFieldConfiguration: [] });
    setVisaCodeError("");
    setVisaTypeError("");
    dispatchRequirementDraft({ type: "replace", items: [EMPTY_REQUIREMENT] });
    setNewRequirementId("");
    activeRequirementIdRef.current = "";
  };

  const buildRequirementPayload = (item, index, existingRequirement) => {
    if (
      !DOCUMENT_CATEGORY_SECTIONS.some(
        (option) => option.key === item.category,
      ) ||
      (item.category === "employment" &&
        !EMPLOYMENT_DOCUMENT_SUBCATEGORIES.some(
          (subcategory) => subcategory.key === item.employmentSubcategory,
        ))
    ) {
      throw new Error(
        `${item.name || "Requirement"}: Choose a document section and applicable employment subcategory.`,
      );
    }
    const requestedFormats = String(item.acceptedFormats || "")
      .split(",")
      .map((format) => format.trim().toLowerCase().replace(/^\./, ""))
      .filter(Boolean);

    const photo =
      inferDocumentType(item) === "PHOTO" ||
      /photo|photograph/i.test(`${item.name} ${item.code || ""}`);

    const supportedFormats = new Set(["pdf", "jpg", "jpeg", "png"]);
    const photoFormats = new Set(["jpg", "jpeg", "png"]);

    if (
      !requestedFormats.length ||
      requestedFormats.some((format) => !supportedFormats.has(format))
    ) {
      throw new Error(
        `${item.name}: Choose supported formats (PDF, JPG, JPEG, PNG).`,
      );
    }

    // Photo requirements automatically exclude PDF.
    const formats = [
      ...new Set(
        requestedFormats.filter((format) =>
          photo ? photoFormats.has(format) : supportedFormats.has(format),
        ),
      ),
    ];

    if (!formats.length) {
      throw new Error(`${item.name}: Photos accept JPG, JPEG, and PNG only.`);
    }

    const documentType = inferDocumentType(item);
    let documentConfiguration = {};
    if (documentType === "BANK_STATEMENT") {
      const currentConfiguration = item.documentConfiguration || {};
      documentConfiguration = {
        minimumBalanceUsd: Number(currentConfiguration.minimumBalanceUsd),
      };
      for (const field of [
        "moneyInThresholdUsd",
        "moneyOutThresholdUsd",
        "lowBalanceThresholdUsd",
      ]) {
        const value = currentConfiguration[field];
        if (value == null || String(value).trim() === "") continue;
        const number = Number(value);
        if (!Number.isFinite(number) || number < 0) {
          throw new Error(
            `${item.name}: ${field} must be a non-negative number.`,
          );
        }
        documentConfiguration[field] = number;
      }
      if (
        documentConfiguration.moneyInThresholdUsd != null ||
        documentConfiguration.moneyOutThresholdUsd != null ||
        documentConfiguration.lowBalanceThresholdUsd != null
      ) {
        documentConfiguration.currency = "USD";
      }
    } else if (documentType === "FIXED_DEPOSIT") {
      const rawMinimumDeposit =
        item.documentConfiguration?.minimumDepositAmountUsd;
      const minimumDeposit = Number(rawMinimumDeposit);
      if (
        rawMinimumDeposit == null ||
        String(rawMinimumDeposit).trim() === "" ||
        !Number.isFinite(minimumDeposit) ||
        minimumDeposit < 0
      ) {
        throw new Error(
          `${item.name}: ${t("reqMinimumDepositAmountUsd")} must be a non-negative number.`,
        );
      }
      documentConfiguration = {
        minimumDepositAmountUsd: minimumDeposit,
      };
    }
    const maxFiles = Number(item.maxFiles ?? 3);
    if (
      documentType === "BANK_STATEMENT" &&
      (!Number.isInteger(maxFiles) || maxFiles < 1 || maxFiles > 3)
    ) {
      throw new Error(
        `${item.name}: Maximum Bank Statement files must be between 1 and 3.`,
      );
    }

    const payload = {
      name: item.name.trim(),
      description: item.description || "",
      code:
        item.code ||
        item.name
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "_")
          .replace(/^_|_$/g, ""),
      weight: Number(item.weight),
      scoringMode: item.scoringMode || "FIXED",
      minimumEarnedPoints: String(item.minimumEarnedPoints ?? 0),
      maximumEarnedPoints: String(item.weight ?? 0),
      applicabilityConditions: item.applicabilityConditions || {},
      qualityScorer:
        item.scoringMode === "DYNAMIC"
          ? item.qualityScorer || "MANUAL_RUBRIC"
          : "FIXED",
      qualityScorerVersion: item.qualityScorerVersion || "1.0",
      mappingVersion:
        item.mappingVersion ||
        (item.qualityScorer === "ABA_STATEMENT_V1"
          ? "bank-linear-1-to-10-v1"
          : null),
      qualityRubric:
        typeof item.qualityRubric === "string"
          ? JSON.parse(item.qualityRubric || "null")
          : item.qualityRubric || null,
      applicabilityRule:
        typeof item.applicabilityRule === "string"
          ? JSON.parse(item.applicabilityRule || "null")
          : item.applicabilityRule || null,
      evidenceRules:
        typeof item.evidenceRules === "string"
          ? JSON.parse(item.evidenceRules || "{}")
          : item.evidenceRules || {},
      alternativeGroupId: item.alternativeGroupId || null,
      documentSelectionStrategy:
        item.documentSelectionStrategy || "REVIEWER_SELECTED_PRIMARY",
      requiredForFinalAssessment: Boolean(item.required),
      sourceKind: item.sourceKind || "INTERNAL",
      sourceStatus: item.sourceStatus || "UNVERIFIED",
      sourceReviewedAt: item.sourceReviewedAt || null,
      required: Boolean(item.required),
      conditional: Boolean(item.conditional),
      acceptedFormats: formats,
      maxFileSize: Number(item.maxFileSize) || 10485760,
      displayOrder: index,
      allowMultiple: Boolean(item.allowMultiple),
      status: item.status || "ACTIVE",
      documentType,
      ...(documentType === "BANK_STATEMENT" ? { maxFiles } : {}),
      category: item.category,
      employmentSubcategory:
        item.category === "employment" ? item.employmentSubcategory : null,
      documentConfiguration,
      source: item.source || "",
      effectiveFrom: item.effectiveFrom || "",
    };
    const requirementId = item._id || existingRequirement?._id;
    return { ...payload, ...(requirementId ? { requirementId } : {}) };
  };

  const visaCodeErrorMessage = (
    code,
    visaType,
    codeEditingId = editingId,
    countryId = visaForm.countryId,
    requireCode = false,
    configuration = visaForm,
  ) => {
    if (!String(code || "").trim()) {
      return requireCode ? t("visaCodeRequired") : "";
    }
    const validationError = getVisaCodeValidationError(
      code,
      visaTypes,
      codeEditingId,
      { purposes: purposeOptions },
    );
    if (validationError) return t(validationError.key);

    const selection = resolveVisaCodeCountrySelection(
      code,
      activeCountries,
      visaType,
      countryId,
    );
    if (selection.errorKey) {
      return t(selection.errorKey, {
        country: selection.country
          ? getCountryDisplayName(selection.country, i18n.language)
          : "",
        prefix: selection.prefix,
      });
    }
    const parsed = parseVisaCodeConfiguration(code, {
      purposes: purposeOptions,
    });
    if (parsed?.errors.length) {
      return t(
        VISA_CODE_SEGMENT_ERROR_KEYS[parsed.errors[0]] ||
          "visaCodeSegmentInvalid",
      );
    }
    if (
      requireCode &&
      (/^VISA-[A-Z]$/i.test(String(code || "").trim()) ||
        (parsed?.structured && !parsed.complete) ||
        (parsed?.format === "pipe" &&
          String(code || "").includes("|") &&
          !parsed.complete))
    ) {
      return t("visaCodeIncomplete");
    }
    if (
      parsed?.purposeCode &&
      !getVisaPurposeFromCode(parsed.purposeCode, purposeOptions)
    ) {
      return t("visaCodeUnknownPurposeCode", { code: parsed.purposeCode });
    }
    return getVisaCodeConfigurationMismatch(code, configuration, {
      purposes: purposeOptions,
    }).length
      ? t("visaCodeConfigurationMismatch")
      : "";
  };

  const handleVisaTypeChange = (value) => {
    if (value === visaForm.visa_type) return;
    const selection = resolveVisaCodeCountrySelection(
      visaForm.visaTypeCode,
      activeCountries,
      value,
      visaForm.countryId,
    );
    setVisaForm((current) => ({
      ...current,
      visa_type: value,
      countryId: selection.destination?._id || "",
      destination: selection.destination?.destinationName || "",
    }));
    setVisaCodeError(
      visaCodeErrorMessage(
        visaForm.visaTypeCode,
        value,
        editingId,
        selection.destination?._id || "",
      ),
    );
    setVisaTypeError("");
  };

  const handleVisaCodeChange = (value, requireCode = false) => {
    const code = String(value || "");
    const { configuration: nextForm } = applyVisaCodeInputToConfiguration(
      code,
      visaForm,
      purposeOptions,
    );
    if (extractVisaCodeCountryCode(code)) {
      const selection = resolveVisaCodeCountrySelection(
        code,
        activeCountries,
        visaForm.visa_type,
        visaForm.countryId,
      );
      if (!selection.errorKey && selection.destination) {
        nextForm.countryId = selection.destination._id;
        nextForm.destination = selection.destination.destinationName;
      }
    }
    setVisaForm(nextForm);
    setVisaCodeError(
      visaCodeErrorMessage(
        code,
        visaForm.visa_type,
        editingId,
        nextForm.countryId,
        requireCode,
        nextForm,
      ),
    );
  };

  const handleCountryChange = (countryId) => {
    if (!countryId || countryId === visaForm.countryId) return;
    const country = countriesById.get(countryId);
    if (!country) {
      notify(t("chooseActiveCountry"), "error");
      return;
    }
    const selection = getVisaDestinationForCountryId(
      activeCountries,
      visaForm.visa_type,
      countryId,
    );
    if (!selection) {
      notify(t("chooseActiveCountry"), "error");
      return;
    }
    const nextForm = {
      ...visaForm,
      countryId,
      destination: selection.destinationName,
    };
    nextForm.visaTypeCode = visaForm.visaTypeCode.trim()
      ? replaceVisaCodeCountryPrefix(visaForm.visaTypeCode, country)
      : generateSuggestedVisaCode(country, nextForm);
    setVisaForm(nextForm);
    setVisaCodeError(
      visaCodeErrorMessage(
        nextForm.visaTypeCode,
        visaForm.visa_type,
        editingId,
        countryId,
        false,
        nextForm,
      ),
    );
  };

  const submitVisa = async (event) => {
    event.preventDefault();
    if (!isVisaType(visaForm.visa_type)) {
      const message = t("visaTypeRequired");
      setVisaTypeError(message);
      notify(message, "error");
      return;
    }
    const codeError = visaCodeErrorMessage(
      visaCode,
      visaForm.visa_type,
      editingId,
      visaForm.countryId,
      true,
      visaForm,
    );
    if (codeError) {
      setVisaCodeError(codeError);
      notify(codeError, "error");
      return;
    }
    if (!visaForm.countryId) {
      notify(t("chooseCountryBeforeSave"), "error");
      countryDropdownRef.current?.focus();
      return;
    }
    const selectedCountry = countriesById.get(visaForm.countryId);
    const selectedDestination = getVisaDestinationForCountryId(
      activeCountries,
      visaForm.visa_type,
      visaForm.countryId,
    );
    if (!selectedCountry || !selectedDestination) {
      notify(t("chooseActiveCountry"), "error");
      return;
    }
    if (selectedCountry.active === false) {
      notify(t("chooseActiveCountry"), "error");
      return;
    }
    if (
      detectedVisaCountry &&
      detectedVisaCountry._id !== selectedCountry._id
    ) {
      notify(
        t("visaCodeCountryConflict", {
          country: getCountryDisplayName(detectedVisaCountry, i18n.language),
        }),
        "error",
      );
      countryDropdownRef.current?.focus();
      return;
    }
    setVisaCodeError("");
    if (requirementDrafts.some((item) => !item.name.trim())) {
      notify(t("completeEachRequirement"), "error");
      return;
    }
    if (
      requirementDrafts.some(
        (item) =>
          !DOCUMENT_CATEGORY_SECTIONS.some(
            (option) => option.key === item.category,
          ) ||
          (item.category === "employment" &&
            !EMPLOYMENT_DOCUMENT_SUBCATEGORIES.some(
              (subcategory) => subcategory.key === item.employmentSubcategory,
            )),
      )
    ) {
      notify(
        "Choose a document section and an employment subcategory for each requirement.",
        "error",
      );
      return;
    }
    if (requirementDrafts.some((item) => !isValidPoints(item.weight))) {
      notify(POINTS_VALIDATION_MESSAGE, "error");
      return;
    }
    const activeMaximumPoints = requirementDrafts
      .filter((item) => !["INACTIVE", "ARCHIVED"].includes(item.status))
      .reduce((total, item) => total + (Number(item.weight) || 0), 0);
    if (activeMaximumPoints > 100) {
      const offendingIndex = requirementDrafts.findIndex((item, index) => {
        if (["INACTIVE", "ARCHIVED"].includes(item.status)) return false;
        const otherActivePoints = requirementDrafts.reduce(
          (total, other, otherIndex) =>
            otherIndex === index ||
            ["INACTIVE", "ARCHIVED"].includes(other.status)
              ? total
              : total + (Number(other.weight) || 0),
          0,
        );
        return Number(item.weight) > 100 - otherActivePoints;
      });
      const offendingItem =
        offendingIndex >= 0 ? requirementDrafts[offendingIndex] : null;
      const remainingPoints = offendingItem
        ? Math.max(
            0,
            100 -
              requirementDrafts.reduce(
                (total, item, index) =>
                  index === offendingIndex ||
                  ["INACTIVE", "ARCHIVED"].includes(item.status)
                    ? total
                    : total + (Number(item.weight) || 0),
                0,
              ),
          )
        : 0;
      notify(
        `Active requirements total cannot exceed 100 points. Remaining points: ${remainingPoints.toFixed(2).replace(/\.00$/, "")}.`,
        "error",
      );
      return;
    }
    if (!requirementDrafts.length) {
      notify(t("addAtLeastOneRequirement"), "error");
      return;
    }
    const requirementNames = requirementDrafts.map((item) =>
      item.name.trim().toLowerCase(),
    );
    if (new Set(requirementNames).size !== requirementNames.length) {
      notify(t("requirementNamesUnique"), "error");
      return;
    }
    setSaving(true);
    try {
      const savedDurationCode = durationCode(visaForm.validity);
      const {
        configuration: parsedCodeConfiguration,
        parsed: parsedSavedCode,
      } = applyVisaCodeToConfiguration(visaCode, visaForm, purposeOptions);
      const savedCode = parsedSavedCode?.canonicalCode || visaCode;
      const stayConfiguration = parsedSavedCode?.complete
        ? parsedCodeConfiguration
        : visaForm;
      const savedAllowedStayType = stayConfiguration.allowedStayType || "FIXED";
      const savedAllowedStayUnit =
        stayConfiguration.allowedStayUnit ||
        (savedAllowedStayType === DISCRETIONARY_DURATION_TYPE
          ? "EMBASSY_DETERMINED"
          : stayConfiguration.allowedStayDays != null &&
              stayConfiguration.allowedStayDays !== ""
            ? "D"
            : stayConfiguration.allowedStayMonths != null &&
                stayConfiguration.allowedStayMonths !== ""
              ? "M"
              : "");
      const savedAllowedStayValue =
        stayConfiguration.allowedStayValue ??
        (savedAllowedStayUnit === "D"
          ? Number(stayConfiguration.allowedStayDays)
          : savedAllowedStayUnit === "M"
            ? Number(stayConfiguration.allowedStayMonths)
            : null);
      const savedAllowedStayCode =
        stayConfiguration.allowedStayCode ||
        (savedAllowedStayUnit === "EMBASSY_DETERMINED"
          ? "DIS"
          : savedAllowedStayValue != null
            ? `${savedAllowedStayValue}${savedAllowedStayUnit}`
            : "");
      const legacyAllowedStayMonths =
        savedAllowedStayUnit === "M" &&
        [1, 2, 3, 6].includes(Number(savedAllowedStayValue))
          ? Number(savedAllowedStayValue)
          : null;
      const payload = {
        ...visaForm,
        visaTypeCode: savedCode,
        countryId: selectedCountry._id,
        destination: selectedDestination.destinationName,
        name: `${selectedDestination.destinationName} ${visaForm.category} Visa`,
        allowedStayValue: savedAllowedStayValue,
        allowedStayUnit: savedAllowedStayUnit,
        allowedStayCode: savedAllowedStayCode,
        allowedStayDays:
          savedAllowedStayUnit === "D" ? Number(savedAllowedStayValue) : null,
        allowedStayMonths: legacyAllowedStayMonths,
        allowedStayType: savedAllowedStayType,
        durationType:
          savedDurationCode === "DIS" ? DISCRETIONARY_DURATION_TYPE : "FIXED",
        validityDays:
          savedDurationCode === "DIS"
            ? null
            : Number(savedDurationCode.replace(/[DY]/, "")) *
              (savedDurationCode.endsWith("Y") ? 365 : 1),
      };
      const visaId = editingId || "";
      const previousRequirements = requirementsByVisa.get(visaId) || [];
      const claimedRequirementIds = new Set();
      const matchedRequirements = requirementDrafts.map((item) => {
        const existing =
          previousRequirements.find(
            (requirement) =>
              requirement._id === item._id &&
              !claimedRequirementIds.has(requirement._id),
          ) ||
          previousRequirements
            .filter(
              (requirement) =>
                requirement.name.trim().toLowerCase() ===
                  item.name.trim().toLowerCase() &&
                !claimedRequirementIds.has(requirement._id),
            )
            .sort(
              (left, right) =>
                Number(right.status !== "ARCHIVED") -
                Number(left.status !== "ARCHIVED"),
            )[0];
        if (existing) claimedRequirementIds.add(existing._id);
        return existing;
      });
      const requirementsPayload = requirementDrafts.map((item, index) => {
        const requirement = buildRequirementPayload(
          item,
          index,
          matchedRequirements[index],
        );
        // Conditional applicant fields are a VISA-CN-only configuration.
        return isChinaVisa
          ? requirement
          : { ...requirement, applicabilityConditions: {} };
      });
      const savePayload = {
        ...payload,
        active: true,
        requirements: requirementsPayload,
      };
      const saveResponse = visaId
        ? await api.put(`/visa-types/${visaId}/requirements`, savePayload)
        : await api.post("/visa-types/with-requirements", savePayload);
      const savedVisaId = saveResponse.data.visaType?._id;
      if (!savedVisaId) {
        throw new Error("The API did not return the saved VISA Type");
      }
      const reloaded = await refresh();
      const reloadedVisa = reloaded.visaTypes.find(
        (item) => item._id === savedVisaId && item.visaTypeCode === savedCode,
      );
      const reloadedRequirements = reloaded.requirements.filter(
        (item) => item.visaTypeId === savedVisaId,
      );
      const persistedByName = new Map(
        reloadedRequirements.map((item) => [
          item.name.trim().toLowerCase(),
          item,
        ]),
      );
      const missingRequirement = requirementsPayload.find((expected) => {
        const persisted = persistedByName.get(
          expected.name.trim().toLowerCase(),
        );
        return (
          !persisted ||
          persisted.required !== expected.required ||
          persisted.documentType !== expected.documentType ||
          persisted.category !== expected.category ||
          persisted.employmentSubcategory !== expected.employmentSubcategory ||
          JSON.stringify(persisted.applicabilityConditions || {}) !==
            JSON.stringify(expected.applicabilityConditions || {}) ||
          JSON.stringify(persisted.documentConfiguration || {}) !==
            JSON.stringify(expected.documentConfiguration || {}) ||
          persisted.maxFileSize !== expected.maxFileSize ||
          persisted.maxFiles !== expected.maxFiles ||
          persisted.status !== expected.status ||
          expected.acceptedFormats.some(
            (format) => !persisted.acceptedFormats?.includes(format),
          )
        );
      });
      if (
        !reloadedVisa ||
        reloadedVisa.visa_type !== payload.visa_type ||
        JSON.stringify(reloadedVisa.applicantFieldConfiguration || []) !==
          JSON.stringify(payload.applicantFieldConfiguration) ||
        missingRequirement ||
        reloadedRequirements.length < requirementsPayload.length
      ) {
        throw new Error(
          missingRequirement
            ? `Requirement '${missingRequirement.name}' was not persisted correctly`
            : "The saved VISA Type and its requirements could not be verified after reloading",
        );
      }
      resetForm();
      notify(
        editingId ? t("visaRequirementsUpdated") : t("visaRequirementsCreated"),
      );
    } catch (requestError) {
      const failedRequirement = requestError?.response?.data?.failedRequirement;
      const requestMessage =
        requestError?.response?.data?.message ||
        requestError.message ||
        t("unableSaveVisaRequirements");
      const detailedMessage = failedRequirement
        ? `${failedRequirement}: ${requestMessage}`
        : requestMessage;
      notify(detailedMessage, "error");
    } finally {
      setSaving(false);
    }
  };

  const duplicateVisa = async (visa) => {
    setMenuId("");
    setSaving(true);
    try {
      const response = await api.post(`/visa-types/${visa._id}/duplicate`);
      await refresh();
      notify(
        t("createdVisaCode", { code: response.data.visaType.visaTypeCode }),
      );
    } catch (requestError) {
      notify(
        requestError?.response?.data?.message || t("unableDuplicateVisa"),
        "error",
      );
    } finally {
      setSaving(false);
    }
  };

  const toggleVisa = async (visa) => {
    setMenuId("");
    setSaving(true);
    try {
      const response = visa.active
        ? await api.patch(`/visa-types/${visa._id}/archive`)
        : await api.put(`/visa-types/${visa._id}`, {
            countryId: visa.countryId,
            category: visa.category,
            entryType: visa.entryType,
            validity: visa.validity,
            validityDays: visa.validityDays,
            allowedStayDays: visa.allowedStayDays,
            visaClass: visa.visaClass,
            applicantNationality: visa.applicantNationality,
            additionalNotes: visa.additionalNotes || "",
            active: true,
          });
      setVisaTypes((current) =>
        current.map((item) =>
          item._id === visa._id ? { ...item, ...response.data.visaType } : item,
        ),
      );
      notify(response.data.message || t("visaStatusUpdated"));
    } catch (requestError) {
      notify(
        requestError?.response?.data?.message || t("unableUpdateVisaStatus"),
        "error",
      );
    } finally {
      setSaving(false);
    }
  };

  const saveLegacyClassification = async () => {
    if (!classificationTarget || !isVisaType(classificationValue)) return;
    setSaving(true);
    try {
      const response = await api.put(
        `/visa-types/${classificationTarget._id}`,
        { visa_type: classificationValue },
      );
      const updatedVisa = response.data.visaType;
      setVisaTypes((current) =>
        current.map((item) =>
          item._id === updatedVisa._id ? { ...item, ...updatedVisa } : item,
        ),
      );
      setSelectedVisa((current) =>
        current?._id === updatedVisa._id
          ? { ...current, ...updatedVisa }
          : current,
      );
      setClassificationTarget(null);
      setClassificationValue("");
      notify(t("classificationSaved"));
    } catch (requestError) {
      notify(
        requestError?.response?.data?.message || t("unableClassifyVisaType"),
        "error",
      );
    } finally {
      setSaving(false);
    }
  };

  const deleteVisa = async () => {
    if (!deleteTarget) return;
    setSaving(true);
    try {
      const response = await api.delete(`/visa-types/${deleteTarget._id}`);
      setDeleteTarget(null);
      setSelectedVisa(null);
      await refresh();
      notify(response.data.message || t("visaCodeDeleted"));
    } catch (requestError) {
      notify(
        requestError?.response?.data?.message || t("unableDeleteVisa"),
        "error",
      );
    } finally {
      setSaving(false);
    }
  };

  const loadHistory = async (requirement) => {
    try {
      const response = await api.get(
        `/requirements/${requirement._id}/history`,
      );
      setHistory(response.data.versions || []);
    } catch (requestError) {
      notify(
        requestError?.response?.data?.message || t("unableLoadHistory"),
        "error",
      );
    }
  };

  const updateQuery = (value, setter) => {
    setter(value);
    setPage(1);
  };

  return (
    <div className="vreq-page">
      <header className="vreq-page-header">
        <div>
          <h1>{t("visaRequirementsTitle")}</h1>
          <p>{t("manageVisaPrograms")}</p>
        </div>
        <button
          type="button"
          className="vreq-button vreq-button-primary"
          onClick={() =>
            formRef.current?.scrollIntoView({ behavior: "smooth" })
          }
        >
          <Plus size={17} /> {t("createVisaCode")}
        </button>
      </header>

      <section className="vreq-create-card" ref={formRef}>
        <div className="vreq-section-heading">
          <div>
            <h2>
              {editingId
                ? t("editVisaRequirements")
                : t("createVisaRequirements")}
            </h2>
            <p>{t("configureTravelDetails")}</p>
          </div>
          {editingId && (
            <button
              type="button"
              className="vreq-button vreq-button-secondary vreq-cancel-edit"
              onClick={resetForm}
            >
              <X size={16} /> {t("cancelEdit")}
            </button>
          )}
        </div>

        <form onSubmit={submitVisa}>
          <div className="vreq-field vreq-visa-type-field">
            <label className="vreq-visa-type-label" htmlFor="vreq-visa-type">
              <span>{t("visaTypeLabel")}</span>
              <span
                className="vreq-visa-type-info"
                title={t("chooseVisaTypeDescription")}
                aria-label={t("chooseVisaTypeDescription")}
                role="img"
              >
                <Info size={16} strokeWidth={2.25} aria-hidden="true" />
              </span>
            </label>
            <VisaTypeDropdown
              value={visaForm.visa_type}
              error={visaTypeError}
              onChange={handleVisaTypeChange}
            />
            {visaTypeError && (
              <span
                className="vreq-visa-code-error"
                id="vreq-visa-type-error"
                role="alert"
              >
                {visaTypeError}
              </span>
            )}
          </div>

          <div className="vreq-form-grid vreq-visa-code-fields">
            <div className="vreq-field">
              <span id="vreq-visa-code-label">{t("visaCode")}</span>
              <div className="vreq-visa-code-control">
                <input
                  id="vreq-visa-code"
                  required
                  disabled={!visaForm.visa_type}
                  aria-labelledby="vreq-visa-code-label"
                  aria-describedby="vreq-visa-code-feedback vreq-visa-code-help"
                  aria-invalid={Boolean(visaCodeError)}
                  autoCapitalize="characters"
                  autoComplete="off"
                  spellCheck={false}
                  value={visaForm.visaTypeCode}
                  onInvalid={(event) => {
                    const message = event.currentTarget.validity.valueMissing
                      ? t("visaCodeRequired")
                      : "";
                    setVisaCodeError(message);
                  }}
                  onChange={(event) => handleVisaCodeChange(event.target.value)}
                  onBlur={(event) =>
                    handleVisaCodeChange(event.currentTarget.value.trim(), true)
                  }
                  placeholder={t("enterVisaCode")}
                />
              </div>
              <div
                className="vreq-visa-code-feedback"
                id="vreq-visa-code-feedback"
                aria-live="polite"
              >
                {visaCodeError && (
                  <span className="vreq-visa-code-error" role="alert">
                    {visaCodeError}
                  </span>
                )}
              </div>
              <p className="vreq-visa-code-help" id="vreq-visa-code-help">
                {t("visaCodePrefixHelp")}
              </p>
            </div>
            <div className="vreq-field">
              <span>{t("country")}</span>
              <CountryDropdown
                countries={activeCountries}
                visaType={visaForm.visa_type}
                language={i18n.language}
                value={visaForm.countryId}
                onChange={handleCountryChange}
                label={t("country")}
                placeholder={
                  visaForm.visa_type
                    ? t("selectCountry")
                    : t("selectVisaTypeFirst")
                }
                disabled={!visaForm.visa_type}
                triggerRef={countryDropdownRef}
              />
              {detectedVisaCountry &&
                visaForm.countryId &&
                detectedVisaCountry._id !== visaForm.countryId && (
                  <p className="vreq-country-warning" role="alert">
                    {t("visaCodeCountryConflict", {
                      country: getCountryDisplayName(
                        detectedVisaCountry,
                        i18n.language,
                      ),
                    })}
                  </p>
                )}
            </div>
          </div>

          <div className="vreq-requirement-heading">
            <div>
              <h3>{t("documentRequirements")}</h3>
            </div>
          </div>
          <div className="vreq-requirement-list">
            {requirementDrafts.map((item, index) => (
              <RequirementEditor
                key={item._draftId}
                item={item}
                index={index}
                expanded={expandedRequirementIds.has(item._draftId)}
                cardRef={
                  item._draftId === newRequirementId
                    ? newRequirementCardRef
                    : undefined
                }
                nameInputRef={
                  item._draftId === newRequirementId
                    ? newRequirementNameInputRef
                    : undefined
                }
                onFocus={() => {
                  activeRequirementIdRef.current = item._draftId;
                }}
                canRemove={requirementDrafts.length > 1}
                showApplicabilityConditions={isChinaVisa}
                onChange={(next) => setDraft(item._draftId, next)}
                onExpandedChange={(expanded) =>
                  dispatchRequirementDraft({
                    type: "set-expanded",
                    draftId: item._draftId,
                    expanded,
                  })
                }
                onRemove={() => {
                  dispatchRequirementDraft({
                    type: "remove",
                    draftId: item._draftId,
                  });
                  if (activeRequirementIdRef.current === item._draftId) {
                    activeRequirementIdRef.current = "";
                  }
                  if (newRequirementId === item._draftId) {
                    setNewRequirementId("");
                  }
                }}
              />
            ))}
          </div>
          <div className="vreq-requirement-actions" style={{ marginTop: 12 }}>
            <button
              type="button"
              className="vreq-button vreq-button-primary"
              onClick={() => {
                const draft = createRequirementDraft({
                  ...EMPTY_REQUIREMENT,
                  displayOrder: requirementDrafts.length,
                });
                dispatchRequirementDraft({
                  type: "add",
                  item: draft,
                  collapseDraftId: activeRequirementIdRef.current,
                });
                setNewRequirementId(draft._draftId);
              }}
            >
              <Plus size={16} /> {t("addRequirement")}
            </button>
          </div>
          <div className="vreq-point-summary">
            <span>{t("reqActiveMaximumPoints")}</span>
            <strong>
              {activeMaximumPoints.toFixed(2).replace(/\.00$/, "")} / 100 ·
              {t("reqRemainingPoints", {
                points: liveRemainingPoints.toFixed(2).replace(/\.00$/, ""),
              })}
            </strong>
          </div>

          <div className="vreq-form-actions">
            <button
              type="button"
              className="vreq-button vreq-button-secondary"
              onClick={resetForm}
              disabled={saving}
            >
              {t("reset")}
            </button>
            <button
              type="submit"
              className="vreq-button vreq-button-primary"
              disabled={saving}
            >
              {saving
                ? t("saving")
                : editingId
                  ? t("saveChanges")
                  : t("createVisaRequirementsButton")}
            </button>
          </div>
        </form>
      </section>

      <section className="vreq-list-card">
        <div className="vreq-list-header">
          <div className="vreq-list-title">
            <div>
              <h2>{t("visaCodeDirectory")}</h2>
              <p>{t("browseManagePrograms")}</p>
            </div>
          </div>
          <div className="vreq-record-count">
            <span>{visibleVisas.length}</span> {t("records")}
          </div>
        </div>
        <div className="vreq-toolbar">
          <label className="vreq-search">
            <Search size={17} />
            <input
              value={query}
              onChange={(event) => updateQuery(event.target.value, setQuery)}
              placeholder={t("searchVisaCountry")}
              aria-label={t("searchVisaCountry")}
            />
            {query && (
              <button
                type="button"
                aria-label={t("clearSearch")}
                onClick={() => updateQuery("", setQuery)}
              >
                <X size={15} />
              </button>
            )}
          </label>
          <VisaFilterDropdown
            icon={Filter}
            label={t("filterCountry")}
            value={countryFilter}
            options={[
              { value: "", label: t("allCountries") },
              ...countryDestinationFilterOptions.map((destination) => ({
                value: destination.value,
                label: destination.label,
                icon: destination.isRegion ? (
                  <Globe2
                    className="vreq-country-flag-fallback"
                    size={16}
                    aria-hidden="true"
                  />
                ) : (
                  <img
                    className="vreq-country-flag"
                    src={countryFlagAsset(destination.isoCode)}
                    alt=""
                    aria-hidden="true"
                    draggable="false"
                  />
                ),
              })),
            ]}
            onChange={(value) => updateQuery(value, setCountryFilter)}
          />
          <VisaFilterDropdown
            icon={ListFilter}
            label={t("filterTravelPurpose")}
            value={typeFilter}
            options={[
              { value: "", label: t("allPurposes") },
              ...new Set([
                ...categories,
                "Tourist",
                "Business",
                "Student",
                "Work",
                "Transit",
                "Family",
              ]),
            ].map((category) =>
              typeof category === "string"
                ? {
                    value: category,
                    label: t(category.toLowerCase(), {
                      defaultValue: category,
                    }),
                  }
                : category,
            )}
            onChange={(value) => updateQuery(value, setTypeFilter)}
          />
          <VisaFilterDropdown
            icon={Globe2}
            label={t("filterVisaClassification")}
            value={visaTypeFilter}
            options={[
              { value: "", label: t("allVisaTypes") },
              ...VISA_TYPE_OPTIONS.map((option) => ({
                value: option.value,
                label: t(option.labelKey),
                icon:
                  option.value === "KHMER_VISA" ? (
                    <img
                      className="vreq-country-flag"
                      src={CAMBODIA_FLAG}
                      alt=""
                      aria-hidden="true"
                      draggable="false"
                    />
                  ) : (
                    <span aria-hidden="true">🌐</span>
                  ),
              })),
            ]}
            onChange={(value) => updateQuery(value, setVisaTypeFilter)}
          />
          <VisaFilterDropdown
            icon={ShieldCheck}
            label={t("filterVisaStatus")}
            value={statusFilter}
            options={[
              { value: "active", label: t("activeOnly") },
              { value: "all", label: t("allStatuses") },
              { value: "archived", label: t("archivedOnly") },
            ]}
            onChange={(value) => updateQuery(value, setStatusFilter)}
          />
          <button
            type="button"
            className="vreq-sort-button"
            onClick={() => setSortNewest((current) => !current)}
            aria-label={t("sortByUpdated")}
          >
            {sortNewest ? <ArrowDown size={16} /> : <ArrowUp size={16} />}
            {t("latestUpdated")}
          </button>
        </div>

        {loading ? (
          <div
            className="vreq-skeleton-list"
            aria-label={t("loadingVisaCodes")}
          >
            {Array.from({ length: 5 }, (_, index) => (
              <div className="vreq-skeleton-row" key={index}>
                <span />
                <span />
                <span />
                <span />
              </div>
            ))}
          </div>
        ) : currentVisas.length ? (
          <>
            <div
              className="vreq-table-wrap"
              tabIndex={0}
              role="region"
              aria-label={t("reqVisaProgramDirectory")}
            >
              <table className="vreq-table">
                <colgroup>
                  <col style={{ width: "32%" }} />
                  <col style={{ width: "17%" }} />
                  <col style={{ width: "16%" }} />
                  <col style={{ width: "13%" }} />
                  <col style={{ width: "7%" }} />
                  <col style={{ width: "9%" }} />
                  <col style={{ width: "54px" }} />
                </colgroup>
                <thead>
                  <tr>
                    <th>{t("visaCode")}</th>
                    <th>{t("countryColumn")}</th>
                    <th>{t("travelPurposeColumn")}</th>
                    <th>{t("visaTypeColumn")}</th>
                    <th>{t("requirementsColumn")}</th>
                    <th>{t("status")}</th>
                    <th>
                      <span className="vreq-visually-hidden">
                        {t("actions")}
                      </span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {currentVisas.map((visa) => {
                    const country = countriesById.get(visa.countryId);
                    const isSchengenRegion = visa.destination === "Schengen";
                    const countryFlag = isSchengenRegion
                      ? ""
                      : countryFlagAsset(visa.countryCode || country?.isoCode);
                    const countryName = isSchengenRegion
                      ? getCountryDisplayName(
                          { destinationName: "Schengen" },
                          i18n.language,
                        )
                      : getCountryDisplayName(
                          country || {
                            name: visa.destination,
                            isoCode: visa.countryCode,
                          },
                          i18n.language,
                        );
                    const count = (
                      requirementsByVisa.get(visa._id) || []
                    ).filter((item) => item.status !== "ARCHIVED").length;
                    return (
                      <tr key={visa._id}>
                        <td>
                          <button
                            type="button"
                            className="vreq-code-link"
                            title={displayVisaCode(visa)}
                            onClick={() => setSelectedVisa(visa)}
                          >
                            <code>{displayVisaCode(visa)}</code>
                          </button>
                        </td>
                        <td>
                          <span className="vreq-country-cell">
                            {countryFlag ? (
                              <img
                                className="vreq-table-flag"
                                src={countryFlag}
                                alt=""
                                aria-hidden="true"
                                draggable="false"
                              />
                            ) : (
                              <Globe2
                                className="vreq-table-flag-fallback"
                                size={16}
                                aria-hidden="true"
                              />
                            )}
                            <span className="vreq-country-copy">
                              <span className="vreq-country-name">
                                {countryName}
                              </span>
                            </span>
                          </span>
                        </td>
                        <td>
                          <span className="vreq-purpose-name">
                            {translateVisaPurpose(visa, purposeOptions, t)}
                          </span>
                        </td>
                        <td>
                          <span className="vreq-table-type">
                            {isVisaType(visa.visa_type)
                              ? t(
                                  VISA_TYPE_OPTIONS.find(
                                    (option) =>
                                      option.value ===
                                      String(visa.visa_type || "")
                                        .trim()
                                        .toUpperCase(),
                                  )?.labelKey || "visaTypeLabel",
                                )
                              : t("classificationRequired")}
                          </span>
                        </td>
                        <td>
                          <span className="vreq-count">
                            <FileCheck2 size={15} /> {count}
                          </span>
                        </td>
                        <td>
                          <span
                            className={`vreq-status ${visa.active ? "is-active" : "is-inactive"}`}
                          >
                            <i /> {visa.active ? t("active") : t("inactive")}
                          </span>
                        </td>
                        <td>
                          <div className="vreq-row-menu-wrap">
                            <button
                              type="button"
                              className="vreq-icon-button"
                              aria-label={`${t("actionsFor")} ${displayVisaCode(visa)}`}
                              aria-haspopup="menu"
                              aria-expanded={menuId === visa._id}
                              onClick={() =>
                                setMenuId((current) =>
                                  current === visa._id ? "" : visa._id,
                                )
                              }
                            >
                              <Ellipsis size={19} />
                            </button>
                            {menuId === visa._id && (
                              <div className="vreq-action-menu" role="menu">
                                {!isVisaType(visa.visa_type) && (
                                  <button
                                    role="menuitem"
                                    type="button"
                                    onClick={() => {
                                      setMenuId("");
                                      setClassificationTarget(visa);
                                      setClassificationValue("");
                                    }}
                                  >
                                    <ShieldCheck size={15} />{" "}
                                    {t("classifyVisaType")}
                                  </button>
                                )}
                                <button
                                  role="menuitem"
                                  type="button"
                                  onClick={() => setSelectedVisa(visa)}
                                >
                                  <FileCheck2 size={15} /> {t("viewDetails")}
                                </button>
                                <button
                                  role="menuitem"
                                  type="button"
                                  onClick={() => beginEdit(visa)}
                                >
                                  <Pencil size={15} /> {t("edit")}
                                </button>
                                <button
                                  role="menuitem"
                                  type="button"
                                  onClick={() => duplicateVisa(visa)}
                                >
                                  <Copy size={15} /> {t("duplicate")}
                                </button>
                                <button
                                  role="menuitem"
                                  type="button"
                                  onClick={() => toggleVisa(visa)}
                                >
                                  <ShieldCheck size={15} />{" "}
                                  {visa.active ? t("archive") : t("activate")}
                                </button>
                                <button
                                  role="menuitem"
                                  type="button"
                                  className="is-danger"
                                  onClick={() => {
                                    setMenuId("");
                                    setDeleteTarget(visa);
                                  }}
                                >
                                  <Trash2 size={15} /> {t("delete")}
                                </button>
                              </div>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="vreq-pagination">
              <span>
                {t("showing")}{" "}
                <strong>{(currentPage - 1) * PAGE_SIZE + 1}</strong>–
                <strong>
                  {Math.min(currentPage * PAGE_SIZE, visibleVisas.length)}
                </strong>{" "}
                of <strong>{visibleVisas.length}</strong>
              </span>
              <div>
                <button
                  type="button"
                  aria-label={t("previousPage")}
                  disabled={currentPage <= 1}
                  onClick={() => setPage((current) => Math.max(1, current - 1))}
                >
                  <ChevronLeft size={17} />
                </button>
                <span>
                  {t("page")} {currentPage} {t("of")} {pageCount}
                </span>
                <button
                  type="button"
                  aria-label={t("nextPage")}
                  disabled={currentPage >= pageCount}
                  onClick={() =>
                    setPage((current) => Math.min(pageCount, current + 1))
                  }
                >
                  <ChevronRight size={17} />
                </button>
              </div>
            </div>
          </>
        ) : (
          <div className="vreq-empty-state">
            <div>
              <Search size={21} />
            </div>
            <h3>
              {visaTypes.length
                ? t("noMatchingVisaCodes")
                : t("noVisaCodesConfigured")}
            </h3>
            <p>
              {visaTypes.length
                ? t("tryDifferentSearch")
                : t("createProfileDirectory")}
            </p>
            {visaTypes.length > 0 && (
              <button
                type="button"
                className="vreq-button vreq-button-secondary"
                onClick={() => {
                  setQuery("");
                  setCountryFilter("");
                  setTypeFilter("");
                  setVisaTypeFilter("");
                  setStatusFilter("active");
                  setPage(1);
                }}
              >
                {t("clearFilters")}
              </button>
            )}
          </div>
        )}
      </section>

      {history.length > 0 && (
        <section className="vreq-history-card">
          <div className="vreq-history-title">
            <History size={17} /> {t("requirementChangeHistory")}
          </div>
          {history.map((item) => (
            <div key={item._id} className="vreq-history-row">
              <span>
                {t(
                  {
                    CREATE: "reviewActionCreate",
                    CREATED: "reviewActionCreate",
                    UPDATE: "reviewActionUpdate",
                    UPDATED: "reviewActionUpdate",
                    DELETE: "reviewActionDelete",
                    DELETED: "reviewActionDelete",
                  }[String(item.action).toUpperCase()] || item.action,
                )}
              </span>
              <span>
                {item.current?.name ||
                  item.previous?.name ||
                  t("requirementName")}
              </span>
              <span>{item.adminId || t("adminRole")}</span>
              <time>{formatDate(item.createdAt, i18n.language)}</time>
            </div>
          ))}
        </section>
      )}

      {selectedVisa && (
        <div
          className="vreq-modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setSelectedVisa(null);
          }}
        >
          <section
            className="vreq-detail-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="vreq-detail-title"
          >
            <header className="vreq-detail-header">
              <div>
                <h2 id="vreq-detail-title">{displayVisaCode(selectedVisa)}</h2>
                <p>
                  {getCountryDisplayName(
                    selectedCountry || {
                      name: selectedVisa.destination,
                      isoCode: selectedVisa.countryCode,
                    },
                    "en",
                  )}{" "}
                  · {translateVisaPurpose(selectedVisa, purposeOptions, t)}{" "}
                  {t("visaLabel")}
                </p>
              </div>
              <button
                type="button"
                className="vreq-icon-button"
                aria-label={t("closeDetails")}
                onClick={() => setSelectedVisa(null)}
              >
                <X size={19} />
              </button>
            </header>
            <div className="vreq-detail-content">
              <div className="vreq-detail-facts">
                {[
                  [
                    t("travelPurpose"),
                    translateVisaPurpose(selectedVisa, purposeOptions, t),
                  ],
                  [
                    t("visaTypeLabel"),
                    <VisaClassificationBadge
                      visaType={selectedVisa.visa_type}
                      t={t}
                    />,
                  ],
                  [
                    t("visaDuration"),
                    translateVisaDuration(selectedVisa, t, purposeOptions),
                  ],
                  [
                    t("allowedStay"),
                    translateAllowedStay(selectedVisa, t, purposeOptions),
                  ],
                  [
                    t("entryType"),
                    translateEntryType(
                      selectedVisa.entryType,
                      selectedVisa.visaTypeCode,
                      t,
                      purposeOptions,
                    ),
                  ],
                  [
                    t("visaFormat"),
                    translateVisaFormat(selectedVisa, t, purposeOptions),
                  ],
                  [
                    t("nationality"),
                    selectedNationalityCountry
                      ? `${getCountryDisplayName(
                          selectedNationalityCountry,
                          i18n.language,
                        )} (${selectedVisa.applicantNationality})`
                      : selectedVisa.applicantNationality,
                  ],
                  [
                    t("status"),
                    selectedVisa.active ? t("active") : t("archived"),
                  ],
                ].map(([label, value]) => (
                  <div key={label}>
                    <span>{label}</span>
                    <strong>{value || "—"}</strong>
                  </div>
                ))}
              </div>
              <div className="vreq-detail-block">
                <div className="vreq-detail-block-heading">
                  <h3>{t("configuredRequirements")}</h3>
                  <span>
                    {selectedRequirements.length} {t("items")}
                  </span>
                </div>
                {selectedRequirements.length ? (
                  <div className="vreq-detail-requirements">
                    {selectedRequirements
                      .sort(
                        (left, right) =>
                          (left.displayOrder || 0) - (right.displayOrder || 0),
                      )
                      .map((item) => (
                        <article key={item._id}>
                          <span className="vreq-detail-doc-icon">
                            <FileCheck2 size={17} />
                          </span>
                          <div>
                            <strong>{item.name}</strong>
                            <small>
                              {DOCUMENT_TYPES.find(
                                ([value]) => value === inferDocumentType(item),
                              )?.[1] || "Other Supporting Documents"}
                              {" · "}
                              {(item.acceptedFormats || [])
                                .join(", ")
                                .toUpperCase()}{" "}
                              · {item.weight ?? 0} {t("points")}
                              {inferDocumentType(item) === "BANK_STATEMENT" &&
                                item.documentConfiguration?.minimumBalanceUsd !=
                                  null && (
                                  <>
                                    {" · "}
                                    Minimum balance: USD{" "}
                                    {Number(
                                      item.documentConfiguration
                                        .minimumBalanceUsd,
                                    ).toLocaleString(
                                      i18n.language === "kh"
                                        ? "km-KH"
                                        : "en-US",
                                    )}
                                  </>
                                )}
                              {inferDocumentType(item) === "FIXED_DEPOSIT" &&
                                item.documentConfiguration
                                  ?.minimumDepositAmountUsd != null && (
                                  <>
                                    {" · Minimum USD "}
                                    {Number(
                                      item.documentConfiguration
                                        .minimumDepositAmountUsd,
                                    ).toLocaleString(
                                      i18n.language === "kh"
                                        ? "km-KH"
                                        : "en-US",
                                    )}
                                  </>
                                )}
                            </small>
                          </div>
                          <span
                            className={`vreq-status ${item.required ? "is-active" : "is-optional"}`}
                          >
                            <i />{" "}
                            {item.required ? t("required") : t("optional")}
                          </span>
                          <button
                            type="button"
                            className="vreq-icon-button"
                            aria-label={`${t("viewRequirementHistory")} ${item.name}`}
                            onClick={() => loadHistory(item)}
                          >
                            <History size={16} />
                          </button>
                        </article>
                      ))}
                  </div>
                ) : (
                  <p className="vreq-detail-empty">
                    {t("noActiveRequirements")}
                  </p>
                )}
              </div>
              <div className="vreq-detail-block">
                <h3>{t("additionalNotes")}</h3>
                <p className="vreq-notes-display">
                  {selectedVisa.additionalNotes || t("noAdditionalNotes")}
                </p>
              </div>
              <div className="vreq-detail-dates">
                <span>
                  {t("createdDate")}{" "}
                  {formatDate(selectedVisa.createdAt, i18n.language)}
                </span>
                <span>
                  {t("updatedDate")}{" "}
                  {formatDate(selectedVisa.updatedAt, i18n.language)}
                </span>
                {selectedVisa.effectiveDate && (
                  <span>
                    {t("effective")}{" "}
                    {formatDate(selectedVisa.effectiveDate, i18n.language)}
                  </span>
                )}
              </div>
            </div>
            <footer className="vreq-detail-actions">
              <button
                type="button"
                className="vreq-button vreq-button-danger-outline"
                onClick={() => setDeleteTarget(selectedVisa)}
              >
                <Trash2 size={16} /> {t("delete")}
              </button>
              <button
                type="button"
                className="vreq-button vreq-button-primary"
                onClick={() => beginEdit(selectedVisa)}
              >
                <Pencil size={16} /> {t("editVisaRequirements")}
              </button>
            </footer>
          </section>
        </div>
      )}

      {classificationTarget && (
        <div
          className="vreq-modal-backdrop vreq-confirm-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setClassificationTarget(null);
              setClassificationValue("");
            }
          }}
        >
          <section
            className="vreq-confirm-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="vreq-classification-title"
            aria-describedby="vreq-classification-description"
          >
            <span className="vreq-confirm-icon is-classification">
              <ShieldCheck size={21} />
            </span>
            <h2 id="vreq-classification-title">{t("classifyVisaTypeTitle")}</h2>
            <p id="vreq-classification-description">
              <strong>{classificationTarget.visaTypeCode}</strong>{" "}
              {t("classifyVisaTypeDescription")}
            </p>
            <form
              className="vreq-classification-form"
              onSubmit={(event) => {
                event.preventDefault();
                void saveLegacyClassification();
              }}
            >
              <label className="vreq-field" htmlFor="vreq-classification-type">
                {t("visaTypeLabel")}
                <VisaTypeDropdown
                  id="vreq-classification-type"
                  value={classificationValue}
                  error=""
                  onChange={setClassificationValue}
                />
              </label>
              <div className="vreq-confirm-actions">
                <button
                  type="button"
                  className="vreq-button vreq-button-secondary"
                  onClick={() => {
                    setClassificationTarget(null);
                    setClassificationValue("");
                  }}
                  disabled={saving}
                >
                  {t("cancel")}
                </button>
                <button
                  type="submit"
                  className="vreq-button vreq-button-primary"
                  disabled={!isVisaType(classificationValue) || saving}
                >
                  {saving ? t("saving") : t("saveChanges")}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {deleteTarget && (
        <div
          className="vreq-modal-backdrop vreq-confirm-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setDeleteTarget(null);
          }}
        >
          <section
            className="vreq-confirm-modal"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="vreq-confirm-title"
            aria-describedby="vreq-confirm-description"
          >
            <span className="vreq-confirm-icon">
              <CircleAlert size={21} />
            </span>
            <h2 id="vreq-confirm-title">{t("deleteVisaConfirm")}</h2>
            <p id="vreq-confirm-description">
              <strong>{deleteTarget.visaTypeCode}</strong>{" "}
              {t("deleteVisaExplanation")}
            </p>
            <div className="vreq-confirm-actions">
              <button
                type="button"
                className="vreq-button vreq-button-secondary"
                onClick={() => setDeleteTarget(null)}
                disabled={saving}
              >
                {t("cancel")}
              </button>
              <button
                type="button"
                className="vreq-button vreq-button-danger"
                onClick={deleteVisa}
                disabled={saving}
              >
                {saving ? t("deleting") : t("confirmDelete")}
              </button>
            </div>
          </section>
        </div>
      )}

      {toast && (
        <Toast
          message={toast.message}
          type={toast.type}
          onClose={() => setToast(null)}
        />
      )}
    </div>
  );
}
