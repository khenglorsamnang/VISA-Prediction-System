import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRequirementReviewRows,
  configuredApplicantFieldValues,
  fetchRequirementsForSelection,
  getRequirementClassification,
  getEmploymentTypeField,
  DOCUMENT_CATEGORY_SECTIONS,
  groupRequirementsByCategory,
  getDocumentCategoryView,
  filterVerificationResultsByRequirements,
  getDocumentPreviewKind,
  getRequirementUploadStatus,
  getRequirementBadgeLabel,
  getApplicableDocumentProgress,
  employmentTypeValueForSubcategory,
  getRequiredDocumentProgress,
  isRequirementUploaded,
  isRequirementComplete,
  canAddBankStatementFiles,
  recordUploadedRequirementDocument,
  removeRequirementDocumentRecord,
  toggleExpandedRequirement,
  updateEmploymentTypeSelection,
  reconcileRequirementFiles,
  validateConfiguredApplicantFields,
  validateRequirementFile,
} from "../src/components/requirementSelection.js";

test("document sections expose four categories and only applicable employment requirements", () => {
  const grouped = groupRequirementsByCategory(
    [
      { _id: "passport", name: "Configured Passport", documentType: "PASSPORT" },
      {
        _id: "employee",
        name: "Configured Employment Proof",
        documentType: "EMPLOYMENT_CERTIFICATE",
      },
      { _id: "family", name: "Configured Family Proof", documentType: "FAMILY" },
      { _id: "other", name: "Configured Travel Proof", documentType: "ITINERARY" },
    ],
    [{ key: "employment_type", label: "Employment Type" }],
    { employment_type: "Employee" },
  );

  assert.deepEqual(
    DOCUMENT_CATEGORY_SECTIONS.map(({ title }) => title),
    [
      "Personal Documents",
      "Employment Documents",
      "Family Documents",
      "Other Documents",
    ],
  );
  assert.deepEqual(
    DOCUMENT_CATEGORY_SECTIONS.map(
      ({ romanNumeral, title }) => `${romanNumeral}. ${title}`,
    ),
    [
      "I. Personal Documents",
      "II. Employment Documents",
      "III. Family Documents",
      "IV. Other Documents",
    ],
  );
  assert.deepEqual(
    getDocumentCategoryView(grouped, "personal").requirements.map(
      ({ _id }) => _id,
    ),
    ["passport"],
  );
  assert.deepEqual(
    getDocumentCategoryView(grouped, "employment").subcategories.map(
      ({ key, requirements }) => [key, requirements.map(({ _id }) => _id)],
    ),
    [["employee", ["employee"]]],
  );
  assert.deepEqual(
    getDocumentCategoryView(grouped, "family").requirements.map(
      ({ _id }) => _id,
    ),
    ["family"],
  );
  assert.deepEqual(
    getDocumentCategoryView(grouped, "other").requirements.map(
      ({ _id }) => _id,
    ),
    ["other"],
  );
});

test("document requirements are grouped into four categories and only the selected employment type applies", () => {
  const grouped = groupRequirementsByCategory(
    [
      { _id: "passport", name: "Valid Passport", documentType: "PASSPORT" },
      {
        _id: "employee",
        name: "Employment Certificate",
        documentType: "EMPLOYMENT_CERTIFICATE",
      },
      {
        _id: "company",
        name: "Company Registration Certificate",
        documentType: "BUSINESS_DOCUMENTS",
      },
      {
        _id: "owner",
        name: "Business Ownership Documents",
        documentType: "BUSINESS_DOCUMENTS",
      },
      { _id: "family", name: "Marriage Certificate" },
      { _id: "itinerary", name: "Travel Itinerary" },
    ],
    [{ key: "employment_type", label: "Employment Type" }],
    { employment_type: "Business Owner" },
  );

  assert.deepEqual(Object.keys(grouped), [
    "personal",
    "employment",
    "family",
    "other",
  ]);
  assert.deepEqual(grouped.personal.map(({ _id }) => _id), ["passport"]);
  assert.deepEqual(grouped.employment.employee, []);
  assert.deepEqual(grouped.employment.company, []);
  assert.deepEqual(grouped.employment.businessOwner.map(({ _id }) => _id), [
    "owner",
  ]);
  assert.deepEqual(grouped.family.map(({ _id }) => _id), ["family"]);
  assert.deepEqual(grouped.other.map(({ _id }) => _id), ["itinerary"]);
});

