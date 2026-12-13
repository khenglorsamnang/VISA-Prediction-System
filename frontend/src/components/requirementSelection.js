const DEFAULT_FORMATS = ["pdf", "jpg", "jpeg", "png"];

export const DOCUMENT_CATEGORY_SECTIONS = [
  { key: "personal", romanNumeral: "I", title: "Personal Documents" },
  { key: "employment", romanNumeral: "II", title: "Employment Documents" },
  { key: "family", romanNumeral: "III", title: "Family Documents" },
  { key: "other", romanNumeral: "IV", title: "Other Documents" },
];

export const EMPLOYMENT_DOCUMENT_SUBCATEGORIES = [
  { key: "employee", title: "Employee" },
  { key: "company", title: "Company Owner" },
  { key: "businessOwner", title: "Business Owner" },
];

const EMPLOYMENT_SUBCATEGORY_TITLES = Object.fromEntries(
  EMPLOYMENT_DOCUMENT_SUBCATEGORIES.map(({ key, title }) => [key, title]),
);

export function getDocumentCategoryView(
  documentGroups,
  categoryKey,
  employmentSelection,
) {
  if (categoryKey === "employment") {
    const selected = Array.isArray(employmentSelection)
      ? employmentSelection
      : null;

    return {
      requirements: [],
      subcategories: EMPLOYMENT_DOCUMENT_SUBCATEGORIES.map(
        ({ key, title }) => ({
          key,
          title,
          requirements: documentGroups?.employment?.[key] || [],
        }),
      ).filter((subcategory) =>
        selected
          ? selected.includes(subcategory.key)
          : subcategory.requirements.length > 0,
      ),
    };
  }

  const requirements = documentGroups?.[categoryKey];
  return {
    requirements: Array.isArray(requirements) ? requirements : [],
    subcategories: [],
  };
}

export function filterVerificationResultsByRequirements(results, requirements) {
  const applicableIds = new Set(
    (Array.isArray(requirements) ? requirements : [])
      .map((item) => String(item?.requirementId || item?._id || ""))
      .filter(Boolean),
  );
  return (Array.isArray(results) ? results : []).filter((item) =>
    applicableIds.has(String(item?.requirementId || "")),
  );
}

const normalize = (value) =>
  String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

export function getEmploymentTypeField(configuration = []) {
  return configuration.find((field) =>
    /employment|occupation|work.?type|business.?type|company.?type|employer/i.test(
      `${field.key || ""} ${field.label || ""}`,
    ),
  );
}

const employmentSubcategoryForValue = (value, field = {}) => {
  const type = normalize(value);
  if (!type) return null;
  if (/business owner|business ownership|proprietor|self employed|owner/.test(type)) {
    return "businessOwner";
  }
  if (
    /employee|employed|salaried|staff|worker/.test(type) ||
    /employer/i.test(`${field.key || ""} ${field.label || ""}`)
  ) {
    return "employee";
  }
  if (/company|corporate|business/.test(type)) return "company";
  return null;
};

export function employmentTypeValueForSubcategory(field, subcategory) {
  const title = EMPLOYMENT_SUBCATEGORY_TITLES[subcategory];
  if (!title) return null;
  if (field?.inputType !== "select") return title;
  return (
    (field.options || []).find(
      (option) =>
        employmentSubcategoryForValue(option, field) === subcategory,
    ) || null
  );
}

export function updateEmploymentTypeSelection(
  currentSelection,
  subcategory,
  checked,
) {
  const selected = Array.isArray(currentSelection) ? currentSelection : [];
  return checked
    ? [...new Set([...selected, subcategory])]
    : selected.filter((item) => item !== subcategory);
}

const requirementType = (requirement) => {
  const explicitType = normalize(requirement.documentType);
  if (explicitType) return explicitType;

  const identity = `${requirement.code || ""} ${requirement.name || ""}`;
  if (/bank.?statement/i.test(identity)) return "bank statement";
  if (/fixed.?deposit/i.test(identity)) return "fixed deposit";
  if (/passport/i.test(identity)) return "passport";
  if (/photo|photograph/i.test(identity)) return "photo";
  if (/national.?id/i.test(identity)) return "national id";
  return "";
};

