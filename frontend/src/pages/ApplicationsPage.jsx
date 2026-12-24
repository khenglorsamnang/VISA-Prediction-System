import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import {
  AlertCircle,
  CheckCircle2,
  Clock3,
  FileText,
  MapPin,
} from "lucide-react";
import ApplicationCreator from "../components/ApplicationCreator";
import RequirementChecklist from "../components/RequirementChecklist";
import { getRequirementUploadStatus } from "../components/requirementSelection";
import {
  getChecklistRequirementDocuments,
  getVisaDocumentChecklistSummary,
} from "../components/visaDocumentChecklist";
import { getCountryDisplayName } from "./countryDropdownUtils.js";
import {
  api,
  getRequirementMaxFileSize,
  isBankStatementRequirement,
  useSecureData,
  waitForDocumentOcr,
} from "./pageUtils";

export default function ApplicationsPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const { applicationId } = useParams();
  const isChecklistPage = Boolean(applicationId);
  const {
    data: initialApplications = [],
    loading: applicationsLoading,
    error: applicationsError,
  } = useSecureData(async () => {
    const response = await api.get("/visa-types/applications");
    return response.data.applications || [];
  }, []);
  const [createdApplications, setCreatedApplications] = useState([]);
  const applications = useMemo(() => {
    const byId = new Map(
      initialApplications.map((application) => [application._id, application]),
    );
    createdApplications.forEach((application) =>
      byId.set(application._id, application),
    );
    return [...byId.values()];
  }, [createdApplications, initialApplications]);
  const [customers, setCustomers] = useState([]);
  const [visaTypes, setVisaTypes] = useState([]);
  const [visaTypesLoading, setVisaTypesLoading] = useState(true);
  const [visaTypesError, setVisaTypesError] = useState("");
  const [error, setError] = useState("");
  const [selectedApplication, setSelectedApplication] = useState(null);
  const [requirements, setRequirements] = useState([]);
  const [documents, setDocuments] = useState([]);
  const [removingDocumentId, setRemovingDocumentId] = useState("");
  const [retryingOcrDocumentId, setRetryingOcrDocumentId] = useState("");
  const [verificationResult, setVerificationResult] = useState(null);
  const [verifying, setVerifying] = useState(false);
  const [checklistLoading, setChecklistLoading] = useState(false);
  const [checklistLoadError, setChecklistLoadError] = useState("");
  const loadedChecklistId = useRef("");
  const visaTypesRequestRef = useRef(null);
  const verificationInFlight = useRef(new Set());
  const verificationGeneration = useRef(0);

  const loadVisaTypes = useCallback(() => {
    if (visaTypesRequestRef.current) return visaTypesRequestRef.current;
    setVisaTypesLoading(true);
    setVisaTypesError("");
    const request = api
      .get("/visa-types/types", { params: { active: true } })
      .then((response) => {
        const availableVisaTypes = response.data?.visaTypes;
        if (!Array.isArray(availableVisaTypes)) {
          throw new Error(t("unableLoadOptions"));
        }
        setVisaTypes(availableVisaTypes);
      })
      .catch((requestError) => {
        setVisaTypes([]);
        setVisaTypesError(
          requestError?.response?.data?.message ||
            requestError?.message ||
            t("unableLoadOptions"),
        );
      })
      .finally(() => {
        setVisaTypesLoading(false);
        visaTypesRequestRef.current = null;
      });
    visaTypesRequestRef.current = request;
    return request;
  }, [t]);

  const selectedVisaType = visaTypes.find(
    (item) =>
      item._id ===
      (selectedApplication?.visaType || selectedApplication?.visaTypeId),
  );
  const activeRequirements = requirements.length
    ? requirements
    : selectedApplication?.requirementSnapshot || [];
  const isBankStatementDocument = (document) => {
    const requirement = activeRequirements.find(
      (item) =>
        String(item.requirementId || item._id) ===
        String(document.requirementId || document.requirement),
    );
    return isBankStatementRequirement({
      ...(requirement || {}),
      requirementCode: document.requirementCode || requirement?.requirementCode,
    });
  };
  const checklistSummary = getVisaDocumentChecklistSummary(
    activeRequirements,
    documents,
  );
  const missingRequired = activeRequirements.filter(
    (requirement) =>
      requirement.required &&
      getRequirementUploadStatus({
        documents: getChecklistRequirementDocuments(
          documents,
          requirement.requirementId || requirement._id,
        ),
      }) !== "UPLOADED",
  );
  const completedCount = checklistSummary.uploadedRequiredCount;
  const completion = checklistSummary.completeness;
  const uploadedDocumentCount = checklistSummary.uploadedDocumentCount;
  const documentCompletenessScore =
    verificationResult?.completenessScore ??
    selectedApplication?.completenessScore;
  const verificationProgress = selectedApplication?.verificationProgress || {};
  const verificationJobActive = ["QUEUED", "PROCESSING"].includes(
    String(selectedApplication?.verificationJobStatus || "").toUpperCase(),
  );
  const verificationProgressPercent = Math.min(
    100,
    Math.max(0, Number(verificationProgress.percent) || 0),
  );
  const automatedCheckResult =
    verificationResult?.automatedVerificationStatus ||
    verificationResult?.status ||
    selectedApplication?.automatedVerificationStatus ||
    t("notRun");
  const latestUpdatedAt = documents
    .map(
      (document) =>
        document.updatedAt || document.createdAt || document.uploadDate,
    )
    .filter(Boolean)
    .map((date) => new Date(date))
    .filter((date) => !Number.isNaN(date.getTime()))
    .sort((left, right) => right.getTime() - left.getTime())[0];
  const lastUpdated = latestUpdatedAt
    ? new Intl.DateTimeFormat(i18n.language === "kh" ? "km-KH" : "en-US", {
        dateStyle: "medium",
      }).format(latestUpdatedAt)
    : "—";
  const documentsNeedingOcr = documents.filter(
    (document) =>
      !["DELETED", "REPLACED"].includes(
        String(document.status || "").toUpperCase(),
      ) &&
      isBankStatementDocument(document) &&
      String(document.ocrStatus || "").toUpperCase() !== "OCR_COMPLETED",
  );
  const pendingOcrDocumentIds = documents
    .filter((document) => {
      if (!isBankStatementDocument(document)) return false;
      const ocrStatus = String(document.ocrStatus || "").toUpperCase();
      const documentStatus = String(document.status || "").toUpperCase();
      const submitted = selectedApplication?.status === "SUBMITTED";
      return (
        ["OCR_PENDING", "OCR_PROCESSING"].includes(ocrStatus) ||
        (ocrStatus === "OCR_COMPLETED" &&
          documentStatus === "PROCESSING" &&
          !document.automatedVerification) ||
        (submitted &&
          ["NOT_STARTED", ""].includes(ocrStatus) &&
          ["UPLOADED", "PROCESSING"].includes(documentStatus) &&
          !document.automatedVerification)
      );
    })
    .map((document) => document._id)
    .join(",");
  useEffect(() => {
    api
      .get("/customers")
      .then((customersResponse) => {
        setCustomers(customersResponse.data.customers || []);
      })
      .catch((requestError) =>
        setError(
          requestError?.response?.data?.message || t("unableLoadOptions"),
        ),
      );
  }, [t]);

  useEffect(() => {
    void loadVisaTypes();
  }, [loadVisaTypes]);

  useEffect(() => {
    if (!pendingOcrDocumentIds) return undefined;
    const active = { current: true };
    const timer = { current: undefined };
    const pollProcessing = async () => {
      const results = await Promise.all(
        pendingOcrDocumentIds.split(",").map(async (documentId) => {
          try {
            const response = await api.get(
              `/documents/${documentId}/processing`,
            );
            return { documentId, progress: response.data };
          } catch (requestError) {
            return { documentId, error: requestError };
          }
        }),
      );
      if (!active.current) return;
      const failedRequest = results.find((result) => result.error);
      if (failedRequest) {
        setError(
          failedRequest.error?.response?.data?.message ||
            failedRequest.error?.message ||
            t("unableLoadChecklist"),
        );
      }
      setDocuments((current) =>
        current.map((document) => {
          const result = results.find(
            (item) => item.documentId === document._id,
          );
          if (!result?.progress) return document;
          return {
            ...document,
            workflowStatus: result.progress.workflowStatus,
            ocrStatus: result.progress.ocrStatus,
            ocrPagesProcessed: result.progress.pagesProcessed,
            ocrTotalPages: result.progress.totalPages,
            ocrProgressPercent: result.progress.progressPercent,
            ocrMessage: result.progress.message,
            ocrError: result.progress.error,
            bankStatementCheckPercent:
              result.progress.bankStatementCheckPercent,
            bankStatementMissingFields:
              result.progress.bankStatementMissingFields,
            bankStatementAnalysis:
              result.progress.bankStatementAnalysis ||
              document.bankStatementAnalysis,
            status: result.progress.status || document.status,
            automatedVerification:
              result.progress.automatedVerification ||
              document.automatedVerification,
          };
        }),
      );
      timer.current = window.setTimeout(pollProcessing, 750);
    };
    void pollProcessing();
    return () => {
      active.current = false;
      window.clearTimeout(timer.current);
    };
  }, [pendingOcrDocumentIds, t]);

  const loadChecklist = useCallback(
    async (application) => {
      setChecklistLoading(true);
      setChecklistLoadError("");
      setSelectedApplication(application);
      setRequirements([]);
      setDocuments([]);
      setVerificationResult(null);
      try {
        const [applicationResponse, requirementsResponse, documentsResponse] =
          await Promise.all([
            api.get(`/applications/${encodeURIComponent(application._id)}`),
            api.get("/requirements", {
              params: {
                visaTypeId: application.visaType || application.visaTypeId,
                countryId: application.countryId,
              },
            }),
            api.get("/documents", {
              params: { applicationId: application._id },
            }),
          ]);
        const currentApplication =
          applicationResponse.data.application || application;
        const pinned =
          currentApplication.evidencePolicySnapshot?.requirements ||
          currentApplication.requirementSnapshot;
        setRequirements(
          pinned?.length
            ? pinned.map((requirement) => ({
                ...requirement,
                _id: requirement.requirementId || requirement._id,
              }))
            : requirementsResponse.data.requirements || [],
        );
        setDocuments(documentsResponse.data.documents || []);
        const historyResponse = await api.get("/verification", {
          params: { applicationId: application._id },
        });
        const latestVerification = (
          historyResponse.data.verifications || []
        ).sort(
          (left, right) =>
            new Date(right.createdAt).getTime() -
            new Date(left.createdAt).getTime(),
        )[0];
        setError("");
        setSelectedApplication(currentApplication);
        setCreatedApplications((current) => [
          currentApplication,
          ...current.filter((item) => item._id !== currentApplication._id),
        ]);
        setVerificationResult(latestVerification || null);
        return true;
      } catch (requestError) {
        const message =
          requestError?.response?.data?.message || t("unableLoadChecklist");
        setError(message);
        setChecklistLoadError(message);
        return false;
      } finally {
        setChecklistLoading(false);
      }
    },
    [t],
  );

  const runVerificationForApplication = useCallback(
    async (application) => {
      if (!application) return null;
      if (verificationInFlight.current.has(application._id)) return null;
      const generation = verificationGeneration.current;
      verificationInFlight.current.add(application._id);
      setVerifying(true);
      setError("");
      try {
        const response = await api.post("/verification/run", {
          applicationId: application._id,
        });
        const verification = response.data.verification;
        if (generation !== verificationGeneration.current) return null;
        setVerificationResult(verification);
        const submissionVerificationStatus = [
          "VERIFIED",
          "NEEDS_REVIEW",
          "REJECTED",
        ].includes(String(verification?.status || "").toUpperCase())
          ? String(verification.status).toUpperCase()
          : "NEEDS_REVIEW";
        const updated = {
          ...application,
          hasVerificationResult: true,
          documentReadiness: verification?.documentReadiness,
          verificationPercentage: verification?.verificationPercentage,
          status:
            application.status === "SUBMITTED"
              ? "SUBMITTED"
              : verification?.status === "MISSING"
                ? "DRAFT"
                : "UNDER_VERIFICATION",
          ...(application.status === "SUBMITTED"
            ? {
                verificationStatus: submissionVerificationStatus,
                verificationJobStatus: "COMPLETED",
                verificationProgress: {
                  stage: submissionVerificationStatus,
                  completedDocuments: documents.length,
                  totalDocuments: documents.length,
                  percent: 100,
                },
                verificationError: null,
              }
            : {}),
          completenessScore:
            verification?.completenessScore ?? application.completenessScore,
          earnedPoints: verification?.earnedPoints,
          maximumPoints: verification?.maximumPoints,
          lastCalculationAt: verification?.lastCalculationAt,
        };
        setSelectedApplication(updated);
        setCreatedApplications((current) => [
          updated,
          ...current.filter((item) => item._id !== updated._id),
        ]);
        return verification;
      } catch (requestError) {
        if (generation !== verificationGeneration.current) return null;
        setError(
          requestError?.response?.data?.message ||
            t("unableSubmitVerification"),
        );
        return null;
      } finally {
        verificationInFlight.current.delete(application._id);
        if (generation === verificationGeneration.current) {
          setVerifying(false);
        }
      }
    },
    [documents.length, t],
  );

  useEffect(() => {
    if (!applicationId) {
      loadedChecklistId.current = "";
      return;
    }
    if (applicationsLoading || loadedChecklistId.current === applicationId) {
      return;
    }
    const application =
      location.state?.application?._id === applicationId
        ? location.state.application
        : applications.find((item) => item._id === applicationId);
    if (!application) {
      loadedChecklistId.current = applicationId;
      return;
    }
    loadedChecklistId.current = applicationId;
    void loadChecklist(application);
  }, [
    applicationId,
    applications,
    applicationsLoading,
    location.state?.application?._id,
    location.state?.application,
    loadChecklist,
  ]);

  useEffect(() => {
    if (
      !selectedApplication?._id ||
      !["QUEUED", "PROCESSING"].includes(
        String(selectedApplication.verificationJobStatus || "").toUpperCase(),
      )
    ) {
      return undefined;
    }

    let active = true;
    const timer = { current: undefined };
    const refreshSubmissionStatus = async () => {
      try {
        const response = await api.get(
          `/applications/${encodeURIComponent(selectedApplication._id)}`,
        );
        if (!active) return;
        const application = response.data.application;
        if (
          !["QUEUED", "PROCESSING"].includes(
            String(application.verificationJobStatus || "").toUpperCase(),
          )
        ) {
          const [historyResponse, documentsResponse] = await Promise.all([
            api.get("/verification", {
              params: { applicationId: application._id },
            }),
            api.get("/documents", {
              params: { applicationId: application._id },
            }),
          ]);
          if (!active) return;
          const latestVerification = (
            historyResponse.data.verifications || []
          ).sort(
            (left, right) =>
              new Date(right.createdAt).getTime() -
              new Date(left.createdAt).getTime(),
          )[0];
          setVerificationResult(latestVerification || null);
          setDocuments(documentsResponse.data.documents || []);
          setSelectedApplication(application);
          setCreatedApplications((current) => [
            application,
            ...current.filter((item) => item._id !== application._id),
          ]);
          return;
        }
        setSelectedApplication(application);
        setCreatedApplications((current) => [
          application,
          ...current.filter((item) => item._id !== application._id),
        ]);
        timer.current = window.setTimeout(refreshSubmissionStatus, 1000);
      } catch (requestError) {
        if (!active) return;
        setError(
          requestError?.response?.data?.message || t("unableLoadChecklist"),
        );
        timer.current = window.setTimeout(refreshSubmissionStatus, 3000);
      }
    };

    timer.current = window.setTimeout(refreshSubmissionStatus, 500);
    return () => {
      active = false;
      window.clearTimeout(timer.current);
    };
  }, [selectedApplication?._id, selectedApplication?.verificationJobStatus, t]);

  const uploadFile = async (
    requirement,
    file,
    replaceDocumentId,
    setUploadProgress,
  ) => {
    if (!file || !selectedApplication) return;
    const formats = requirement.acceptedFormats || [
      "pdf",
      "jpg",
      "jpeg",
      "png",
    ];
    const extension = file.name.split(".").pop()?.toLowerCase();
    const maxFileSize = getRequirementMaxFileSize(requirement);
    if (
      (!formats.includes(extension) &&
        !(extension === "jpg" && formats.includes("jpeg")) &&
        !(extension === "jpeg" && formats.includes("jpg"))) ||
      file.size > maxFileSize
    ) {
      setError(
        `${t("useAcceptedFile")} (${formats.join(", ")}) ${t("upTo")} ${(maxFileSize / 1024 / 1024).toFixed(1)} ${t("mb")}.`,
      );
      return;
    }
    setError("");
    const payload = new FormData();
    payload.append("file", file);
    payload.append("applicationId", selectedApplication._id);
    payload.append(
      "requirementId",
      requirement.requirementId || requirement._id,
    );
    if (replaceDocumentId) {
      payload.append("replaceDocumentId", replaceDocumentId);
    }
    try {
      const response = await api.post("/documents/upload", payload, {
        onUploadProgress: (event) => {
          if (!event.total) return;
          setUploadProgress?.(Math.round((event.loaded / event.total) * 90));
        },
      });
      setUploadProgress?.(95);
      const uploadedDocument = response.data.document;
      setDocuments((current) => [
        ...current.map((document) =>
          document._id === replaceDocumentId
            ? { ...document, status: "REPLACED" }
            : document,
        ),
        uploadedDocument,
      ]);
      if (isBankStatementRequirement(requirement)) {
        void waitForDocumentOcr(api, uploadedDocument._id, (progress) => {
          setDocuments((current) =>
            current.map((document) =>
              document._id === uploadedDocument._id
                ? {
                    ...document,
                    workflowStatus: progress.workflowStatus,
                    ocrStatus: progress.ocrStatus,
                    ocrPagesProcessed: progress.pagesProcessed,
                    ocrTotalPages: progress.totalPages,
                    ocrProgressPercent: progress.progressPercent,
                    ocrMessage: progress.message,
                    ocrError: progress.error,
                    bankStatementCheckPercent:
                      progress.bankStatementCheckPercent,
                    bankStatementMissingFields:
                      progress.bankStatementMissingFields,
                    bankStatementAnalysis:
                      progress.bankStatementAnalysis ||
                      document.bankStatementAnalysis,
                    status: progress.status || document.status,
                    automatedVerification:
                      progress.automatedVerification ||
                      document.automatedVerification,
                  }
                : document,
            ),
          );
        })
          .then(() => setUploadProgress?.(100))
          .catch((requestError) =>
            setError(
              requestError?.response?.data?.message ||
                requestError?.message ||
                t("documentReadingFailed"),
            ),
          );
      } else {
        setUploadProgress?.(100);
      }
    } catch (requestError) {
      setError(
        requestError?.response?.data?.message ||
          requestError?.message ||
          t("uploadFailed"),
      );
    }
  };

  const retryDocumentOcr = async (document) => {
    if (retryingOcrDocumentId) return;
    setRetryingOcrDocumentId(document._id);
    try {
      const response = await api.post(`/documents/${document._id}/ocr/retry`);
      setDocuments((current) =>
        current.map((item) =>
          item._id === document._id
            ? { ...item, ...response.data.document }
            : item,
        ),
      );
      await waitForDocumentOcr(api, document._id, (progress) => {
        setDocuments((current) =>
          current.map((item) =>
            item._id === document._id
              ? {
                  ...item,
                  workflowStatus: progress.workflowStatus,
                  ocrStatus: progress.ocrStatus,
                  ocrPagesProcessed: progress.pagesProcessed,
                  ocrTotalPages: progress.totalPages,
                  ocrProgressPercent: progress.progressPercent,
                  ocrMessage: progress.message,
                  ocrError: progress.error,
                  bankStatementCheckPercent: progress.bankStatementCheckPercent,
                  bankStatementMissingFields:
                    progress.bankStatementMissingFields,
                  bankStatementAnalysis:
                    progress.bankStatementAnalysis ||
                    item.bankStatementAnalysis,
                  status: progress.status || item.status,
                  automatedVerification:
                    progress.automatedVerification ||
                    item.automatedVerification,
                }
              : item,
          ),
        );
      });
    } catch (requestError) {
      setError(
        requestError?.response?.data?.message ||
          requestError?.message ||
          t("documentReadingFailed"),
      );
    } finally {
      setRetryingOcrDocumentId("");
    }
  };

  const removeDocument = async (document) => {
    if (!document?._id || removingDocumentId) return false;
    setRemovingDocumentId(document._id);
    try {
      await api.delete(`/documents/${encodeURIComponent(document._id)}`);
      setDocuments((current) =>
        current.map((item) =>
          item._id === document._id ? { ...item, status: "DELETED" } : item,
        ),
      );
      setError("");
      return true;
    } catch (requestError) {
      setError(
        requestError?.response?.data?.message ||
          requestError?.message ||
          t("uploadFailed"),
      );
      return false;
    } finally {
      setRemovingDocumentId("");
    }
  };
  const verificationExplanation = (result) => {
    const message = result.explanationEn || "";
    if (i18n.language !== "kh") return message || t("manualCheckExplanation");
    if (
      /automated completeness check does not confirm authenticity/i.test(
        message,
      )
    ) {
      return t("automatedDocumentCheckExplanation");
    }
    const localized = [
      [/passport date of birth does not match/i, "passportDateMismatch"],
      [/passport must remain valid/i, "passportExpiryInvalid"],
      [/bank statement must cover/i, "bankPeriodInvalid"],
      [/closing balance is below usd 4,000/i, "bankBalanceLow"],
      [
        /enter the opening balance.*all 3 statement months/i,
        "bankSummaryMissing",
      ],
      [/complete all non-negative monthly/i, "bankSummaryInvalid"],
      [
        /monthly transaction totals do not reconcile/i,
        "bankReconciliationReview",
      ],
      [
        /declining balance over the 3-month period/i,
        "bankBalanceDeclineReview",
      ],
      [/fixed deposit is below usd 4,000/i, "fixedDepositAmountLow"],
    ].find(([pattern]) => pattern.test(message));
    return localized
      ? t(localized[1])
      : result.explanationKh || message || t("manualCheckExplanation");
  };

  return (
    <div
      className={`applications-page space-y-6 ${
        isChecklistPage ? "" : "applications-create-page"
      }`}
    >
      <div className="flex items-center justify-between">
        <div>
          <h1 className="mt-2 text-3xl font-bold text-slate-900">
            {t(isChecklistPage ? "requirementsChecklist" : "applications")}
          </h1>
        </div>
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-xl bg-red-50 p-3 text-sm text-red-700"
        >
          {error}
          {checklistLoadError && selectedApplication && (
            <button
              type="button"
              onClick={() => {
                loadedChecklistId.current = applicationId;
                void loadChecklist(selectedApplication);
              }}
              disabled={checklistLoading}
              className="ml-3 font-semibold underline disabled:opacity-50"
            >
              {checklistLoading ? t("loading") : t("retry")}
            </button>
          )}
        </p>
      )}
      {!isChecklistPage && (
        <ApplicationCreator
          customers={customers}
          visaTypes={visaTypes}
          visaTypesLoading={visaTypesLoading}
          visaTypesError={visaTypesError}
          onRetryVisaTypes={loadVisaTypes}
          api={api}
          verificationResult={verificationResult}
          verifying={verifying}
          verificationExplanation={verificationExplanation}
          onViewReport={(id) =>
            navigate(`/applications/${encodeURIComponent(id)}/results`)
          }
          onViewDocument={(applicationId, documentId) => {
            const target = `/applications/${encodeURIComponent(applicationId)}/results`;
            navigate(
              documentId
                ? `${target}?documentId=${encodeURIComponent(documentId)}`
                : target,
            );
          }}
          onVisaTypeChange={() => {
            verificationGeneration.current += 1;
            setVerificationResult(null);
            setVerifying(false);
          }}
          onApplicationCreated={async (application, customer) => {
            setCustomers((current) => [
              customer,
              ...current.filter((item) => item._id !== customer._id),
            ]);
            setCreatedApplications((current) => [
              application,
              ...current.filter((item) => item._id !== application._id),
            ]);
          }}
          onApplicationSubmitted={async (application) => {
            setCreatedApplications((current) => [
              application,
              ...current.filter((item) => item._id !== application._id),
            ]);
          }}
          onDocumentUploaded={(document) =>
            setDocuments((current) => [
              ...current.filter((item) => item._id !== document._id),
              document,
            ])
          }
        />
      )}

      {isChecklistPage && selectedApplication && (
        <section className="space-y-5">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {[
              {
                label: t("uploadedDocuments"),
                value: uploadedDocumentCount,
                detail: t("uploadedFileCount", {
                  count: uploadedDocumentCount,
                }),
                Icon: FileText,
                color: "text-blue-700 bg-blue-50",
              },
              {
                label: t("totalRequiredDocuments"),
                value: checklistSummary.totalRequiredCount,
                detail: t("checklistItems"),
                Icon: FileText,
                color: "text-indigo-700 bg-indigo-50",
              },
              {
                label: t("missingDocuments"),
                value: missingRequired.length,
                detail: t("requiredMissing"),
                Icon: AlertCircle,
                color: "text-red-700 bg-red-50",
              },
              {
                label: t("documentCompletion"),
                value: `${completion}%`,
                detail: `${completedCount} ${t("of")} ${checklistSummary.totalRequiredCount} ${t("completed")}`,
                Icon: CheckCircle2,
                color: "text-emerald-700 bg-emerald-50",
              },
              {
                label: t("documentCompletenessScore"),
                value:
                  documentCompletenessScore != null &&
                  Number.isFinite(Number(documentCompletenessScore))
                    ? `${Number(documentCompletenessScore).toFixed(1)}%`
                    : "—",
                detail: t("latestVerificationScore"),
                Icon: CheckCircle2,
                color: "text-cyan-700 bg-cyan-50",
              },
              {
                label: t("automatedDocumentCheck"),
                value: automatedCheckResult,
                detail: t("documentCheck"),
                Icon: AlertCircle,
                color: "text-amber-700 bg-amber-50",
              },
              {
                label: t("lastUpdated"),
                value: lastUpdated,
                detail: t("checklistItems"),
                Icon: Clock3,
                color: "text-violet-700 bg-violet-50",
              },
              {
                label: t("destination"),
                value: getCountryDisplayName(
                  selectedApplication.destination ||
                    selectedVisaType?.destination ||
                    "—",
                  "en",
                ),
                detail:
                  selectedVisaType?.name ||
                  selectedApplication.visaCategory ||
                  "",
                Icon: MapPin,
                color: "text-orange-700 bg-orange-50",
              },
            ].map(({ label, value, detail, Icon, color }) => (
              <article
                key={label}
                className="flex min-w-0 items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
              >
                <span
                  className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${color}`}
                >
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="text-xs font-medium text-slate-500">{label}</p>
                  <p className="truncate text-lg font-bold text-slate-900">
                    {value}
                  </p>
                  <p className="truncate text-xs text-slate-500">{detail}</p>
                </div>
              </article>
            ))}
          </div>

          <div className="flex flex-col gap-4 rounded-2xl bg-gradient-to-r from-blue-700 to-indigo-700 p-5 text-white shadow-sm sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <span className="rounded-xl bg-white/15 p-2.5">
                <FileText className="h-6 w-6" aria-hidden="true" />
              </span>
              <div>
                <h2 className="text-xl font-bold">
                  {t("visaDocumentChecklist")}
                </h2>
                <p className="mt-1 max-w-2xl text-sm text-blue-100">
                  {t("checklistDescription")}
                </p>
                {(selectedApplication.applicationNumber ||
                  selectedApplication.application_id) && (
                  <p className="mt-2 text-sm text-white">
                    <span className="text-blue-100">
                      {t("reportApplicationId", {
                        defaultValue: "Application ID",
                      })}
                      :{" "}
                    </span>
                    <strong className="font-mono">
                      {selectedApplication.applicationNumber ||
                        selectedApplication.application_id}
                    </strong>
                  </p>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => navigate("/applications")}
              className="shrink-0 rounded-lg border border-white/40 px-4 py-2 text-sm font-semibold text-white transition hover:bg-white/10"
            >
              {t("backToApplications")}
            </button>
          </div>

          {selectedApplication.status === "SUBMITTED" && (
            <section
              aria-live="polite"
              className="space-y-3 rounded-xl border border-blue-200 bg-blue-50 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold text-slate-900">
                  {t("applicationStatus")}: {t("applicationStatusSubmitted")}
                </p>
                <p className="text-sm font-semibold text-blue-800">
                  Document verification:{" "}
                  {selectedApplication.verificationStatus || "OCR_PROCESSING"}
                </p>
              </div>
              {verificationJobActive && (
                <>
                  <div className="flex justify-between gap-3 text-xs text-slate-600">
                    <span>
                      {verificationProgress.stage || "OCR_PROCESSING"}
                    </span>
                    <span>
                      {verificationProgress.completedDocuments || 0} /{" "}
                      {verificationProgress.totalDocuments || 0} documents
                    </span>
                  </div>
                  <div
                    aria-label={t("documentVerificationProgress")}
                    aria-valuemax={100}
                    aria-valuemin={0}
                    aria-valuenow={verificationProgressPercent}
                    className="h-2 overflow-hidden rounded-full bg-blue-100"
                    role="progressbar"
                  >
                    <div
                      className="h-full rounded-full bg-blue-700 transition-all"
                      style={{ width: `${verificationProgressPercent}%` }}
                    />
                  </div>
                </>
              )}
              {selectedApplication.verificationError && (
                <p className="text-sm text-amber-800">
                  {selectedApplication.verificationError}
                </p>
              )}
            </section>
          )}

          <div className="space-y-5">
            <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 p-5">
                <div>
                  <h3 className="text-lg font-bold text-slate-900">
                    {t("requirementsChecklist")}
                  </h3>
                  <p className="mt-1 text-sm text-slate-500">
                    {t("checklistItemsCount", {
                      count: checklistSummary.totalRequiredCount,
                    })}
                  </p>
                </div>
                <span className="rounded-full bg-blue-50 px-3 py-1 text-sm font-semibold text-blue-700">
                  {completedCount} / {checklistSummary.totalRequiredCount}{" "}
                  {t("uploaded")}
                </span>
              </div>
              {missingRequired.length > 0 && (
                <div className="mx-5 mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
                  {t("missingRequiredPrefix")}{" "}
                  {missingRequired.map((item) => item.name).join(", ")}
                </div>
              )}
              {activeRequirements.length > 0 ? (
                <RequirementChecklist
                  requirements={activeRequirements}
                  documents={documents}
                  onUpload={uploadFile}
                  onRetryOcr={retryDocumentOcr}
                  retryingOcrDocumentId={retryingOcrDocumentId}
                  onRemoveDocument={removeDocument}
                  removingDocumentId={removingDocumentId}
                />
              ) : (
                <p className="p-5 text-sm text-slate-500">
                  {t("noVisaRequirements")}
                </p>
              )}
              <div className="flex justify-end border-t border-slate-200 p-5">
                {documentsNeedingOcr.length > 0 && (
                  <p role="status" className="mr-auto text-sm text-amber-800">
                    {t("ocrVerificationBlocked")}
                  </p>
                )}
                <button
                  type="button"
                  disabled={
                    verifying ||
                    verificationJobActive ||
                    activeRequirements.length === 0 ||
                    documentsNeedingOcr.length > 0
                  }
                  onClick={() =>
                    runVerificationForApplication(selectedApplication)
                  }
                  className="rounded-xl bg-blue-700 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {verifying
                    ? t("verificationRunning")
                    : t("submitForVerification")}
                </button>
              </div>
            </section>
          </div>
          {verifying && (
            <p role="status" className="mt-5 text-right text-sm text-blue-700">
              {t("verificationRunning")}
            </p>
          )}
        </section>
      )}

      {isChecklistPage &&
        !selectedApplication &&
        !error &&
        applicationsLoading && (
          <p
            role="status"
            className="rounded-xl bg-slate-50 p-4 text-slate-600"
          >
            {t("loadingChecklist")}
          </p>
        )}
      {isChecklistPage && checklistLoading && (
        <p role="status" className="rounded-xl bg-slate-50 p-4 text-slate-600">
          {t("loadingChecklist")}
        </p>
      )}
      {isChecklistPage && !selectedApplication && applicationsError && (
        <p role="alert" className="rounded-xl bg-red-50 p-4 text-red-700">
          {applicationsError}
        </p>
      )}
      {isChecklistPage &&
        !selectedApplication &&
        !error &&
        !applicationsLoading && (
          <p role="alert" className="rounded-xl bg-amber-50 p-4 text-amber-800">
            {t("applicationNotFound")}
          </p>
        )}
    </div>
  );
}