test("a single configured employment subcategory applies when no type field exists", () => {
  const grouped = groupRequirementsByCategory([
    {
      _id: "employee",
      name: "Employment Certificate",
      documentType: "EMPLOYMENT_CERTIFICATE",
    },
  ]);

  assert.deepEqual(grouped.employment.employee.map(({ _id }) => _id), [
    "employee",
  ]);
});

test("employment type selects employee, company, or business owner requirements", () => {
  const requirements = [
    { _id: "employee", name: "Employment Contract" },
    { _id: "company", name: "Company Tax Documents" },
    { _id: "owner", name: "Business Ownership Documents" },
    { _id: "business-license", name: "Business License" },
  ];
  const configuration = [
    { key: "employment_type", label: "Employment Type" },
  ];
  const groupedFor = (value) =>
    groupRequirementsByCategory(requirements, configuration, {
      employment_type: value,
    });

  const employee = groupedFor("Employee");
  assert.deepEqual(employee.employment.employee.map(({ _id }) => _id), [
    "employee",
  ]);
  assert.deepEqual(employee.employment.company, []);
  assert.deepEqual(
    getDocumentCategoryView(employee, "employment").subcategories.map(
      ({ key }) => key,
    ),
    ["employee"],
  );

  const company = groupedFor("Company");
  assert.deepEqual(company.employment.company.map(({ _id }) => _id), [
    "company",
    "business-license",
  ]);
  assert.deepEqual(company.employment.businessOwner, []);
  assert.deepEqual(
    getDocumentCategoryView(company, "employment").subcategories.map(
      ({ key, title }) => [key, title],
    ),
    [["company", "Company Owner"]],
  );

  const owner = groupedFor("Business Owner");
  assert.deepEqual(owner.employment.businessOwner.map(({ _id }) => _id), [
    "owner",
    "business-license",
  ]);
  assert.deepEqual(owner.employment.company, []);
  assert.deepEqual(
    getDocumentCategoryView(owner, "employment").subcategories.map(
      ({ key, title }) => [key, title],
    ),
    [["businessOwner", "Business Owner"]],
  );
});

test("applicable employment selection drives checklist progress without counting other types", () => {
  const requirements = [
    { _id: "passport", category: "personal", required: true },
    {
      _id: "employee-contract",
      category: "employment",
      employmentSubcategory: "employee",
      required: true,
    },
    {
      _id: "company-registration",
      category: "employment",
      employmentSubcategory: "company",
      required: true,
    },
  ];
  const grouped = groupRequirementsByCategory(
    requirements,
    [],
    {},
    ["employee"],
  );
  const selected = [
    ...grouped.personal,
    ...grouped.employment.employee,
  ];
  const progress = getApplicableDocumentProgress(selected, {
    passport: { documents: [{ _id: "passport-file" }] },
    "employee-contract": {
      documents: [{ _id: "employee-contract-file" }],
    },
    "company-registration": {},
  });

  assert.deepEqual(selected.map(({ _id }) => _id), [
    "passport",
    "employee-contract",
  ]);
  assert.equal(progress.totalApplicable, 2);
  assert.equal(progress.requiredTotal, 2);
  assert.equal(progress.requiredCompleted, 2);
});

test("selecting both business employment types keeps requirements in separate sections", () => {
  const grouped = groupRequirementsByCategory(
    [
      {
        _id: "employee",
        name: "Employment Contract",
        category: "employment",
        employmentSubcategory: "employee",
      },
      {
        _id: "company",
        name: "Patent",
        category: "employment",
        employmentSubcategory: "company",
      },
      {
        _id: "company-registration",
        name: "Business Registration",
        category: "employment",
        employmentSubcategory: "company",
      },
      {
        _id: "owner-registration",
        name: "Business Registration (Village/Commune)",
        category: "employment",
        employmentSubcategory: "businessOwner",
      },
      { _id: "passport", name: "Valid Passport" },
    ],
    [],
    {},
    ["employee", "company", "businessOwner"],
  );
  const employmentView = getDocumentCategoryView(
    grouped,
    "employment",
    ["employee", "company", "businessOwner"],
  );

  assert.deepEqual(
    employmentView.subcategories.map(
      ({ key, title, requirements }) => [
        key,
        title,
        requirements.map(({ _id }) => _id),
      ],
    ),
    [
      ["employee", "Employee", ["employee"]],
      ["company", "Company Owner", ["company", "company-registration"]],
      ["businessOwner", "Business Owner", ["owner-registration"]],
    ],
  );
  const visibleRequirementIds = employmentView.subcategories.flatMap(
    ({ requirements }) => requirements.map(({ _id }) => _id),
  );
  assert.equal(new Set(visibleRequirementIds).size, visibleRequirementIds.length);
});