const requirementIdentity = (requirement) => ({
  type: requirementType(requirement),
  code: normalize(requirement.code),
  name: normalize(requirement.name),
});

const CATEGORY_VALUES = {
  personal: "personal",
  "personal documents": "personal",
  employment: "employment",
  "employment documents": "employment",
  family: "family",
  "family documents": "family",
  other: "other",
  "other documents": "other",
};

const normalizeEmploymentSubcategory = (value) => {
  const subcategory = normalize(value).replace(/\s/g, "");
  if (subcategory === "employee") return "employee";
  if (subcategory === "company") return "company";
  if (subcategory === "businessowner") return "businessOwner";
  return null;
};

const employmentSubcategory = (requirement, applicantSubcategory) => {
  const identity = `${requirement.code || ""} ${requirement.name || ""}`;
  if (/business.?owner|ownership|proprietor|self.?employed/i.test(identity)) {
    return "businessOwner";
  }
  if (/company|corporate|profile/i.test(identity)) {
    return "company";
  }
  if (
    String(requirement.documentType || "").toUpperCase() ===
      "EMPLOYMENT_CERTIFICATE" ||
    /employee|employment|salary|payslip|pay.?slip|work.?id|contract|letter.?of.?leave|leave.?letter/i.test(
      identity,
    )
  ) {
    return "employee";
  }
  if (/business|license|registration|tax/i.test(identity)) {
    return applicantSubcategory === "businessOwner"
      ? "businessOwner"
      : "company";
  }
  return "employee";
};

export function getRequirementClassification(
  requirement,
  applicantSubcategory = null,
) {
  const explicitCategory =
    CATEGORY_VALUES[normalize(requirement.category)] || null;
  if (explicitCategory) {
    return {
      category: explicitCategory,
      subcategory:
        explicitCategory === "employment"
          ? normalizeEmploymentSubcategory(
              requirement.employmentSubcategory,
            ) || employmentSubcategory(requirement, applicantSubcategory)
          : null,
    };
  }

  const type = String(requirement.documentType || "").toUpperCase();
  const identity = `${requirement.code || ""} ${requirement.name || ""}`;
  if (
    ["PASSPORT", "PHOTO", "NATIONAL_ID", "BANK_STATEMENT", "FIXED_DEPOSIT"].includes(
      type,
    ) ||
    /passport|photo|photograph|national.?id|identity|identification|bank.?statement/i.test(
      identity,
    )
  ) {
    return { category: "personal", subcategory: null };
  }
  if (/marriage|family|spouse|child|birth.?certificate|family.?support/i.test(identity)) {
    return { category: "family", subcategory: null };
  }
  if (
    ["EMPLOYMENT_CERTIFICATE", "BUSINESS_DOCUMENTS"].includes(type) ||
    /employment|employee|employer|company|business|salary|payslip|pay.?slip|work.?id|contract|letter.?of.?leave|leave.?letter/i.test(
      identity,
    )
  ) {
    return {
      category: "employment",
      subcategory: employmentSubcategory(requirement, applicantSubcategory),
    };
  }
  return { category: "other", subcategory: null };
}

export const getApplicantEmploymentSubcategory = (
  configuration = [],
  values = {},
) => {
  const employmentField = getEmploymentTypeField(configuration);
  const value = employmentField
    ? values[employmentField.key]
    : Object.entries(values).find(([key]) =>
        /employment|occupation|work.?type|business.?type|company.?type|employer/i.test(key),
      )?.[1];
  return employmentSubcategoryForValue(value, employmentField);
};