test("employment checkbox selections filter to selected subcategories", () => {
  const grouped = groupRequirementsByCategory(
    [
      { _id: "employee", name: "Employment Contract" },
      { _id: "company", name: "Company Registration Certificate" },
      { _id: "owner", name: "Business Ownership Documents" },
      { _id: "passport", name: "Valid Passport" },
    ],
    [],
    {},
    ["employee", "businessOwner"],
  );

  assert.deepEqual(grouped.employment.employee.map(({ _id }) => _id), [
    "employee",
  ]);
  assert.deepEqual(grouped.employment.company, []);
  assert.deepEqual(grouped.employment.businessOwner.map(({ _id }) => _id), [
    "owner",
  ]);
  assert.deepEqual(grouped.personal.map(({ _id }) => _id), ["passport"]);
});

test("configured category metadata overrides legacy name-based classification", () => {
  const grouped = groupRequirementsByCategory([
    {
      _id: "personal",
      name: "Business Owner Financial Evidence",
      documentType: "BUSINESS_DOCUMENTS",
      category: "personal",
    },
    {
      _id: "company",
      name: "National ID",
      documentType: "NATIONAL_ID",
      category: "employment",
      employmentSubcategory: "company",
    },
    {
      _id: "family",
      name: "Passport",
      documentType: "PASSPORT",
      category: "family",
    },
    {
      _id: "other",
      name: "Marriage Certificate",
      category: "other",
    },
  ]);

  assert.deepEqual(grouped.personal.map(({ _id }) => _id), ["personal"]);
  assert.deepEqual(grouped.employment.company.map(({ _id }) => _id), [
    "company",
  ]);
  assert.deepEqual(grouped.employment.employee, []);
  assert.deepEqual(grouped.family.map(({ _id }) => _id), ["family"]);
  assert.deepEqual(grouped.other.map(({ _id }) => _id), ["other"]);
});

test("legacy requirements are classified without creating extra requirements", () => {
  const requirements = [
    { _id: "passport", name: "Passport", documentType: "PASSPORT" },
    {
      _id: "employment",
      name: "Employment Contract",
      documentType: "EMPLOYMENT_CERTIFICATE",
    },
    { _id: "unmapped", name: "Unclassified Evidence" },
  ];
  const grouped = groupRequirementsByCategory(requirements);

  assert.deepEqual(grouped.personal.map(({ _id }) => _id), ["passport"]);
  assert.deepEqual(grouped.employment.employee.map(({ _id }) => _id), [
    "employment",
  ]);
  assert.deepEqual(grouped.other.map(({ _id }) => _id), ["unmapped"]);
  assert.equal(
    Object.values(grouped).flatMap((category) =>
      Array.isArray(category)
        ? category
        : Object.values(category).flat(),
    ).length,
    requirements.length,
  );
  assert.equal(
    getRequirementClassification({
      name: "Employment Contract",
      documentType: "EMPLOYMENT_CERTIFICATE",
    }).category,
    "employment",
  );
});

test("employment checkbox selection supports multiple types with a single-value applicant field", () => {
  assert.deepEqual(
    updateEmploymentTypeSelection(["employee"], "company", true),
    ["employee", "company"],
  );
  assert.deepEqual(
    updateEmploymentTypeSelection(
      ["employee"],
      "company",
      true,
      true,
    ),
    ["employee", "company"],
  );
  assert.deepEqual(
    updateEmploymentTypeSelection(
      ["employee", "company"],
      "employee",
      false,
    ),
    ["company"],
  );
});

test("employee selection includes leave letters and hides other employment-type documents", () => {
  const requirements = [
    { _id: "employment-letter", name: "Employment Letter", required: true },
    { _id: "salary-slip", name: "Salary Slip / Pay Slip", required: true },
    { _id: "leave-letter", name: "Letter of Leave", required: false },
    {
      _id: "company-registration",
      name: "Company Registration",
      required: true,
    },
    {
      _id: "business-registration",
      name: "Business Owner Registration",
      required: true,
    },
  ];

  const employeeGroups = groupRequirementsByCategory(
    requirements,
    [],
    {},
    ["employee"],
  );
  const employeeView = getDocumentCategoryView(
    employeeGroups,
    "employment",
    ["employee"],
  );

  assert.deepEqual(
    employeeView.subcategories[0].requirements.map(({ _id }) => _id),
    ["employment-letter", "salary-slip", "leave-letter"],
  );
  assert.equal(employeeView.subcategories.length, 1);
  assert.equal(employeeView.subcategories[0].requirements[2].required, false);
});

test("employment document groups include only the selected types for every checkbox combination", () => {
  const requirements = [
    {
      _id: "employee-doc",
      name: "Employment Letter",
      category: "employment",
      employmentSubcategory: "employee",
    },
    {
      _id: "company-doc",
      name: "Company Registration",
      category: "employment",
      employmentSubcategory: "company",
    },
    {
      _id: "business-doc",
      name: "Business Registration",
      category: "employment",
      employmentSubcategory: "businessOwner",
    },
  ];
  const combinations = [
    [],
    ["employee"],
    ["company"],
    ["businessOwner"],
    ["employee", "company"],
    ["employee", "businessOwner"],
    ["company", "businessOwner"],
    ["employee", "company", "businessOwner"],
  ];

  for (const selected of combinations) {
    const groups = groupRequirementsByCategory(
      requirements,
      [],
      {},
      selected,
    );
    const visibleIds = Object.values(groups.employment)
      .flat()
      .map(({ _id }) => _id);

    assert.deepEqual(
      visibleIds.sort(),
      requirements
        .filter((requirement) =>
          selected.includes(requirement.employmentSubcategory),
        )
        .map(({ _id }) => _id)
        .sort(),
    );
  }
});

test("required-document progress excludes unchecked employment types", () => {
  const requirements = [
    {
      _id: "employee-doc",
      name: "Employment Letter",
      category: "employment",
      employmentSubcategory: "employee",
      required: true,
    },
    {
      _id: "company-doc",
      name: "Company Registration",
      category: "employment",
      employmentSubcategory: "company",
      required: true,
    },
  ];
  const groups = groupRequirementsByCategory(
    requirements,
    [],
    {},
    ["employee"],
  );
  const selectedRequirements = groups.employment.employee;

  assert.deepEqual(
    getRequiredDocumentProgress(selectedRequirements, {}),
    { completed: 0, total: 1, remaining: 1, percentage: 0 },
  );
});

test("applicable-document progress counts optional uploads but gates only required documents", () => {
  const requirements = [
    { _id: "passport", required: true },
    { _id: "photo", required: true },
    { _id: "marriage", required: false },
  ];
  const progress = getApplicableDocumentProgress(requirements, {
    passport: { documents: [{ _id: "passport-upload" }] },
    marriage: { documents: [{ _id: "marriage-upload" }] },
  });

  assert.deepEqual(progress, {
    totalApplicable: 3,
    uploaded: 2,
    remainingRequired: 1,
    requiredCompleted: 1,
    requiredTotal: 2,
    completionPercentage: 66.7,
  });
});

test("verification checklist hides results for unchecked employment requirements", () => {
  const visible = filterVerificationResultsByRequirements(
    [
      { requirementId: "passport", status: "PASS" },
      { requirementId: "employee-letter", status: "MISSING" },
      { requirementId: "company-patent", status: "NOT_APPLICABLE" },
    ],
    [{ _id: "passport" }, { _id: "employee-letter" }],
  );

  assert.deepEqual(
    visible.map(({ requirementId }) => requirementId),
    ["passport", "employee-letter"],
  );
});

test("configured employment select field maps checkbox types to its allowed option values", () => {
  const field = {
    key: "employment_type",
    label: "Employment Type",
    inputType: "select",
    options: ["Employee", "Company", "Self Employed"],
  };

  assert.equal(getEmploymentTypeField([field]), field);
  assert.equal(
    employmentTypeValueForSubcategory(field, "businessOwner"),
    "Self Employed",
  );
  assert.equal(
    employmentTypeValueForSubcategory(field, "employee"),
    "Employee",
  );
});

test("personal identification and bank statements remain personal requirements", () => {
  const grouped = groupRequirementsByCategory([
    { _id: "id", name: "Other Personal Identification Documents" },
    { _id: "bank", name: "Bank Statement", documentType: "BANK_STATEMENT" },
  ]);

  assert.deepEqual(grouped.personal.map(({ _id }) => _id), ["id", "bank"]);
});