export function groupRequirementsByCategory(
  requirements,
  applicantFieldConfiguration = [],
  applicantFieldValues = {},
  employmentSelection,
) {
  const grouped = {
    personal: [],
    employment: {
      employee: [],
      company: [],
      businessOwner: [],
    },
    family: [],
    other: [],
  };
  const subcategoryRequirements = {
    employee: [],
    company: [],
    businessOwner: [],
  };
  const applicantSubcategory = getApplicantEmploymentSubcategory(
    applicantFieldConfiguration,
    applicantFieldValues,
  );
  const selectedSubcategories = Array.isArray(employmentSelection)
    ? employmentSelection.filter((key) =>
        Object.prototype.hasOwnProperty.call(subcategoryRequirements, key),
      )
    : null;
  for (const requirement of requirements || []) {
    const classification = getRequirementClassification(
      requirement,
      selectedSubcategories?.length === 1
        ? selectedSubcategories[0]
        : applicantSubcategory,
    );
    if (classification.category === "employment") {
      subcategoryRequirements[classification.subcategory].push(requirement);
      continue;
    }
    grouped[classification.category].push(requirement);
  }

  const configuredSubcategories = Object.entries(subcategoryRequirements)
    .filter(([, items]) => items.length)
    .map(([subcategory]) => subcategory);
  const applicableSubcategories =
    selectedSubcategories ||
    (applicantSubcategory
      ? [applicantSubcategory]
      : configuredSubcategories.length === 1
        ? configuredSubcategories
        : []);
  for (const subcategory of applicableSubcategories) {
    grouped.employment[subcategory] = subcategoryRequirements[subcategory];
  }

  return grouped;
}

export function canAddBankStatementFiles(
  uploadedCount,
  pendingCount,
  incomingCount,
  maxFiles = 3,
) {
  return (
    [uploadedCount, pendingCount, incomingCount].every(
      (count) => Number.isInteger(count) && count >= 0,
    ) &&
    Number.isInteger(maxFiles) &&
    maxFiles >= 1 &&
    maxFiles <= 3 &&
    uploadedCount + pendingCount + incomingCount <= maxFiles
  );
}

export function isRequirementComplete(fileState) {
  return Boolean(
    fileState?.status === "Uploaded" ||
      fileState?.documents?.length ||
      (fileState?.file && !fileState.validationError),
  );
}

export function getRequirementUploadStatus(fileState) {
  const savedDocument =
    Boolean(fileState?.documentId) ||
    fileState?.documents?.some(
      (document) =>
        Boolean(document?._id || document?.documentId) &&
        !["DELETED", "REPLACED"].includes(
          String(document.status || "").toUpperCase(),
        ),
    );
  if (savedDocument) return "UPLOADED";

  const rawStatus = String(
    fileState?.uploadStatus || fileState?.status || "",
  ).toUpperCase().replaceAll(" ", "_");
  if (rawStatus === "UPLOADED") return "NOT_UPLOADED";
  if (
    [
      "NOT_UPLOADED",
      "READY_TO_UPLOAD",
      "UPLOADING",
      "UPLOAD_FAILED",
    ].includes(rawStatus)
  ) {
    return rawStatus;
  }
  if (fileState?.file || fileState?.pendingFiles?.length) {
    return "READY_TO_UPLOAD";
  }
  return "NOT_UPLOADED";
}

export function isRequirementUploaded(fileState) {
  return getRequirementUploadStatus(fileState) === "UPLOADED";
}

export function recordUploadedRequirementDocument(
  fileState,
  document,
  uploadedFile,
  replacedDocumentId = "",
) {
  if (!document?._id) {
    throw new TypeError("A persisted document ID is required");
  }

  const pendingFiles = Array.isArray(fileState?.pendingFiles)
    ? fileState.pendingFiles.filter((item) => item.file !== uploadedFile)
    : [];
  const documents = [
    ...(Array.isArray(fileState?.documents) ? fileState.documents : []).filter(
      (item) =>
        item._id !== document._id &&
        item._id !== replacedDocumentId &&
        !["DELETED", "REPLACED"].includes(
          String(item.status || "").toUpperCase(),
        ),
    ),
    document,
  ];
  const isPendingUpload = pendingFiles.some(
    (item) => item.uploadStatus === "UPLOADING",
  );

  return {
    ...fileState,
    documents,
    pendingFiles,
    file: pendingFiles[0]?.file || null,
    documentId: document._id,
    fileName: document.fileName || "",
    size: document.size || 0,
    uploadStatus: "UPLOADED",
    status: isPendingUpload
      ? "Uploading"
      : pendingFiles.length
        ? "Ready to upload"
        : "Uploaded",
    error: "",
  };
}