test("uploaded required documents show uploaded rather than required", () => {
  assert.equal(getRequirementBadgeLabel({ required: true }, true), "uploaded");
  assert.equal(getRequirementBadgeLabel({ required: true }, false), "required");
  assert.equal(getRequirementBadgeLabel({ required: false }, false), "optional");
});

test("uploaded document preview supports PDFs and common image formats", () => {
  assert.equal(
    getDocumentPreviewKind({ mimeType: "application/pdf" }),
    "pdf",
  );
  assert.equal(
    getDocumentPreviewKind({ fileName: "passport.JPG" }),
    "image",
  );
  assert.equal(
    getDocumentPreviewKind({ fileName: "archive.zip" }),
    "unsupported",
  );
});

test("Bank Statement attachments allow one to three files, never four", () => {
  assert.equal(canAddBankStatementFiles(0, 0, 1), true);
  assert.equal(canAddBankStatementFiles(1, 0, 1), true);
  assert.equal(canAddBankStatementFiles(2, 0, 1), true);
  assert.equal(canAddBankStatementFiles(2, 0, 2), false);
  assert.equal(canAddBankStatementFiles(1, 1, 1), true);
  assert.equal(canAddBankStatementFiles(0, 0, 1, 1), true);
  assert.equal(canAddBankStatementFiles(1, 0, 1, 1), false);
  assert.equal(canAddBankStatementFiles(1, 0, 1, 2), true);
  assert.equal(canAddBankStatementFiles(2, 0, 1, 2), false);
  assert.equal(canAddBankStatementFiles(0, 0, 1, 0), false);
});

test("one Bank Statement attachment completes its single requirement", () => {
  for (const count of [1, 2, 3]) {
    assert.equal(
      isRequirementComplete({
        status: "Uploaded",
        documents: Array.from({ length: count }, (_, index) => ({
          _id: `bank-${index}`,
        })),
      }),
      true,
    );
  }
});

test("document upload progress excludes local files until the server accepts them", () => {
  assert.equal(isRequirementUploaded({ file: { name: "statement.pdf" } }), false);
  for (const count of [1, 2, 3]) {
    assert.equal(
      isRequirementUploaded({
        status: "Uploaded",
        documents: Array.from({ length: count }, (_, index) => ({
          _id: `bank-${index}`,
        })),
      }),
      true,
    );
  }
});

test("only persisted UPLOADED documents count as completed requirements", () => {
  for (const status of [
    "NOT_UPLOADED",
    "READY_TO_UPLOAD",
    "UPLOADING",
    "UPLOAD_FAILED",
  ]) {
    assert.equal(getRequirementUploadStatus({ status }), status);
    assert.equal(isRequirementUploaded({ status }), false);
  }

  assert.equal(getRequirementUploadStatus({ status: "UPLOADED" }), "NOT_UPLOADED");
  assert.equal(isRequirementUploaded({ status: "UPLOADED" }), false);
  assert.equal(
    getRequirementUploadStatus({
      documents: [{ _id: "saved-document", status: "PROCESSING" }],
    }),
    "UPLOADED",
  );
  assert.equal(
    getRequirementUploadStatus({
      documents: [{ _id: "verified-state", status: "REJECTED" }],
    }),
    "UPLOADED",
  );
  assert.equal(
    getRequirementUploadStatus({
      documents: [{ _id: "removed-document", status: "DELETED" }],
    }),
    "NOT_UPLOADED",
  );
});

test("overall progress counts required uploads and excludes optional documents", () => {
  const progress = getRequiredDocumentProgress(
    [
      { _id: "passport", required: true },
      { _id: "bank", required: true },
      { _id: "support", required: false },
    ],
    {
      passport: { documents: [{ _id: "saved-passport", status: "PROCESSING" }] },
      bank: { file: { name: "pending.pdf" } },
      support: { status: "Uploaded" },
    },
  );

  assert.deepEqual(progress, {
    completed: 1,
    total: 2,
    remaining: 1,
    percentage: 50,
  });
  assert.deepEqual(
    getRequiredDocumentProgress(
      [{ _id: "optional", required: false }],
      { optional: { status: "Not uploaded" } },
    ),
    { completed: 0, total: 0, remaining: 0, percentage: 100 },
  );
});

test("required progress changes only after the backend confirms an upload", () => {
  const file = { name: "passport.pdf" };
  const requirement = { _id: "passport", required: true };
  const sevenRequiredDocuments = [
    requirement,
    ...Array.from({ length: 6 }, (_, index) => ({
      _id: `required-${index}`,
      required: true,
    })),
  ];
  const pendingState = {
    uploadStatus: "UPLOADING",
    pendingFiles: [{ file, uploadStatus: "UPLOADING" }],
  };

  assert.equal(
    getRequiredDocumentProgress(sevenRequiredDocuments, {
      passport: pendingState,
    })
      .completed,
    0,
  );

  assert.deepEqual(
    getRequiredDocumentProgress(sevenRequiredDocuments, {
      passport: pendingState,
    }),
    { completed: 0, total: 7, remaining: 7, percentage: 0 },
  );

  const savedState = recordUploadedRequirementDocument(
    pendingState,
    { _id: "saved-passport", fileName: file.name, size: 100 },
    file,
  );

  assert.equal(
    getRequiredDocumentProgress(
      sevenRequiredDocuments,
      { passport: { documents: [...savedState.documents] } },
    ).percentage,
    14.3,
  );
  assert.deepEqual(
    getRequiredDocumentProgress(sevenRequiredDocuments, {
      passport: savedState,
    }),
    { completed: 1, total: 7, remaining: 6, percentage: 14.3 },
  );
  assert.deepEqual(savedState.pendingFiles, []);
});

test("replacement preserves the saved document after a failed upload and replaces it only on success", () => {
  const oldDocument = {
    _id: "old-passport",
    fileName: "passport-old.pdf",
    size: 100,
    status: "PROCESSING",
  };
  const replacementFile = { name: "passport-new.pdf" };
  const existingState = {
    documents: [oldDocument],
    documentId: oldDocument._id,
    uploadStatus: "UPLOADED",
  };
  const failedReplacementState = {
    ...existingState,
    uploadStatus: "UPLOAD_FAILED",
    pendingFiles: [
      {
        file: replacementFile,
        replaceDocumentId: oldDocument._id,
        uploadStatus: "UPLOAD_FAILED",
      },
    ],
  };

  assert.equal(
    getRequirementUploadStatus(failedReplacementState),
    "UPLOADED",
  );
  assert.deepEqual(failedReplacementState.documents, [oldDocument]);

  const replacedState = recordUploadedRequirementDocument(
    failedReplacementState,
    { _id: "new-passport", fileName: replacementFile.name, size: 120 },
    replacementFile,
    oldDocument._id,
  );

  assert.deepEqual(
    replacedState.documents.map((document) => document._id),
    ["new-passport"],
  );
  assert.equal(getRequirementUploadStatus(replacedState), "UPLOADED");
});

test("removing the persisted document restores the required-document count", () => {
  const requirement = { _id: "passport", required: true };
  const uploadedState = {
    documents: [{ _id: "saved-passport", status: "PROCESSING" }],
    uploadStatus: "UPLOADED",
  };

  const removedState = removeRequirementDocumentRecord(
    uploadedState,
    "saved-passport",
  );

  assert.equal(
    getRequiredDocumentProgress([requirement], { passport: uploadedState })
      .completed,
    1,
  );
  assert.equal(
    getRequiredDocumentProgress([requirement], { passport: removedState })
      .completed,
    0,
  );
  assert.equal(getRequirementUploadStatus(removedState), "NOT_UPLOADED");
});

test("requirement expansion toggles the same row and closes the previous row", () => {
  assert.equal(toggleExpandedRequirement("", "passport"), "passport");
  assert.equal(toggleExpandedRequirement("passport", "passport"), "");
  assert.equal(toggleExpandedRequirement("passport", "bank"), "bank");
});

const requirements = {
  hk: [
    {
      _id: "hk-bank",
      name: "Bank Statement",
      code: "bank_statement",
      documentType: "BANK_STATEMENT",
      acceptedFormats: ["pdf"],
      documentConfiguration: {
        minimumStatementPeriodMonths: 1,
        minimumBalanceUsd: 1000,
      },
      required: true,
    },
    {
      _id: "hk-passport",
      name: "Passport",
      code: "passport",
      documentType: "PASSPORT",
      acceptedFormats: ["pdf", "jpg"],
    },
  ],
  jp: [
    {
      _id: "jp-bank",
      name: "Financial Evidence",
      code: "financial_evidence",
      documentType: "BANK_STATEMENT",
      acceptedFormats: ["pdf"],
      documentConfiguration: {
        minimumStatementPeriodMonths: 3,
        minimumBalanceUsd: 4000,
      },
      required: true,
    },
  ],
};