export function removeRequirementDocumentRecord(fileState, documentId) {
  const documents = (Array.isArray(fileState?.documents)
    ? fileState.documents
    : []
  ).filter(
    (document) =>
      document._id !== documentId &&
      !["DELETED", "REPLACED"].includes(
        String(document.status || "").toUpperCase(),
      ),
  );
  const latest = documents[documents.length - 1];
  const pendingFiles = Array.isArray(fileState?.pendingFiles)
    ? fileState.pendingFiles
    : [];
  const pendingStatus = pendingFiles[0]?.uploadStatus || "READY_TO_UPLOAD";
  const pendingLabel =
    pendingStatus === "UPLOAD_FAILED"
      ? "Upload failed"
      : pendingStatus === "UPLOADING"
        ? "Uploading"
        : "Ready to upload";

  return {
    ...fileState,
    documents,
    documentId: latest?._id || "",
    fileName: latest?.fileName || "",
    size: latest?.size || 0,
    uploadStatus: documents.length
      ? "UPLOADED"
      : pendingFiles.length
        ? pendingStatus
        : "NOT_UPLOADED",
    status: documents.length
      ? "Uploaded"
      : pendingFiles.length
        ? pendingLabel
        : "Not uploaded",
  };
}

export function getRequirementBadgeLabel(requirement, isUploaded) {
  if (isUploaded) return "uploaded";
  if (requirement?.required) return "required";
  return requirement?.conditional ? "conditionalRequirement" : "optional";
}

export function getDocumentPreviewKind(document) {
  const mimeType = String(document?.mimeType || "").toLowerCase();
  const extension = String(document?.fileName || "")
    .split(".")
    .pop()
    .toLowerCase();
  if (mimeType === "application/pdf" || extension === "pdf") return "pdf";
  if (
    mimeType.startsWith("image/") ||
    ["jpg", "jpeg", "png"].includes(extension)
  ) {
    return "image";
  }
  return "unsupported";
}

export function getRequiredDocumentProgress(requirements, fileStates = {}) {
  const required = (requirements || []).filter((item) => item.required);
  const completed = required.filter((item) =>
    isRequirementUploaded(fileStates[item._id]),
  ).length;
  const total = required.length;
  return {
    completed,
    total,
    remaining: total - completed,
    percentage: total ? Math.round((completed / total) * 1000) / 10 : 100,
  };
}

export function getApplicableDocumentProgress(requirements, fileStates = {}) {
  const applicable = Array.isArray(requirements) ? requirements : [];
  const uploaded = applicable.filter((item) =>
    isRequirementUploaded(fileStates[item._id]),
  ).length;
  const required = applicable.filter((item) => item.required);
  const requiredCompleted = required.filter((item) =>
    isRequirementUploaded(fileStates[item._id]),
  ).length;
  return {
    totalApplicable: applicable.length,
    uploaded,
    remainingRequired: required.length - requiredCompleted,
    requiredCompleted,
    requiredTotal: required.length,
    completionPercentage: applicable.length
      ? Math.round((uploaded / applicable.length) * 1000) / 10
      : 100,
  };
}

export function toggleExpandedRequirement(currentId, clickedId) {
  return currentId === clickedId ? "" : clickedId;
}

const clearAssessmentState = (fileState, requirement, getMaxFileSize) => {
  const state = {
    ...fileState,
    status: fileState.file ? "Ready to upload" : "Not uploaded",
    error: "",
    validationError: fileState.file
      ? validateRequirementFile(
          requirement,
          fileState.file,
          getMaxFileSize(requirement),
        )
      : null,
  };
  for (const key of [
    "documentId",
    "ocrStatus",
    "workflowStatus",
    "pagesProcessed",
    "totalPages",
    "progressPercent",
    "bankStatementAnalysis",
    "bankStatementCheckPercent",
    "automatedVerification",
    "requirementScore",
  ]) {
    delete state[key];
  }
  return state;
};

export function validateRequirementFile(requirement, file, maxFileSize) {
  const formats = requirement.acceptedFormats || DEFAULT_FORMATS;
  const extension = file?.name?.split(".").pop()?.toLowerCase();
  const accepted =
    formats.includes(extension) ||
    (extension === "jpg" && formats.includes("jpeg")) ||
    (extension === "jpeg" && formats.includes("jpg"));

  if (!file || !accepted) {
    return { kind: "format", formats };
  }
  if (file.size > maxFileSize) {
    return { kind: "size", maxFileSize };
  }
  return null;
}