const applicantFields = {
  hk: [
    {
      key: "visit_reason",
      label: "Visit reason",
      inputType: "select",
      options: ["Tourism", "Family"],
      required: true,
      visible: true,
    },
  ],
  jp: [
    {
      key: "employer_name",
      label: "Employer name",
      inputType: "text",
      validation: { minLength: 2 },
      required: true,
      visible: true,
    },
  ],
};

const maxFileSize = () => 10_000;

test("pending files are retained and revalidated when switching HK to JP to HK", () => {
  const bankFile = { name: "statement.pdf", size: 2_000 };
  const passportFile = { name: "passport.jpg", size: 1_000 };
  const hkFiles = {
    "hk-bank": { file: bankFile, status: "Ready to upload" },
    "hk-passport": { file: passportFile, status: "Ready to upload" },
  };
  const hkAvailability = { "hk-bank": true, "hk-passport": true };

  const jpSelection = reconcileRequirementFiles(
    requirements.hk,
    requirements.jp,
    hkFiles,
    hkAvailability,
    maxFileSize,
  );
  assert.equal(jpSelection.files["jp-bank"].file, bankFile);
  assert.equal(jpSelection.files["jp-bank"].validationError, null);
  assert.equal(jpSelection.documentAvailable["jp-bank"], true);

  const hkSelection = reconcileRequirementFiles(
    requirements.jp,
    requirements.hk,
    jpSelection.files,
    jpSelection.documentAvailable,
    maxFileSize,
  );
  assert.equal(hkSelection.files["hk-bank"].file, bankFile);
  assert.equal(hkSelection.files["hk-passport"].file, passportFile);
  assert.equal(hkSelection.files["hk-bank"].validationError, null);
});

test("retained files failing the newly selected requirement are marked invalid", () => {
  const retainedFile = { name: "statement.jpg", size: 2_000 };
  const selection = reconcileRequirementFiles(
    requirements.hk,
    requirements.jp,
    {
      "hk-bank": {
        file: retainedFile,
        status: "Ready to upload",
        bankStatementAnalysis: { score: 90 },
        requirementScore: 10,
      },
    },
    { "hk-bank": true },
    maxFileSize,
  );

  assert.equal(selection.files["jp-bank"].file, retainedFile);
  assert.deepEqual(
    selection.files["jp-bank"].validationError,
    { kind: "format", formats: ["pdf"] },
  );
  assert.equal("bankStatementAnalysis" in selection.files["jp-bank"], false);
  assert.equal("requirementScore" in selection.files["jp-bank"], false);
  assert.equal(
    validateRequirementFile(requirements.jp[0], retainedFile, 10_000)?.kind,
    "format",
  );
});

test("review separates file submission, OCR, VISA validation, and bank scoring", () => {
  const rows = buildRequirementReviewRows(
    requirements.hk,
    {
      "hk-bank": {
        status: "Uploaded",
        documentId: "hk-bank-document",
        ocrStatus: "OCR_PARTIAL",
      },
    },
    {
      results: [
        {
          requirementId: "hk-bank",
          status: "NEEDS_REVIEW",
          documentStatuses: [
            {
              documentId: "hk-bank-document",
              status: "NEEDS_REVIEW",
              ocrStatus: "OCR_PARTIAL",
            },
          ],
          bankStatementRequirementChecks: [
            {
              documentId: "hk-bank-document",
              status: "PASS",
              balanceStatus: "PASS",
              minimumBalanceUsd: 1000,
            },
          ],
          bankStatements: [
            {
              documentId: "hk-bank-document",
              analysis: {
                bankStatementScore: {
                  available: false,
                  points: null,
                  maximum: 45,
                },
              },
            },
          ],
        },
      ],
    },
  );

  assert.equal(rows[0].submissionStatus, "UPLOADED");
  assert.equal(rows[0].ocrStatus, "OCR_PARTIAL");
  assert.equal(rows[0].documentVerificationStatus, "NEEDS_REVIEW");
  assert.equal(rows[0].visaRequirementStatus, "PASS");
  assert.equal(rows[0].bankScoringStatus, "UNAVAILABLE");
  assert.equal(rows[0].bankScore, null);
  assert.equal(rows[0].visaRequirementValidation.balanceStatus, "PASS");
  assert.equal(
    "minimumStatementPeriodMonths" in rows[0].visaRequirementValidation,
    false,
  );
});