export function validateConfiguredApplicantFields(configuration, values) {
  for (const field of configuration.filter((item) => item.visible !== false)) {
    const rawValue = values[field.key];
    const value = rawValue == null ? "" : String(rawValue).trim();
    if (!value) {
      if (field.required) return `${field.label} is required`;
      continue;
    }

    const rules = field.validation || {};
    if (
      field.inputType === "email" &&
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
    ) {
      return `${field.label} must be a valid email address`;
    }
    if (field.inputType === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return `${field.label} must be a valid date`;
    }
    if (
      field.inputType === "select" &&
      !(field.options || []).includes(value)
    ) {
      return `${field.label} must be one of the configured options`;
    }
    if (field.inputType === "number") {
      const number = Number(value);
      if (!Number.isFinite(number)) return `${field.label} must be numeric`;
      if (rules.min != null && number < Number(rules.min)) {
        return `${field.label} must be at least ${rules.min}`;
      }
      if (rules.max != null && number > Number(rules.max)) {
        return `${field.label} must be at most ${rules.max}`;
      }
    }
    if (rules.minLength != null && value.length < Number(rules.minLength)) {
      return `${field.label} must contain at least ${rules.minLength} characters`;
    }
    if (rules.maxLength != null && value.length > Number(rules.maxLength)) {
      return `${field.label} must contain at most ${rules.maxLength} characters`;
    }
  }
  return "";
}

export function configuredApplicantFieldValues(configuration, values) {
  return Object.fromEntries(
    configuration
      .filter((field) => field.visible !== false)
      .map((field) => [field.key, values[field.key] ?? ""]),
  );
}

export function buildRequirementReviewRows(
  requirements,
  files,
  verificationResult,
) {
  const checksByRequirement = new Map(
    (verificationResult?.results || []).map((check) => [
      String(check.requirementId || ""),
      check,
    ]),
  );

  return requirements.map((requirement) => {
    const requirementId = String(
      requirement._id || requirement.requirementId || "",
    );
    const fileState = files[requirementId] || {};
    const check = checksByRequirement.get(requirementId);
    const documentStatus = check?.documentStatuses?.find(
      (item) =>
        String(item.documentId || "") === String(fileState.documentId || ""),
    );
    const bankStatement = check?.bankStatements?.find(
      (item) =>
        String(item.documentId || "") === String(fileState.documentId || ""),
    );
    const bankRequirementValidation =
      check?.bankStatementRequirementChecks?.find(
        (item) =>
          String(item.documentId || "") === String(fileState.documentId || ""),
      );
    const bankAnalysis = bankStatement?.analysis;
    const bankScore =
      bankAnalysis?.computedBankScore ?? bankAnalysis?.bankStatementScore;
    const bankScoreAvailable =
      bankScore?.available &&
      bankScore.points != null &&
      Number.isFinite(Number(bankScore.points)) &&
      Number(bankScore.maximum) > 0;
    const isBankStatement = requirementType(requirement) === "bank statement";

    return {
      requirementId,
      name: requirement.name || "Requirement",
      required: requirement.required !== false,
      documentConfiguration: requirement.documentConfiguration || {},
      submissionStatus:
        fileState.status === "Uploaded"
          ? "UPLOADED"
          : fileState.file
            ? "ATTACHED_NOT_UPLOADED"
            : "NOT_UPLOADED",
      ocrStatus:
        documentStatus?.ocrStatus || fileState.ocrStatus || "NOT_AVAILABLE",
      documentVerificationStatus: documentStatus?.status || "NOT_EVALUATED",
      visaRequirementStatus: isBankStatement
        ? bankRequirementValidation?.status || "NOT_EVALUATED"
        : check?.status || "NOT_EVALUATED",
      visaRequirementValidation: bankRequirementValidation || null,
      bankScoringStatus: isBankStatement
        ? check
          ? bankScoreAvailable
            ? "AVAILABLE"
            : "UNAVAILABLE"
          : "NOT_EVALUATED"
        : null,
      bankScore: bankScoreAvailable
        ? {
            points: Number(bankScore.points),
            maximum: Number(bankScore.maximum),
          }
        : null,
      bankScoreReason:
        bankScore?.assessmentNote ||
        bankAnalysis?.statementPeriod?.reason ||
        null,
    };
  });
}