test("Review rows use only the selected code's saved bank rules", () => {
  const hkRows = buildRequirementReviewRows(
    requirements.hk,
    { "hk-bank": { status: "Uploaded", documentId: "bank-doc" } },
    {
      results: [
        {
          requirementId: "hk-bank",
          bankStatementRequirementChecks: [
            { documentId: "bank-doc", status: "PASS" },
          ],
        },
      ],
    },
  );
  const jpRows = buildRequirementReviewRows(
    requirements.jp,
    { "jp-bank": { status: "Uploaded", documentId: "bank-doc" } },
    {
      results: [
        {
          requirementId: "jp-bank",
          bankStatementRequirementChecks: [
            { documentId: "bank-doc", status: "FAIL" },
          ],
        },
      ],
    },
  );

  assert.equal(hkRows[0].documentConfiguration.minimumBalanceUsd, 1000);
  assert.equal(hkRows[0].visaRequirementStatus, "PASS");
  assert.equal(jpRows[0].documentConfiguration.minimumBalanceUsd, 4000);
  assert.equal(jpRows[0].visaRequirementStatus, "FAIL");
});

test("out-of-date requirement responses are discarded after a rapid code switch", async () => {
  let resolveFirstRequest;
  let firstSelectionIsCurrent = true;
  const api = {
    get: (_path, { params }) =>
      params.visaTypeId === "HK"
        ? new Promise((resolve) => {
            resolveFirstRequest = resolve;
          })
        : Promise.resolve({
            data: {
              requirements: requirements.jp,
              applicantFieldConfiguration: applicantFields.jp,
              requirementsConfigurationVersion: 4,
            },
          }),
  };
  const oldRequest = fetchRequirementsForSelection(
    api,
    "HK",
    () => firstSelectionIsCurrent,
  );
  firstSelectionIsCurrent = false;
  const currentRequest = await fetchRequirementsForSelection(
    api,
    "JP",
    () => true,
  );
  resolveFirstRequest({
    data: {
      requirements: requirements.hk,
      applicantFieldConfiguration: applicantFields.hk,
      requirementsConfigurationVersion: 2,
    },
  });

  assert.deepEqual(await oldRequest, null);
  assert.deepEqual(currentRequest, {
    requirements: requirements.jp,
    applicantFieldConfiguration: applicantFields.jp,
    requirementsConfigurationVersion: 4,
  });
});

test("requirements are fetched for the selected visa type and country", async () => {
  let requestParameters;
  const api = {
    get: (_path, { params }) => {
      requestParameters = params;
      return Promise.resolve({
        data: {
          requirements: [],
          applicantFieldConfiguration: [],
          requirementsConfigurationVersion: 1,
        },
      });
    },
  };

  await fetchRequirementsForSelection(api, "visa-jp", () => true, "country-jp");

  assert.deepEqual(requestParameters, {
    visaTypeId: "visa-jp",
    countryId: "country-jp",
  });
});

test("per-code fields refresh while shared and entered values remain separate", () => {
  const enteredValues = {
    fullName: "Applicant",
    email: "applicant@example.com",
    visit_reason: "Tourism",
    employer_name: "New Company",
  };
  const selectedJapanValues = configuredApplicantFieldValues(
    applicantFields.jp,
    enteredValues,
  );
  assert.deepEqual(selectedJapanValues, { employer_name: "New Company" });
  assert.equal(enteredValues.fullName, "Applicant");

  assert.equal(
    validateConfiguredApplicantFields(applicantFields.jp, enteredValues),
    "",
  );
  assert.equal(
    validateConfiguredApplicantFields(applicantFields.hk, enteredValues),
    "",
  );
  assert.deepEqual(
    configuredApplicantFieldValues(applicantFields.hk, enteredValues),
    { visit_reason: "Tourism" },
  );
  assert.deepEqual(configuredApplicantFieldValues([], enteredValues), {});
});

test("only visible configured fields are validated and required rules apply per code", () => {
  const fields = [
    ...applicantFields.jp,
    {
      key: "hidden_field",
      label: "Hidden field",
      inputType: "text",
      required: true,
      visible: false,
    },
  ];
  assert.equal(
    validateConfiguredApplicantFields(fields, {}),
    "Employer name is required",
  );
  assert.equal(
    validateConfiguredApplicantFields(fields, { employer_name: "A" }),
    "Employer name must contain at least 2 characters",
  );
  assert.deepEqual(
    configuredApplicantFieldValues(fields, {}),
    { employer_name: "" },
  );
});