export function reconcileRequirementFiles(
  previousRequirements,
  nextRequirements,
  files,
  documentAvailable,
  getMaxFileSize,
) {
  const nextFiles = { ...files };
  const nextAvailability = { ...documentAvailable };
  const usedPreviousIds = new Set();
  const previousWithFiles = previousRequirements.filter((requirement) => {
    const id = String(requirement._id || requirement.requirementId || "");
    const fileState = files[id];
    return Boolean(fileState?.file || fileState?.status === "Uploaded");
  });

  for (const requirement of nextRequirements) {
    const nextId = String(requirement._id || requirement.requirementId || "");
    const existing = nextFiles[nextId];
    if (existing?.file || existing?.status === "Uploaded") {
      nextFiles[nextId] = clearAssessmentState(
        existing,
        requirement,
        getMaxFileSize,
      );
      usedPreviousIds.add(nextId);
      nextAvailability[nextId] =
        Boolean(nextAvailability[nextId]) ||
        Boolean(existing.file) ||
        existing.status === "Uploaded";
      continue;
    }

    const target = requirementIdentity(requirement);
    const candidates = previousWithFiles.filter((previous) => {
      const previousId = String(previous._id || previous.requirementId || "");
      if (usedPreviousIds.has(previousId)) return false;
      return Boolean(
        files[previousId]?.file || files[previousId]?.status === "Uploaded",
      );
    });
    const matching = (predicate) =>
      candidates.filter((previous) => predicate(requirementIdentity(previous)));
    let matches = target.type
      ? matching(
          (source) =>
            source.type === target.type &&
            source.code &&
            source.code === target.code,
        )
      : [];
    if (matches.length !== 1 && target.type) {
      matches = matching(
        (source) => source.type === target.type && source.name === target.name,
      );
    }
    if (matches.length !== 1 && target.type) {
      const sameTypeSources = matching((source) => source.type === target.type);
      const sameTypeTargets = nextRequirements.filter(
        (candidate) => requirementType(candidate) === target.type,
      );
      if (sameTypeSources.length === 1 && sameTypeTargets.length === 1) {
        matches = sameTypeSources;
      }
    }
    if (matches.length !== 1 && !target.type) {
      matches = matching(
        (source) =>
          (target.code && source.code === target.code) ||
          (target.name && source.name === target.name),
      );
    }
    if (matches.length !== 1) continue;

    const previousId = String(matches[0]._id || matches[0].requirementId || "");
    usedPreviousIds.add(previousId);
    const previousState = files[previousId];
    nextFiles[nextId] = clearAssessmentState(
      previousState,
      requirement,
      getMaxFileSize,
    );
    nextAvailability[nextId] =
      Boolean(documentAvailable[previousId]) ||
      Boolean(previousState.file) ||
      previousState.status === "Uploaded";
  }

  return { files: nextFiles, documentAvailable: nextAvailability };
}

export async function fetchRequirementsForSelection(
  api,
  visaTypeId,
  isCurrentSelection,
  countryId,
  applicantContext = {},
) {
  const conditionParams = {
    ...(applicantContext.gender
      ? { applicantGender: applicantContext.gender }
      : {}),
    ...(applicantContext.age != null
      ? { applicantAge: applicantContext.age }
      : {}),
    ...(applicantContext.maritalStatus
      ? { maritalStatus: applicantContext.maritalStatus }
      : {}),
    ...(applicantContext.previousTravelHistory
      ? { previousTravelHistory: applicantContext.previousTravelHistory }
      : {}),
  };
  const response = await api.get("/requirements", {
    params: {
      visaTypeId,
      ...(countryId ? { countryId } : {}),
      ...conditionParams,
    },
  });
  if (!isCurrentSelection()) return null;
  const result = {
    requirements: response.data.requirements || [],
    applicantFieldConfiguration:
      response.data.applicantFieldConfiguration || [],
    requirementsConfigurationVersion:
      response.data.requirementsConfigurationVersion ?? 0,
  };
  if (Array.isArray(response.data.applicableRequirements)) {
    result.applicableRequirements = response.data.applicableRequirements;
  }
  return result;
}
