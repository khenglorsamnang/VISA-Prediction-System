// Route setup and document workflows live in this module.
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  BrowserRouter,
  NavLink,
  Navigate,
  Route,
  Routes,
} from "react-router-dom";
import i18n from "i18next";
import { initReactI18next, useTranslation } from "react-i18next";
const SettingsPage = lazy(() => import("./SettingsPage"));
const loadUsersPage = () => import("./UsersPage");
const UsersPage = lazy(loadUsersPage);
const LoginPage = lazy(() => import("./LoginPage"));
const ForgotPasswordPage = lazy(() =>
  import("./PasswordRecoveryPage").then((module) => ({
    default: module.ForgotPasswordPage,
  })),
);
const ResetPasswordPage = lazy(() =>
  import("./PasswordRecoveryPage").then((module) => ({
    default: module.ResetPasswordPage,
  })),
);
const FirstRunSetup = lazy(() => import("../components/FirstRunSetup"));
const DashboardPage = lazy(() => import("./DashboardPage"));
const ApplicationsPage = lazy(() => import("./ApplicationsPage"));
const RequirementsPage = lazy(() => import("./PremiumRequirementsPage"));
const ReportsPage = lazy(() => import("./ReportsPage"));
const VerificationResultsPage = lazy(() => import("./VerificationResultsPage"));
import {
  api,
  getStoredAuthToken,
  isBankStatementRequirement,
  useSecureData,
} from "./pageUtils";
import { getCountryDisplayName } from "./countryDropdownUtils.js";
import { fetchManagementUsers } from "./userManagementData";
import {
  BriefcaseBusiness,
  FileCheck,
  LayoutDashboard,
  Menu,
  Moon,
  Settings,
  ShieldCheck,
  Sun,
  UserRound,
  Users,
  UploadCloud,
  FolderCog,
} from "lucide-react";
import {
  logoutActivitySession,
  startActivityTracking,
  stopActivityTracking,
} from "./activityTracker";
import {
  fetchSettingsPreferences,
  fetchGlobalSettings,
  invalidateSettingsCache,
  setSettingsCacheScope,
  clearSettingsCache,
} from "./settingsData";

import "../Workspace.css";

const resources = {
  en: {
    translation: {
      appName: "GLOBAL EAGLE",
      totalApplications: "Total Applications",
      approvedApplications: "Approved Applications",
      verifiedApplications: "Verified Applications",
      rejectedApplications: "Rejected Applications",
      completeApplications: "Complete Applications",
      incompleteApplications: "Incomplete Applications",
      pendingVerification: "Pending Verification",
      averageReadiness: "Average Readiness Score",
      recentApplications: "Recent Applications",
      applicant: "Applicant",
      visaType: "VISA Type",
      readiness: "Readiness",
      created: "Created",
      applicationDate: "Application Date",
      destination: "Destination",
      viewReport: "View report",
      noApplications: "No applications yet",
      visaTypeDistribution: "VISA Type Distribution",
      readinessTrend: "Readiness Score Trend",
      applicationTrend: "Application Trend",
      email: "Email",
      password: "Password",
      login: "Login",
      register: "Register",
      registrationPendingApproval:
        "Registration submitted. An administrator must activate your Staff account before you can sign in.",
      selectRole: "Select a role",
      unassignedRole: "Unassigned",
      welcomeBack: "Welcome back",
      signInToContinue: "Sign in to continue to your agency workspace",
      loginVisualEyebrow: "Agency workspace",
      loginVisualTitle: "VISA journeys, made clearer.",
      loginVisualCopy:
        "Bring applications, documents, and verification together in one trusted workspace.",
      loginVisualFootnote: "A secure home for every VISA application.",
      loginSecurityNote:
        "Secure sign-in. Access is managed by your administrator.",
      loginFooter: "Global Eagle Agency Workspace",
      loginPreferences: "Login preferences",
      requestAccess: "Request access",
      requestAccessDescription:
        "Submit your details for administrator approval to access the workspace.",
      signingIn: "Signing in...",
      submittingRequest: "Submitting request...",
      overview: "Overview",
      dashboard: "Dashboard",
      visaApplicationsTitle: "VISA Applications",
      visaDashboard: "VISA dashboard",
      applicationsAndVerification: "Applications and document verification",
      dashboardDescription:
        "Track readiness, review uploaded documents and manage every VISA application in one place.",
      newApplication: "New Application",
      loading: "Loading...",
      applicationPipeline:
        "Application pipeline · where each application stands",
      personalInfo: "Personal Info",
      visaAndTravel: "VISA & Travel",
      reviewAndSubmit: "Review & Submit",
      applicantsCount: "{{count}} applicants",
      configuredApplications: "{{count}} applications",
      documentsCount: "{{count}} documents uploaded",
      awaitingReview: "{{count}} awaiting review",
      documentReadinessByApplication: "Document readiness by application",
      searchApplications: "Search applicant or application number",
      filterByStatus: "Filter by status",
      filterByVisaType: "Filter by VISA type",
      allVisaTypes: "All VISA types",
      applicationsShown: "application(s)",
      latestApplicationsNote: "Latest applications",
      needsAttention: "Needs attention",
      reviewQueue: "Review queue",
      documentsAwaitingReview:
        "{{count}} documents awaiting automated verification",
      openReviewQueue: "Open review queue",
      reuploadRequestedTitle: "Re-upload requested",
      documentsNeedReupload:
        "{{count}} documents need a new file from the applicant",
      lowReadiness: "Low readiness",
      applicationsBelowReadiness:
        "{{count}} applications are below 50% complete",
      readinessDisclaimer:
        "Readiness measures document completeness only. It is not a VISA approval prediction.",
      customers: "Customers",
      applications: "VISA Applications",
      documents: "Documents",
      verification: "AI Verification",
      requirements: "Requirements Management",
      reports: "Verification Reports",
      reportTitle: "Verification Reports",
      reportDescription:
        "Monitor document verification activity and review application reports.",
      reportDateRange: "Date range",
      reportLast7Days: "Last 7 days",
      reportLast30Days: "Last 30 days",
      reportLast90Days: "Last 90 days",
      reportLast12Months: "Last 12 months",
      reportExport: "Export CSV",
      reportSummary: "Verification summary",
      reportTotalVerifications: "Total documents",
      reportVerified: "Verified",
      reportRejected: "Rejected",
      reportPending: "Pending",
      reportNoPreviousData: "No previous-period data",
      reportVsPreviousPeriod: "vs previous period",
      reportVerificationTrend: "Verification activity",
      reportTrendDescription: "Documents by current status over time",
      reportSelectedPeriod: "Selected period",
      reportStatusBreakdown: "Status breakdown",
      reportCurrentStatus: "Current status of documents in this period",
      reportNoData: "No document verification data for this period",
      reportDocumentTypes: "Document types",
      reportDocumentTypesDescription: "Uploaded documents in this period",
      reportDecisionNoteTitle: "Verification is not a VISA decision",
      reportDecisionNote:
        "Document checks support staff review. They do not prove identity or authenticity and do not determine VISA approval.",
      reportViewApplications: "View applications",
      reportRecentTitle: "Recent application reports",
      reportRecentDescription:
        "Application-level status is derived from available verification records.",
      reportSearch: "Search applications",
      reportAllStatuses: "All statuses",
      reportApplication: "Application",
      reportDocuments: "Documents",
      reportScore: "Readiness",
      reportUpdated: "Last activity",
      reportNoMatchingRows: "No application reports match these filters.",
      reportShowingRows: "Showing {{count}} report(s)",
      reportApplicationId: "Application ID",
      reportDeleteAction: "Remove report",
      reportDeleteConfirmTitle: "Remove application report?",
      reportDeleteError: "The application report could not be deleted.",
      reportDeleteSuccess: "Application report {{application}} removed.",
      reportDeleteWarning:
        "This marks the application as cancelled and removes it from reports. Linked documents are retained.",
      reportLoading: "Loading verification reports…",
      users: "User Management",
      userManagementDescription:
        "View every registered account and update its role or status.",
      allUsers: "All users",
      searchUsers: "Search name, email or role",
      filterByRole: "Filter by role",
      allRoles: "All roles",
      name: "Name",
      role: "Role",
      accountStatus: "Account status",
      inactive: "Inactive",
      suspended: "Suspended",
      noUsers: "No registered users",
      noMatchingUsers: "No users match these filters",
      usersShown: "Showing {{shown}} of {{total}} users",
      userUpdated: "User updated.",
      userUpdateFailed: "Unable to update user.",
      settings: "Settings",
      search: "Search",
      notifications: "Notifications",
      language: "Language",
      languageEnglish: "English",
      languageKhmer: "Khmer",
      chooseLanguage: "Choose language",
      logout: "Logout",
      confirmDeactivateAccount:
        "Deactivate this account? The user will be logged out from every device.",
      confirmSuspendAccount:
        "Suspend this account? The user will be logged out from every device.",
      close: "Close",
      onlineStatusOnline: "Active now",
      onlineStatusIdle: "Idle",
      onlineStatusOffline: "Offline",
      onlineUsers: "Online users",
      offlineUsers: "Offline users",
      onlineStatus: "Online status",
      lastSeen: "Last seen",
      activeSessions: "Active sessions",
      activeNow: "Active now",
      activeMinutesAgo: "Active {{count}} minutes ago",
      activeHoursAgo: "Active {{count}} hours ago",
      lastSeenYesterday: "Last seen yesterday",
      totalCustomers: "Total Customers",
      totalVisaApplications: "Total VISA Applications",
      totalDocuments: "Total Documents",
      verifiedDocuments: "Verified Documents",
      pendingDocuments: "Pending Documents",
      missingDocuments: "Missing Documents",
      failedDocuments: "Failed Documents",
      avgCompleteness: "Avg. Completeness",
      recentActivities: "Recent Activities",
      applicationStatus: "VISA Status Distribution",
      verificationStatistics: "Document Verification",
      destinationStatistics: "Destination Country Statistics",
      completenessTrend: "Document Completeness Trends",
      monthlyApplications: "Monthly VISA Applications",
      status: "Status",
      recordFound: "Record(s)",
      addCustomer: "Add customer",
      fullName: "Full name",
      phone: "Phone",
      nationality: "Nationality",
      address: "Address",
      passportNumber: "Passport number",
      requestAiCheck: "Run AI Verification",
      recheckDocuments: "Recheck Documents",
      exportPdf: "Download PDF Report",
      documentChecklist: "Document checklist",
      noData: "No data available",
      applicationReadinessSummary: "Application readiness summary",
      liveDashboardTotals: "Live totals from the dashboard data",
      unavailable: "Unavailable",
      totalApplicationsLabel: "Total applications",
      completeApplicationsLabel: "Complete applications",
      incompleteApplicationsLabel: "Incomplete applications",
      averageReadinessLabel: "Average readiness score",
      privateDocumentStorage: "Private document storage",
      jwtAuthorization: "JWT authorization",
      rateLimiting: "Rate limiting",
      languageSupport: "Khmer & English support",
      enabled: "Enabled",
      adminRole: "Admin",
      staffRole: "Staff",
      authorizedProfile: "Authorized access profile",
      aiPoweredVisa: "AI-powered VISA document intelligence",
      visaHeroLead: "AI-Powered",
      visaHeroFocus: "VISA",
      visaHeroSecondLine: "Document Intelligence",
      account: "Account",
      switchToLight: "Switch to light mode",
      switchToDark: "Switch to dark mode",
      light: "Light",
      dark: "Dark",
      openNavigation: "Open navigation",
      agencyWorkspace: "Agency workspace",
      preferenceCouldNotBeSaved: "Preference could not be saved.",
      secureWorkflow: "Secure workflow",
      workflowDescription:
        "Document OCR, verification, scoring, and compliance-ready reporting.",
      alreadyHaveAccount: "Already have an account?",
      needAccount: "Need workspace access?",
      loginFailed: "Login failed",
      rememberMe: "Remember me",
      forgotPassword: "Forgot password?",
      passwordResetUnavailable:
        "Password reset is not configured. Please contact your administrator.",
      forgotPasswordHeading: "Forgot Your Password?",
      forgotPasswordDescription:
        "Enter your registered email address and we'll send you a password reset link.",
      sendResetLink: "Send Reset Link",
      sendingResetLink: "Sending reset link…",
      backToLogin: "Back to Login",
      passwordResetInstructionsSent:
        "Password reset instructions have been sent to your email. Please check your inbox or spam folder.",
      passwordResetUnregistered:
        "This email address does not have an account yet. Please register first.",
      passwordResetDeliveryFailed:
        "Password reset email could not be delivered. Please try again later.",
      resetPasswordHeading: "Reset Your Password",
      resetPasswordDescription: "Choose a new password for your account.",
      newPassword: "New Password",
      confirmNewPassword: "Confirm New Password",
      passwordResetPasswordRules:
        "Use at least 8 characters. For a stronger password, choose a longer, unique phrase.",
      passwordMismatch: "The passwords do not match.",
      passwordResetSuccess:
        "Your password has been reset. You can now sign in.",
      passwordResetInvalid:
        "This reset link is invalid, expired, or has already been used. Request a new link.",
      passwordResetRequestFailed:
        "We couldn't process your request. Please try again later.",
      passwordResetRateLimited:
        "Too many attempts. Please wait {{minutes}} minutes before trying again.",
      resetPasswordButton: "Reset Password",
      resettingPassword: "Resetting password…",
      socialSignInUnavailable: "Or continue with",
      socialProviderSetupRequired:
        "Social sign-in requires provider OAuth setup.",
      showPassword: "Show password",
      hidePassword: "Hide password",
      newVisaApplication: "New VISA application",
      applicantDetailsChecklist: "Applicant details and document checklist",
      requirementsFromAdmin:
        "Requirements come from Admin configuration for the selected VISA type.",
      selectVisaCode: "Select VISA Type Code",
      searchVisaCode: "Search VISA code, country, or purpose",
      noVisaCodesForType:
        "No active VISA codes are configured for this VISA Type.",
      applicantNationalityRequiredForVisaType:
        "Enter the applicant's nationality in Step 1 to choose a VISA Type.",
      loadingVisaPrograms: "Loading active VISA programs…",
      noActiveVisaPrograms:
        "No active VISA programs are available. Please ask an administrator to review the VISA Code Directory.",
      noEligibleVisaPrograms:
        "No active, classified VISA programs match this applicant's nationality.",
      visaProgramNotEligible:
        "Choose an active VISA program classified for this applicant's nationality.",
      applicantInformation: "Applicant Information",
      reportApplicantInformationLabel: "Applicant Information",
      reportApplicantNameLabel: "Applicant Name",
      reportPassportNumberLabel: "Passport Number",
      reportNationalityLabel: "Nationality",
      reportDestinationCountryLabel: "Destination Country",
      reportVisaTypeLabel: "Visa Type",
      reportApplicationIdLabel: "Application ID",
      financialConditionsAndInstructions:
        "Financial conditions and instructions",
      useExistingCustomer: "Use existing customer",
      enterNewApplicant: "Enter a new applicant",
      fullNameTitle: "Full Name",
      emailTitle: "Email",
      phoneTitle: "Phone",
      nationalityTitle: "Nationality",
      passportNumberTitle: "Passport Number",
      dateOfBirthTitle: "Date of Birth",
      addressTitle: "Address",
      visaDocumentChecklist: "VISA Document Checklist",
      documentReview: "Document review",
      previewDocument: "Preview document",
      fileNameLabel: "Filename",
      fileSizeLabel: "File size",
      ocrStatusLabel: "OCR status",
      totalRequiredDocuments: "Total required documents",
      uploadedFileCount: "{{count}} uploaded files",
      missingDocument: "Missing",
      documentCompletenessScore: "Document completeness score",
      latestVerificationScore: "Latest verification result",
      automatedDocumentCheck: "Requirement assessment",
      notRun: "Not run",
      verificationStatus: "Verification",
      risk: "Risk",
      score: "Score",
      requiredDocumentsReady: "required documents ready",
      requiredDocumentCompletion: "Required document completion",
      loadingRequirements: "Loading configured requirements…",
      noVisaRequirements:
        "No document requirements are configured for this VISA type. An Admin must configure them before an application can be created.",
      required: "Required",
      optional: "Optional",
      maximum: "Maximum",
      iHaveThisDocument: "I have this document",
      documentAvailabilityNote:
        "Mark whether each required document is available, then upload it. Uploaded files are checked during application verification; the readiness percentage reflects attached or uploaded files.",
      uploading: "Uploading…",
      uploadedSecurely: "Uploaded securely",
      requiredFileMessage: "A file is required for this document.",
      optionalFileMessage: "Choose a file or uncheck this optional document.",
      markRequiredMessage: "Mark this required document and attach its file.",
      documentUploadSummary: "Document Upload Summary",
      totalRequired: "Total required",
      uploadedDocuments: "Uploaded documents",
      readingDocument: "Reading document...",
      ocrCompletedReady: "OCR completed. Ready for verification.",
      photoOcrNotRequired: "Photo checks are used; OCR is not required.",
      bankStatementFieldCheck: "Required bank fields extracted",
      bankStatementCheckUnavailable: "Not available",
      bankScore:
        "Bank score: {{points}} / {{maximum}} points ({{percentage}}%)",
      bankScorePartial:
        "Partial score · {{available}} / {{maximum}} component points are currently available; missing evidence is not treated as zero.",
      bankScoreUnavailable:
        "Bank score unavailable · maximum {{maximum}} points",
      documentReadingFailed: "Document reading failed. Please retry.",
      ocrPagesProgress: "Pages processed: {{processed}} / {{total}}",
      ocrProgressPercent: "{{percent}}% processed",
      retryOcr: "Retry reading",
      ocrVerificationBlocked:
        "Wait for all uploaded documents to finish reading before verification.",
      documentsReadyCount: "{{count}} / {{total}} documents have a file",
      filesAttached: "Files attached",
      missingRequired: "Missing required",
      optionalDocumentsUploaded: "Optional documents uploaded",
      optionalFilesAttached: "Optional files attached",
      completion: "Completion",
      totalPoints: "Total points",
      pointsToPercentage: "{{earned}} / {{total}} points → {{percentage}}%",
      startAnotherApplication: "Start another application",
      creatingApplication: "Creating application…",
      createVisaApplication: "Create VISA Application",
      createAndVerifyApplication: "Create application & verify",
      continueToReviewAndVerify: "Continue",
      retryFailedUploads: "Retry failed uploads",
      newCustomer: "1. Customer",
      existingCustomer: "Existing customer",
      createNewCustomer: "Create new customer",
      selectCustomer: "Select customer",
      creating: "Creating…",
      createSelectCustomer: "Create and select customer",
      addFile: "Add file",
      uploadFailed: "Upload failed",
      uploadStatus: "Upload status",
      documentStatus: "Document status",
      viewDocument: "View Document",
      preview: "Preview",
      closePreview: "Close preview",
      documentPreviewFailed: "Document preview could not be loaded.",
      documentPreviewUnavailable:
        "Preview is not available for this file type.",
      documentPreviewControls: "Document preview controls",
      zoomIn: "Zoom in",
      zoomOut: "Zoom out",
      fitWidth: "Fit width",
      pageNumber: "Page {{page}}",
      pageNumberOf: "Page {{page}} of {{total}}",
      expandPreview: "Expand",
      collapsePreview: "Collapse",
      download: "Download",
      replace: "Replace",
      replacementSelected: "Replacement selected",
      remove: "Remove",
      verify: "Verify",
      reject: "Reject",
      requirementsChecklist: "Requirements Checklist",
      checklistDescription:
        "Review each required item, confirm you have it, then attach the document. You can still submit with missing files.",
      documentCompletion: "Document completion",
      checklistItems: "checklist items",
      checklistItemsCount: "{{count}} documents required for this application",
      applicationSummary: "Application summary",
      nextStep: "Next step",
      nextStepMissing:
        "Upload the remaining required documents, then submit for verification.",
      nextStepReady:
        "Your checklist is ready. Submit it for document verification.",
      backToApplications: "Back to applications",
      loadingChecklist: "Loading application checklist…",
      retry: "Retry",
      applicationNotFound: "The requested application could not be found.",
      complete: "complete",
      completed: "completed",
      requiredMissing: "required missing",
      missingRequiredPrefix: "Missing required:",
      addDocumentFile: "Add File",
      uploaded: "Uploaded",
      notUploaded: "Not uploaded",
      reuploadRequested: "Re-upload requested:",
      submitForVerification: "Submit for Verification",
      documentReadiness: "Verify:",
      documentCheck: "Requirement status:",
      unableLoadOptions: "Unable to load application options",
      unableLoadChecklist: "Unable to load the application checklist",
      deleteApplication: "Delete application",
      confirmDeleteApplication:
        "Permanently delete application {{applicationNumber}} and all linked documents?",
      unableDeleteApplication: "Unable to delete the application",
      unableOpenDocument: "Unable to open document",
      unableSaveReview: "Unable to save review",
      unableSubmitVerification: "Unable to submit for verification",
      verificationOutcome: "Requirement assessment result",
      readinessScore: "Document completeness score",
      noApprovalPrediction:
        "Document check only · not an authenticity or VISA decision.",
      uploadStatusExplanation:
        "Ordinary documents earn configured points when uploaded. Bank Statements use separate OCR, source review, and scoring.",
      automatedDocumentCheckExplanation:
        "This result reflects configured upload completeness. Ordinary document contents and authenticity are not assessed.",
      verificationPassed: "Required upload assessment complete",
      verificationFailed: "Required uploads need attention",
      verificationMissing: "Required document uploads are missing",
      statusPass: "Passed",
      statusFail: "Failed",
      statusMissing: "Missing",
      statusWarning: "Needs correction",
      statusNotApplicable: "Not applicable",
      checksToReview: "Items needing attention",
      allChecksPassed: "All configured document checks passed.",
      passportDateMismatch:
        "Passport date of birth does not match applicant information.",
      passportExpiryInvalid:
        "Passport must remain valid for at least 6 months after the return date.",
      bankPeriodInvalid:
        "Bank statement must cover at least 3 calendar months.",
      bankBalanceLow: "Bank statement closing balance is below USD 4,000.",
      bankMonthlySummary: "Three-month transaction summary",
      bankMonthlySummaryHelp:
        "Enter the 3 months from oldest to newest. For each month: opening balance + deposits − withdrawals should equal closing balance. Amounts must use the statement currency.",
      oldestMonth: "Oldest month",
      middleMonth: "Middle month",
      newestMonth: "Newest month",
      monthlyOpeningBalance: "Opening balance",
      totalMonthlyCredits: "Total deposits",
      totalMonthlyDebits: "Total withdrawals",
      monthlyClosingBalance: "Closing balance",
      bankSummaryMissing:
        "Enter opening balance, total deposits, withdrawals, and closing balance for all 3 months.",
      bankSummaryInvalid:
        "Complete all non-negative monthly balances, deposits, and withdrawals.",
      bankReconciliationReview:
        "Monthly totals do not reconcile with the statement balances; automated checks could not confirm the balance.",
      bankBalanceDeclineReview:
        "The balance declined during the 3-month period; this is an automated risk warning.",
      fixedDepositAmountLow: "Fixed deposit is below USD 4,000.",
      manualCheckExplanation:
        "Automated checks could not reliably assess this document. OCR results do not establish authenticity.",
      runVerification: "Run document verification",
      verificationRunning: "Checking documents…",
      useAcceptedFile: "Use an accepted file",
      upTo: "up to",
      mb: "MB",
      reasonForRejection: "Reason for rejection / re-upload request:",
      configurationWorkspace: "CONFIGURATION WORKSPACE",
      visaRequirementsTitle: "VISA Requirements",
      manageVisaPrograms:
        "Manage VISA programs and their document requirements in one place.",
      createVisaCode: "Create VISA code",
      visaRequirementSummary: "VISA requirement summary",
      totalVisaCodes: "Total VISA codes",
      activePrograms: "active programs",
      countries: "Countries",
      configuredDestinations: "Configured destinations",
      requirementsCountLabel: "Requirements",
      acrossActivePrograms: "Across active programs",
      editVisaRequirements: "Edit VISA requirements",
      createVisaRequirements: "Create VISA requirements",
      configureTravelDetails:
        "Enter a VISA code, choose a country, and configure its document requirements.",
      cancelEdit: "Cancel edit",
      country: "Country",
      selectCountry: "Select a country",
      searchCountries: "Search by country name or code",
      noCountriesFound: "No countries found.",
      enterVisaCode: "Enter VISA code",
      addNewCountry: "+ Add new country",
      countryName: "Country name",
      iso2Code: "ISO-2 code",
      countryFlag: "Country flag",
      countryNationalityCode: "Country nationality code",
      reusedCountry: "already uses this ISO code and will be reused.",
      newCountryVisaChecklistSave:
        "New country, VISA code, and checklist save together.",
      travelPurpose: "Travel purpose",
      visaDuration: "VISA duration",
      embassyDeterminedDuration: "As determined by Embassy",
      allowedStay: "Allowed stay",
      days: "days",
      months: "months",
      year: "year",
      years: "years",
      entryType: "Entry type",
      nationalityCode: "Nationality code",
      documentRequirements: "Document requirements",
      verifiedPolicyOnly:
        "Only add requirements provided by your agency's verified policy.",
      requirementName: "Requirement name",
      acceptedFormats: "Accepted formats",
      points: "Points",
      displayOrder: "Display order",
      multipleFiles: "Multiple files",
      photo: "Photo",
      enabledLabel: "Enabled",
      addRequirement: "Add requirement",
      additionalNotes: "Additional notes",
      optionalInternalGuidance:
        "Optional internal guidance for this VISA program",
      reset: "Reset",
      saving: "Saving…",
      saveChanges: "Save changes",
      createVisaRequirementsButton: "Create VISA requirements",
      visaCodeDirectory: "VISA code directory",
      browseManagePrograms:
        "Browse, filter, and manage configured VISA programs.",
      records: "records",
      searchVisaCountry: "Search VISA code or country",
      clearSearch: "Clear search",
      filterCountry: "Filter by country",
      allCountries: "All countries",
      filterTravelPurpose: "Filter by travel purpose",
      filterVisaClassification: "Filter by VISA Type",
      allVisaTypes: "All VISA Types",
      allPurposes: "All purposes",
      filterVisaStatus: "Filter by VISA status",
      activeOnly: "Active only",
      allStatuses: "All statuses",
      archivedOnly: "Archived only",
      sortByUpdated: "Sort by updated date",
      latestUpdated: "Latest updated",
      loadingVisaCodes: "Loading VISA codes",
      visaCode: "VISA code",
      visaCodePrefixHelp:
        "Keep the country prefix (e.g. VISA-CN) so the system can identify the destination correctly.",
      countryColumn: "Country",
      travelPurposeColumn: "Travel purpose",
      visaTypeColumn: "VISA Type",
      requirementsColumn: "Requirements",
      classificationRequired: "Classification Required",
      classifyVisaType: "Classify VISA Type",
      classifyVisaTypeTitle: "Classify legacy VISA program",
      classifyVisaTypeDescription:
        "Select the correct category. Existing applications and document requirements will not be changed.",
      classificationSaved: "VISA Type classification saved.",
      unableClassifyVisaType: "Unable to save the VISA Type classification.",
      lastUpdated: "Last updated",
      actions: "Actions",
      active: "Active",
      archived: "Archived",
      viewDetails: "View details",
      edit: "Edit",
      duplicate: "Duplicate",
      archive: "Archive",
      activate: "Activate",
      delete: "Delete",
      showing: "Showing",
      of: "of",
      page: "Page",
      previousPage: "Previous page",
      nextPage: "Next page",
      noMatchingVisaCodes: "No matching VISA codes",
      noVisaCodesConfigured: "No VISA codes configured",
      tryDifferentSearch: "Try another search or clear the selected filters.",
      createProfileDirectory:
        "Create a VISA requirements profile to populate this directory.",
      clearFilters: "Clear filters",
      requirementChangeHistory: "Requirement change history",
      visaProgramDetails: "VISA PROGRAM DETAILS",
      closeDetails: "Close details",
      visaLabel: "VISA",
      configuredRequirements: "Configured requirements",
      items: "items",
      noActiveRequirements: "No active document requirements are configured.",
      noAdditionalNotes: "No additional notes.",
      createdDate: "Created",
      updatedDate: "Updated",
      effective: "Effective",
      deleteVisaConfirm: "Delete this VISA code?",
      deleteVisaExplanation:
        "and its configured requirements will be deleted when safe. Records referenced by historical applications will be archived instead.",
      cancel: "Cancel",
      deleting: "Deleting…",
      confirmDelete: "Confirm delete",
      visaRequirementsUpdated: "VISA requirements updated.",
      archivedVisaRestored:
        "Archived VISA code restored and requirements updated.",
      existingVisaRequirementsUpdated: "Existing VISA requirements updated.",
      dismissNotification: "Dismiss notification",
      removeRequirement: "Remove requirement",
      recordsShown: "Showing",
      alreadyExists: "already exists.",
      applicationReadiness: "Application readiness summary",
      liveDashboardData: "Live totals from the dashboard data",
      unavailableTitle: "PDF report generation is not available yet",
      summaryTotalApplications: "Total applications",
      summaryCompleteApplications: "Complete applications",
      summaryIncompleteApplications: "Incomplete applications",
      summaryAverageReadiness: "Average readiness score",
      fileExceedsLimit: "File exceeds the upload limit of",
      dragDropFiles: "Drag and drop files here",
      applicationForDocument: "Application for document",
      selectApplication: "Select application",
      documentRequirement: "Document requirement",
      selectRequirement: "Select requirement",
      conditionalOptional: "Conditional/optional",
      uploadDocument: "Upload document",
      unableLoadDocumentRequirements: "Unable to load document requirements",
      fileExceeds: "File exceeds the",
      someUploadsFailed:
        "Some documents could not be uploaded. Correct the errors and retry.",
      applicationCreatedFilesUploaded:
        "VISA application created and documents uploaded.",
      documentsUploaded: "Documents uploaded.",
      adminMustConfigure:
        "An Admin must configure document requirements for this VISA type first.",
      attachAllCheckedDocuments:
        "Select and attach a file for every required document and every checked optional document.",
      unableCreateVisaApplication: "Unable to create the VISA application",
      unableCreateCustomer: "Unable to create customer",
      unableReplaceDocument: "Unable to replace document",
      unableRemoveDocument: "Unable to remove document",
      multipleFilesAllowed: "Multiple files allowed",
      oneFile: "One file",
      validPassportPlaceholder: "e.g. Valid passport",
      exampleKhm: "e.g. KHM",
      visaClass: "VISA class",
      visaFormat: "VISA format",
      electronicVisa: "Electronic Visa (e-Visa)",
      stickerVisa: "Sticker Visa",
      effectiveDate: "Effective date",
      officialSourceUrl: "Official source URL",
      entryLabel: "entry",
      actionsFor: "Actions for",
      viewRequirementHistory: "View history for",
      visaRequirementsCreated: "VISA requirements created.",
      unableLoadVisaRequirements: "Unable to load VISA requirements.",
      unableDuplicateVisa: "Unable to duplicate VISA code.",
      visaStatusUpdated: "VISA status updated.",
      unableUpdateVisaStatus: "Unable to update VISA status.",
      visaCodeDeleted: "VISA code deleted.",
      unableDeleteVisa: "Unable to delete VISA code.",
      unableLoadHistory: "Unable to load requirement history.",
      unableRetry: "Please retry.",
      tourist: "Tourist",
      business: "Business",
      visit: "Visit",
      student: "Student",
      work: "Work",
      transit: "Transit",
      family: "Family",
      single: "Single",
      double: "Double",
      multiple: "Multiple",
      "30Days": "30 Days",
      "60Days": "60 Days",
      "90Days": "90 Days",
      "180Days": "180 Days",
      "1Year": "1 Year",
      "2Years": "2 Years",
      "5Years": "5 Years",
      "10Years": "10 Years",
      fileRequired: "File is required",
      countCharacters: "characters",
      customer: "Customer",
      pending: "Pending",
      rejected: "Rejected",
      verified: "Verified",
      needsReview: "Needs review",
      approved: "Approved",
      reportApproved: "Approved",
      reportNeedsReview: "Needs review",
      draft: "Draft",
      underVerification: "Under verification",
      readyToUpload: "Ready to upload",
      selected: "Selected",
      uploadFailedStatus: "Upload failed",
      reviewActionCreate: "Created",
      reviewActionUpdate: "Updated",
      reviewActionDelete: "Deleted",
      invalidAcceptedFormats:
        "“{{name}}” must use PDF, JPG, JPEG, or PNG formats.",
      activateVisaBeforeEdit:
        "Activate this VISA code before editing its requirements.",
      validCountryAndIso:
        "Enter a country name and a valid two-letter ISO code.",
      chooseCountryBeforeSave: "Choose a country before saving.",
      visaCodeRequired: "Enter a VISA code.",
      countryIsoCodeUnavailable:
        "The selected country does not have a valid ISO code.",
      visaTypeLabel: "VISA Type",
      selectVisaType: "Select a VISA Type",
      selectVisaTypeFirst: "Select a VISA Type first.",
      chooseVisaTypeDescription: "Choose the applicant program category.",
      visaTypeRequired: "Select a VISA Type before saving.",
      foreignVisa: "Foreign VISA",
      foreignVisaDescription: "For foreign nationals applying for a visa.",
      khmerVisa: "Khmer VISA",
      khmerVisaDescription:
        "For Cambodian citizens applying for a visa abroad.",
      unclassifiedVisaProgramsHidden:
        "Unclassified legacy VISA programs are hidden. An administrator must classify them before they can be used.",
      visaCodeDuplicate: "This VISA code is already in use.",
      visaCodeSegmentInvalid:
        "One or more VISA code segments are invalid. Review the purpose, entry, duration, stay, format, and nationality segments.",
      visaCodeInvalidPurpose: "The travel-purpose segment is invalid.",
      visaCodeInvalidEntryType: "The entry-type segment is invalid.",
      visaCodeInvalidDuration:
        "VISA duration is unsupported or ambiguous. Please enter a supported value: V30D, V60D, V90D, V180D, V1Y, V2Y, V5Y, V10Y, or DIS.",
      visaCodeInvalidStay: "The allowed-stay segment is invalid.",
      visaCodeInvalidFormat: "The VISA-format segment is invalid.",
      visaCodeInvalidNationality: "The nationality segment is invalid.",
      visaCodeInvalidStructure: "The VISA code structure is invalid.",
      visaCodeIncomplete:
        "Complete the VISA code format before saving, including the country, purpose, entry, duration, stay, format, and nationality.",
      visaCodeUnknownPurposeCode:
        "The travel-purpose code {{code}} is not configured. Select a purpose from the list.",
      visaCodeConfigurationMismatch:
        "The VISA code does not match the selected travel configuration. Update the code or configuration before saving.",
      visaCodeUnknownCountryPrefix:
        "The VISA code has an unknown country prefix ({{prefix}}). Correct the prefix or select a valid country.",
      visaCodeCountryNotSupportedForType:
        "The VISA code identifies {{country}}, which is not supported for the selected VISA Type.",
      replaceCustomVisaCode:
        "Changing the country will update the country prefix in your custom VISA code. Continue?",
      checkVisaDetails:
        "Check the duration, stay length, class, and nationality code.",
      completeEachRequirement:
        "Complete each requirement with a non-negative points value and a whole-number display order.",
      addAtLeastOneRequirement: "Add at least one document requirement.",
      requirementNamesUnique:
        "Each document requirement must have a unique name.",
      chooseActiveCountry: "Choose a valid active country before saving.",
      countryNotSupportedForVisaType:
        "Choose a supported country for the selected VISA Type.",
      visaCodeCountryConflict:
        "This VISA code identifies {{country}}. Change the country or update the VISA code before saving.",
      partialRequirementsUpdate:
        "VISA code {{code}} was saved, but its requirements were only partially updated. {{error}}",
      reviewRequirementsRetry: "Review the requirements and retry.",
      countrySavedVisaFailed:
        "Country {{country}} was saved, but VISA code {{code}} could not be completed. Refresh the page to retry. {{error}}",
      countrySavedFormFailed:
        "Country {{country}} was saved, but the VISA form was not completed. {{error}}",
      pleaseRetry: "Please retry.",
      unableSaveVisaRequirements: "Unable to save VISA requirements.",
      createdVisaCode: "Created {{code}}.",
      gender: "Gender / ភេទ",
      maleGender: "Male (ប្រុស)",
      femaleGender: "Female (ស្រី)",
      genderRequiredForChinaVisa:
        "Select Male or Female for this VISA-CN application.",
      documentApplicability: "Optional document display conditions",
      documentApplicabilityDescription:
        "Leave a condition blank to show this document to everyone. Multiple conditions must all match.",
      allApplicants: "Everyone",
      ageRange: "Age range (years)",
      minimumAge: "Minimum age",
      maximumAge: "Maximum age",
      maritalStatus: "Marital status",
      maritalSingle: "Single",
      maritalMarried: "Married",
      previousTravelHistory: "Previous travel history",
      yes: "Yes",
      no: "No",
      applicantConditionRequired:
        "Complete the applicant information used by the configured document conditions.",
      travelStartDate: "Travel start date",
      returnDate: "Return date",
      calendarMonth: "Month",
      calendarYear: "Year",
      previousMonth: "Previous month",
      nextMonth: "Next month",
      today: "Today",
      confirm: "Confirm",
      clearDate: "Clear date",
      dateComponentsOutOfRange: "Day must be 01–31 and month must be 01–12.",
      invalidCalendarDate: "Enter a real calendar date.",
      returnDateAfterDeparture:
        "Return date must be after the travel start date.",
      ocrCandidateReview:
        "OCR-filled values are candidates. Confirm or correct them; OCR does not confirm document authenticity.",
      ocrExtracted: "OCR extracted text ({{confidence}}% confidence).",
      ocrManualReview: "OCR results need further automated checks.",
      passportDateOfBirth: "Date of birth shown on passport",
      passportExpiryDate: "Passport expiry date",
      statementStartDate: "Statement period start date",
      statementEndDate: "Statement period end date",
      closingBalanceUsd: "Closing balance",
      currency: "Currency (e.g. USD)",
      depositAmount: "Fixed deposit amount",
      maturityDate: "Maturity date",
      saveExtractedValues: "Save document values",
      unableSaveExtractedValues: "Unable to save document values",
      passportDatesRule:
        "Passport birth date must match applicant information and passport expiry must be at least 6 months after return.",
      bankStatementRule:
        "Statement must cover at least 3 calendar months and show a USD closing balance of at least $4,000.",
      conditionalRequirement: "Conditional",
      manualReview: "Manual review",
      personalDocuments: "Personal documents",
      employmentDocuments: "Employment documents",
      familyDocuments: "Family documents",
      otherDocuments: "Other documents",
      visaCategory: "VISA category",
      verificationSummary: "Verification summary",
      missingRequiredDocuments: "Missing required documents",
      missingRequiredDocumentsCount: "Missing required documents: {{count}}",
      documentCompletenessLabel: "Document completeness",
      missingDocumentPointsLabel: "Missing-document deduction",
      currentDocumentScoreLabel: "Current score",
      scoreCalculatedOnSubmission: "Calculated on submission",
      editDocuments: "Edit documents",
      noDocumentsForCategory: "No documents in this category.",
      manualReviewRequired: "Items requiring manual review",
      noManualReviewItems: "No items currently require manual review.",
      documentSubmissionNote:
        "Required documents are checked by upload status. Bank Statements have separate processing and review statuses.",
      submitApplication: "Submit application",
      submittingApplication: "Submitting application…",
      applicationSubmitted: "Application submitted successfully.",
      firstRunTitle: "Set up your agency workspace",
      firstRunDescription:
        "Create the first administrator for this new local installation. No default password or sample client data is included.",
      firstRunName: "Your name",
      administratorEmail: "Administrator email",
      passwordMinimum: "Password (at least 12 characters)",
      confirmPassword: "Confirm password",
      creatingWorkspace: "Creating workspace…",
      createAdministratorContinue: "Create administrator and continue",
      firstRunPrivacyNote:
        "This setup is available only on the local computer while the user database is empty. Documents and client records are added by your agency after setup.",
      scoringMode: "Scoring mode",
      fixedPointsAfterVerification: "Fixed points after verification",
      variableQualityRange: "Variable quality range",
      minimumEarnedPoints: "Minimum earned points",
      fixedAllocation: "Fixed allocation",
      qualityScorer: "Quality scorer",
      fixedVerification: "Fixed verification",
      abaStatementReader: "ABA statement reader (1–10)",
      reviewedQualityRubric: "Reviewed quality rubric",
      alternativeSlotGroup: "Alternative slot group",
      alternativeGroupPlaceholder: "e.g. employment-or-business",
      sourceKind: "Source kind",
      internalAgencyPolicy: "Internal agency policy",
      officiallySourcedRule: "Officially sourced rule",
      ruleSourceReference: "Rule source URL / reference",
      sourceReferencePlaceholder: "Source reference, if applicable",
      requiredForFinalEvidenceAssessment:
        "Required for final evidence assessment",
      rubricApplicabilityEvidenceRules:
        "Rubric, applicability and evidence rules",
      qualityRubricJson: "Quality rubric JSON",
      applicabilityRuleJson: "Applicability rule JSON",
      evidenceRulesJson: "Evidence rules JSON",
      scoringProfileExplanation:
        "The points field above is this slot's maximum. Alternatives share one budget. Dynamic manual scorers need a versioned rubric before publication; bank scoring uses the reader's reconciled final score. Unknown evidence earns no confirmed points.",
      evidenceUnavailable: "Unavailable",
      evidenceTimeUnavailable: "Time unavailable",
      evidenceAssessmentHistory: "Assessment history",
      evidenceNoAssessmentHistory:
        "No reassessments or rubric reviews have been recorded for this application.",
      evidenceHistoryDescription:
        "Read-only comparisons from recorded assessments. Times use Asia/Phnom_Penh. Reconstructed figures are labeled and do not establish what the historical evidence contained.",
      evidencePreviousPolicyReconstructed:
        "Previous policy with current evidence (reconstructed)",
      evidenceSavedPreviousAssessment: "Saved previous assessment",
      evidencePreviousAssessmentUnavailable: "Previous assessment unavailable",
      evidencePolicyReassessment: "Policy reassessment",
      evidenceReview: "Evidence review",
      evidencePoints: "points",
      evidenceReason: "Reason",
      evidenceNoReasonRecorded: "No reason recorded",
      evidenceReviewer: "Reviewer",
      evidenceNotRecorded: "Not recorded",
      evidenceReconstructedWarning:
        "Reconstructed comparison — not a historical result.",
      evidenceReconstructedNote:
        "No saved previous assessment existed. These figures use the previous policy and current evidence.",
      evidencePreviousUnavailableNote:
        "No saved prior assessment is available. Previous points are unknown, not zero.",
      evidenceAssessmentComparison: "Assessment comparison",
      evidenceComparison: "Comparison",
      evidenceRecordedNewAssessment: "Recorded new assessment",
      evidencePolicyVersion: "Policy version",
      evidencePolicyReference: "Policy reference",
      evidenceConfirmedPoints: "Confirmed evidence points",
      evidenceNotInPreviousProfile: "Not in previous profile",
      evidenceNotInNewAssessment: "Not in new assessment",
      evidenceQualityReviewDescription:
        "A quality review records evidence strength. The document must separately be verified before these points become confirmed.",
      evidenceDocument: "Evidence document",
      evidenceChooseUploadedDocument: "Choose an uploaded document",
      evidenceRubricLevel: "Rubric level",
      evidenceChooseLevel: "Choose the evidenced level",
      evidenceQuality: "quality",
      evidenceReasonAndReferences: "Reason and source references",
      evidenceRecordReview: "Record rubric review",
      evidenceCanonicalAssessment: "Canonical evidence assessment",
      evidenceDocumentAssessment: "Document assessment",
      evidenceScoreAndReviewStatus: "Evidence score and review status",
      evidenceDocumentScore: "Document score",
      evidencePercentageUnavailable: "Percentage unavailable",
      evidenceReviewRequired: "Review required",
      evidenceLegacyAssessment: "Legacy assessment",
      evidencePossibleAfterReview:
        "Possible after review: {{lower}}–{{upper}} points.",
      evidenceEstimatedVisaApprovalProbability:
        "Estimated VISA approval probability",
      evidenceAssessmentOutOfDate: "Assessment is out of date.",
      evidenceNoValidatedEstimate: "No validated estimate available.",
      evidenceModelVersion: "Model {{version}}",
      evidenceItemsNeedReview: "{{count}} item(s) need review",
      evidenceAssessmentGate: "Assessment gate",
      evidenceScoringBreakdown: "Scoring breakdown · {{count}} requirements",
      evidenceRequirementsConfiguration: "Requirements configuration",
      evidenceLegacySnapshot: "Legacy snapshot",
      evidenceNormalizedScore: "Normalized evidence score",
      evidencePointsLedger: "Evidence points ledger",
      evidenceRequirement: "Requirement",
      evidenceMode: "Mode",
      evidenceMaximum: "Maximum",
      evidenceStatus: "Status",
      evidenceRequired: "Required",
      evidenceOptional: "Optional",
      evidenceLegacy: "Legacy",
      evidenceUnknown: "Unknown",
      evidenceReviewQualityRubric: "Review quality rubric",
      evidenceExportAssessment: "Export assessment",
      evidenceExportFormat: "Export {{format}}",
      evidenceRefreshAssessment: "Refresh assessment and verification",
      evidenceRecalculateTitle:
        "Recalculate using current Requirements Management configuration",
      evidenceRecalculateDescription:
        "This explicitly replaces the application's saved requirement snapshot, records an audit entry, and invalidates dependent predictions. Other applications keep their original snapshots.",
      evidenceRecalculationReason: "Recalculation reason",
      evidenceRecalculateAction: "Recalculate from current requirements",
      evidenceExportError:
        "Could not export this authorized assessment. Refresh and try again.",
      verificationApplicantPhotoValidation: "Applicant photo validation",
      verificationAutomated: "Automated verification",
      verificationPhotoOcrNotUsed:
        "OCR confidence is not used for photo checks",
      verificationOcrConfidence: "OCR confidence",
      verificationRisk: "Risk",
      verificationChecked: "Checked",
      verificationAuthenticityNotEstablished:
        "Authenticity was not established.",
      verificationPassedChecks: "Passed checks",
      verificationUnresolvedChecks: "Unresolved checks",
      verificationNone: "None",
      bankSourceCategory_SALARY: "Salary",
      bankSourceCategory_BUSINESS_INCOME: "Business income",
      bankSourceCategory_FAMILY_SUPPORT: "Family support",
      bankSourceCategory_PERSONAL_SAVINGS: "Personal savings",
      bankSourceCategory_OTHER: "Other",
      bankSourceCategory_UNKNOWN: "Unknown source",
      bankAbaStatementReader: "ABA statement reader",
      bankLoadingStatementAnalysis: "Loading the local statement analysis…",
      bankStatementReview: "Bank statement review",
      bankSourceReviews: "Source reviews",
      bankFilterSourceReviewTransactions: "Filter source review transactions",
      bankSourceFilter_all: "All",
      "bankSourceFilter_money-in": "Money in",
      "bankSourceFilter_money-out": "Money out",
      bankSourceFilter_balance: "Balance",
      verificationLabelVerified: "Verified",
      verificationLabelRejected: "Rejected",
      verificationLabelMissing: "Missing",
      verificationLabelUploaded: "Uploaded",
      verificationLabelPendingReview: "Pending review",
      verificationLabelProcessing: "Processing",
      verificationAdditionalDocument: "Additional document",
      verificationApplicantLabel: "Applicant",
      verificationAccountHolder: "Account holder",
      verificationDocumentStatus: "Document status",
      verificationUploadedEvidenceOnly:
        "Uploaded as evidence only; document contents are not analyzed.",
      verificationExtractedFields: "Extracted fields",
      verificationResultsTitle: "Verification results",
      applicationAssessmentTitle: "Application assessment",
      verificationVisaTypeUnavailable: "VISA type unavailable",
      verificationLoadingApplicantPhoto: "Loading applicant photo…",
      verificationPrintSavePdf: "Print / Save PDF",
      verificationTotalDocuments: "Total documents",
      verificationDocumentsUploaded: "{{count}} documents uploaded",
      verificationScoreTitle: "Verification score",
      verificationEvidenceCompleteness:
        "Evidence completeness · {{earned}} / {{maximum}} configured points",
      verificationPendingReview: "Pending review",
      verificationNeedsAttention: "Needs attention",
      verificationRejectedDocuments: "Rejected documents",
      verificationPercentOfBankStatements: "{{percent}}% of Bank Statements",
      verificationBankStatementsOnly: "Bank Statements only",
      verificationSubmissionCompleteness: "Submission completeness",
      verificationRequiredSubmitted:
        "{{submitted}}/{{total}} required submitted",
      verificationUploadCountOnlyDisclaimer:
        "Upload count only; verification and requirement results are separate.",
      verificationRequirementUploadStatus: "Requirement upload status",
      verificationRequirementUploadDescription:
        "Ordinary documents are assessed by upload completeness and configured requirement points only.",
      verificationDocument: "Document",
      verificationUploadedFilename: "Uploaded filename",
      verificationConfiguredPoints: "Configured points",
      verificationEarnedPoints: "Earned points",
      verificationFilenameUnavailable: "Filename unavailable",
      verificationNoApplicableRequirements:
        "No applicable document requirements are available.",
      verificationDocumentReviewDetails:
        "Document upload and Bank Statement review details",
      verificationNoDocumentsUploaded: "No documents uploaded.",
      verificationLoadingDocument: "Loading document…",
      verificationClosePreview: "Close preview",
      verificationInvoiceAriaLabel: "VISA service invoice",
      bankAbaStatementReview: "ABA statement strength and source review",
      bankSourceAmount: "Source amount {{number}}",
      bankVerificationAndSourceReview:
        "Bank statement verification and transaction source review",
      bankStatementVerification: "Bank statement verification",
      bankPeriodScoreComponents: "Period score components",
      bankConfirmedScore: "Confirmed score",
      bankSourceReviewResult: "Source review result",
      bankSourceReviewStatus: "Source / review status",
      bankNotQueuedForReview: "Not queued for staff review",
      bankTransactionDescription: "Transaction description",
      bankOriginalAmount: "Original amount",
      bankReferenceNumber: "Reference #",
      bankTransactionSearchPlaceholder: "Date, description, reference",
      bankAbaTransactions: "ABA transactions",
      bankDate: "Date",
      bankDescription: "Description",
      bankMoneyIn: "Money in",
      bankMoneyOut: "Money out",
      bankPostedBalance: "Posted balance",
      bankFlags: "Flags",
      bankSource: "Source",
      bankPreviousTransactionPage: "Previous transaction page",
      bankNextTransactionPage: "Next transaction page",
      bankPreviousSourceReviewPage: "Previous source review page",
      bankNextSourceReviewPage: "Next source review page",
      bankNoMatchingTransactions: "No matching transactions.",
      bankFinancialChecks: "Bank statement financial checks",
      bankPendingReview: "Pending review",
      bankAuthenticityNotConfirmed: "authenticity is not confirmed",
      bankCurrentCalculatedScore: "Current calculated score",
      bankRequirementContribution: "Requirement contribution",
      bankConfirmedApplicationPoints: "Confirmed application points",
      bankNotYetEarned: "Not yet earned",
      bankNotYetConfirmed: "Not yet confirmed",
      bankHideDetails: "Hide details",
      bankViewDetailedAnalysis: "View detailed analysis",
      bankPartialScore: "Partial score",
      bankPartialScoreExplanation:
        "of {{maximum}} component points have calculable evidence. Unavailable components remain pending and are not assigned zero points.",
      bankEvidenceDetails: "Evidence details",
      bankAssessment: "Bank assessment",
      bankHumanReviewRequired: "Human review is required.",
      bankBalanceReconciliation: "Balance reconciliation",
      bankPendingReviews: "Pending reviews",
      bankSourceReviewDescription:
        "Source review is separate from the financial assessment and authenticity verification. An unverified source is not a fraud finding.",
      bankNoSourceReviews:
        "No transactions currently require a staff source review.",
      bankConfirmSource: "Confirm source",
      bankSourceUnverified: "Source unverified",
      bankTransaction: "Transaction",
      bankSourceReviewTransactions: "Source review transactions",
      bankTransactionFlags: "Transaction flags",
      bankTransactionDate: "Transaction date",
      bankUsdEquivalent: "USD equivalent",
      bankSourceCategoryLabel: "Source category",
      bankStaffReviewNote: "Staff Review Note",
      bankSourceReviewPagination: "Source review pagination",
      bankCarriedForwardClose: "Carried-forward close",
      bankOpeningBalancePageOne: "Opening balance · page 1",
      bankInformationalFlags: "Informational flags",
      bankSelectSourceCategory: "Select a source category",
      bankReviewNotePlaceholder: "Enter the review note or evidence checked…",
      bankMonth: "Month",
      bankCredits: "Credits",
      bankDebits: "Debits",
      bankTransactions: "Transactions",
      bankClosingBalance: "Closing balance",
      bankEvidenceStatus: "Evidence status",
      bankAccountHolderEvidence: "Account holder evidence",
      bankSourceOfFunds: "Source of funds",
      bankReviewFlags: "Review flags",
      bankSearchTransactions: "Search transactions",
      bankFromDate: "From date",
      bankToDate: "To date",
      bankAllDirections: "All directions",
      bankDebit: "Debit",
      bankCredit: "Credit",
      bankBalance: "Balance",
      bankCurrency: "Currency",
      bankPage: "Page",
      bankStatus: "Status",
      bankEvidence: "Evidence",
      bankReviewPagination:
        "Showing {{start}}–{{end}} of {{filtered}} matching transactions · {{total}} total",
      bankPageOf: "Page {{current}} of {{total}}",
      settingsWorkspaceControlCenter: "WORKSPACE CONTROL CENTER",
      settingsHeaderDescription:
        "Manage your agency workspace, account, and system preferences.",
      settingsAgencyWorkspace: "AGENCY WORKSPACE",
      settingsSectionsAria: "Settings sections",
      settingsNavCaption: "SETTINGS",
      settingsNeedAssistance: "Need assistance?",
      settingsContactAdmin:
        "Contact your workspace administrator for access or configuration support.",
      settingsWorkspace: "Workspace",
      settingsAdministrator: "Administrator",
      settingsStaffAccess: "Staff access",
      settingsPersonalSettings: "Personal settings",
      settingsLoading: "Loading saved settings…",
      settingsGeneral: "General",
      settingsAgencyProfile: "Agency Profile",
      settingsAccountProfile: "Account & Profile",
      settingsUsersPermissions: "Users & Permissions",
      settingsSecurity: "Security",
      settingsNotifications: "Notifications",
      settingsAppearancePreferences: "Appearance & Preferences",
      settingsSystemConfiguration: "System Configuration",
      settingsDataBackup: "Data & Backup",
      settingsActivityLogs: "Activity Logs",
      settingsWorkspaceDefaults: "Workspace defaults",
      settingsWorkspaceDefaultsDescription:
        "Set the default name and language for this workspace.",
      settingsApplicationName: "Application name",
      settingsAppNamePlaceholder: "GLOBAL EAGLE VISA Prediction System",
      settingsApplicationNameHint:
        "Displayed in workspace headings and generated exports.",
      settingsDefaultLanguage: "Default language",
      settingsDefaultLanguageHint:
        "Used for accounts without a saved personal language. Existing users keep their choice; use the header selector to change your own.",
      settingsDefaultDateFormat: "Default date format",
      settingsTimeZone: "Time zone",
      settingsResetToDefaults: "Reset to defaults",
      settingsSaveChanges: "Save changes",
      settingsSaving: "Saving…",
      settingsResetConfirm: "Reset general settings to their defaults?",
      settingsGeneralSaved: "General settings saved.",
      settingsAgencySaved: "Agency profile saved.",
      settingsGeneralReset: "General settings reset.",
      settingsAgencyInformation: "Agency information",
      settingsAgencyInformationDescription:
        "Maintain the official contact details and branding shown across the workspace.",
      settingsAgencyLogo: "Agency logo",
      settingsImageLimit: "PNG, JPEG or WebP · up to 2 MB",
      settingsUploadLogo: "Upload logo",
      settingsAgencyName: "Agency name",
      settingsOfficialEmail: "Official email",
      settingsBusinessPhone: "Business phone",
      settingsWebsite: "Website",
      settingsBusinessAddress: "Business address",
      settingsBusinessDescription: "Business description",
      settingsOfficialAgencyNamePlaceholder: "Official agency name",
      settingsAddressPlaceholder: "Street, city, country",
      settingsAgencyDescriptionPlaceholder: "A short description of the agency",
      settingsAgencyChangesNote:
        "Changes are saved to the shared agency profile.",
      settingsYourProfile: "Your profile",
      settingsYourProfileDescription:
        "Update the account details visible to your workspace team.",
      settingsProfilePicture: "Profile picture",
      settingsUploadPicture: "Upload picture",
      settingsFullName: "Full name",
      settingsEmailAddress: "Email address",
      settingsPhoneNumber: "Phone number",
      settingsSecuritySeparate:
        "Password changes are managed separately in Security.",
      settingsUserManagement: "User management",
      settingsUserManagementDescription:
        "Manage workspace accounts, roles, and account status in the existing user directory.",
      settingsUsersPermissionsTitle: "Users & permissions",
      settingsUserManagementDescriptionDetails:
        "Role assignment and account activation are handled by User Management. Available roles follow this installation's existing authorization model.",
      settingsConnectedUserDirectory: "Connected to existing user directory",
      settingsOpenUserManagement: "Open User Management",
      settingsWorkspaceRoles: "This workspace supports Admin and Staff roles.",
      settingsAccountSecurity: "Account security",
      settingsAccountSecurityDescription:
        "Change your password and review the security capabilities currently available.",
      settingsChangePassword: "Change password",
      settingsCurrentPassword: "Current password",
      settingsNewPassword: "New password",
      settingsPasswordHint:
        "Use at least 8 characters. Your password is never returned by the API.",
      settingsSessionsNotRevoked:
        "Existing bearer sessions are not revoked by a password change.",
      settingsPasswordHashing: "Password hashing",
      settingsBcryptHashes: "Passwords are stored as bcrypt hashes.",
      settingsEnabled: "Enabled",
      settingsTwoFactor: "Two-factor authentication",
      settingsNoTwoFactorProvider:
        "No 2FA provider is configured for this installation.",
      settingsActiveSessionManagement: "Active session management",
      settingsStatelessJwt:
        "Authentication uses stateless JWTs without a session revocation store.",
      settingsNotAvailable: "Not available",
      settingsNotificationPreferences: "Notification preferences",
      settingsNotificationPreferencesDescription:
        "Choose which in-app notification categories you want enabled for your account.",
      settingsNotificationAvailability:
        "Preferences are saved to your account. This installation has no email delivery provider or in-app event inbox, so toggles do not send or suppress notifications yet.",
      settingsAccountLevelPreferences: "These are account-level preferences.",
      settingsNewVisaApplications: "New VISA applications",
      settingsNewVisaApplicationsDescription: "A new application is submitted.",
      settingsNewDocumentUploads: "New document uploads",
      settingsNewDocumentUploadsDescription:
        "A document is added to an application.",
      settingsVerificationCompleted: "Verification completed",
      settingsVerificationCompletedDescription:
        "A document verification completes.",
      settingsApplicationStatusChanges: "Application status changes",
      settingsApplicationStatusChangesDescription:
        "An application's status changes.",
      settingsVerificationFailures: "Verification failures",
      settingsVerificationFailuresDescription:
        "A verification needs staff attention.",
      settingsSystemAlerts: "System alerts",
      settingsSystemAlertsDescription: "Important workspace service alerts.",
      settingsAppearanceDescription:
        "Set how the workspace looks for your account.",
      settingsLanguage: "Language",
      settingsTheme: "Theme",
      settingsLight: "Light",
      settingsDark: "Dark",
      settingsDarkWorkspace: "Dark workspace",
      settingsLightWorkspace: "Light workspace",
      settingsThemeImmediate:
        "Theme changes immediately and is saved to your account.",
      settingsLanguageThemeSaved:
        "Language and theme update across the workspace when saved.",
      settingsSystemDescription:
        "Live, read-only view of configured local services and upload limits.",
      settingsSystemLoadFailed: "System configuration could not be loaded.",
      settingsDatabase: "Database",
      settingsOcrService: "OCR service",
      settingsLocalOcr: "Local OCR",
      settingsLocalOcrService: "Local OCR service",
      settingsVerification: "Verification",
      settingsRequirementsBased: "Requirements-based",
      settingsOcrUploadConfiguration: "OCR & upload configuration",
      settingsOcrProvider: "OCR provider",
      settingsOcrLanguages: "OCR languages",
      settingsMaximumUploadSize: "Maximum upload size",
      settingsProcessingTimeout: "Processing timeout",
      settingsSeconds: "{{count}} seconds",
      settingsPdfPageLimit: "PDF page limit",
      settingsNoGlobalLimit: "No global limit reported",
      settingsAllowedTypes: "Allowed types",
      settingsNotReported: "Not reported",
      settingsReadOnlyConfiguration:
        "OCR and verification settings are read-only here. The local PaddleOCR + Tesseract pipeline and Requirements Management remain the system of record; no cloud OCR or alternate scoring configuration is exposed.",
      settingsDataBackupDescription:
        "Create a verified logical MongoDB archive or export a copy of application data.",
      settingsMongoConnection: "MongoDB connection",
      settingsCredentialsHidden:
        "Connection strings and credentials are not displayed.",
      settingsCreateDatabaseBackup: "Create database backup",
      settingsBackupDescription:
        "Archive current MongoDB collections to protected local backup storage.",
      settingsWorking: "Working…",
      settingsCreateBackup: "Create backup",
      settingsExportApplicationData: "Export application data",
      settingsExportDescription:
        "Download a ZIP archive of the current application collections.",
      settingsExportData: "Export data",
      settingsBackupHistory: "Backup history",
      settingsLastSuccessfulBackup: "Last successful backup: {{date}}",
      settingsUnavailable: "Not available",
      settingsNoSuccessfulBackups: "No successful backups have been recorded.",
      settingsCompleted: "Completed",
      settingsRecords: "Records",
      settingsStatus: "Status",
      settingsDownload: "Download",
      settingsBackupPrivacy:
        "Backups are logical snapshots written to this server's private local storage, not an off-site disaster-recovery copy. Protect and replicate that storage separately.",
      settingsActivityDescriptionAdmin:
        "Recorded settings and permission changes from the application audit log.",
      settingsActivityDescriptionPersonal:
        "Your recorded settings and account changes.",
      settingsNoActivity: "No activity records have been recorded.",
      settingsActivitySearchPlaceholder: "Search by name or email",
      settingsActivitySearching: "Loading…",
      settingsActivityCount: "{{count}} activities",
      settingsActivityLast: "Last:",
      settingsActivityView: "View",
      settingsActivityBack: "Back to users",
      settingsActivityUserPagination:
        "{{count}} users · Page {{page}} of {{pages}}",
      settingsActivityPrevious: "Previous",
      settingsActivityNext: "Next",
      settingsNoActivityUsers: "No users with activity found.",
      settingsActivityLoadMore: "Load more activity",
      settingsUser: "User",
      settingsAction: "Action",
      settingsModule: "Module",
      settingsDateTime: "Date & time",
      settingsResult: "Result",
      settingsAuditHistoryNote:
        "Only events recorded after audit logging was enabled are shown. Historical activity is not reconstructed.",
      settingsPreferenceSavedTheme: "Theme preference saved.",
      settingsPreferenceSavedLanguage: "Language preference saved.",
      settingsPreferencesSaved: "Your preferences have been saved.",
      settingsProfileUpdated: "Your profile has been updated.",
      settingsPasswordChanged: "Password changed.",
      settingsBackupCompleted: "Backup completed: {{count}} records archived.",
      settingsDownloadReady: "Your download is ready.",
      settingsErrorPreferencesLoad: "Could not load preferences.",
      settingsErrorActivityLoad: "Could not load activity.",
      settingsErrorAgencyLoad: "Could not load agency settings.",
      settingsErrorSystemLoad: "Could not load system status.",
      settingsErrorBackupsLoad: "Could not load backup history.",
      settingsErrorPreferenceSave: "Preference could not be saved.",
      settingsErrorSettingsSave: "Settings could not be saved.",
      settingsErrorSettingsReset: "Settings could not be reset.",
      settingsErrorPreferencesSave: "Preferences could not be saved.",
      settingsErrorProfileSave: "Profile could not be saved.",
      settingsErrorPasswordChange: "Password could not be changed.",
      settingsErrorBackup: "The backup did not complete.",
      settingsErrorDownload: "The download could not be created.",
      settingsErrorImageFormat: "Choose a PNG, JPEG, or WebP image.",
      settingsErrorImageSize: "Images must be smaller than 2 MB.",
      settingsErrorImageRead: "The selected image could not be read.",
      settingsErrorImageInvalid: "The image data is invalid.",
      settingsErrorImageContent:
        "The image content does not match its file type.",
      settingsErrorLanguage: "Language must be en or kh.",
      settingsErrorDateFormat: "Unsupported date format.",
      settingsErrorTimeZone: "Unknown time zone.",
      settingsErrorPhone: "Enter a valid phone number.",
      settingsErrorEmail: "Enter a valid email address.",
      settingsErrorWebsite: "Website must start with http:// or https://.",
      settingsErrorTheme: "Theme must be light or dark.",
      settingsErrorUnavailable: "Settings are unavailable.",
      settingsErrorNoSettings: "No settings were provided.",
      settingsErrorGeneralReset: "General settings could not be reset.",
      settingsErrorUserNotFound: "User not found.",
      settingsErrorNoProfileFields: "No profile fields were provided.",
      settingsErrorNameEmpty: "Name cannot be empty.",
      settingsErrorEmailInUse: "Email address is already in use.",
      settingsErrorCurrentPassword: "Current password is incorrect.",
      settingsErrorChooseDifferentPassword: "Choose a different password.",
      settingsErrorDatabaseBackup: "Database backup failed.",
      settingsErrorBackupHistory: "Backup history is unavailable.",
      settingsErrorBackupUnavailable: "Backup is unavailable.",
      settingsErrorBackupNotFound: "Backup not found.",
      settingsErrorBackupFileNotFound: "Backup file not found.",
      settingsErrorExport: "Application data export failed.",
      settingsErrorActivityHistory: "Activity history is unavailable.",
      settingsErrorNetwork:
        "Could not connect to the server. Check your connection and try again.",
      settingsStatusConnected: "Connected",
      settingsStatusDisconnected: "Disconnected",
      settingsStatusHealthy: "Healthy",
      settingsStatusConfigured: "Configured",
      settingsStatusUnavailable: "Unavailable",
      settingsStatusSuccess: "Success",
      settingsStatusCompleted: "Completed",
      settingsStatusFailed: "Failed",
      settingsStatusInProgress: "In progress",
      settingsTimezonePhnomPenh: "Asia / Phnom Penh",
      settingsTimezoneBangkok: "Asia / Bangkok",
      settingsTimezoneSingapore: "Asia / Singapore",
      settingsTimezoneNewYork: "America / New York",
      visaReadinessAnalysis: "VISA Readiness Analysis",
      readinessScoreDisclaimer:
        "This score measures document readiness only. It does not predict or guarantee a visa decision.",
      documentReadinessScore: "Document Readiness Score",
      runAnalysisToCalculateReadiness: "Run an analysis to calculate readiness",
      noAnalysisResultsForApplication:
        "No analysis results for this application yet.",
      analysisRecommendations: "Recommendations",
      analyzing: "Analyzing…",
      justificationNotApplicable: "Justification if not applicable",
      checkingSession: "Checking your session…",
      closeNavigation: "Close navigation",
      primaryNavigation: "Primary navigation",
      verificationAnalysisFailed: "Unable to run document analysis.",
      applicationStatusSubmitted: "SUBMITTED",
      documentVerificationProgress: "Document verification progress",
      additionalDocuments: "Additional Documents",
      additionalDocumentsDescription:
        "Add supporting files that are not listed above.",
      addDocument: "Add Document",
      documentName: "Document Name",
      enterDocumentName: "Enter document name",
      uploadFile: "Upload File",
      dragDropFilesPrompt: "Drag and drop files here, or choose a file.",
      noFilesUploadedYet: "No files uploaded yet.",
      stepNumber: "Step {{number}}",
      additionalApplicantInformation: "Additional applicant information",
      selectAnOption: "Select an option",
      overallDocumentProgress: "Overall document progress",
      employmentType: "Employment type",
      selectEmploymentTypes: "Select all employment types that apply.",
      selectEmploymentTypeForDocuments:
        "Select an employment type to view applicable documents.",
      back: "Back",
      continue: "Continue",
      applicationSteps: "Application steps",
      requiredDocumentsProgress:
        "{{completed}}/{{total}} required documents · {{percent}}%",
      requiredDocumentsCompleted:
        "Required documents completed: {{completed}}/{{total}} · Remaining: {{remaining}}",
      documentCategoryPersonal: "Personal Documents",
      documentCategoryEmployment: "Employment Documents",
      documentCategoryFamily: "Family Documents",
      documentCategoryOther: "Other Documents",
      employmentSubcategoryEmployee: "Employee",
      employmentSubcategoryCompany: "Company Owner",
      employmentSubcategoryBusinessOwner: "Business Owner",
      verificationDocumentList: "Document list",
      uploadedFilesVerificationState:
        "Uploaded files and their current verification state",
      documentPreview: "Document preview",
      imagePreviewCouldNotLoad: "Image preview could not be loaded.",
      previewUnavailableFileType:
        "Preview is not available for this file type.",
      reportDetails: "Report details",
      reportDate: "Date",
      reportId: "Report ID",
      reviewedBy: "Reviewed by",
      receiptLabel: "Receipt",
      reportVerificationStatus: "Verification status",
      reportSubmissionCompleteness: "Document submission completeness",
      pendingReview: "Pending review",
      rejectedDocuments: "Rejected documents",
      submittedRequiredDocuments: "Submitted required documents",
      bankOcrExtractionReview: "OCR / extraction review",
      bankRecognitionReviewWarning:
        "This recognition issue requires staff review; by itself it is not a fraud finding or an authenticity failure.",
      bankInspectMapColumns:
        "Inspect page {{page}} and map its extracted amount columns.",
      bankReviewReason: "Review reason",
      bankConfirmPageMapping: "Confirm page {{page}} column mapping",
      bankAdditionalVerificationItems_one:
        "{{count}} additional verification item",
      bankAdditionalVerificationItems_other:
        "{{count}} additional verification items",
      bankAdditionalVerificationItems:
        "{{count}} additional verification items",
      bankUnresolvedEvidenceItems_one: "{{count}} unresolved evidence item",
      bankUnresolvedEvidenceItems_other: "{{count}} unresolved evidence items",
      bankUnresolvedEvidenceItems: "{{count}} unresolved evidence items",
      bankVerifyStatement: "Verify Bank Statement",
      bankSavingSourceReview:
        "Saving decision(s) for {{count}} transaction(s)…",
      bankSavingSourceReview_one: "Saving decision for {{count}} transaction…",
      bankSavingSourceReview_other:
        "Saving decisions for {{count}} transactions…",
      bankStatementVerified: "This Bank Statement has been verified.",
      bankVerificationReadinessUnavailable:
        "Verification readiness is unavailable. Refresh the statement and try again.",
      bankFinalizeReady:
        "All flagged transactions have saved decisions. You can finalize this statement.",
      bankFlaggedNeedDecision_one:
        "{{count}} flagged transaction still needs a saved decision.",
      bankFlaggedNeedDecision_other:
        "{{count}} flagged transactions still need a saved decision.",
      bankFlaggedNeedDecision:
        "{{count}} flagged transactions still need a saved decision.",
      bankResolveRemainingItems:
        "Resolve the remaining verification items to enable finalization.",
      bankVerificationNotEligible:
        "Bank statement verification is not currently eligible.",
      bankConfirm: "Confirm",
      bankViewAllTransactions: "View in All",
      bankLimitedHistoryWarning:
        "Limited history: this reader score is provisional. Standard bank confirmation requires at least 60 complete days.",
      bankScoreWithheldWarning:
        "Score withheld while financial evidence remains unresolved. Displayed metrics are unverified.",
      bankColumn: "column",
      statementSourcePage: "Statement source page {{page}}",
      verifying: "Verifying…",
      bankStaffReviewNoteRequired:
        "A Staff Review Note is required when “Other / Others” is selected.",
      bankTransactionReviewAuditHistory: "Transaction review audit history",
      bankLowTransactionBalancesInfo:
        "Low transaction balances · informational",
      bankInformationalNoDeduction: "Informational only · no score deduction",
      bankOcrStatementPeriod: "OCR and statement period",
      bankMonthlyFinancialSummary: "Monthly financial summary",
      bankBelowMinimumManualReview: "Below minimum · manual review",
      bankMonthlyEvidenceUnavailable: "No monthly evidence is available.",
      bankAccountHolderPrivacyNote:
        "The extracted name is retained for audit. It is not compared with the applicant name or treated as proof of legal ownership.",
      bankTransactionHistory: "Transaction history",
      bankColumnMapping: "Column",
      bankReviewHistoryCount: "Review history ({{count}})",
      reqUnableLoadCountries: "Unable to load countries",
      reqUnableLoadRequirements: "Unable to load requirements",
      reqUnableLoadVisaTypes: "Unable to load VISA types",
      reqCountryUpdated: "Country updated",
      reqCountryCreated: "Country created",
      reqUnableSaveCountry: "Unable to save country",
      reqUnableUpdateCountryStatus: "Unable to update country status",
      reqVisaTypeSaved: "VISA type saved · {{code}}",
      reqUnableSaveVisaType: "Unable to save VISA type",
      reqVisaTypeUpdated: "VISA type updated",
      reqUnableArchiveVisaType: "Unable to archive VISA type",
      reqVisaTypeDeleted: "VISA type deleted",
      reqUnableDeleteVisaType: "Unable to delete VISA type",
      reqDuplicatedRequirements:
        "Duplicated with {{count}} independent requirements",
      reqUnableDuplicateVisaType: "Unable to duplicate VISA type",
      reqSelectActiveVisaType:
        "Select an active VISA type before saving a requirement",
      reqRequirementUpdated: "Requirement updated",
      reqRequirementAdded: "Requirement added",
      reqUnableSaveRequirement: "Unable to save requirement",
      reqConfirmDeleteRequirement: "Delete or archive {{name}}?",
      reqRequirementRemoved: "Requirement removed",
      reqUnableDeleteRequirement: "Unable to delete requirement",
      reqUnableLoadHistory: "Unable to load version history",
      reqCountryManagement: "Country Management",
      reqIsoCountryCode: "ISO country code",
      reqFlagEmoji: "Flag emoji",
      reqCountryFlag: "Country flag",
      reqSaveCountry: "Save Country",
      reqAddCountry: "Add Country",
      reqVisaTypeManagement: "VISA Type Management",
      reqDaysAllowedStay: "Days Allowed Stay",
      reqVisaClassOrStatus: "VISA class or status code",
      reqApplicantNationality: "Applicant nationality",
      reqApplicantNationalityExample: "Applicant nationality (KHM)",
      reqOfficialSourceOptional: "Official source URL (optional)",
      reqSaveVisaType: "Save VISA Type",
      reqCreateVisaTypeGenerateId: "Create VISA Type & Generate ID",
      reqLoadingVisaTypes: "Loading VISA types…",
      reqEditRequirement: "Edit Requirement",
      reqAddRequirement: "Add Requirement",
      reqSelectVisaTypeAbove: "Select a VISA type above",
      reqArchivedVisaTypeCannotReceiveRequirements:
        "Archived VISA types cannot receive new requirements. Activate it first.",
      reqAllowedFormats: "Allowed formats",
      reqAllowedFormatsCommaSeparated: "Allowed formats, comma separated",
      reqDisplayOrder: "Display order",
      reqRequirementStatus: "Requirement status",
      reqOfficialRequirementSource: "Official requirement source",
      reqAllowMultipleFiles: "Allow multiple files",
      reqApplicantPhotoRules: "Applicant photo rules",
      reqMinimumWidthPixels: "Minimum width (pixels)",
      reqMinimumHeightPixels: "Minimum height (pixels)",
      reqMinimumClarityScore: "Minimum clarity score",
      reqMinimumBrightness: "Minimum brightness (0-255)",
      reqMaximumBrightness: "Maximum brightness (0-255)",
      reqFaceCenterTolerance: "Face center tolerance (0-0.5)",
      reqMinimumFaceHeightRatio: "Minimum face height ratio (0-1)",
      reqAlwaysRequireManualReview: "Always require manual review",
      reqFaceDetectionDisclaimer:
        "Face detection checks photo layout only; it does not confirm identity or authenticity.",
      reqSaveRequirement: "Save Requirement",
      reqNoRequirementsConfigured:
        "No requirements configured for this VISA type yet.",
      reqRequirementVersionHistory: "Requirement Version History",
      reqDeleteVisaTypeQuestion: "Delete VISA type?",
      reqAboutToDelete: "You are about to delete",
      reqReferencedTypesArchived:
        "Referenced types are safely archived instead of permanently deleted.",
      reqMultipleFiles: "Multiple files",
      reqOneFile: "One file",
      reqSelectDocumentSection: "Select a document section",
      reqSelectEmploymentSubcategory: "Select an employment subcategory",
      reqMaximumBankFiles: "Maximum Bank Statement files (1-3)",
      reqTransactionReviewThresholds: "Transaction Review Thresholds",
      reqTransactionReviewHelp:
        "Money In and Money Out are flagged at or above their threshold; balances are flagged below theirs. Leave any field blank to use that threshold's system default. These settings apply only to this VISA code.",
      reqMoneyInThreshold: "Money In Threshold (USD)",
      reqMoneyOutThreshold: "Money Out Threshold (USD)",
      reqLowBalanceThreshold: "Low Balance Threshold (USD)",
      reqActive: "Active",
      reqInactive: "Inactive",
      reqRequired: "Required",
      reqOptional: "Optional",
      reqSavedSnapshotDescription:
        "Changes apply to new applications. Existing cases keep their saved scoring snapshot until explicitly recalculated.",
      reqActiveMaximumPoints: "Active maximum points",
      reqRemainingPoints: "Remaining: {{points}}",
      reqVisaProgramDirectory: "VISA program directory",
      reqSearchCountries: "Search countries",
      reqBankStatement: "Bank Statement",
      reqNoSectionSelected: "No section selected",
      bankUnavailable: "Unavailable",
      bankDateUnavailable: "Date unavailable",
      bankTransactionActivity: "Transaction activity",
      bankBalanceUnavailable: "Balance unavailable",
      bankAnalysisUnavailable:
        "ABA analysis is not yet available. Complete document processing or retry.",
      bankTransactionUnavailable:
        "This transaction is no longer available in the All view. Refresh the transaction list and try again.",
      bankVerificationFailed:
        "Bank Statement verification could not be completed.",
      bankApplicationScore: "Application score",
      bankOverallVerification: "Overall verification",
      bankMissingRequiredDocuments: "Missing required documents",
      bankComponentEndingBalance: "Ending Balance",
      bankComponentStartingBalance: "Starting Balance",
      bankComponentTransactionHistory: "Transaction History",
      bankComponentTransactionPeriod: "Transaction Period",
      bankCalculatedFinancialScore: "Bank Financial Score (calculated)",
      bankUnavailableScore: "Unavailable / {{maximum}}",
      reqDeactivate: "Deactivate",
      reqWorking: "Working…",
      reqRequirementCount: "{{count}} requirements",
      reqRefreshing: "Refreshing…",
      reqDocumentSection: "Document section",
      reqEmploymentSubcategory: "Employment subcategory",
      reqDocumentCategoryType: "Document category / type",
      reqMinimumDepositAmountUsd: "Minimum Deposit Amount (USD)",
      reqIso2Example: "ISO-2 (JP)",
      reqConditional: "Conditional",
      reqApplicable: "Applicable",
      reqSource: "Source",
      reqNotProvided: "Not provided",
      reqNotSpecified: "Not specified",
      reqFormat: "Format",
      reqDisabled: "Disabled",
      reqHistory: "History",
      reqAdministrator: "Administrator",
    },
  },
  kh: {
    translation: {
      appName: "GLOBAL EAGLE",
      email: "អ៊ីមែល",
      password: "ពាក្យសម្ងាត់",
      login: "ចូលប្រើ",
      register: "ចុះឈ្មោះ",
      registrationPendingApproval:
        "បានផ្ញើសំណើចុះឈ្មោះ។ អ្នកគ្រប់គ្រងត្រូវបើកដំណើរការគណនីបុគ្គលិករបស់អ្នក មុនពេលចូលប្រើ។",
      selectRole: "ជ្រើសរើសតួនាទី",
      unassignedRole: "មិនទាន់កំណត់",
      welcomeBack: "សូមស្វាគមន៍",
      signInToContinue: "ចូលប្រើដើម្បីបន្តទៅកាន់ផ្ទាំងការងាររបស់ភ្នាក់ងារអ្នក",
      loginVisualEyebrow: "ផ្ទាំងការងារភ្នាក់ងារ",
      loginVisualTitle: "ដំណើរការVISAកាន់តែច្បាស់ និងងាយស្រួល។",
      loginVisualCopy:
        "គ្រប់គ្រងពាក្យស្នើសុំ ឯកសារ និងការផ្ទៀងផ្ទាត់នៅកន្លែងតែមួយប្រកបដោយទំនុកចិត្ត។",
      loginVisualFootnote: "កន្លែងមានសុវត្ថិភាពសម្រាប់រាល់ពាក្យស្នើសុំVISA។",
      loginSecurityNote:
        "ការចូលប្រើមានសុវត្ថិភាព និងគ្រប់គ្រងដោយអ្នកគ្រប់គ្រង។",
      loginFooter: "ផ្ទាំងការងារភ្នាក់ងារ Global Eagle",
      loginPreferences: "ការកំណត់ចំណូលចិត្តពេលចូល",
      requestAccess: "ស្នើសុំចូលប្រើ",
      requestAccessDescription:
        "ផ្ញើព័ត៌មានរបស់អ្នកដើម្បីឱ្យអ្នកគ្រប់គ្រងអនុម័តការចូលប្រើផ្ទាំងការងារ។",
      signingIn: "កំពុងចូលប្រើ...",
      submittingRequest: "កំពុងផ្ញើសំណើ...",
      overview: "ទិដ្ឋភាពទូទៅ",
      dashboard: "ផ្ទាំងគ្រប់គ្រង",
      visaApplicationsTitle: "ពាក្យសុំVISA",
      visaDashboard: "ផ្ទាំងគ្រប់គ្រងVISA",
      applicationsAndVerification: "ពាក្យសុំ និងការផ្ទៀងផ្ទាត់ឯកសារ",
      dashboardDescription:
        "តាមដានភាពរួចរាល់ ពិនិត្យឯកសារដែលបានផ្ទុកឡើង និងគ្រប់គ្រងពាក្យសុំVISAទាំងអស់នៅកន្លែងតែមួយ។",
      newApplication: "ពាក្យសុំថ្មី",
      loading: "កំពុងផ្ទុក...",
      applicationPipeline: "ដំណើរការពាក្យសុំ · ស្ថានភាពពាក្យសុំនីមួយៗ",
      personalInfo: "ព័ត៌មានផ្ទាល់ខ្លួន",
      visaAndTravel: "VISA និងការធ្វើដំណើរ",
      reviewAndSubmit: "ពិនិត្យ និងដាក់ស្នើ",
      applicantsCount: "អ្នកដាក់ពាក្យ {{count}} នាក់",
      configuredApplications: "ពាក្យសុំ {{count}}",
      documentsCount: "ឯកសារបានផ្ទុកឡើង {{count}}",
      awaitingReview: "រង់ចាំពិនិត្យ {{count}}",
      documentReadinessByApplication: "ភាពរួចរាល់ឯកសារតាមពាក្យសុំ",
      searchApplications: "ស្វែងរកអ្នកដាក់ពាក្យ ឬលេខពាក្យសុំ",
      filterByStatus: "តម្រងតាមស្ថានភាព",
      filterByVisaType: "តម្រងតាមប្រភេទVISA",
      allVisaTypes: "គ្រប់ប្រភេទVISA",
      applicationsShown: "ពាក្យសុំ",
      latestApplicationsNote: "ពាក្យសុំថ្មីៗ",
      needsAttention: "ត្រូវយកចិត្តទុកដាក់",
      reviewQueue: "ជួររង់ចាំពិនិត្យ",
      documentsAwaitingReview:
        "ឯកសារ {{count}} កំពុងរង់ចាំការផ្ទៀងផ្ទាត់ស្វ័យប្រវត្តិ",
      openReviewQueue: "បើកជួររង់ចាំពិនិត្យ",
      reuploadRequestedTitle: "ស្នើសុំផ្ទុកឡើងវិញ",
      documentsNeedReupload: "ឯកសារ {{count}} ត្រូវការឯកសារថ្មីពីអ្នកដាក់ពាក្យ",
      lowReadiness: "ភាពរួចរាល់ទាប",
      applicationsBelowReadiness: "ពាក្យសុំ {{count}} មានឯកសារបំពេញតិចជាង ៥០%",
      readinessDisclaimer:
        "ភាពរួចរាល់វាស់តែភាពពេញលេញនៃឯកសារប៉ុណ្ណោះ។ វាមិនមែនជាការព្យាករណ៍ការអនុម័តVISAទេ។",
      customers: "អតិថិជន",
      applications: "ពាក្យសុំ VISA",
      documents: "ឯកសារ",
      verification: "ការពិនិត្យ AI",
      requirements: "ការគ្រប់គ្រងតម្រូវការ",
      reports: "របាយការណ៍",
      reportTitle: "របាយការណ៍ផ្ទៀងផ្ទាត់",
      reportDescription:
        "តាមដានសកម្មភាពផ្ទៀងផ្ទាត់ឯកសារ និងពិនិត្យរបាយការណ៍ពាក្យសុំ។",
      reportDateRange: "ចន្លោះពេល",
      reportLast7Days: "៧ ថ្ងៃចុងក្រោយ",
      reportLast30Days: "៣០ ថ្ងៃចុងក្រោយ",
      reportLast90Days: "៩០ ថ្ងៃចុងក្រោយ",
      reportLast12Months: "១២ ខែចុងក្រោយ",
      reportExport: "នាំចេញ CSV",
      reportSummary: "សង្ខេបការផ្ទៀងផ្ទាត់",
      reportTotalVerifications: "ឯកសារសរុប",
      reportVerified: "បានផ្ទៀងផ្ទាត់",
      reportRejected: "បានបដិសេធ",
      reportPending: "កំពុងរង់ចាំ",
      reportNoPreviousData: "គ្មានទិន្នន័យពីរយៈពេលមុន",
      reportVsPreviousPeriod: "ធៀបនឹងរយៈពេលមុន",
      reportVerificationTrend: "សកម្មភាពផ្ទៀងផ្ទាត់",
      reportTrendDescription: "ឯកសារតាមស្ថានភាពបច្ចុប្បន្នតាមពេលវេលា",
      reportSelectedPeriod: "រយៈពេលដែលបានជ្រើស",
      reportStatusBreakdown: "ការបែងចែកស្ថានភាព",
      reportCurrentStatus: "ស្ថានភាពបច្ចុប្បន្នរបស់ឯកសារក្នុងរយៈពេលនេះ",
      reportNoData: "គ្មានទិន្នន័យផ្ទៀងផ្ទាត់ឯកសារក្នុងរយៈពេលនេះទេ",
      reportDocumentTypes: "ប្រភេទឯកសារ",
      reportDocumentTypesDescription: "ឯកសារដែលបានផ្ទុកក្នុងរយៈពេលនេះ",
      reportDecisionNoteTitle: "ការផ្ទៀងផ្ទាត់មិនមែនជាការសម្រេចVISAទេ",
      reportDecisionNote:
        "ការត្រួតពិនិត្យឯកសារជួយដល់បុគ្គលិកពិនិត្យប៉ុណ្ណោះ។ វាមិនបញ្ជាក់អត្តសញ្ញាណ ឬភាពពិតប្រាកដ និងមិនកំណត់ការអនុម័តVISAទេ។",
      reportViewApplications: "មើលពាក្យសុំ",
      reportRecentTitle: "របាយការណ៍ពាក្យសុំថ្មីៗ",
      reportRecentDescription:
        "ស្ថានភាពពាក្យសុំត្រូវបានគណនាពីកំណត់ត្រាផ្ទៀងផ្ទាត់ដែលមាន។",
      reportSearch: "ស្វែងរកពាក្យសុំ",
      reportAllStatuses: "គ្រប់ស្ថានភាព",
      reportApplication: "ពាក្យសុំ",
      reportDocuments: "ឯកសារ",
      reportScore: "ភាពរួចរាល់",
      reportUpdated: "សកម្មភាពចុងក្រោយ",
      reportNoMatchingRows: "គ្មានរបាយការណ៍ពាក្យសុំដែលត្រូវនឹងតម្រងទេ។",
      reportShowingRows: "បង្ហាញរបាយការណ៍ {{count}}",
      reportApplicationId: "Application ID",
      reportDeleteAction: "លុបរបាយការណ៍",
      reportDeleteConfirmTitle: "លុបរបាយការណ៍ពាក្យសុំនេះមែនទេ?",
      reportDeleteError: "មិនអាចលុបរបាយការណ៍ពាក្យសុំបានទេ។",
      reportDeleteSuccess: "បានលុបរបាយការណ៍ពាក្យសុំ {{application}}។",
      reportDeleteWarning:
        "សកម្មភាពនេះនឹងសម្គាល់ពាក្យសុំថាបានលុបចោល និងដកវាចេញពីរបាយការណ៍។ ឯកសារដែលភ្ជាប់នៅតែរក្សាទុក។",
      reportLoading: "កំពុងផ្ទុករបាយការណ៍ផ្ទៀងផ្ទាត់…",
      users: "អ្នកប្រើ",
      userManagementDescription:
        "មើលគណនីដែលបានចុះឈ្មោះទាំងអស់ និងកែប្រែតួនាទី ឬស្ថានភាព។",
      allUsers: "អ្នកប្រើទាំងអស់",
      searchUsers: "ស្វែងរកឈ្មោះ អ៊ីមែល ឬតួនាទី",
      filterByRole: "តម្រងតាមតួនាទី",
      allRoles: "តួនាទីទាំងអស់",
      name: "ឈ្មោះ",
      role: "តួនាទី",
      accountStatus: "ស្ថានភាពគណនី",
      inactive: "អសកម្ម",
      suspended: "ផ្អាក",
      noUsers: "មិនទាន់មានអ្នកប្រើដែលបានចុះឈ្មោះ",
      noMatchingUsers: "គ្មានអ្នកប្រើដែលត្រូវនឹងតម្រងទាំងនេះទេ",
      usersShown: "បង្ហាញ {{shown}} ក្នុងចំណោម {{total}} អ្នកប្រើ",
      userUpdated: "បានធ្វើបច្ចុប្បន្នភាពអ្នកប្រើ។",
      userUpdateFailed: "មិនអាចធ្វើបច្ចុប្បន្នភាពអ្នកប្រើបានទេ។",
      settings: "ការកំណត់",
      search: "ស្វែងរក",
      notifications: "ការជូនដំណឹង",
      language: "ភាសា",
      languageEnglish: "English",
      languageKhmer: "ខ្មែរ",
      chooseLanguage: "ជ្រើសរើសភាសា",
      logout: "ចាកចេញ",
      confirmDeactivateAccount:
        "បិទគណនីនេះ? អ្នកប្រើនឹងត្រូវបានចាកចេញពីគ្រប់ឧបករណ៍។",
      confirmSuspendAccount:
        "ផ្អាកគណនីនេះ? អ្នកប្រើនឹងត្រូវបានចាកចេញពីគ្រប់ឧបករណ៍។",
      close: "បិទ",
      onlineStatusOnline: "សកម្មឥឡូវ",
      onlineStatusIdle: "មិនសកម្ម",
      onlineStatusOffline: "ក្រៅបណ្ដាញ",
      onlineUsers: "អ្នកប្រើលើបណ្ដាញ",
      offlineUsers: "អ្នកប្រើក្រៅបណ្ដាញ",
      onlineStatus: "ស្ថានភាពលើបណ្ដាញ",
      lastSeen: "បានមើលចុងក្រោយ",
      activeSessions: "វគ្គសកម្ម",
      activeNow: "សកម្មឥឡូវ",
      activeMinutesAgo: "សកម្ម {{count}} នាទីមុន",
      activeHoursAgo: "សកម្ម {{count}} ម៉ោងមុន",
      lastSeenYesterday: "បានមើលចុងក្រោយកាលពីម្សិលមិញ",
      totalCustomers: "អតិថិជនសរុប",
      totalVisaApplications: "ពាក្យសុំ VISA សរុប",
      totalDocuments: "ឯកសារ Total",
      verifiedDocuments: "ឯកសារដែលបានផ្ទៀងផ្ទាត់",
      pendingDocuments: "ឯកសារដែលកំពុងរង់ចាំ",
      missingDocuments: "ឯកសារខ្វះ",
      failedDocuments: "ឯកសារដែលបរាជ័យ",
      avgCompleteness: "មធ្យមភាគដែលបំពេញ",
      recentActivities: "សកម្មភាពថ្មីៗ",
      applicationStatus: "ការបែងចែកស្ថានភាពVISA",
      verificationStatistics: "ស្ថិតិការពិនិត្យឯកសារ",
      destinationStatistics: "ស្ថិតិប្រទេសគោលដៅ",
      completenessTrend: "លំនាំភាពបំពេញ",
      monthlyApplications: "ពាក្យសុំ VISA តាមខែ",
      status: "ស្ថានភាព",
      recordFound: "កំណត់ត្រា",
      addCustomer: "បន្ថែមអតិថិជន",
      fullName: "ឈ្មោះពេញ",
      phone: "លេខទូរសព្ទ",
      nationality: "សញ្ជាតិ",
      address: "អាសយដ្ឋាន",
      passportNumber: "លេខលិខិតឆ្លងដែន",
      requestAiCheck: "ដំណើរការពិនិត្យ AI",
      recheckDocuments: "ពិនិត្យឡើងវិញ",
      exportPdf: "ទាញយក PDF",
      documentChecklist: "របាយការណ៍ឯកសារ",
      noData: "មិនមានទិន្នន័យ",
      totalApplications: "ពាក្យសុំសរុប",
      approvedApplications: "ពាក្យសុំដែលបានអនុម័ត",
      verifiedApplications: "ពាក្យសុំដែលបានផ្ទៀងផ្ទាត់",
      rejectedApplications: "ពាក្យសុំដែលបានបដិសេធ",
      completeApplications: "ពាក្យសុំបានបំពេញ",
      incompleteApplications: "ពាក្យសុំមិនទាន់បំពេញ",
      pendingVerification: "កំពុងរង់ចាំការផ្ទៀងផ្ទាត់",
      averageReadiness: "ពិន្ទុត្រៀមខ្លួនជាមធ្យម",
      recentApplications: "ពាក្យសុំថ្មីៗ",
      applicant: "អ្នកដាក់ពាក្យ",
      visaType: "ប្រភេទVISA",
      readiness: "ភាពត្រៀមខ្លួន",
      created: "បានបង្កើត",
      applicationDate: "កាលបរិច្ឆេទពាក្យសុំ",
      destination: "គោលដៅ",
      viewReport: "មើលរបាយការណ៍",
      noApplications: "មិនទាន់មានពាក្យសុំទេ",
      visaTypeDistribution: "ការបែងចែកតាមប្រភេទVISA",
      readinessTrend: "និន្នាការពិន្ទុត្រៀមខ្លួន",
      applicationTrend: "និន្នាការពាក្យសុំ",
      applicationReadinessSummary: "សង្ខេបភាពត្រៀមខ្លួននៃពាក្យសុំ",
      liveDashboardTotals: "ទិន្នន័យសរុបផ្ទាល់ពីផ្ទាំងគ្រប់គ្រង",
      unavailable: "មិនទាន់មាន",
      totalApplicationsLabel: "ពាក្យសុំសរុប",
      completeApplicationsLabel: "ពាក្យសុំបានបំពេញ",
      incompleteApplicationsLabel: "ពាក្យសុំមិនទាន់បំពេញ",
      averageReadinessLabel: "ពិន្ទុត្រៀមខ្លួនជាមធ្យម",
      privateDocumentStorage: "ការរក្សាទុកឯកសារជាឯកជន",
      jwtAuthorization: "ការអនុញ្ញាត JWT",
      rateLimiting: "ការកំណត់ចំនួនសំណើ",
      languageSupport: "គាំទ្រភាសាខ្មែរ និងអង់គ្លេស",
      enabled: "បានបើក",
      adminRole: "អ្នកគ្រប់គ្រង",
      staffRole: "បុគ្គលិក",
      authorizedProfile: "កម្រងសិទ្ធិចូលប្រើ",
      aiPoweredVisa: "ប្រព័ន្ធឆ្លាតវៃឯកសារVISAដោយ AI",
      visaHeroLead: "ប្រព័ន្ធ AI",
      visaHeroFocus: "VISA",
      visaHeroSecondLine: "ឆ្លាតវៃឯកសារ",
      account: "គណនី",
      switchToLight: "ប្ដូរទៅរបៀបភ្លឺ",
      switchToDark: "ប្ដូរទៅរបៀបងងឹត",
      light: "ភ្លឺ",
      dark: "ងងឹត",
      openNavigation: "បើកម៉ឺនុយ",
      agencyWorkspace: "កន្លែងធ្វើការភ្នាក់ងារ",
      preferenceCouldNotBeSaved: "មិនអាចរក្សាទុកចំណូលចិត្តបានទេ។",
      secureWorkflow: "ដំណើរការប្រកបដោយសុវត្ថិភាព",
      workflowDescription:
        "OCR ឯកសារ ការផ្ទៀងផ្ទាត់ ការដាក់ពិន្ទុ និងរបាយការណ៍តាមស្តង់ដារ។",
      alreadyHaveAccount: "មានគណនីរួចហើយឬ?",
      needAccount: "ត្រូវការចូលប្រើផ្ទាំងការងារឬ?",
      loginFailed: "ការចូលប្រើបានបរាជ័យ",
      rememberMe: "ចងចាំខ្ញុំ",
      forgotPassword: "ភ្លេចពាក្យសម្ងាត់?",
      passwordResetUnavailable:
        "មិនទាន់មានការកំណត់ស្តារពាក្យសម្ងាត់ទេ។ សូមទាក់ទងអ្នកគ្រប់គ្រង។",
      forgotPasswordHeading: "ភ្លេចពាក្យសម្ងាត់មែនទេ?",
      forgotPasswordDescription:
        "បញ្ចូលអាសយដ្ឋានអ៊ីមែលដែលបានចុះឈ្មោះ ដើម្បីទទួលបានតំណកំណត់ពាក្យសម្ងាត់ឡើងវិញ។",
      sendResetLink: "ផ្ញើតំណកំណត់ឡើងវិញ",
      sendingResetLink: "កំពុងផ្ញើតំណ...",
      backToLogin: "ត្រឡប់ទៅទំព័រចូល",
      passwordResetInstructionsSent:
        "ការណែនាំកំណត់ពាក្យសម្ងាត់ត្រូវបានផ្ញើទៅអ៊ីមែលរបស់អ្នក។ សូមពិនិត្យប្រអប់សំបុត្រ ឬថតសារឥតបានទទួល។",
      passwordResetUnregistered:
        "អាសយដ្ឋានអ៊ីមែលនេះមិនទាន់មានគណនីទេ។ សូមចុះឈ្មោះជាមុន។",
      passwordResetDeliveryFailed:
        "មិនអាចផ្ញើអ៊ីមែលកំណត់ពាក្យសម្ងាត់ឡើងវិញបានទេ។ សូមព្យាយាមម្ដងទៀតនៅពេលក្រោយ។",
      resetPasswordHeading: "កំណត់ពាក្យសម្ងាត់ឡើងវិញ",
      resetPasswordDescription: "ជ្រើសរើសពាក្យសម្ងាត់ថ្មីសម្រាប់គណនីរបស់អ្នក។",
      newPassword: "ពាក្យសម្ងាត់ថ្មី",
      confirmNewPassword: "បញ្ជាក់ពាក្យសម្ងាត់ថ្មី",
      passwordResetPasswordRules:
        "ប្រើយ៉ាងតិច ៨ តួអក្សរ។ ពាក្យសម្ងាត់វែង និងមិនធ្លាប់ប្រើមានសុវត្ថិភាពជាង។",
      passwordMismatch: "ពាក្យសម្ងាត់ទាំងពីរមិនដូចគ្នាទេ។",
      passwordResetSuccess:
        "ពាក្យសម្ងាត់ត្រូវបានកំណត់ឡើងវិញ។ ឥឡូវនេះអ្នកអាចចូលបាន។",
      passwordResetInvalid:
        "តំណនេះមិនត្រឹមត្រូវ ផុតកំណត់ ឬត្រូវបានប្រើរួចហើយ។ សូមស្នើសុំតំណថ្មី។",
      passwordResetRequestFailed:
        "មិនអាចដំណើរការសំណើបានទេ។ សូមព្យាយាមម្ដងទៀតនៅពេលក្រោយ។",
      passwordResetRateLimited:
        "មានការព្យាយាមច្រើនពេក។ សូមរង់ចាំ {{minutes}} នាទីមុនព្យាយាមម្ដងទៀត។",
      resetPasswordButton: "កំណត់ពាក្យសម្ងាត់ឡើងវិញ",
      resettingPassword: "កំពុងកំណត់ពាក្យសម្ងាត់...",
      socialSignInUnavailable: "ឬបន្តជាមួយ",
      socialProviderSetupRequired:
        "ការចូលតាមគណនីសង្គមត្រូវការកំណត់ OAuth provider ជាមុន។",
      showPassword: "បង្ហាញពាក្យសម្ងាត់",
      hidePassword: "លាក់ពាក្យសម្ងាត់",
      newVisaApplication: "ពាក្យសុំVISAថ្មី",
      applicantDetailsChecklist: "ព័ត៌មានអ្នកដាក់ពាក្យ និងបញ្ជីឯកសារ",
      requirementsFromAdmin:
        "តម្រូវការត្រូវបានកំណត់ដោយអ្នកគ្រប់គ្រងសម្រាប់ប្រភេទVISAដែលបានជ្រើសរើស។",
      selectVisaCode: "ជ្រើសរើសកូដប្រភេទVISA",
      searchVisaCode: "ស្វែងរកកូដ VISA ប្រទេស ឬគោលបំណង",
      noVisaCodesForType: "មិនមានកូដ VISA សកម្មសម្រាប់ប្រភេទ VISA នេះទេ។",
      applicantNationalityRequiredForVisaType:
        "សូមបញ្ចូលសញ្ជាតិអ្នកដាក់ពាក្យនៅជំហានទី១ ដើម្បីជ្រើសរើសប្រភេទ VISA។",
      loadingVisaPrograms: "កំពុងផ្ទុកកម្មវិធី VISA សកម្ម…",
      noActiveVisaPrograms:
        "មិនមានកម្មវិធី VISA សកម្មទេ។ សូមស្នើអ្នកគ្រប់គ្រងពិនិត្យបញ្ជីកូដ VISA។",
      noEligibleVisaPrograms:
        "មិនមានកម្មវិធី VISA សកម្ម និងបានចាត់ថ្នាក់ដែលត្រូវនឹងសញ្ជាតិអ្នកដាក់ពាក្យទេ។",
      visaProgramNotEligible:
        "សូមជ្រើសរើសកម្មវិធី VISA សកម្មដែលបានចាត់ថ្នាក់តាមសញ្ជាតិអ្នកដាក់ពាក្យ។",
      applicantInformation: "ព័ត៌មានអ្នកដាក់ពាក្យ",
      reportApplicantInformationLabel: "ព័ត៌មានអ្នកដាក់ពាក្យ",
      reportApplicantNameLabel: "ឈ្មោះអ្នកដាក់ពាក្យ",
      reportPassportNumberLabel: "លេខលិខិតឆ្លងដែន",
      reportNationalityLabel: "សញ្ជាតិ",
      reportDestinationCountryLabel: "ប្រទេសគោលដៅ",
      reportVisaTypeLabel: "ប្រភេទ VISA",
      reportApplicationIdLabel: "លេខសម្គាល់ពាក្យស្នើសុំ",
      financialConditionsAndInstructions: "លក្ខខណ្ឌហិរញ្ញវត្ថុ និងសេចក្តីណែនាំ",
      useExistingCustomer: "ប្រើអតិថិជនដែលមានស្រាប់",
      enterNewApplicant: "បញ្ចូលអ្នកដាក់ពាក្យថ្មី",
      fullNameTitle: "ឈ្មោះពេញ",
      emailTitle: "អ៊ីមែល",
      phoneTitle: "លេខទូរសព្ទ",
      nationalityTitle: "សញ្ជាតិ",
      passportNumberTitle: "លេខលិខិតឆ្លងដែន",
      dateOfBirthTitle: "ថ្ងៃខែឆ្នាំកំណើត",
      addressTitle: "អាសយដ្ឋាន",
      visaDocumentChecklist: "បញ្ជីឯកសារVISA",
      documentReview: "ពិនិត្យឯកសារ",
      previewDocument: "មើលឯកសារជាមុន",
      fileNameLabel: "ឈ្មោះឯកសារ",
      fileSizeLabel: "ទំហំឯកសារ",
      ocrStatusLabel: "ស្ថានភាព OCR",
      totalRequiredDocuments: "ឯកសារចាំបាច់សរុប",
      uploadedFileCount: "បានផ្ទុកឯកសារ {{count}}",
      missingDocument: "ខ្វះ",
      documentCompletenessScore: "ពិន្ទុបំពេញឯកសារ",
      latestVerificationScore: "លទ្ធផលផ្ទៀងផ្ទាត់ចុងក្រោយ",
      automatedDocumentCheck: "ការវាយតម្លៃតម្រូវការ",
      notRun: "មិនទាន់ដំណើរការ",
      verificationStatus: "ការផ្ទៀងផ្ទាត់",
      risk: "ហានិភ័យ",
      score: "ពិន្ទុ",
      requiredDocumentsReady: "នៃឯកសារចាំបាច់បានត្រៀមរួច",
      requiredDocumentCompletion: "ការបំពេញឯកសារចាំបាច់",
      loadingRequirements: "កំពុងផ្ទុកតម្រូវការដែលបានកំណត់…",
      noVisaRequirements:
        "មិនទាន់មានតម្រូវការឯកសារសម្រាប់ប្រភេទVISAនេះទេ។ អ្នកគ្រប់គ្រងត្រូវកំណត់តម្រូវការមុននឹងបង្កើតពាក្យសុំ។",
      required: "ចាំបាច់",
      optional: "ស្រេចចិត្ត",
      maximum: "អតិបរមា",
      iHaveThisDocument: "ខ្ញុំមានឯកសារនេះ",
      documentAvailabilityNote:
        "សូមធីកឯកសារដែលអ្នកមាន មុនពេលផ្ទុកឡើង។ ឯកសារដែលបានផ្ទុកឡើងនឹងត្រូវបានពិនិត្យក្នុងដំណើរការផ្ទៀងផ្ទាត់ពាក្យសុំ។ ភាគរយបង្ហាញតាមឯកសារដែលបានភ្ជាប់ ឬផ្ទុកឡើង។",
      uploading: "កំពុងផ្ទុកឡើង…",
      uploadedSecurely: "បានផ្ទុកឡើងដោយសុវត្ថិភាព",
      requiredFileMessage: "ត្រូវការឯកសារនេះ។",
      optionalFileMessage: "ជ្រើសរើសឯកសារ ឬដោះធីកឯកសារស្រេចចិត្តនេះ។",
      markRequiredMessage: "សម្គាល់ឯកសារចាំបាច់នេះ ហើយភ្ជាប់ឯកសារ។",
      documentUploadSummary: "សង្ខេបការផ្ទុកឯកសារ",
      totalRequired: "ចំនួនឯកសារចាំបាច់",
      uploadedDocuments: "ឯកសារបានផ្ទុកឡើង",
      readingDocument: "កំពុងអានឯកសារ...",
      ocrCompletedReady: "ការអាន OCR បានបញ្ចប់។ អាចផ្ទៀងផ្ទាត់បាន។",
      photoOcrNotRequired: "ប្រើការត្រួតពិនិត្យរូបថត; មិនចាំបាច់ប្រើ OCR ទេ។",
      bankStatementFieldCheck: "វាលធនាគារចាំបាច់ដែល OCR បានស្រង់",
      bankStatementCheckUnavailable: "មិនមានទិន្នន័យ",
      bankScore:
        "ពិន្ទុរបាយការណ៍ធនាគារ៖ {{points}} / {{maximum}} ពិន្ទុ ({{percentage}}%)",
      bankScorePartial:
        "ពិន្ទុមួយផ្នែក · មានភស្តុតាងសម្រាប់ {{available}} / {{maximum}} ពិន្ទុសមាសភាគ។ ភស្តុតាងដែលខ្វះមិនត្រូវបានរាប់ជាសូន្យទេ។",
      bankScoreUnavailable:
        "មិនអាចគណនាពិន្ទុធនាគារបាន · អតិបរមា {{maximum}} ពិន្ទុ",
      documentReadingFailed: "ការអានឯកសារបរាជ័យ។ សូមព្យាយាមម្តងទៀត។",
      ocrPagesProgress: "ទំព័រដែលបានអាន៖ {{processed}} / {{total}}",
      ocrProgressPercent: "បានអាន {{percent}}%",
      retryOcr: "ព្យាយាមអានម្តងទៀត",
      ocrVerificationBlocked:
        "សូមរង់ចាំឱ្យការអានឯកសារទាំងអស់បញ្ចប់ មុនពេលផ្ទៀងផ្ទាត់។",
      documentsReadyCount: "មានឯកសារ {{count}} / {{total}}",
      filesAttached: "ឯកសារបានភ្ជាប់",
      missingRequired: "ឯកសារចាំបាច់ដែលខ្វះ",
      optionalDocumentsUploaded: "ឯកសារស្រេចចិត្តបានផ្ទុកឡើង",
      optionalFilesAttached: "ឯកសារស្រេចចិត្តបានភ្ជាប់",
      completion: "ការបំពេញ",
      totalPoints: "ពិន្ទុសរុប",
      pointsToPercentage: "{{earned}} / {{total}} ពិន្ទុ → {{percentage}}%",
      startAnotherApplication: "ចាប់ផ្តើមពាក្យសុំថ្មី",
      creatingApplication: "កំពុងបង្កើតពាក្យសុំ…",
      createVisaApplication: "បង្កើតពាក្យសុំVISA",
      createAndVerifyApplication: "បង្កើតពាក្យសុំ និងផ្ទៀងផ្ទាត់",
      continueToReviewAndVerify: "បន្ត",
      retryFailedUploads: "ព្យាយាមផ្ទុកឯកសារដែលបរាជ័យម្តងទៀត",
      newCustomer: "១. អតិថិជន",
      existingCustomer: "អតិថិជនដែលមានស្រាប់",
      createNewCustomer: "បង្កើតអតិថិជនថ្មី",
      selectCustomer: "ជ្រើសរើសអតិថិជន",
      creating: "កំពុងបង្កើត…",
      createSelectCustomer: "បង្កើត និងជ្រើសរើសអតិថិជន",
      addFile: "បន្ថែមឯកសារ",
      uploadFailed: "ការផ្ទុកឡើងបានបរាជ័យ",
      uploadStatus: "ស្ថានភាពផ្ទុកឡើង",
      documentStatus: "ស្ថានភាពឯកសារ",
      viewDocument: "មើលឯកសារ",
      preview: "មើលជាមុន",
      closePreview: "បិទការមើលជាមុន",
      documentPreviewFailed: "មិនអាចបើកមើលឯកសារបានទេ។",
      documentPreviewUnavailable: "មិនអាចមើលជាមុនសម្រាប់ប្រភេទឯកសារនេះបានទេ។",
      documentPreviewControls: "ឧបករណ៍បញ្ជាការមើលឯកសារ",
      zoomIn: "ពង្រីក",
      zoomOut: "បង្រួម",
      fitWidth: "សមនឹងទទឹង",
      pageNumber: "ទំព័រ {{page}}",
      pageNumberOf: "ទំព័រ {{page}} ក្នុងចំណោម {{total}}",
      expandPreview: "ពង្រីកផ្ទាំង",
      collapsePreview: "បង្រួមផ្ទាំង",
      download: "ទាញយក",
      replace: "ជំនួស",
      replacementSelected: "បានជ្រើសរើសឯកសារជំនួស",
      remove: "លុបចេញ",
      verify: "ផ្ទៀងផ្ទាត់",
      reject: "បដិសេធ",
      requirementsChecklist: "បញ្ជីត្រួតពិនិត្យតម្រូវការ",
      checklistDescription:
        "ពិនិត្យឯកសារនីមួយៗ ធីកប្រសិនបើអ្នកមាន ហើយភ្ជាប់ឯកសារ។ អ្នកនៅតែអាចដាក់ស្នើបាន ទោះបីខ្វះឯកសារខ្លះក៏ដោយ។",
      documentCompletion: "ការបំពេញឯកសារ",
      checklistItems: "ធាតុក្នុងបញ្ជី",
      checklistItemsCount: "តម្រូវឱ្យមានឯកសារ {{count}} សម្រាប់ពាក្យសុំនេះ",
      applicationSummary: "សង្ខេបពាក្យសុំ",
      nextStep: "ជំហានបន្ទាប់",
      nextStepMissing:
        "សូមផ្ទុកឯកសារចាំបាច់ដែលនៅខ្វះ រួចដាក់ស្នើសម្រាប់ផ្ទៀងផ្ទាត់។",
      nextStepReady:
        "បញ្ជីឯកសាររួចរាល់ហើយ។ សូមដាក់ស្នើសម្រាប់ផ្ទៀងផ្ទាត់ឯកសារ។",
      backToApplications: "ត្រឡប់ទៅពាក្យសុំ",
      loadingChecklist: "កំពុងផ្ទុកបញ្ជីត្រួតពិនិត្យ…",
      retry: "ព្យាយាមម្តងទៀត",
      applicationNotFound: "រកមិនឃើញពាក្យសុំដែលបានជ្រើសទេ។",
      complete: "បានបំពេញ",
      completed: "បានបញ្ចប់",
      requiredMissing: "ឯកសារចាំបាច់ខ្វះ",
      missingRequiredPrefix: "ឯកសារចាំបាច់ដែលខ្វះ៖",
      addDocumentFile: "បន្ថែមឯកសារ",
      uploaded: "បានផ្ទុកឡើង",
      notUploaded: "មិនទាន់បានផ្ទុកឡើង",
      reuploadRequested: "ស្នើសុំផ្ទុកឡើងវិញ៖",
      submitForVerification: "ដាក់ស្នើសម្រាប់ផ្ទៀងផ្ទាត់",
      documentReadiness: "ផ្ទៀងផ្ទាត់៖",
      documentCheck: "ស្ថានភាពតម្រូវការ៖",
      unableLoadOptions: "មិនអាចផ្ទុកជម្រើសពាក្យសុំបានទេ",
      unableLoadChecklist: "មិនអាចផ្ទុកបញ្ជីត្រួតពិនិត្យពាក្យសុំបានទេ",
      deleteApplication: "លុបពាក្យសុំ",
      confirmDeleteApplication:
        "លុបពាក្យសុំ {{applicationNumber}} និងឯកសារដែលភ្ជាប់ទាំងអស់ជាអចិន្ត្រៃយ៍?",
      unableDeleteApplication: "មិនអាចលុបពាក្យសុំបានទេ",
      unableOpenDocument: "មិនអាចបើកឯកសារបានទេ",
      unableSaveReview: "មិនអាចរក្សាទុកការត្រួតពិនិត្យបានទេ",
      unableSubmitVerification: "មិនអាចដាក់ស្នើសម្រាប់ការផ្ទៀងផ្ទាត់បានទេ",
      verificationOutcome: "លទ្ធផលវាយតម្លៃតម្រូវការ",
      readinessScore: "ពិន្ទុភាពពេញលេញឯកសារ",
      noApprovalPrediction:
        "ពិនិត្យឯកសារប៉ុណ្ណោះ · មិនមែនការបញ្ជាក់ភាពពិត ឬសម្រេចVISAទេ។",
      uploadStatusExplanation:
        "ឯកសារធម្មតាទទួលពិន្ទុតាមការកំណត់នៅពេលបានផ្ទុកឡើង។ របាយការណ៍ធនាគារប្រើ OCR ការត្រួតពិនិត្យប្រភព និងការគណនាពិន្ទុដាច់ដោយឡែក។",
      automatedDocumentCheckExplanation:
        "លទ្ធផលនេះបង្ហាញពីភាពពេញលេញនៃការផ្ទុកតាមតម្រូវការដែលបានកំណត់។ មាតិកា និងភាពពិតប្រាកដនៃឯកសារធម្មតាមិនត្រូវបានវាយតម្លៃទេ។",
      verificationPassed: "ការវាយតម្លៃការផ្ទុកឯកសារចាំបាច់បានបញ្ចប់",
      verificationFailed: "ការផ្ទុកឯកសារចាំបាច់ត្រូវការការយកចិត្តទុកដាក់",
      verificationMissing: "ខ្វះការផ្ទុកឯកសារចាំបាច់",
      statusPass: "ឆ្លង",
      statusFail: "មិនឆ្លង",
      statusMissing: "ខ្វះ",
      statusWarning: "ត្រូវកែតម្រូវ",
      statusNotApplicable: "មិនអនុវត្ត",
      checksToReview: "ចំណុចត្រូវយកចិត្តទុកដាក់",
      allChecksPassed: "ការត្រួតពិនិត្យឯកសារដែលបានកំណត់ទាំងអស់បានឆ្លង។",
      passportDateMismatch:
        "ថ្ងៃកំណើតលើលិខិតឆ្លងដែនមិនត្រូវគ្នានឹងព័ត៌មានអ្នកដាក់ពាក្យទេ។",
      passportExpiryInvalid:
        "លិខិតឆ្លងដែនត្រូវមានសុពលភាពយ៉ាងតិច ៦ ខែបន្ទាប់ពីថ្ងៃត្រឡប់។",
      bankPeriodInvalid: "របាយការណ៍ធនាគារត្រូវគ្របដណ្តប់យ៉ាងតិច ៣ ខែ។",
      bankBalanceLow: "សមតុល្យបិទបញ្ជីធនាគារតិចជាង ៤,០០០ ដុល្លារអាមេរិក។",
      bankMonthlySummary: "សង្ខេបប្រតិបត្តិការរយៈពេល ៣ ខែ",
      bankMonthlySummaryHelp:
        "បញ្ចូល ៣ ខែពីខែចាស់ទៅខែថ្មី។ សម្រាប់ខែនីមួយៗ៖ សមតុល្យដើម + ប្រាក់ចូល − ប្រាក់ចេញ គួរតែស្មើសមតុល្យចុង។ ចំនួនទឹកប្រាក់ត្រូវប្រើរូបិយប័ណ្ណដូចក្នុងរបាយការណ៍។",
      oldestMonth: "ខែចាស់បំផុត",
      middleMonth: "ខែកណ្តាល",
      newestMonth: "ខែថ្មីបំផុត",
      monthlyOpeningBalance: "សមតុល្យដើមខែ",
      totalMonthlyCredits: "ប្រាក់ចូលសរុប",
      totalMonthlyDebits: "ប្រាក់ចេញសរុប",
      monthlyClosingBalance: "សមតុល្យចុងខែ",
      bankSummaryMissing:
        "សូមបញ្ចូលសមតុល្យដើម ប្រាក់ចូល ប្រាក់ចេញ និងសមតុល្យចុង សម្រាប់ខែទាំង ៣។",
      bankSummaryInvalid:
        "សូមបំពេញសមតុល្យ ប្រាក់ចូល និងប្រាក់ចេញប្រចាំខែដែលមិនមែនជាចំនួនអវិជ្ជមាន។",
      bankReconciliationReview:
        "ចំនួនប្រចាំខែមិនត្រូវគ្នានឹងសមតុល្យក្នុងរបាយការណ៍ទេ។ ការត្រួតពិនិត្យស្វ័យប្រវត្តិមិនអាចបញ្ជាក់សមតុល្យបាន។",
      bankBalanceDeclineReview:
        "សមតុល្យបានធ្លាក់ចុះក្នុងរយៈពេល ៣ ខែ។ នេះជាការព្រមានហានិភ័យដោយស្វ័យប្រវត្តិ។",
      fixedDepositAmountLow: "ប្រាក់បញ្ញើមានចំនួនតិចជាង ៤,០០០ ដុល្លារអាមេរិក។",
      manualCheckExplanation:
        "ការត្រួតពិនិត្យស្វ័យប្រវត្តិមិនអាចវាយតម្លៃឯកសារនេះបានច្បាស់លាស់ទេ។ លទ្ធផល OCR មិនបញ្ជាក់ភាពត្រឹមត្រូវពិតប្រាកដឡើយ។",
      runVerification: "ដំណើរការផ្ទៀងផ្ទាត់ឯកសារ",
      verificationRunning: "កំពុងពិនិត្យឯកសារ…",
      useAcceptedFile: "សូមប្រើប្រភេទឯកសារដែលបានអនុញ្ញាត",
      upTo: "រហូតដល់",
      mb: "មេកាបៃ",
      reasonForRejection: "មូលហេតុនៃការបដិសេធ/ស្នើសុំផ្ទុកឡើងវិញ៖",
      configurationWorkspace: "កន្លែងកំណត់រចនាសម្ព័ន្ធ",
      visaRequirementsTitle: "តម្រូវការVISA",
      manageVisaPrograms:
        "គ្រប់គ្រងកម្មវិធីVISA និងតម្រូវការឯកសារនៅកន្លែងតែមួយ។",
      createVisaCode: "បង្កើតកូដVISA",
      visaRequirementSummary: "សង្ខេបតម្រូវការVISA",
      totalVisaCodes: "កូដVISAសរុប",
      activePrograms: "កម្មវិធីកំពុងដំណើរការ",
      countries: "ប្រទេស",
      configuredDestinations: "គោលដៅដែលបានកំណត់",
      requirementsCountLabel: "តម្រូវការ",
      acrossActivePrograms: "ក្នុងកម្មវិធីសកម្ម",
      editVisaRequirements: "កែសម្រួលតម្រូវការVISA",
      createVisaRequirements: "បង្កើតតម្រូវការVISA",
      configureTravelDetails:
        "បញ្ចូលកូដ VISA ជ្រើសរើសប្រទេស និងកំណត់តម្រូវការឯកសារ។",
      cancelEdit: "បោះបង់ការកែសម្រួល",
      country: "ប្រទេស",
      selectCountry: "ជ្រើសរើសប្រទេស",
      searchCountries: "ស្វែងរកតាមឈ្មោះប្រទេស ឬកូដ",
      noCountriesFound: "រកមិនឃើញប្រទេសទេ។",
      enterVisaCode: "បញ្ចូលកូដ VISA",
      addNewCountry: "+ បន្ថែមប្រទេសថ្មី",
      countryName: "ឈ្មោះប្រទេស",
      iso2Code: "កូដ ISO-2",
      countryFlag: "ទង់ជាតិ",
      countryNationalityCode: "កូដសញ្ជាតិប្រទេស",
      reusedCountry: "ប្រើកូដ ISO នេះរួចហើយ ហើយនឹងត្រូវបានប្រើឡើងវិញ។",
      newCountryVisaChecklistSave:
        "ប្រទេសថ្មី កូដVISA និងបញ្ជីឯកសារ នឹងរក្សាទុករួមគ្នា។",
      travelPurpose: "គោលបំណងធ្វើដំណើរ",
      visaDuration: "រយៈពេលVISA",
      embassyDeterminedDuration: "កំណត់ដោយស្ថានទូត",
      allowedStay: "រយៈពេលអនុញ្ញាតស្នាក់នៅ",
      days: "ថ្ងៃ",
      months: "ខែ",
      year: "ឆ្នាំ",
      years: "ឆ្នាំ",
      entryType: "ប្រភេទចូល",
      nationalityCode: "កូដសញ្ជាតិ",
      documentRequirements: "តម្រូវការឯកសារ",
      verifiedPolicyOnly:
        "សូមបន្ថែមតែតម្រូវការដែលបានផ្ទៀងផ្ទាត់តាមគោលការណ៍របស់ភ្នាក់ងារអ្នកប៉ុណ្ណោះ។",
      requirementName: "ឈ្មោះតម្រូវការ",
      acceptedFormats: "ទម្រង់ឯកសារដែលអនុញ្ញាត",
      points: "ពិន្ទុ",
      displayOrder: "លំដាប់បង្ហាញ",
      multipleFiles: "អនុញ្ញាតឯកសារច្រើន",
      photo: "រូបថត",
      enabledLabel: "បើកប្រើ",
      addRequirement: "បន្ថែមតម្រូវការ",
      additionalNotes: "កំណត់ចំណាំបន្ថែម",
      optionalInternalGuidance:
        "ការណែនាំផ្ទៃក្នុងស្រេចចិត្តសម្រាប់កម្មវិធីVISAនេះ",
      reset: "សម្អាត",
      saving: "កំពុងរក្សាទុក…",
      saveChanges: "រក្សាទុកការផ្លាស់ប្តូរ",
      createVisaRequirementsButton: "បង្កើតតម្រូវការVISA",
      visaCodeDirectory: "បញ្ជីកូដVISA",
      browseManagePrograms: "ស្វែងរក ត្រង និងគ្រប់គ្រងកម្មវិធីVISAដែលបានកំណត់។",
      records: "កំណត់ត្រា",
      searchVisaCountry: "ស្វែងរកកូដVISA ឬប្រទេស",
      clearSearch: "សម្អាតការស្វែងរក",
      filterCountry: "ត្រងតាមប្រទេស",
      allCountries: "ប្រទេសទាំងអស់",
      filterTravelPurpose: "ត្រងតាមគោលបំណងធ្វើដំណើរ",
      filterVisaClassification: "ត្រងតាមប្រភេទ VISA",
      allVisaTypes: "ប្រភេទ VISA ទាំងអស់",
      allPurposes: "គោលបំណងទាំងអស់",
      filterVisaStatus: "ត្រងតាមស្ថានភាពVISA",
      activeOnly: "សកម្មប៉ុណ្ណោះ",
      allStatuses: "ស្ថានភាពទាំងអស់",
      archivedOnly: "បានទុកក្នុងប័ណ្ណសារប៉ុណ្ណោះ",
      sortByUpdated: "តម្រៀបតាមថ្ងៃកែប្រែ",
      latestUpdated: "កែប្រែថ្មីៗ",
      loadingVisaCodes: "កំពុងផ្ទុកកូដVISA",
      visaCode: "កូដVISA",
      visaCodePrefixHelp:
        "រក្សាទុកបុព្វបទប្រទេស (ឧ. VISA-CN) ដើម្បីឱ្យប្រព័ន្ធស្គាល់ប្រទេសបានត្រឹមត្រូវ។",
      countryColumn: "ប្រទេស",
      travelPurposeColumn: "គោលបំណងធ្វើដំណើរ",
      visaTypeColumn: "ប្រភេទ VISA",
      requirementsColumn: "តម្រូវការ",
      classificationRequired: "ត្រូវការកំណត់ប្រភេទ",
      classifyVisaType: "កំណត់ប្រភេទ VISA",
      classifyVisaTypeTitle: "កំណត់ប្រភេទកម្មវិធី VISA ចាស់",
      classifyVisaTypeDescription:
        "ជ្រើសរើសប្រភេទដែលត្រឹមត្រូវ។ កម្មវិធី និងតម្រូវការឯកសារដែលមានស្រាប់នឹងមិនត្រូវបានផ្លាស់ប្តូរទេ។",
      classificationSaved: "បានរក្សាទុកប្រភេទ VISA។",
      unableClassifyVisaType: "មិនអាចរក្សាទុកប្រភេទ VISA បានទេ។",
      lastUpdated: "កែប្រែចុងក្រោយ",
      actions: "សកម្មភាព",
      active: "សកម្ម",
      archived: "បានទុកក្នុងប័ណ្ណសារ",
      viewDetails: "មើលព័ត៌មានលម្អិត",
      edit: "កែសម្រួល",
      duplicate: "ចម្លង",
      archive: "ទុកក្នុងប័ណ្ណសារ",
      activate: "ធ្វើឲ្យសកម្ម",
      delete: "លុប",
      showing: "កំពុងបង្ហាញ",
      of: "ក្នុងចំណោម",
      page: "ទំព័រ",
      previousPage: "ទំព័រមុន",
      nextPage: "ទំព័របន្ទាប់",
      noMatchingVisaCodes: "រកមិនឃើញកូដVISAដែលត្រូវគ្នា",
      noVisaCodesConfigured: "មិនទាន់មានកូដVISAទេ",
      tryDifferentSearch: "សាកល្បងស្វែងរកផ្សេង ឬសម្អាតតម្រងដែលបានជ្រើសរើស។",
      createProfileDirectory:
        "បង្កើតទម្រង់តម្រូវការVISA ដើម្បីបង្ហាញក្នុងបញ្ជីនេះ។",
      clearFilters: "សម្អាតតម្រង",
      requirementChangeHistory: "ប្រវត្តិការផ្លាស់ប្តូរតម្រូវការ",
      visaProgramDetails: "ព័ត៌មានលម្អិតកម្មវិធីVISA",
      closeDetails: "បិទព័ត៌មានលម្អិត",
      visaLabel: "VISA",
      configuredRequirements: "តម្រូវការដែលបានកំណត់",
      items: "ធាតុ",
      noActiveRequirements: "មិនទាន់មានតម្រូវការឯកសារសកម្មទេ។",
      noAdditionalNotes: "មិនមានកំណត់ចំណាំបន្ថែមទេ។",
      createdDate: "បានបង្កើត",
      updatedDate: "បានកែប្រែ",
      effective: "មានប្រសិទ្ធភាព",
      deleteVisaConfirm: "លុបកូដVISAនេះ?",
      deleteVisaExplanation:
        "និងតម្រូវការដែលបានកំណត់នឹងត្រូវលុប ប្រសិនបើមានសុវត្ថិភាព។ កំណត់ត្រាដែលប្រវត្តិពាក្យសុំយោងនឹងត្រូវទុកក្នុងប័ណ្ណសារជំនួសវិញ។",
      cancel: "បោះបង់",
      deleting: "កំពុងលុប…",
      confirmDelete: "បញ្ជាក់ការលុប",
      visaRequirementsUpdated: "បានកែប្រែតម្រូវការVISA។",
      archivedVisaRestored: "បានស្ដារកូដVISAពីប័ណ្ណសារ និងកែប្រែតម្រូវការ។",
      existingVisaRequirementsUpdated: "បានកែប្រែតម្រូវការVISAដែលមានស្រាប់។",
      dismissNotification: "បិទការជូនដំណឹង",
      removeRequirement: "លុបតម្រូវការ",
      recordsShown: "កំពុងបង្ហាញ",
      alreadyExists: "មានរួចហើយ។",
      applicationReadiness: "សង្ខេបភាពត្រៀមខ្លួននៃពាក្យសុំ",
      liveDashboardData: "ទិន្នន័យសរុបផ្ទាល់ពីផ្ទាំងគ្រប់គ្រង",
      unavailableTitle: "មុខងារបង្កើតរបាយការណ៍ PDF មិនទាន់មានទេ",
      summaryTotalApplications: "ពាក្យសុំសរុប",
      summaryCompleteApplications: "ពាក្យសុំបានបំពេញ",
      summaryIncompleteApplications: "ពាក្យសុំមិនទាន់បំពេញ",
      summaryAverageReadiness: "ពិន្ទុត្រៀមខ្លួនជាមធ្យម",
      fileExceedsLimit: "ឯកសារលើសពីទំហំផ្ទុកអតិបរមា",
      dragDropFiles: "អូស និងទម្លាក់ឯកសារនៅទីនេះ",
      applicationForDocument: "ពាក្យសុំសម្រាប់ឯកសារ",
      selectApplication: "ជ្រើសរើសពាក្យសុំ",
      documentRequirement: "តម្រូវការឯកសារ",
      selectRequirement: "ជ្រើសរើសតម្រូវការ",
      conditionalOptional: "មានលក្ខខណ្ឌ/ស្រេចចិត្ត",
      uploadDocument: "ផ្ទុកឯកសារឡើង",
      unableLoadDocumentRequirements: "មិនអាចផ្ទុកតម្រូវការឯកសារបានទេ",
      fileExceeds: "ឯកសារលើសពីទំហំអនុញ្ញាត",
      someUploadsFailed:
        "ឯកសារមួយចំនួនមិនអាចផ្ទុកឡើងបានទេ។ សូមកែបញ្ហា ហើយព្យាយាមម្តងទៀត។",
      applicationCreatedFilesUploaded:
        "បានបង្កើតពាក្យសុំVISA និងផ្ទុកឯកសារឡើងរួចរាល់។",
      documentsUploaded: "បានផ្ទុកឯកសារឡើងរួចរាល់។",
      adminMustConfigure:
        "អ្នកគ្រប់គ្រងត្រូវកំណត់តម្រូវការឯកសារសម្រាប់ប្រភេទVISAនេះជាមុន។",
      attachAllCheckedDocuments:
        "សូមជ្រើសរើស និងភ្ជាប់ឯកសារចាំបាច់ទាំងអស់ និងឯកសារស្រេចចិត្តដែលបានធីក។",
      unableCreateVisaApplication: "មិនអាចបង្កើតពាក្យសុំVISAបានទេ",
      unableCreateCustomer: "មិនអាចបង្កើតអតិថិជនបានទេ",
      unableReplaceDocument: "មិនអាចជំនួសឯកសារបានទេ",
      unableRemoveDocument: "មិនអាចលុបឯកសារបានទេ",
      multipleFilesAllowed: "អនុញ្ញាតឯកសារច្រើន",
      oneFile: "ឯកសារមួយ",
      validPassportPlaceholder: "ឧ. លិខិតឆ្លងដែនមានសុពលភាព",
      exampleKhm: "ឧ. KHM",
      visaClass: "ថ្នាក់VISA",
      visaFormat: "ទម្រង់ VISA",
      electronicVisa: "ទិដ្ឋាការអេឡិចត្រូនិក (e-Visa)",
      stickerVisa: "ទិដ្ឋាការបិទស្ទីកเกอร์",
      effectiveDate: "ថ្ងៃចាប់ផ្តើមមានប្រសិទ្ធភាព",
      officialSourceUrl: "តំណប្រភពផ្លូវការ",
      entryLabel: "ចូល",
      actionsFor: "សកម្មភាពសម្រាប់",
      viewRequirementHistory: "មើលប្រវត្តិរបស់",
      visaRequirementsCreated: "បានបង្កើតតម្រូវការVISA។",
      unableLoadVisaRequirements: "មិនអាចផ្ទុកតម្រូវការVISAបានទេ។",
      unableDuplicateVisa: "មិនអាចចម្លងកូដVISAបានទេ។",
      visaStatusUpdated: "បានកែប្រែស្ថានភាពVISA។",
      unableUpdateVisaStatus: "មិនអាចកែប្រែស្ថានភាពVISAបានទេ។",
      visaCodeDeleted: "បានលុបកូដVISA។",
      unableDeleteVisa: "មិនអាចលុបកូដVISAបានទេ។",
      unableLoadHistory: "មិនអាចផ្ទុកប្រវត្តិតម្រូវការបានទេ។",
      unableRetry: "សូមព្យាយាមម្តងទៀត។",
      tourist: "ទេសចរណ៍",
      business: "ជំនួញ",
      visit: "ទស្សនា",
      student: "សិក្សា",
      work: "ការងារ",
      transit: "ឆ្លងកាត់",
      family: "គ្រួសារ",
      single: "ចូលម្តង",
      double: "ចូលពីរដង",
      multiple: "ចូលច្រើនដង",
      "30Days": "៣០ ថ្ងៃ",
      "60Days": "៦០ ថ្ងៃ",
      "90Days": "៩០ ថ្ងៃ",
      "180Days": "១៨០ ថ្ងៃ",
      "1Year": "១ ឆ្នាំ",
      "2Years": "២ ឆ្នាំ",
      "5Years": "៥ ឆ្នាំ",
      "10Years": "១០ ឆ្នាំ",
      fileRequired: "ត្រូវការឯកសារ",
      countCharacters: "តួអក្សរ",
      customer: "អតិថិជន",
      pending: "កំពុងរង់ចាំ",
      rejected: "បានបដិសេធ",
      verified: "បានផ្ទៀងផ្ទាត់",
      needsReview: "ត្រូវការពិនិត្យ",
      approved: "បានអនុម័ត",
      reportApproved: "បានអនុម័ត",
      reportNeedsReview: "ត្រូវការពិនិត្យ",
      draft: "សេចក្តីព្រាង",
      underVerification: "កំពុងផ្ទៀងផ្ទាត់",
      readyToUpload: "រួចរាល់សម្រាប់ផ្ទុកឡើង",
      selected: "បានជ្រើសរើស",
      uploadFailedStatus: "ការផ្ទុកឡើងបានបរាជ័យ",
      reviewActionCreate: "បានបង្កើត",
      reviewActionUpdate: "បានកែប្រែ",
      reviewActionDelete: "បានលុប",
      invalidAcceptedFormats:
        "“{{name}}” ត្រូវប្រើទម្រង់ PDF, JPG, JPEG ឬ PNG។",
      activateVisaBeforeEdit:
        "សូមធ្វើឲ្យកូដVISAនេះសកម្ម មុនពេលកែសម្រួលតម្រូវការ។",
      validCountryAndIso:
        "សូមបញ្ចូលឈ្មោះប្រទេស និងកូដ ISO ពីរតួអក្សរដែលត្រឹមត្រូវ។",
      chooseCountryBeforeSave: "សូមជ្រើសរើសប្រទេសមុនពេលរក្សាទុក។",
      visaCodeRequired: "សូមបញ្ចូលកូដ VISA។",
      countryIsoCodeUnavailable:
        "ប្រទេសដែលបានជ្រើសរើសមិនមានកូដ ISO ត្រឹមត្រូវទេ។",
      visaTypeLabel: "ប្រភេទ VISA",
      selectVisaType: "ជ្រើសរើសប្រភេទ VISA",
      selectVisaTypeFirst: "សូមជ្រើសរើសប្រភេទ VISA ជាមុនសិន។",
      chooseVisaTypeDescription: "សូមជ្រើសរើសប្រភេទកម្មវិធីរបស់អ្នកដាក់ពាក្យ។",
      visaTypeRequired: "សូមជ្រើសរើសប្រភេទ VISA មុនពេលរក្សាទុក។",
      foreignVisa: "Foreign VISA",
      foreignVisaDescription: "សម្រាប់ជនបរទេសដែលដាក់ពាក្យសុំទិដ្ឋាការ។",
      khmerVisa: "Khmer VISA",
      khmerVisaDescription:
        "សម្រាប់ពលរដ្ឋខ្មែរដែលដាក់ពាក្យសុំទិដ្ឋាការទៅបរទេស។",
      unclassifiedVisaProgramsHidden:
        "កម្មវិធី VISA ចាស់ដែលមិនទាន់បានចាត់ថ្នាក់ត្រូវបានលាក់។ អ្នកគ្រប់គ្រងត្រូវចាត់ថ្នាក់មុនពេលប្រើប្រាស់។",
      visaCodeDuplicate: "កូដ VISA នេះមានរួចហើយ។",
      visaCodeSegmentInvalid:
        "ផ្នែកមួយឬច្រើននៃកូដ VISA មិនត្រឹមត្រូវទេ។ សូមពិនិត្យគោលបំណង ការចូល រយៈពេល ការស្នាក់នៅ ទម្រង់ និងសញ្ជាតិ។",
      visaCodeInvalidPurpose: "ផ្នែកគោលបំណងធ្វើដំណើរមិនត្រឹមត្រូវទេ។",
      visaCodeInvalidEntryType: "ផ្នែកប្រភេទចូលមិនត្រឹមត្រូវទេ។",
      visaCodeInvalidDuration:
        "រយៈពេល VISA មិនត្រូវបានគាំទ្រ ឬមិនច្បាស់ទេ។ សូមបញ្ចូលតម្លៃដែលគាំទ្រ៖ V30D, V60D, V90D, V180D, V1Y, V2Y, V5Y, V10Y ឬ DIS។",
      visaCodeInvalidStay: "ផ្នែករយៈពេលស្នាក់នៅមិនត្រឹមត្រូវទេ។",
      visaCodeInvalidFormat: "ផ្នែកទម្រង់ VISA មិនត្រឹមត្រូវទេ។",
      visaCodeInvalidNationality: "ផ្នែកសញ្ជាតិមិនត្រឹមត្រូវទេ។",
      visaCodeInvalidStructure: "ទម្រង់រចនាសម្ព័ន្ធកូដ VISA មិនត្រឹមត្រូវទេ។",
      visaCodeIncomplete:
        "សូមបំពេញទម្រង់កូដ VISA មុនពេលរក្សាទុក រួមមានប្រទេស គោលបំណង ការចូល រយៈពេល ការស្នាក់នៅ ទម្រង់ និងសញ្ជាតិ។",
      visaCodeUnknownPurposeCode:
        "កូដគោលបំណង {{code}} មិនត្រូវបានកំណត់រចនាសម្ព័ន្ធទេ។ សូមជ្រើសរើសគោលបំណងពីបញ្ជី។",
      visaCodeConfigurationMismatch:
        "កូដ VISA មិនត្រូវនឹងការកំណត់ការធ្វើដំណើរដែលបានជ្រើសរើសទេ។ សូមកែសម្រួលកូដ ឬការកំណត់មុនពេលរក្សាទុក។",
      visaCodeUnknownCountryPrefix:
        "កូដ VISA មានបុព្វបទប្រទេសមិនស្គាល់ ({{prefix}})។ សូមកែបុព្វបទ ឬជ្រើសរើសប្រទេសត្រឹមត្រូវ។",
      visaCodeCountryNotSupportedForType:
        "កូដ VISA សំដៅលើ {{country}} ដែលមិនគាំទ្រសម្រាប់ប្រភេទ VISA ដែលបានជ្រើសរើស។",
      replaceCustomVisaCode:
        "ការប្តូរប្រទេសនឹងធ្វើបច្ចុប្បន្នភាពតែកូដប្រទេសក្នុងកូដ VISA ផ្ទាល់ខ្លួនរបស់អ្នក។ បន្តទេ?",
      checkVisaDetails: "សូមពិនិត្យរយៈពេល រយៈពេលស្នាក់នៅ ថ្នាក់ និងកូដសញ្ជាតិ។",
      completeEachRequirement:
        "សូមបំពេញតម្រូវការនីមួយៗ ដោយកំណត់ពិន្ទុជាចំនួនវិជ្ជមាន ឬសូន្យ និងលំដាប់បង្ហាញជាចំនួនគត់។",
      addAtLeastOneRequirement: "សូមបន្ថែមតម្រូវការឯកសារយ៉ាងហោចណាស់មួយ។",
      requirementNamesUnique: "ឈ្មោះតម្រូវការឯកសារនីមួយៗត្រូវតែខុសគ្នា។",
      chooseActiveCountry:
        "សូមជ្រើសរើសប្រទេសសកម្មដែលត្រឹមត្រូវ មុនពេលរក្សាទុក។",
      countryNotSupportedForVisaType:
        "សូមជ្រើសរើសប្រទេសដែលគាំទ្រសម្រាប់ប្រភេទ VISA ដែលបានជ្រើសរើស។",
      visaCodeCountryConflict:
        "កូដ VISA នេះបង្ហាញថាជាប្រទេស {{country}}។ សូមប្តូរប្រទេស ឬកែសម្រួលកូដ VISA មុនពេលរក្សាទុក។",
      partialRequirementsUpdate:
        "បានរក្សាទុកកូដVISA {{code}} ប៉ុន្តែបានកែប្រែតម្រូវការមិនទាន់ពេញលេញ។ {{error}}",
      reviewRequirementsRetry: "សូមពិនិត្យតម្រូវការ ហើយព្យាយាមម្តងទៀត។",
      countrySavedVisaFailed:
        "បានរក្សាទុកប្រទេស {{country}} ប៉ុន្តែមិនអាចបញ្ចប់កូដVISA {{code}} បានទេ។ សូមផ្ទុកទំព័រឡើងវិញដើម្បីព្យាយាមម្តងទៀត។ {{error}}",
      countrySavedFormFailed:
        "បានរក្សាទុកប្រទេស {{country}} ប៉ុន្តែមិនអាចបញ្ចប់ទម្រង់VISAបានទេ។ {{error}}",
      pleaseRetry: "សូមព្យាយាមម្តងទៀត។",
      unableSaveVisaRequirements: "មិនអាចរក្សាទុកតម្រូវការVISAបានទេ។",
      createdVisaCode: "បានបង្កើត {{code}}។",
      gender: "Gender / ភេទ",
      maleGender: "Male (ប្រុស)",
      femaleGender: "Female (ស្រី)",
      genderRequiredForChinaVisa:
        "សូមជ្រើសរើសប្រុស ឬស្រី សម្រាប់ពាក្យសុំ VISA-CN នេះ។",
      documentApplicability: "លក្ខខណ្ឌបង្ហាញឯកសារតាមជម្រើស",
      documentApplicabilityDescription:
        "ទុកលក្ខខណ្ឌទទេ ដើម្បីបង្ហាញឯកសារនេះដល់អ្នកដាក់ពាក្យទាំងអស់។ លក្ខខណ្ឌច្រើនត្រូវតែត្រូវគ្នាទាំងអស់។",
      allApplicants: "អ្នកដាក់ពាក្យទាំងអស់",
      ageRange: "ចន្លោះអាយុ (ឆ្នាំ)",
      minimumAge: "អាយុអប្បបរមា",
      maximumAge: "អាយុអតិបរមា",
      maritalStatus: "ស្ថានភាពអាពាហ៍ពិពាហ៍",
      maritalSingle: "នៅលីវ",
      maritalMarried: "រៀបការ",
      previousTravelHistory: "ប្រវត្តិធ្វើដំណើរមុន",
      yes: "មាន",
      no: "មិនមាន",
      applicantConditionRequired:
        "សូមបំពេញព័ត៌មានអ្នកដាក់ពាក្យដែលត្រូវបានប្រើសម្រាប់លក្ខខណ្ឌឯកសារ។",
      travelStartDate: "ថ្ងៃចាប់ផ្តើមធ្វើដំណើរ",
      returnDate: "ថ្ងៃត្រឡប់",
      calendarMonth: "ខែ",
      calendarYear: "ឆ្នាំ",
      previousMonth: "ខែមុន",
      nextMonth: "ខែក្រោយ",
      today: "ថ្ងៃនេះ",
      confirm: "បញ្ជាក់",
      clearDate: "លុបកាលបរិច្ឆេទ",
      dateComponentsOutOfRange:
        "ថ្ងៃត្រូវនៅចន្លោះ ០១–៣១ ហើយខែត្រូវនៅចន្លោះ ០១–១២។",
      invalidCalendarDate: "សូមបញ្ចូលកាលបរិច្ឆេទត្រឹមត្រូវ។",
      returnDateAfterDeparture: "ថ្ងៃត្រឡប់ត្រូវនៅក្រោយថ្ងៃចាប់ផ្តើមធ្វើដំណើរ។",
      ocrCandidateReview:
        "ព័ត៌មានដែល OCR អានបានគឺជាព័ត៌មានសម្រាប់ផ្ទៀងផ្ទាត់។ សូមបញ្ជាក់ ឬកែតម្រូវ ព្រោះ OCR មិនអាចបញ្ជាក់ភាពត្រឹមត្រូវពិតប្រាកដនៃឯកសារបានទេ។",
      ocrExtracted: "OCR បានអានអត្ថបទ (ទំនុកចិត្ត {{confidence}}%)។",
      ocrManualReview: "លទ្ធផល OCR ត្រូវការការត្រួតពិនិត្យស្វ័យប្រវត្តិបន្ថែម។",
      passportDateOfBirth: "ថ្ងៃខែឆ្នាំកំណើតលើលិខិតឆ្លងដែន",
      passportExpiryDate: "ថ្ងៃផុតកំណត់លិខិតឆ្លងដែន",
      statementStartDate: "ថ្ងៃចាប់ផ្តើមរយៈពេលរបាយការណ៍",
      statementEndDate: "ថ្ងៃបញ្ចប់រយៈពេលរបាយការណ៍",
      closingBalanceUsd: "សមតុល្យបិទបញ្ជី",
      currency: "រូបិយប័ណ្ណ (ឧ. USD)",
      depositAmount: "ចំនួនប្រាក់បញ្ញើ",
      maturityDate: "ថ្ងៃផុតកំណត់ប្រាក់បញ្ញើ",
      saveExtractedValues: "រក្សាទុកព័ត៌មានឯកសារ",
      unableSaveExtractedValues: "មិនអាចរក្សាទុកព័ត៌មានឯកសារបានទេ",
      passportDatesRule:
        "ថ្ងៃកំណើតលើលិខិតឆ្លងដែនត្រូវតែត្រូវគ្នានឹងព័ត៌មានអ្នកដាក់ពាក្យ ហើយលិខិតឆ្លងដែនត្រូវមានសុពលភាពយ៉ាងតិច ៦ ខែបន្ទាប់ពីថ្ងៃត្រឡប់។",
      bankStatementRule:
        "របាយការណ៍ត្រូវគ្របដណ្តប់យ៉ាងតិច ៣ ខែ និងបង្ហាញសមតុល្យបិទបញ្ជី USD យ៉ាងតិច ៤,០០០ ដុល្លារ។",
      conditionalRequirement: "មានលក្ខខណ្ឌ",
      manualReview: "ត្រូវការត្រួតពិនិត្យដោយមនុស្ស",
      personalDocuments: "ឯកសារផ្ទាល់ខ្លួន",
      employmentDocuments: "ឯកសារការងារ",
      familyDocuments: "ឯកសារគ្រួសារ",
      otherDocuments: "ឯកសារផ្សេងៗ",
      visaCategory: "ប្រភេទVISA",
      verificationSummary: "សេចក្តីសង្ខេបការផ្ទៀងផ្ទាត់",
      missingRequiredDocuments: "ខ្វះឯកសារចាំបាច់",
      missingRequiredDocumentsCount: "ឯកសារចាំបាច់ដែលខ្វះ៖ {{count}}",
      documentCompletenessLabel: "ភាពពេញលេញនៃឯកសារ",
      missingDocumentPointsLabel: "ពិន្ទុដែលកាត់ដោយសារឯកសារខ្វះ",
      currentDocumentScoreLabel: "ពិន្ទុបច្ចុប្បន្ន",
      scoreCalculatedOnSubmission: "គណនាពេលដាក់ស្នើ",
      editDocuments: "កែសម្រួលឯកសារ",
      noDocumentsForCategory: "មិនមានឯកសារក្នុងប្រភេទនេះទេ។",
      manualReviewRequired: "ធាតុដែលត្រូវការត្រួតពិនិត្យដោយមនុស្ស",
      noManualReviewItems: "បច្ចុប្បន្នមិនមានធាតុដែលត្រូវការត្រួតពិនិត្យទេ។",
      documentSubmissionNote:
        "ឯកសារចាំបាច់ត្រូវបានពិនិត្យតាមស្ថានភាពបង្ហោះ។ របាយការណ៍ធនាគារមានស្ថានភាពដំណើរការ និងពិនិត្យដាច់ដោយឡែក។",
      submitApplication: "ដាក់ស្នើពាក្យសុំ",
      submittingApplication: "កំពុងដាក់ស្នើពាក្យសុំ…",
      applicationSubmitted: "បានដាក់ស្នើពាក្យសុំដោយជោគជ័យ។",
      firstRunTitle: "រៀបចំកន្លែងធ្វើការរបស់ភ្នាក់ងារ",
      firstRunDescription:
        "បង្កើតអ្នកគ្រប់គ្រងដំបូងសម្រាប់ការដំឡើងថ្មីនេះ។ មិនមានពាក្យសម្ងាត់លំនាំដើម ឬទិន្នន័យអតិថិជនគំរូទេ។",
      firstRunName: "ឈ្មោះរបស់អ្នក",
      administratorEmail: "អ៊ីមែលអ្នកគ្រប់គ្រង",
      passwordMinimum: "ពាក្យសម្ងាត់ (យ៉ាងតិច ១២ តួអក្សរ)",
      confirmPassword: "បញ្ជាក់ពាក្យសម្ងាត់",
      creatingWorkspace: "កំពុងបង្កើតកន្លែងធ្វើការ…",
      createAdministratorContinue: "បង្កើតអ្នកគ្រប់គ្រង និងបន្ត",
      firstRunPrivacyNote:
        "ការរៀបចំនេះអាចធ្វើបានតែនៅលើកុំព្យូទ័រនេះ ខណៈពេលមូលដ្ឋានទិន្នន័យអ្នកប្រើនៅទទេ។ ភ្នាក់ងាររបស់អ្នកអាចបន្ថែមឯកសារ និងកំណត់ត្រាអតិថិជនបន្ទាប់ពីរៀបចំរួច។",
      scoringMode: "របៀបដាក់ពិន្ទុ",
      fixedPointsAfterVerification: "ពិន្ទុថេរបន្ទាប់ពីផ្ទៀងផ្ទាត់",
      variableQualityRange: "ជួរគុណភាពអាចប្រែប្រួល",
      minimumEarnedPoints: "ពិន្ទុអប្បបរមាដែលទទួលបាន",
      fixedAllocation: "ការបែងចែកពិន្ទុថេរ",
      qualityScorer: "វិធីដាក់ពិន្ទុគុណភាព",
      fixedVerification: "ផ្ទៀងផ្ទាត់ដោយពិន្ទុថេរ",
      abaStatementReader: "កម្មវិធីអានរបាយការណ៍ ABA (១–១០)",
      reviewedQualityRubric: "តារាងវាយតម្លៃគុណភាពដែលបានពិនិត្យ",
      alternativeSlotGroup: "ក្រុមតម្រូវការជំនួស",
      alternativeGroupPlaceholder: "ឧ. employment-or-business",
      sourceKind: "ប្រភេទប្រភព",
      internalAgencyPolicy: "គោលការណ៍ផ្ទៃក្នុងរបស់ភ្នាក់ងារ",
      officiallySourcedRule: "លក្ខខណ្ឌមានប្រភពផ្លូវការ",
      ruleSourceReference: "តំណ ឬឯកសារយោងប្រភពលក្ខខណ្ឌ",
      sourceReferencePlaceholder: "ឯកសារយោងប្រភព (បើមាន)",
      requiredForFinalEvidenceAssessment:
        "ត្រូវការសម្រាប់ការវាយតម្លៃភស្តុតាងចុងក្រោយ",
      rubricApplicabilityEvidenceRules:
        "តារាងវាយតម្លៃ លក្ខខណ្ឌអនុវត្ត និងច្បាប់ភស្តុតាង",
      qualityRubricJson: "JSON តារាងវាយតម្លៃគុណភាព",
      applicabilityRuleJson: "JSON លក្ខខណ្ឌអនុវត្ត",
      evidenceRulesJson: "JSON ច្បាប់ភស្តុតាង",
      scoringProfileExplanation:
        "វាលពិន្ទុខាងលើជាពិន្ទុអតិបរមារបស់ធាតុនេះ។ ជម្រើសជំនួសចែករំលែកថវិកាពិន្ទុតែមួយ។ អ្នកវាយតម្លៃដោយដៃត្រូវការតារាងវាយតម្លៃមានកំណែមុនបោះពុម្ពផ្សាយ។ ការដាក់ពិន្ទុរបាយការណ៍ធនាគារប្រើពិន្ទុចុងក្រោយដែលបានផ្ទៀងផ្ទាត់សមតុល្យ។ ភស្តុតាងមិនស្គាល់មិនទទួលបានពិន្ទុដែលបានបញ្ជាក់ទេ។",
      evidenceUnavailable: "មិនមានទិន្នន័យ",
      evidenceTimeUnavailable: "មិនមានម៉ោង",
      evidenceAssessmentHistory: "ប្រវត្តិការវាយតម្លៃ",
      evidenceNoAssessmentHistory:
        "មិនមានការវាយតម្លៃឡើងវិញ ឬការពិនិត្យតារាងពិន្ទុសម្រាប់ពាក្យស្នើសុំនេះទេ។",
      evidenceHistoryDescription:
        "ការប្រៀបធៀបសម្រាប់មើលប៉ុណ្ណោះពីលទ្ធផលដែលបានកត់ត្រា។ ម៉ោងប្រើតំបន់ Asia/Phnom_Penh។ លទ្ធផលដែលបានស្ថាបនាឡើងវិញត្រូវបានសម្គាល់ ហើយមិនបញ្ជាក់អំពីភស្តុតាងប្រវត្តិសាស្ត្រទេ។",
      evidencePreviousPolicyReconstructed:
        "គោលការណ៍មុនជាមួយភស្តុតាងបច្ចុប្បន្ន (ស្ថាបនាឡើងវិញ)",
      evidenceSavedPreviousAssessment: "ការវាយតម្លៃមុនដែលបានរក្សាទុក",
      evidencePreviousAssessmentUnavailable: "មិនមានការវាយតម្លៃមុន",
      evidencePolicyReassessment: "ការវាយតម្លៃគោលការណ៍ឡើងវិញ",
      evidenceReview: "ការពិនិត្យភស្តុតាង",
      evidencePoints: "ពិន្ទុ",
      evidenceReason: "មូលហេតុ",
      evidenceNoReasonRecorded: "មិនបានកត់ត្រាមូលហេតុ",
      evidenceReviewer: "អ្នកពិនិត្យ",
      evidenceNotRecorded: "មិនបានកត់ត្រា",
      evidenceReconstructedWarning:
        "ការប្រៀបធៀបដែលបានស្ថាបនាឡើងវិញ — មិនមែនជាលទ្ធផលប្រវត្តិសាស្ត្រទេ។",
      evidenceReconstructedNote:
        "មិនមានការវាយតម្លៃមុនដែលបានរក្សាទុកទេ។ តួលេខទាំងនេះប្រើគោលការណ៍មុន និងភស្តុតាងបច្ចុប្បន្ន។",
      evidencePreviousUnavailableNote:
        "មិនមានការវាយតម្លៃមុនដែលបានរក្សាទុកទេ។ ពិន្ទុមុនមិនត្រូវបានដឹង មិនមែនសូន្យទេ។",
      evidenceAssessmentComparison: "ការប្រៀបធៀបការវាយតម្លៃ",
      evidenceComparison: "ការប្រៀបធៀប",
      evidenceRecordedNewAssessment: "ការវាយតម្លៃថ្មីដែលបានកត់ត្រា",
      evidencePolicyVersion: "កំណែគោលការណ៍",
      evidencePolicyReference: "ឯកសារយោងគោលការណ៍",
      evidenceConfirmedPoints: "ពិន្ទុភស្តុតាងដែលបានបញ្ជាក់",
      evidenceNotInPreviousProfile: "មិនមានក្នុងទម្រង់មុន",
      evidenceNotInNewAssessment: "មិនមានក្នុងការវាយតម្លៃថ្មី",
      evidenceQualityReviewDescription:
        "ការពិនិត្យគុណភាពកត់ត្រាភាពរឹងមាំនៃភស្តុតាង។ ឯកសារត្រូវតែបានផ្ទៀងផ្ទាត់ដាច់ដោយឡែក មុនពេលពិន្ទុទាំងនេះត្រូវបានបញ្ជាក់។",
      evidenceDocument: "ឯកសារភស្តុតាង",
      evidenceChooseUploadedDocument: "ជ្រើសរើសឯកសារដែលបានផ្ទុកឡើង",
      evidenceRubricLevel: "កម្រិតតារាងវាយតម្លៃ",
      evidenceChooseLevel: "ជ្រើសរើសកម្រិតដែលមានភស្តុតាងគាំទ្រ",
      evidenceQuality: "គុណភាព",
      evidenceReasonAndReferences: "មូលហេតុ និងឯកសារយោងប្រភព",
      evidenceRecordReview: "កត់ត្រាការពិនិត្យតារាងវាយតម្លៃ",
      evidenceCanonicalAssessment: "ការវាយតម្លៃភស្តុតាងផ្លូវការ",
      evidenceDocumentAssessment: "ការវាយតម្លៃឯកសារ",
      evidenceScoreAndReviewStatus: "ពិន្ទុភស្តុតាង និងស្ថានភាពពិនិត្យ",
      evidenceDocumentScore: "ពិន្ទុឯកសារ",
      evidencePercentageUnavailable: "មិនមានភាគរយ",
      evidenceReviewRequired: "ត្រូវការពិនិត្យ",
      evidenceLegacyAssessment: "ការវាយតម្លៃចាស់",
      evidencePossibleAfterReview:
        "អាចទទួលបានក្រោយពិនិត្យ៖ {{lower}}–{{upper}} ពិន្ទុ។",
      evidenceEstimatedVisaApprovalProbability:
        "ប្រូបាប៊ីលីតេប៉ាន់ស្មាននៃការអនុម័ត VISA",
      evidenceAssessmentOutOfDate: "ការវាយតម្លៃហួសសុពលភាពហើយ។",
      evidenceNoValidatedEstimate: "មិនមានការប៉ាន់ស្មានដែលបានផ្ទៀងផ្ទាត់ទេ។",
      evidenceModelVersion: "ម៉ូដែល {{version}}",
      evidenceItemsNeedReview: "ធាតុ {{count}} ត្រូវការពិនិត្យ",
      evidenceAssessmentGate: "លក្ខខណ្ឌវាយតម្លៃ",
      evidenceScoringBreakdown: "ការបែងចែកពិន្ទុ · តម្រូវការ {{count}}",
      evidenceRequirementsConfiguration: "ការកំណត់រចនាសម្ព័ន្ធតម្រូវការ",
      evidenceLegacySnapshot: "ទិន្នន័យថតចាស់",
      evidenceNormalizedScore: "ពិន្ទុភស្តុតាងដែលបានធ្វើឱ្យមានស្តង់ដារ",
      evidencePointsLedger: "បញ្ជីពិន្ទុភស្តុតាង",
      evidenceRequirement: "តម្រូវការ",
      evidenceMode: "របៀប",
      evidenceMaximum: "អតិបរមា",
      evidenceStatus: "ស្ថានភាព",
      evidenceRequired: "ចាំបាច់",
      evidenceOptional: "ជាជម្រើស",
      evidenceLegacy: "ចាស់",
      evidenceUnknown: "មិនស្គាល់",
      evidenceReviewQualityRubric: "ពិនិត្យតារាងវាយតម្លៃគុណភាព",
      evidenceExportAssessment: "នាំចេញការវាយតម្លៃ",
      evidenceExportFormat: "នាំចេញ {{format}}",
      evidenceRefreshAssessment:
        "ធ្វើបច្ចុប្បន្នភាពការវាយតម្លៃ និងការផ្ទៀងផ្ទាត់",
      evidenceRecalculateTitle:
        "គណនាឡើងវិញតាមការកំណត់បច្ចុប្បន្ននៃការគ្រប់គ្រងតម្រូវការ",
      evidenceRecalculateDescription:
        "សកម្មភាពនេះជំនួសទិន្នន័យថតតម្រូវការដែលបានរក្សាទុក កត់ត្រាក្នុងប្រវត្តិសវនកម្ម និងធ្វើឱ្យការព្យាករណ៍ពាក់ព័ន្ធអស់សុពលភាព។ ពាក្យស្នើសុំផ្សេងទៀតរក្សាទិន្នន័យថតដើមរបស់ពួកគេ។",
      evidenceRecalculationReason: "មូលហេតុនៃការគណនាឡើងវិញ",
      evidenceRecalculateAction: "គណនាឡើងវិញតាមតម្រូវការបច្ចុប្បន្ន",
      evidenceExportError:
        "មិនអាចនាំចេញការវាយតម្លៃដែលមានសិទ្ធិនេះបានទេ។ សូមធ្វើបច្ចុប្បន្នភាពហើយសាកល្បងម្តងទៀត។",
      verificationApplicantPhotoValidation: "ការផ្ទៀងផ្ទាត់រូបថតអ្នកដាក់ពាក្យ",
      verificationAutomated: "ការផ្ទៀងផ្ទាត់ស្វ័យប្រវត្តិ",
      verificationPhotoOcrNotUsed:
        "មិនប្រើភាពជឿជាក់ OCR សម្រាប់ការត្រួតពិនិត្យរូបថតទេ",
      verificationOcrConfidence: "ភាពជឿជាក់ OCR",
      verificationRisk: "ហានិភ័យ",
      verificationChecked: "បានត្រួតពិនិត្យ",
      verificationAuthenticityNotEstablished:
        "មិនទាន់បានបញ្ជាក់ភាពពិតប្រាកដទេ។",
      verificationPassedChecks: "ការត្រួតពិនិត្យដែលបានឆ្លង",
      verificationUnresolvedChecks: "ការត្រួតពិនិត្យមិនទាន់ដោះស្រាយ",
      verificationNone: "គ្មាន",
      bankSourceCategory_SALARY: "ប្រាក់ខែ",
      bankSourceCategory_BUSINESS_INCOME: "ចំណូលអាជីវកម្ម",
      bankSourceCategory_FAMILY_SUPPORT: "ជំនួយគ្រួសារ",
      bankSourceCategory_PERSONAL_SAVINGS: "ប្រាក់សន្សំផ្ទាល់ខ្លួន",
      bankSourceCategory_OTHER: "ផ្សេងៗ",
      bankSourceCategory_UNKNOWN: "ប្រភពមិនស្គាល់",
      bankAbaStatementReader: "កម្មវិធីអានរបាយការណ៍ ABA",
      bankLoadingStatementAnalysis: "កំពុងផ្ទុកការវិភាគរបាយការណ៍មូលដ្ឋាន…",
      bankStatementReview: "ការពិនិត្យរបាយការណ៍ធនាគារ",
      bankSourceReviews: "ការពិនិត្យប្រភព",
      bankFilterSourceReviewTransactions:
        "តម្រងប្រតិបត្តិការសម្រាប់ពិនិត្យប្រភព",
      bankSourceFilter_all: "ទាំងអស់",
      "bankSourceFilter_money-in": "ប្រាក់ចូល",
      "bankSourceFilter_money-out": "ប្រាក់ចេញ",
      bankSourceFilter_balance: "សមតុល្យ",
      verificationLabelVerified: "បានផ្ទៀងផ្ទាត់",
      verificationLabelRejected: "បានបដិសេធ",
      verificationLabelMissing: "ខ្វះ",
      verificationLabelUploaded: "បានផ្ទុកឡើង",
      verificationLabelPendingReview: "កំពុងរង់ចាំការពិនិត្យ",
      verificationLabelProcessing: "កំពុងដំណើរការ",
      verificationAdditionalDocument: "ឯកសារបន្ថែម",
      verificationApplicantLabel: "អ្នកដាក់ពាក្យ",
      verificationAccountHolder: "ម្ចាស់គណនី",
      verificationDocumentStatus: "ស្ថានភាពឯកសារ",
      verificationUploadedEvidenceOnly:
        "បានផ្ទុកឡើងជាភស្តុតាងប៉ុណ្ណោះ; មិនបានវិភាគមាតិកាឯកសារទេ។",
      verificationExtractedFields: "ទិន្នន័យដែលបានស្រង់ចេញ",
      verificationResultsTitle: "លទ្ធផលផ្ទៀងផ្ទាត់",
      applicationAssessmentTitle: "ការវាយតម្លៃពាក្យស្នើសុំ",
      verificationVisaTypeUnavailable: "មិនមានប្រភេទ VISA",
      verificationLoadingApplicantPhoto: "កំពុងផ្ទុករូបថតអ្នកដាក់ពាក្យ…",
      verificationPrintSavePdf: "បោះពុម្ព / រក្សាទុកជា PDF",
      verificationTotalDocuments: "ឯកសារសរុប",
      verificationDocumentsUploaded: "បានផ្ទុកឯកសារ {{count}}",
      verificationScoreTitle: "ពិន្ទុផ្ទៀងផ្ទាត់",
      verificationEvidenceCompleteness:
        "ភាពពេញលេញនៃភស្តុតាង · {{earned}} / {{maximum}} ពិន្ទុដែលបានកំណត់",
      verificationPendingReview: "កំពុងរង់ចាំការពិនិត្យ",
      verificationNeedsAttention: "ត្រូវការយកចិត្តទុកដាក់",
      verificationRejectedDocuments: "ឯកសារដែលត្រូវបានបដិសេធ",
      verificationPercentOfBankStatements: "{{percent}}% នៃរបាយការណ៍ធនាគារ",
      verificationBankStatementsOnly: "របាយការណ៍ធនាគារប៉ុណ្ណោះ",
      verificationSubmissionCompleteness: "ភាពពេញលេញនៃការដាក់ស្នើ",
      verificationRequiredSubmitted:
        "បានដាក់ស្នើចាំបាច់ {{submitted}}/{{total}}",
      verificationUploadCountOnlyDisclaimer:
        "រាប់តែការផ្ទុកឡើងប៉ុណ្ណោះ; លទ្ធផលផ្ទៀងផ្ទាត់ និងតម្រូវការដាច់ដោយឡែកពីគ្នា។",
      verificationRequirementUploadStatus: "ស្ថានភាពផ្ទុកឯកសារតាមតម្រូវការ",
      verificationRequirementUploadDescription:
        "ឯកសារធម្មតាត្រូវបានវាយតម្លៃតែតាមភាពពេញលេញនៃការផ្ទុកឡើង និងពិន្ទុតម្រូវការដែលបានកំណត់ប៉ុណ្ណោះ។",
      verificationDocument: "ឯកសារ",
      verificationUploadedFilename: "ឈ្មោះឯកសារដែលបានផ្ទុកឡើង",
      verificationConfiguredPoints: "ពិន្ទុដែលបានកំណត់",
      verificationEarnedPoints: "ពិន្ទុដែលទទួលបាន",
      verificationFilenameUnavailable: "មិនមានឈ្មោះឯកសារ",
      verificationNoApplicableRequirements:
        "មិនមានតម្រូវការឯកសារដែលអាចអនុវត្តបានទេ។",
      verificationDocumentReviewDetails:
        "ព័ត៌មានលម្អិតការផ្ទុកឯកសារ និងការពិនិត្យរបាយការណ៍ធនាគារ",
      verificationNoDocumentsUploaded: "មិនទាន់មានឯកសារដែលបានផ្ទុកឡើងទេ។",
      verificationLoadingDocument: "កំពុងផ្ទុកឯកសារ…",
      verificationClosePreview: "បិទការមើលជាមុន",
      verificationInvoiceAriaLabel: "វិក្កយបត្រសេវាកម្ម VISA",
      bankAbaStatementReview: "ភាពរឹងមាំនៃរបាយការណ៍ ABA និងការពិនិត្យប្រភព",
      bankSourceAmount: "ចំនួនទឹកប្រាក់ប្រភព {{number}}",
      bankVerificationAndSourceReview:
        "ការផ្ទៀងផ្ទាត់របាយការណ៍ធនាគារ និងការពិនិត្យប្រភពប្រតិបត្តិការ",
      bankStatementVerification: "ការផ្ទៀងផ្ទាត់របាយការណ៍ធនាគារ",
      bankPeriodScoreComponents: "ធាតុផ្សំពិន្ទុតាមរយៈពេល",
      bankConfirmedScore: "ពិន្ទុដែលបានបញ្ជាក់",
      bankSourceReviewResult: "លទ្ធផលការពិនិត្យប្រភព",
      bankSourceReviewStatus: "ប្រភព / ស្ថានភាពពិនិត្យ",
      bankNotQueuedForReview: "មិនមានក្នុងជួរពិនិត្យបុគ្គលិក",
      bankTransactionDescription: "ការពិពណ៌នាប្រតិបត្តិការ",
      bankOriginalAmount: "ចំនួនទឹកប្រាក់ដើម",
      bankReferenceNumber: "លេខយោង #",
      bankTransactionSearchPlaceholder: "កាលបរិច្ឆេទ ការពិពណ៌នា លេខយោង",
      bankAbaTransactions: "ប្រតិបត្តិការ ABA",
      bankDate: "កាលបរិច្ឆេទ",
      bankDescription: "ការពិពណ៌នា",
      bankMoneyIn: "ប្រាក់ចូល",
      bankMoneyOut: "ប្រាក់ចេញ",
      bankPostedBalance: "សមតុល្យក្រោយកត់ត្រា",
      bankFlags: "សញ្ញាសម្គាល់",
      bankSource: "ប្រភព",
      bankPreviousTransactionPage: "ទំព័រប្រតិបត្តិការមុន",
      bankNextTransactionPage: "ទំព័រប្រតិបត្តិការបន្ទាប់",
      bankPreviousSourceReviewPage: "ទំព័រពិនិត្យប្រភពមុន",
      bankNextSourceReviewPage: "ទំព័រពិនិត្យប្រភពបន្ទាប់",
      bankNoMatchingTransactions: "មិនមានប្រតិបត្តិការដែលត្រូវគ្នាទេ។",
      bankFinancialChecks: "ការត្រួតពិនិត្យហិរញ្ញវត្ថុរបាយការណ៍ធនាគារ",
      bankPendingReview: "កំពុងរង់ចាំការពិនិត្យ",
      bankAuthenticityNotConfirmed: "ភាពពិតប្រាកដមិនទាន់បានបញ្ជាក់ទេ",
      bankCurrentCalculatedScore: "ពិន្ទុដែលបានគណនាបច្ចុប្បន្ន",
      bankRequirementContribution: "ចំណែកពិន្ទុតាមតម្រូវការ",
      bankConfirmedApplicationPoints: "ពិន្ទុពាក្យស្នើសុំដែលបានបញ្ជាក់",
      bankNotYetEarned: "មិនទាន់ទទួលបាន",
      bankNotYetConfirmed: "មិនទាន់បានបញ្ជាក់",
      bankHideDetails: "លាក់ព័ត៌មានលម្អិត",
      bankViewDetailedAnalysis: "មើលការវិភាគលម្អិត",
      bankPartialScore: "ពិន្ទុមួយផ្នែក",
      bankPartialScoreExplanation:
        "ក្នុងចំណោមពិន្ទុធាតុផ្សំ {{maximum}} អាចគណនាបានដោយមានភស្តុតាង។ ធាតុដែលមិនមានទិន្នន័យនៅតែរង់ចាំ ហើយមិនត្រូវបានកំណត់ជាសូន្យទេ។",
      bankEvidenceDetails: "ព័ត៌មានលម្អិតភស្តុតាង",
      bankAssessment: "ការវាយតម្លៃធនាគារ",
      bankHumanReviewRequired: "ត្រូវការការពិនិត្យដោយមនុស្ស។",
      bankBalanceReconciliation: "ការផ្ទៀងផ្ទាត់សមតុល្យ",
      bankPendingReviews: "ការពិនិត្យដែលកំពុងរង់ចាំ",
      bankSourceReviewDescription:
        "ការពិនិត្យប្រភពដាច់ដោយឡែកពីការវាយតម្លៃហិរញ្ញវត្ថុ និងការផ្ទៀងផ្ទាត់ភាពពិតប្រាកដ។ ប្រភពដែលមិនបានផ្ទៀងផ្ទាត់មិនមែនជាការរកឃើញការក្លែងបន្លំទេ។",
      bankNoSourceReviews:
        "បច្ចុប្បន្នមិនមានប្រតិបត្តិការដែលត្រូវការពិនិត្យប្រភពដោយបុគ្គលិកទេ។",
      bankConfirmSource: "បញ្ជាក់ប្រភព",
      bankSourceUnverified: "ប្រភពមិនបានផ្ទៀងផ្ទាត់",
      bankTransaction: "ប្រតិបត្តិការ",
      bankSourceReviewTransactions: "ប្រតិបត្តិការពិនិត្យប្រភព",
      bankTransactionFlags: "សញ្ញាសម្គាល់ប្រតិបត្តិការ",
      bankTransactionDate: "កាលបរិច្ឆេទប្រតិបត្តិការ",
      bankUsdEquivalent: "តម្លៃស្មើ USD",
      bankSourceCategoryLabel: "ប្រភេទប្រភព",
      bankStaffReviewNote: "កំណត់ចំណាំពិនិត្យដោយបុគ្គលិក",
      bankSourceReviewPagination: "ការបែងចែកទំព័រពិនិត្យប្រភព",
      bankCarriedForwardClose: "សមតុល្យបិទដែលបានផ្ទេរមក",
      bankOpeningBalancePageOne: "សមតុល្យដើម · ទំព័រ ១",
      bankInformationalFlags: "សញ្ញាសម្គាល់ព័ត៌មាន",
      bankSelectSourceCategory: "ជ្រើសរើសប្រភេទប្រភពប្រាក់",
      bankReviewNotePlaceholder: "បញ្ចូលកំណត់ចំណាំ ឬភស្តុតាងដែលបានពិនិត្យ…",
      bankMonth: "ខែ",
      bankCredits: "ប្រាក់ចូល",
      bankDebits: "ប្រាក់ចេញ",
      bankTransactions: "ប្រតិបត្តិការ",
      bankClosingBalance: "សមតុល្យបិទ",
      bankEvidenceStatus: "ស្ថានភាពភស្តុតាង",
      bankAccountHolderEvidence: "ភស្តុតាងម្ចាស់គណនី",
      bankSourceOfFunds: "ប្រភពប្រាក់",
      bankReviewFlags: "សញ្ញាសម្គាល់ការពិនិត្យ",
      bankSearchTransactions: "ស្វែងរកប្រតិបត្តិការ",
      bankFromDate: "ចាប់ពីកាលបរិច្ឆេទ",
      bankToDate: "ដល់កាលបរិច្ឆេទ",
      bankAllDirections: "គ្រប់ទិសដៅ",
      bankDebit: "ឥណពន្ធ",
      bankCredit: "ឥណទាន",
      bankBalance: "សមតុល្យ",
      bankCurrency: "រូបិយប័ណ្ណ",
      bankPage: "ទំព័រ",
      bankStatus: "ស្ថានភាព",
      bankEvidence: "ភស្តុតាង",
      bankReviewPagination:
        "បង្ហាញ {{start}}–{{end}} ក្នុងចំណោម {{filtered}} ប្រតិបត្តិការដែលត្រូវគ្នា · សរុប {{total}}",
      bankPageOf: "ទំព័រ {{current}} ក្នុងចំណោម {{total}}",
      settingsWorkspaceControlCenter: "មជ្ឈមណ្ឌលគ្រប់គ្រងកន្លែងធ្វើការ",
      settingsHeaderDescription:
        "គ្រប់គ្រងកន្លែងធ្វើការរបស់ភ្នាក់ងារ គណនី និងចំណូលចិត្តប្រព័ន្ធរបស់អ្នក។",
      settingsAgencyWorkspace: "កន្លែងធ្វើការភ្នាក់ងារ",
      settingsSectionsAria: "ផ្នែកការកំណត់",
      settingsNavCaption: "ការកំណត់",
      settingsNeedAssistance: "ត្រូវការជំនួយមែនទេ?",
      settingsContactAdmin:
        "សូមទាក់ទងអ្នកគ្រប់គ្រងកន្លែងធ្វើការរបស់អ្នក ប្រសិនបើត្រូវការជំនួយអំពីសិទ្ធិចូលប្រើ ឬការកំណត់ប្រព័ន្ធ។",
      settingsWorkspace: "កន្លែងធ្វើការ",
      settingsAdministrator: "អ្នកគ្រប់គ្រងប្រព័ន្ធ",
      settingsStaffAccess: "សិទ្ធិចូលប្រើរបស់បុគ្គលិក",
      settingsPersonalSettings: "ការកំណត់ផ្ទាល់ខ្លួន",
      settingsLoading: "កំពុងផ្ទុកការកំណត់ដែលបានរក្សាទុក…",
      settingsGeneral: "ទូទៅ",
      settingsAgencyProfile: "ព័ត៌មានភ្នាក់ងារ",
      settingsAccountProfile: "គណនី និងប្រវត្តិរូប",
      settingsUsersPermissions: "អ្នកប្រើប្រាស់ និងសិទ្ធិ",
      settingsSecurity: "សុវត្ថិភាព",
      settingsNotifications: "ការជូនដំណឹង",
      settingsAppearancePreferences: "រូបរាង និងចំណូលចិត្ត",
      settingsSystemConfiguration: "ការកំណត់រចនាសម្ព័ន្ធប្រព័ន្ធ",
      settingsDataBackup: "ទិន្នន័យ និងការបម្រុងទុក",
      settingsActivityLogs: "កំណត់ហេតុសកម្មភាព",
      settingsWorkspaceDefaults: "ការកំណត់លំនាំដើមរបស់កន្លែងធ្វើការ",
      settingsWorkspaceDefaultsDescription:
        "កំណត់ឈ្មោះ និងភាសាលំនាំដើមសម្រាប់កន្លែងធ្វើការនេះ។",
      settingsApplicationName: "ឈ្មោះកម្មវិធី",
      settingsAppNamePlaceholder: "ប្រព័ន្ធព្យាករណ៍ GLOBAL EAGLE VISA",
      settingsApplicationNameHint:
        "បង្ហាញនៅក្នុងចំណងជើងកន្លែងធ្វើការ និងឯកសារនាំចេញដែលបានបង្កើត។",
      settingsDefaultLanguage: "ភាសាលំនាំដើម",
      settingsDefaultLanguageHint:
        "ប្រើសម្រាប់គណនីដែលមិនទាន់មានភាសាផ្ទាល់ខ្លួនដែលបានរក្សាទុក។ គណនីដែលមានរួចនៅតែប្រើភាសាដែលបានជ្រើស។ សូមប្រើបញ្ជីភាសានៅ Header ដើម្បីប្ដូរភាសាគណនីរបស់អ្នក។",
      settingsDefaultDateFormat: "ទម្រង់កាលបរិច្ឆេទលំនាំដើម",
      settingsTimeZone: "តំបន់ពេលវេលា",
      settingsResetToDefaults: "កំណត់ត្រឡប់ទៅតម្លៃលំនាំដើម",
      settingsSaveChanges: "រក្សាទុកការផ្លាស់ប្តូរ",
      settingsSaving: "កំពុងរក្សាទុក…",
      settingsResetConfirm: "កំណត់ការកំណត់ទូទៅត្រឡប់ទៅតម្លៃលំនាំដើមមែនទេ?",
      settingsGeneralSaved: "បានរក្សាទុកការកំណត់ទូទៅ។",
      settingsAgencySaved: "បានរក្សាទុកព័ត៌មានភ្នាក់ងារ។",
      settingsGeneralReset: "បានកំណត់ការកំណត់ទូទៅឡើងវិញ។",
      settingsAgencyInformation: "ព័ត៌មានភ្នាក់ងារ",
      settingsAgencyInformationDescription:
        "រក្សាទុកព័ត៌មានទំនាក់ទំនងផ្លូវការ និងអត្តសញ្ញាណម៉ាកដែលបង្ហាញនៅទូទាំងកន្លែងធ្វើការ។",
      settingsAgencyLogo: "ឡូហ្គោភ្នាក់ងារ",
      settingsImageLimit: "PNG, JPEG ឬ WebP · ទំហំមិនលើស 2 MB",
      settingsUploadLogo: "ផ្ទុកឡូហ្គោឡើង",
      settingsAgencyName: "ឈ្មោះភ្នាក់ងារ",
      settingsOfficialEmail: "អ៊ីមែលផ្លូវការ",
      settingsBusinessPhone: "លេខទូរស័ព្ទអាជីវកម្ម",
      settingsWebsite: "គេហទំព័រ",
      settingsBusinessAddress: "អាសយដ្ឋានអាជីវកម្ម",
      settingsBusinessDescription: "ការពិពណ៌នាអំពីអាជីវកម្ម",
      settingsOfficialAgencyNamePlaceholder: "ឈ្មោះភ្នាក់ងារផ្លូវការ",
      settingsAddressPlaceholder: "ផ្លូវ ទីក្រុង ប្រទេស",
      settingsAgencyDescriptionPlaceholder: "ការពិពណ៌នាខ្លីអំពីភ្នាក់ងារ",
      settingsAgencyChangesNote:
        "ការផ្លាស់ប្តូរត្រូវបានរក្សាទុកក្នុងព័ត៌មានភ្នាក់ងាររួម។",
      settingsYourProfile: "ប្រវត្តិរូបរបស់អ្នក",
      settingsYourProfileDescription:
        "ធ្វើបច្ចុប្បន្នភាពព័ត៌មានគណនីដែលបង្ហាញដល់ក្រុមការងាររបស់អ្នក។",
      settingsProfilePicture: "រូបភាពប្រវត្តិរូប",
      settingsUploadPicture: "ផ្ទុករូបភាពឡើង",
      settingsFullName: "នាមត្រកូល និងនាមខ្លួន",
      settingsEmailAddress: "អាសយដ្ឋានអ៊ីមែល",
      settingsPhoneNumber: "លេខទូរស័ព្ទ",
      settingsSecuritySeparate:
        "ការផ្លាស់ប្តូរពាក្យសម្ងាត់ត្រូវបានគ្រប់គ្រងដាច់ដោយឡែកនៅក្នុងផ្នែកសុវត្ថិភាព។",
      settingsUserManagement: "ការគ្រប់គ្រងអ្នកប្រើប្រាស់",
      settingsUserManagementDescription:
        "គ្រប់គ្រងគណនី តួនាទី និងស្ថានភាពគណនីរបស់កន្លែងធ្វើការនៅក្នុងបញ្ជីអ្នកប្រើប្រាស់ដែលមានស្រាប់។",
      settingsUsersPermissionsTitle: "អ្នកប្រើប្រាស់ និងសិទ្ធិ",
      settingsUserManagementDescriptionDetails:
        "ការកំណត់តួនាទី និងការបើកដំណើរការគណនីត្រូវបានគ្រប់គ្រងនៅក្នុងការគ្រប់គ្រងអ្នកប្រើប្រាស់។ តួនាទីដែលមានអាស្រ័យលើគំរូសិទ្ធិដែលមានស្រាប់របស់កម្មវិធីនេះ។",
      settingsConnectedUserDirectory:
        "បានភ្ជាប់ទៅបញ្ជីអ្នកប្រើប្រាស់ដែលមានស្រាប់",
      settingsOpenUserManagement: "បើកការគ្រប់គ្រងអ្នកប្រើប្រាស់",
      settingsWorkspaceRoles: "កន្លែងធ្វើការនេះគាំទ្រតួនាទី Admin និង Staff។",
      settingsAccountSecurity: "សុវត្ថិភាពគណនី",
      settingsAccountSecurityDescription:
        "ផ្លាស់ប្តូរពាក្យសម្ងាត់ និងពិនិត្យសមត្ថភាពសុវត្ថិភាពដែលមាននាពេលបច្ចុប្បន្ន។",
      settingsChangePassword: "ផ្លាស់ប្តូរពាក្យសម្ងាត់",
      settingsCurrentPassword: "ពាក្យសម្ងាត់បច្ចុប្បន្ន",
      settingsNewPassword: "ពាក្យសម្ងាត់ថ្មី",
      settingsPasswordHint:
        "ប្រើយ៉ាងតិច 8 តួអក្សរ។ ពាក្យសម្ងាត់របស់អ្នកមិនត្រូវបានបញ្ជូនត្រឡប់មកវិញតាម API ទេ។",
      settingsSessionsNotRevoked:
        "សម័យ bearer ដែលមានស្រាប់មិនត្រូវបានលុបចោលទេ នៅពេលផ្លាស់ប្តូរពាក្យសម្ងាត់។",
      settingsPasswordHashing: "ការធ្វើ hash ពាក្យសម្ងាត់",
      settingsBcryptHashes:
        "ពាក្យសម្ងាត់ត្រូវបានរក្សាទុកជាតម្លៃ hash របស់ bcrypt។",
      settingsEnabled: "បានបើក",
      settingsTwoFactor: "ការផ្ទៀងផ្ទាត់ពីរជំហាន",
      settingsNoTwoFactorProvider:
        "មិនទាន់បានកំណត់អ្នកផ្តល់សេវា 2FA សម្រាប់កម្មវិធីនេះទេ។",
      settingsActiveSessionManagement: "ការគ្រប់គ្រងសម័យសកម្ម",
      settingsStatelessJwt:
        "ការផ្ទៀងផ្ទាត់ប្រើ JWT ដែលគ្មានស្ថានភាព ដោយមិនមានកន្លែងរក្សាទុកសម្រាប់ដកហូតសម័យទេ។",
      settingsNotAvailable: "មិនមានទេ",
      settingsNotificationPreferences: "ចំណូលចិត្តការជូនដំណឹង",
      settingsNotificationPreferencesDescription:
        "ជ្រើសរើសប្រភេទការជូនដំណឹងក្នុងកម្មវិធីដែលអ្នកចង់បើកសម្រាប់គណនីរបស់អ្នក។",
      settingsNotificationAvailability:
        "ចំណូលចិត្តត្រូវបានរក្សាទុកក្នុងគណនីរបស់អ្នក។ កម្មវិធីនេះមិនមានអ្នកផ្តល់សេវាអ៊ីមែល ឬប្រអប់សារជូនដំណឹងក្នុងកម្មវិធីទេ ដូច្នេះប៊ូតុងបិទបើកមិនទាន់អាចផ្ញើ ឬបិទការជូនដំណឹងបានឡើយ។",
      settingsAccountLevelPreferences: "ទាំងនេះជាចំណូលចិត្តកម្រិតគណនី។",
      settingsNewVisaApplications: "ពាក្យសុំ VISA ថ្មី",
      settingsNewVisaApplicationsDescription: "មានការដាក់ស្នើពាក្យសុំថ្មី។",
      settingsNewDocumentUploads: "ការផ្ទុកឯកសារថ្មី",
      settingsNewDocumentUploadsDescription:
        "មានឯកសារថ្មីត្រូវបានបន្ថែមទៅក្នុងពាក្យសុំ។",
      settingsVerificationCompleted: "ការផ្ទៀងផ្ទាត់បានបញ្ចប់",
      settingsVerificationCompletedDescription:
        "ការផ្ទៀងផ្ទាត់ឯកសារមួយបានបញ្ចប់។",
      settingsApplicationStatusChanges: "ការផ្លាស់ប្តូរស្ថានភាពពាក្យសុំ",
      settingsApplicationStatusChangesDescription:
        "ស្ថានភាពពាក្យសុំមួយបានផ្លាស់ប្តូរ។",
      settingsVerificationFailures: "ការផ្ទៀងផ្ទាត់បរាជ័យ",
      settingsVerificationFailuresDescription:
        "ការផ្ទៀងផ្ទាត់មួយត្រូវការការយកចិត្តទុកដាក់ពីបុគ្គលិក។",
      settingsSystemAlerts: "ការជូនដំណឹងប្រព័ន្ធ",
      settingsSystemAlertsDescription:
        "ការជូនដំណឹងសំខាន់ៗអំពីសេវាកម្មកន្លែងធ្វើការ។",
      settingsAppearanceDescription:
        "កំណត់រូបរាងកន្លែងធ្វើការសម្រាប់គណនីរបស់អ្នក។",
      settingsLanguage: "ភាសា",
      settingsTheme: "រូបរាង",
      settingsLight: "ភ្លឺ",
      settingsDark: "ងងឹត",
      settingsDarkWorkspace: "កន្លែងធ្វើការរូបរាងងងឹត",
      settingsLightWorkspace: "កន្លែងធ្វើការរូបរាងភ្លឺ",
      settingsThemeImmediate:
        "រូបរាងផ្លាស់ប្តូរភ្លាមៗ ហើយត្រូវបានរក្សាទុកក្នុងគណនីរបស់អ្នក។",
      settingsLanguageThemeSaved:
        "ភាសា និងរូបរាងនឹងត្រូវបានធ្វើបច្ចុប្បន្នភាពទូទាំងកន្លែងធ្វើការ នៅពេលរក្សាទុក។",
      settingsSystemDescription:
        "ទិដ្ឋភាពផ្ទាល់ដែលអាចអានបានតែប៉ុណ្ណោះ អំពីសេវាកម្មមូលដ្ឋានដែលបានកំណត់ និងកម្រិតផ្ទុកឡើង។",
      settingsSystemLoadFailed: "មិនអាចផ្ទុកការកំណត់រចនាសម្ព័ន្ធប្រព័ន្ធបានទេ។",
      settingsDatabase: "មូលដ្ឋានទិន្នន័យ",
      settingsOcrService: "សេវាកម្ម OCR",
      settingsLocalOcr: "OCR មូលដ្ឋាន",
      settingsLocalOcrService: "សេវាកម្ម OCR មូលដ្ឋាន",
      settingsVerification: "ការផ្ទៀងផ្ទាត់",
      settingsRequirementsBased: "ផ្អែកលើតម្រូវការ",
      settingsOcrUploadConfiguration: "ការកំណត់ OCR និងការផ្ទុកឡើង",
      settingsOcrProvider: "អ្នកផ្តល់សេវា OCR",
      settingsOcrLanguages: "ភាសា OCR",
      settingsMaximumUploadSize: "ទំហំផ្ទុកឡើងអតិបរមា",
      settingsProcessingTimeout: "រយៈពេលអនុញ្ញាតសម្រាប់ដំណើរការ",
      settingsSeconds: "{{count}} វិនាទី",
      settingsPdfPageLimit: "ចំនួនទំព័រ PDF អតិបរមា",
      settingsNoGlobalLimit: "មិនបានរាយការណ៍អំពីកម្រិតកំណត់សកលទេ",
      settingsAllowedTypes: "ប្រភេទឯកសារដែលអនុញ្ញាត",
      settingsNotReported: "មិនបានរាយការណ៍",
      settingsReadOnlyConfiguration:
        "ការកំណត់ OCR និងការផ្ទៀងផ្ទាត់អាចអានបានតែប៉ុណ្ណោះនៅទីនេះ។ ដំណើរការ PaddleOCR + Tesseract មូលដ្ឋាន និងការគ្រប់គ្រងតម្រូវការនៅតែជាប្រភពទិន្នន័យផ្លូវការ។ មិនមាន OCR លើ cloud ឬការកំណត់ពិន្ទុជំនួសទេ។",
      settingsDataBackupDescription:
        "បង្កើតច្បាប់ចម្លងបម្រុងទុក MongoDB ដែលបានផ្ទៀងផ្ទាត់ ឬនាំចេញច្បាប់ចម្លងទិន្នន័យពាក្យសុំ។",
      settingsMongoConnection: "ការតភ្ជាប់ MongoDB",
      settingsCredentialsHidden:
        "ខ្សែតភ្ជាប់ និងព័ត៌មានសម្ងាត់មិនត្រូវបានបង្ហាញទេ។",
      settingsCreateDatabaseBackup:
        "បង្កើតច្បាប់ចម្លងបម្រុងទុកមូលដ្ឋានទិន្នន័យ",
      settingsBackupDescription:
        "រក្សាទុកបណ្ដុំ MongoDB បច្ចុប្បន្នទៅក្នុងទីតាំងបម្រុងទុកមូលដ្ឋានដែលមានការការពារ។",
      settingsWorking: "កំពុងដំណើរការ…",
      settingsCreateBackup: "បង្កើតច្បាប់ចម្លងបម្រុងទុក",
      settingsExportApplicationData: "នាំចេញទិន្នន័យពាក្យសុំ",
      settingsExportDescription:
        "ទាញយកបណ្ណសារ ZIP នៃបណ្ដុំទិន្នន័យពាក្យសុំបច្ចុប្បន្ន។",
      settingsExportData: "នាំចេញទិន្នន័យ",
      settingsBackupHistory: "ប្រវត្តិការបម្រុងទុក",
      settingsLastSuccessfulBackup: "ការបម្រុងទុកជោគជ័យចុងក្រោយ៖ {{date}}",
      settingsUnavailable: "មិនអាចប្រើបាន",
      settingsNoSuccessfulBackups: "មិនទាន់មានកំណត់ត្រាការបម្រុងទុកជោគជ័យទេ។",
      settingsCompleted: "បានបញ្ចប់",
      settingsRecords: "កំណត់ត្រា",
      settingsStatus: "ស្ថានភាព",
      settingsDownload: "ទាញយក",
      settingsBackupPrivacy:
        "ច្បាប់ចម្លងបម្រុងទុកជារូបភាព snapshot តាមទិន្នន័យ ដែលរក្សាទុកក្នុងឧបករណ៍ផ្ទុកមូលដ្ឋានឯកជនរបស់ម៉ាស៊ីនមេនេះ មិនមែនជាច្បាប់ចម្លងសង្គ្រោះគ្រោះមហន្តរាយនៅទីតាំងផ្សេងទេ។ សូមការពារ និងចម្លងទិន្នន័យនេះទៅកន្លែងផ្សេងដោយឡែក។",
      settingsActivityDescriptionAdmin:
        "ការកំណត់ដែលបានកត់ត្រា និងការផ្លាស់ប្តូរសិទ្ធិពីកំណត់ហេតុសវនកម្មកម្មវិធី។",
      settingsActivityDescriptionPersonal:
        "ការកំណត់ និងការផ្លាស់ប្តូរគណនីរបស់អ្នកដែលបានកត់ត្រា។",
      settingsNoActivity: "មិនទាន់មានកំណត់ត្រាសកម្មភាពទេ។",
      settingsActivitySearchPlaceholder: "ស្វែងរកតាមឈ្មោះ ឬអ៊ីមែល",
      settingsActivitySearching: "កំពុងផ្ទុក…",
      settingsActivityCount: "{{count}} សកម្មភាព",
      settingsActivityLast: "ចុងក្រោយ៖",
      settingsActivityView: "មើល",
      settingsActivityBack: "ត្រឡប់ទៅបញ្ជីអ្នកប្រើ",
      settingsActivityUserPagination:
        "អ្នកប្រើ {{count}} នាក់ · ទំព័រ {{page}} ក្នុង {{pages}}",
      settingsActivityPrevious: "មុន",
      settingsActivityNext: "បន្ទាប់",
      settingsNoActivityUsers: "រកមិនឃើញអ្នកប្រើដែលមានសកម្មភាពទេ។",
      settingsActivityLoadMore: "បង្ហាញសកម្មភាពបន្ថែម",
      settingsUser: "អ្នកប្រើប្រាស់",
      settingsAction: "សកម្មភាព",
      settingsModule: "ផ្នែកប្រព័ន្ធ",
      settingsDateTime: "កាលបរិច្ឆេទ និងម៉ោង",
      settingsResult: "លទ្ធផល",
      settingsAuditHistoryNote:
        "បង្ហាញតែព្រឹត្តិការណ៍ដែលបានកត់ត្រាបន្ទាប់ពីបើកការកត់ត្រាសវនកម្មប៉ុណ្ណោះ។ ប្រវត្តិចាស់មិនត្រូវបានបង្កើតឡើងវិញទេ។",
      settingsPreferenceSavedTheme: "បានរក្សាទុកចំណូលចិត្តរូបរាង។",
      settingsPreferenceSavedLanguage: "បានរក្សាទុកចំណូលចិត្តភាសា។",
      settingsPreferencesSaved: "បានរក្សាទុកចំណូលចិត្តរបស់អ្នក។",
      settingsProfileUpdated: "បានធ្វើបច្ចុប្បន្នភាពប្រវត្តិរូបរបស់អ្នក។",
      settingsPasswordChanged: "បានផ្លាស់ប្តូរពាក្យសម្ងាត់។",
      settingsBackupCompleted:
        "បានបញ្ចប់ការបម្រុងទុក៖ បានរក្សាទុកកំណត់ត្រា {{count}}។",
      settingsDownloadReady: "ឯកសាររបស់អ្នករួចរាល់សម្រាប់ទាញយក។",
      settingsErrorPreferencesLoad: "មិនអាចផ្ទុកចំណូលចិត្តបានទេ។",
      settingsErrorActivityLoad: "មិនអាចផ្ទុកសកម្មភាពបានទេ។",
      settingsErrorAgencyLoad: "មិនអាចផ្ទុកការកំណត់ភ្នាក់ងារបានទេ។",
      settingsErrorSystemLoad: "មិនអាចផ្ទុកស្ថានភាពប្រព័ន្ធបានទេ។",
      settingsErrorBackupsLoad: "មិនអាចផ្ទុកប្រវត្តិការបម្រុងទុកបានទេ។",
      settingsErrorPreferenceSave: "មិនអាចរក្សាទុកចំណូលចិត្តបានទេ។",
      settingsErrorSettingsSave: "មិនអាចរក្សាទុកការកំណត់បានទេ។",
      settingsErrorSettingsReset: "មិនអាចកំណត់ការកំណត់ឡើងវិញបានទេ។",
      settingsErrorPreferencesSave: "មិនអាចរក្សាទុកចំណូលចិត្តបានទេ។",
      settingsErrorProfileSave: "មិនអាចរក្សាទុកប្រវត្តិរូបបានទេ។",
      settingsErrorPasswordChange: "មិនអាចផ្លាស់ប្តូរពាក្យសម្ងាត់បានទេ។",
      settingsErrorBackup: "មិនអាចបញ្ចប់ការបម្រុងទុកបានទេ។",
      settingsErrorDownload: "មិនអាចបង្កើតឯកសារទាញយកបានទេ។",
      settingsErrorImageFormat: "សូមជ្រើសរើសរូបភាព PNG, JPEG ឬ WebP។",
      settingsErrorImageSize: "រូបភាពត្រូវតែមានទំហំតូចជាង 2 MB។",
      settingsErrorImageRead: "មិនអាចអានរូបភាពដែលបានជ្រើសរើសបានទេ។",
      settingsErrorImageInvalid: "ទិន្នន័យរូបភាពមិនត្រឹមត្រូវទេ។",
      settingsErrorImageContent:
        "មាតិកានៃរូបភាពមិនត្រូវនឹងប្រភេទឯកសាររបស់វាទេ។",
      settingsErrorLanguage: "ភាសាត្រូវតែជា en ឬ kh។",
      settingsErrorDateFormat: "ទម្រង់កាលបរិច្ឆេទមិនត្រូវបានគាំទ្រទេ។",
      settingsErrorTimeZone: "មិនស្គាល់តំបន់ពេលវេលាទេ។",
      settingsErrorPhone: "សូមបញ្ចូលលេខទូរស័ព្ទដែលត្រឹមត្រូវ។",
      settingsErrorEmail: "សូមបញ្ចូលអាសយដ្ឋានអ៊ីមែលដែលត្រឹមត្រូវ។",
      settingsErrorWebsite: "គេហទំព័រត្រូវចាប់ផ្តើមដោយ http:// ឬ https://។",
      settingsErrorTheme: "រូបរាងត្រូវតែជា light ឬ dark។",
      settingsErrorUnavailable: "មិនអាចប្រើការកំណត់បានទេ។",
      settingsErrorNoSettings: "មិនបានផ្តល់ការកំណត់ទេ។",
      settingsErrorGeneralReset: "មិនអាចកំណត់ការកំណត់ទូទៅឡើងវិញបានទេ។",
      settingsErrorUserNotFound: "រកមិនឃើញអ្នកប្រើប្រាស់ទេ។",
      settingsErrorNoProfileFields: "មិនបានផ្តល់វាលប្រវត្តិរូបទេ។",
      settingsErrorNameEmpty: "ឈ្មោះមិនអាចទទេបានទេ។",
      settingsErrorEmailInUse: "អាសយដ្ឋានអ៊ីមែលនេះកំពុងត្រូវបានប្រើប្រាស់។",
      settingsErrorCurrentPassword: "ពាក្យសម្ងាត់បច្ចុប្បន្នមិនត្រឹមត្រូវទេ។",
      settingsErrorChooseDifferentPassword: "សូមជ្រើសរើសពាក្យសម្ងាត់ផ្សេង។",
      settingsErrorDatabaseBackup: "ការបម្រុងទុកមូលដ្ឋានទិន្នន័យបានបរាជ័យ។",
      settingsErrorBackupHistory: "មិនអាចទាញយកប្រវត្តិការបម្រុងទុកបានទេ។",
      settingsErrorBackupUnavailable: "មិនអាចប្រើច្បាប់ចម្លងបម្រុងទុកនេះបានទេ។",
      settingsErrorBackupNotFound: "រកមិនឃើញច្បាប់ចម្លងបម្រុងទុកទេ។",
      settingsErrorBackupFileNotFound: "រកមិនឃើញឯកសារបម្រុងទុកទេ។",
      settingsErrorExport: "ការនាំចេញទិន្នន័យកម្មវិធីបានបរាជ័យ។",
      settingsErrorActivityHistory: "មិនអាចទាញយកប្រវត្តិសកម្មភាពបានទេ។",
      settingsErrorNetwork:
        "មិនអាចភ្ជាប់ទៅម៉ាស៊ីនមេបានទេ។ សូមពិនិត្យការតភ្ជាប់ ហើយព្យាយាមម្តងទៀត។",
      settingsStatusConnected: "បានភ្ជាប់",
      settingsStatusDisconnected: "បានផ្តាច់",
      settingsStatusHealthy: "ដំណើរការល្អ",
      settingsStatusConfigured: "បានកំណត់រចនាសម្ព័ន្ធ",
      settingsStatusUnavailable: "មិនអាចប្រើបាន",
      settingsStatusSuccess: "ជោគជ័យ",
      settingsStatusCompleted: "បានបញ្ចប់",
      settingsStatusFailed: "បរាជ័យ",
      settingsStatusInProgress: "កំពុងដំណើរការ",
      settingsTimezonePhnomPenh: "អាស៊ី / ភ្នំពេញ",
      settingsTimezoneBangkok: "អាស៊ី / បាងកក",
      settingsTimezoneSingapore: "អាស៊ី / សិង្ហបុរី",
      settingsTimezoneNewYork: "អាមេរិក / ញូវយ៉ក",
      visaReadinessAnalysis: "ការវិភាគភាពត្រៀមរួចរាល់ឯកសារពាក្យសុំ VISA",
      readinessScoreDisclaimer:
        "ពិន្ទុនេះវាស់តែភាពត្រៀមរួចរាល់នៃឯកសារប៉ុណ្ណោះ។ វាមិនព្យាករណ៍ ឬធានាអំពីការសម្រេចចិត្តលើពាក្យសុំ VISA ទេ។",
      documentReadinessScore: "ពិន្ទុភាពត្រៀមរួចរាល់ឯកសារ",
      runAnalysisToCalculateReadiness: "ដំណើរការវិភាគដើម្បីគណនាភាពត្រៀមរួចរាល់",
      noAnalysisResultsForApplication:
        "មិនទាន់មានលទ្ធផលវិភាគសម្រាប់ពាក្យសុំនេះទេ។",
      analysisRecommendations: "អនុសាសន៍",
      analyzing: "កំពុងវិភាគ…",
      justificationNotApplicable: "មូលហេតុប្រសិនបើមិនអនុវត្ត",
      checkingSession: "កំពុងពិនិត្យសម័យ…",
      closeNavigation: "បិទការរុករក",
      primaryNavigation: "ការរុករកចម្បង",
      verificationAnalysisFailed: "មិនអាចដំណើរការវិភាគឯកសារបានទេ។",
      applicationStatusSubmitted: "បានដាក់ស្នើ",
      documentVerificationProgress: "វឌ្ឍនភាពនៃការផ្ទៀងផ្ទាត់ឯកសារ",
      additionalDocuments: "ឯកសារបន្ថែម",
      additionalDocumentsDescription:
        "បន្ថែមឯកសារគាំទ្រដែលមិនមានក្នុងបញ្ជីខាងលើ។",
      addDocument: "បន្ថែមឯកសារ",
      documentName: "ឈ្មោះឯកសារ",
      enterDocumentName: "បញ្ចូលឈ្មោះឯកសារ",
      uploadFile: "ផ្ទុកឯកសារឡើង",
      dragDropFilesPrompt: "អូស និងទម្លាក់ឯកសារនៅទីនេះ ឬជ្រើសរើសឯកសារ។",
      noFilesUploadedYet: "មិនទាន់មានឯកសារដែលបានផ្ទុកឡើងទេ។",
      stepNumber: "ជំហាន {{number}}",
      additionalApplicantInformation: "ព័ត៌មានបន្ថែមរបស់អ្នកដាក់ពាក្យ",
      selectAnOption: "ជ្រើសរើសជម្រើសមួយ",
      overallDocumentProgress: "វឌ្ឍនភាពឯកសារសរុប",
      employmentType: "ប្រភេទការងារ",
      selectEmploymentTypes: "ជ្រើសរើសប្រភេទការងារទាំងអស់ដែលអនុវត្តចំពោះអ្នក។",
      selectEmploymentTypeForDocuments:
        "ជ្រើសរើសប្រភេទការងារ ដើម្បីមើលឯកសារដែលត្រូវការ។",
      back: "ត្រឡប់ក្រោយ",
      continue: "បន្ត",
      applicationSteps: "ជំហាននៃពាក្យសុំ",
      requiredDocumentsProgress:
        "{{completed}}/{{total}} ឯកសារដែលត្រូវការ · {{percent}}%",
      requiredDocumentsCompleted:
        "ឯកសារដែលត្រូវការបានបញ្ចប់៖ {{completed}}/{{total}} · នៅសល់៖ {{remaining}}",
      documentCategoryPersonal: "ឯកសារផ្ទាល់ខ្លួន",
      documentCategoryEmployment: "ឯកសារការងារ",
      documentCategoryFamily: "ឯកសារគ្រួសារ",
      documentCategoryOther: "ឯកសារផ្សេងៗ",
      employmentSubcategoryEmployee: "និយោជិត",
      employmentSubcategoryCompany: "ម្ចាស់ក្រុមហ៊ុន",
      employmentSubcategoryBusinessOwner: "ម្ចាស់អាជីវកម្ម",
      verificationDocumentList: "បញ្ជីឯកសារ",
      uploadedFilesVerificationState:
        "ឯកសារដែលបានផ្ទុកឡើង និងស្ថានភាពផ្ទៀងផ្ទាត់បច្ចុប្បន្ន",
      documentPreview: "មើលឯកសារជាមុន",
      imagePreviewCouldNotLoad: "មិនអាចផ្ទុកការមើលរូបភាពជាមុនបានទេ។",
      previewUnavailableFileType: "មិនអាចមើលឯកសារប្រភេទនេះជាមុនបានទេ។",
      reportDetails: "ព័ត៌មានលម្អិតរបាយការណ៍",
      reportDate: "កាលបរិច្ឆេទ",
      reportId: "លេខសម្គាល់របាយការណ៍",
      reviewedBy: "បានពិនិត្យដោយ",
      receiptLabel: "វិក្កយបត្រ",
      reportVerificationStatus: "ស្ថានភាពផ្ទៀងផ្ទាត់",
      reportSubmissionCompleteness: "ភាពពេញលេញនៃការដាក់ស្នើឯកសារ",
      pendingReview: "កំពុងរង់ចាំការពិនិត្យ",
      rejectedDocuments: "ឯកសារដែលត្រូវបានបដិសេធ",
      submittedRequiredDocuments: "ឯកសារចាំបាច់ដែលបានដាក់ស្នើ",
      bankOcrExtractionReview: "ការត្រួតពិនិត្យ OCR និងការស្រង់ទិន្នន័យ",
      bankRecognitionReviewWarning:
        "បញ្ហាក្នុងការសម្គាល់នេះត្រូវការការពិនិត្យពីបុគ្គលិក។ បញ្ហានេះមិនមែនជាការរកឃើញការក្លែងបន្លំ ឬការបរាជ័យក្នុងការផ្ទៀងផ្ទាត់ភាពត្រឹមត្រូវដោយខ្លួនឯងទេ។",
      bankInspectMapColumns:
        "ពិនិត្យទំព័រ {{page}} និងផ្គូផ្គងជួរឈរចំនួនទឹកប្រាក់ដែលបានស្រង់ចេញ។",
      bankReviewReason: "មូលហេតុនៃការពិនិត្យ",
      bankConfirmPageMapping: "បញ្ជាក់ទំព័រ {{page}} និងការផ្គូផ្គងជួរឈរ",
      bankAdditionalVerificationItems_one: "មានធាតុផ្ទៀងផ្ទាត់បន្ថែម {{count}}",
      bankAdditionalVerificationItems_other:
        "មានធាតុផ្ទៀងផ្ទាត់បន្ថែម {{count}}",
      bankAdditionalVerificationItems: "មានធាតុផ្ទៀងផ្ទាត់បន្ថែម {{count}}",
      bankUnresolvedEvidenceItems_one: "មានភស្តុតាងមិនទាន់ដោះស្រាយ {{count}}",
      bankUnresolvedEvidenceItems_other: "មានភស្តុតាងមិនទាន់ដោះស្រាយ {{count}}",
      bankUnresolvedEvidenceItems: "មានភស្តុតាងមិនទាន់ដោះស្រាយ {{count}}",
      bankVerifyStatement: "ផ្ទៀងផ្ទាត់របាយការណ៍ធនាគារ",
      bankSavingSourceReview:
        "កំពុងរក្សាទុកការសម្រេចចិត្តសម្រាប់ប្រតិបត្តិការ {{count}}…",
      bankSavingSourceReview_one:
        "កំពុងរក្សាទុកការសម្រេចចិត្តសម្រាប់ប្រតិបត្តិការ {{count}}…",
      bankSavingSourceReview_other:
        "កំពុងរក្សាទុកការសម្រេចចិត្តសម្រាប់ប្រតិបត្តិការ {{count}}…",
      bankStatementVerified: "របាយការណ៍ធនាគារនេះត្រូវបានផ្ទៀងផ្ទាត់ហើយ។",
      bankVerificationReadinessUnavailable:
        "មិនអាចពិនិត្យភាពត្រៀមរួចរាល់សម្រាប់ការផ្ទៀងផ្ទាត់បានទេ។ សូមធ្វើបច្ចុប្បន្នភាពរបាយការណ៍ ហើយព្យាយាមម្តងទៀត។",
      bankFinalizeReady:
        "ការសម្រេចចិត្តសម្រាប់ប្រតិបត្តិការដែលមានសញ្ញាសម្គាល់ទាំងអស់ត្រូវបានរក្សាទុកហើយ។ អ្នកអាចបញ្ចប់ការផ្ទៀងផ្ទាត់របាយការណ៍នេះបាន។",
      bankFlaggedNeedDecision_one:
        "នៅមានប្រតិបត្តិការដែលមានសញ្ញាសម្គាល់ {{count}} ត្រូវការការសម្រេចចិត្តដែលបានរក្សាទុក។",
      bankFlaggedNeedDecision_other:
        "នៅមានប្រតិបត្តិការដែលមានសញ្ញាសម្គាល់ {{count}} ត្រូវការការសម្រេចចិត្តដែលបានរក្សាទុក។",
      bankFlaggedNeedDecision:
        "នៅមានប្រតិបត្តិការដែលមានសញ្ញាសម្គាល់ {{count}} ត្រូវការការសម្រេចចិត្តដែលបានរក្សាទុក។",
      bankResolveRemainingItems:
        "សូមដោះស្រាយធាតុផ្ទៀងផ្ទាត់ដែលនៅសល់ ដើម្បីអាចបញ្ចប់បាន។",
      bankVerificationNotEligible:
        "បច្ចុប្បន្នមិនអាចផ្ទៀងផ្ទាត់របាយការណ៍ធនាគារបានទេ។",
      bankConfirm: "បញ្ជាក់",
      bankViewAllTransactions: "មើលប្រតិបត្តិការទាំងអស់",
      bankLimitedHistoryWarning:
        "ប្រវត្តិមានកំណត់៖ ពិន្ទុអានរបាយការណ៍នេះជាបណ្តោះអាសន្ន។ ការបញ្ជាក់ធនាគារតាមស្តង់ដារត្រូវការទិន្នន័យពេញលេញយ៉ាងតិច 60 ថ្ងៃ។",
      bankScoreWithheldWarning:
        "មិនបង្ហាញពិន្ទុទេ ខណៈភស្តុតាងហិរញ្ញវត្ថុមិនទាន់ដោះស្រាយរួច។ សូចនាករដែលបង្ហាញមិនទាន់បានផ្ទៀងផ្ទាត់ទេ។",
      bankColumn: "ជួរឈរ",
      statementSourcePage: "ទំព័រប្រភពរបាយការណ៍ {{page}}",
      verifying: "កំពុងផ្ទៀងផ្ទាត់…",
      bankStaffReviewNoteRequired:
        "ត្រូវការកំណត់សម្គាល់ពិនិត្យរបស់បុគ្គលិក នៅពេលជ្រើសរើស «ផ្សេងៗ»។",
      bankTransactionReviewAuditHistory:
        "ប្រវត្តិសវនកម្មការពិនិត្យប្រតិបត្តិការ",
      bankLowTransactionBalancesInfo:
        "សមតុល្យប្រតិបត្តិការទាប · សម្រាប់ព័ត៌មាន",
      bankInformationalNoDeduction: "សម្រាប់ព័ត៌មានប៉ុណ្ណោះ · មិនដកពិន្ទុទេ",
      bankOcrStatementPeriod: "OCR និងរយៈពេលរបាយការណ៍",
      bankMonthlyFinancialSummary: "សង្ខេបហិរញ្ញវត្ថុប្រចាំខែ",
      bankBelowMinimumManualReview:
        "ក្រោមកម្រិតអប្បបរមា · ត្រូវការការពិនិត្យដោយបុគ្គលិក",
      bankMonthlyEvidenceUnavailable: "មិនមានភស្តុតាងប្រចាំខែទេ។",
      bankAccountHolderPrivacyNote:
        "ឈ្មោះដែលបានស្រង់ចេញត្រូវបានរក្សាទុកសម្រាប់សវនកម្ម។ វាមិនត្រូវបានប្រៀបធៀបជាមួយឈ្មោះអ្នកដាក់ពាក្យ ឬចាត់ទុកជាភស្តុតាងនៃកម្មសិទ្ធិស្របច្បាប់ទេ។",
      bankTransactionHistory: "ប្រវត្តិប្រតិបត្តិការ",
      bankColumnMapping: "ជួរឈរ",
      bankReviewHistoryCount: "ប្រវត្តិពិនិត្យ ({{count}})",
      reqUnableLoadCountries: "មិនអាចផ្ទុកប្រទេសបានទេ",
      reqUnableLoadRequirements: "មិនអាចផ្ទុកតម្រូវការបានទេ",
      reqUnableLoadVisaTypes: "មិនអាចផ្ទុកប្រភេទ VISA បានទេ",
      reqCountryUpdated: "បានធ្វើបច្ចុប្បន្នភាពប្រទេស",
      reqCountryCreated: "បានបង្កើតប្រទេស",
      reqUnableSaveCountry: "មិនអាចរក្សាទុកប្រទេសបានទេ",
      reqUnableUpdateCountryStatus:
        "មិនអាចធ្វើបច្ចុប្បន្នភាពស្ថានភាពប្រទេសបានទេ",
      reqVisaTypeSaved: "បានរក្សាទុកប្រភេទ VISA · {{code}}",
      reqUnableSaveVisaType: "មិនអាចរក្សាទុកប្រភេទ VISA បានទេ",
      reqVisaTypeUpdated: "បានធ្វើបច្ចុប្បន្នភាពប្រភេទ VISA",
      reqUnableArchiveVisaType: "មិនអាចរក្សាទុកប្រភេទ VISA ក្នុងប័ណ្ណសារបានទេ",
      reqVisaTypeDeleted: "បានលុបប្រភេទ VISA",
      reqUnableDeleteVisaType: "មិនអាចលុបប្រភេទ VISA បានទេ",
      reqDuplicatedRequirements: "បានចម្លងជាមួយតម្រូវការឯករាជ្យ {{count}}",
      reqUnableDuplicateVisaType: "មិនអាចចម្លងប្រភេទ VISA បានទេ",
      reqSelectActiveVisaType:
        "សូមជ្រើសរើសប្រភេទ VISA ដែលសកម្ម មុនពេលរក្សាទុកតម្រូវការ",
      reqRequirementUpdated: "បានធ្វើបច្ចុប្បន្នភាពតម្រូវការ",
      reqRequirementAdded: "បានបន្ថែមតម្រូវការ",
      reqUnableSaveRequirement: "មិនអាចរក្សាទុកតម្រូវការបានទេ",
      reqConfirmDeleteRequirement: "លុប ឬទុក {{name}} ក្នុងប័ណ្ណសារមែនទេ?",
      reqRequirementRemoved: "បានដកតម្រូវការ",
      reqUnableDeleteRequirement: "មិនអាចលុបតម្រូវការបានទេ",
      reqUnableLoadHistory: "មិនអាចផ្ទុកប្រវត្តិកំណែបានទេ",
      reqCountryManagement: "ការគ្រប់គ្រងប្រទេស",
      reqIsoCountryCode: "លេខកូដប្រទេស ISO",
      reqFlagEmoji: "រូបអារម្មណ៍ទង់ជាតិ",
      reqCountryFlag: "ទង់ជាតិប្រទេស",
      reqSaveCountry: "រក្សាទុកប្រទេស",
      reqAddCountry: "បន្ថែមប្រទេស",
      reqVisaTypeManagement: "ការគ្រប់គ្រងប្រភេទ VISA",
      reqDaysAllowedStay: "ថ្ងៃស្នាក់នៅដែលអនុញ្ញាត",
      reqVisaClassOrStatus: "ថ្នាក់ ឬលេខកូដស្ថានភាព VISA",
      reqApplicantNationality: "សញ្ជាតិអ្នកដាក់ពាក្យ",
      reqApplicantNationalityExample: "សញ្ជាតិអ្នកដាក់ពាក្យ (KHM)",
      reqOfficialSourceOptional: "តំណប្រភពផ្លូវការ (ស្រេចចិត្ត)",
      reqSaveVisaType: "រក្សាទុកប្រភេទ VISA",
      reqCreateVisaTypeGenerateId: "បង្កើតប្រភេទ VISA និងបង្កើត ID",
      reqLoadingVisaTypes: "កំពុងផ្ទុកប្រភេទ VISA…",
      reqEditRequirement: "កែសម្រួលតម្រូវការ",
      reqAddRequirement: "បន្ថែមតម្រូវការ",
      reqSelectVisaTypeAbove: "ជ្រើសរើសប្រភេទ VISA ខាងលើ",
      reqArchivedVisaTypeCannotReceiveRequirements:
        "ប្រភេទ VISA ដែលបានទុកក្នុងប័ណ្ណសារមិនអាចទទួលតម្រូវការថ្មីបានទេ។ សូមធ្វើឱ្យវាសកម្មជាមុន។",
      reqAllowedFormats: "ទម្រង់ឯកសារដែលអនុញ្ញាត",
      reqAllowedFormatsCommaSeparated: "ទម្រង់ដែលអនុញ្ញាត បំបែកដោយសញ្ញាក្បៀស",
      reqDisplayOrder: "លំដាប់បង្ហាញ",
      reqRequirementStatus: "ស្ថានភាពតម្រូវការ",
      reqOfficialRequirementSource: "ប្រភពផ្លូវការនៃតម្រូវការ",
      reqAllowMultipleFiles: "អនុញ្ញាតឯកសារច្រើន",
      reqApplicantPhotoRules: "លក្ខខណ្ឌរូបថតអ្នកដាក់ពាក្យ",
      reqMinimumWidthPixels: "ទទឹងអប្បបរមា (ភីកសែល)",
      reqMinimumHeightPixels: "កម្ពស់អប្បបរមា (ភីកសែល)",
      reqMinimumClarityScore: "ពិន្ទុភាពច្បាស់អប្បបរមា",
      reqMinimumBrightness: "ពន្លឺអប្បបរមា (0-255)",
      reqMaximumBrightness: "ពន្លឺអតិបរមា (0-255)",
      reqFaceCenterTolerance: "កម្រិតអនុគ្រោះទីតាំងកណ្តាលមុខ (0-0.5)",
      reqMinimumFaceHeightRatio: "សមាមាត្រកម្ពស់មុខអប្បបរមា (0-1)",
      reqAlwaysRequireManualReview: "តម្រូវឱ្យមានការពិនិត្យដោយបុគ្គលិកជានិច្ច",
      reqFaceDetectionDisclaimer:
        "ការរកឃើញមុខពិនិត្យតែប្លង់រូបថតប៉ុណ្ណោះ មិនបញ្ជាក់អត្តសញ្ញាណ ឬភាពត្រឹមត្រូវទេ។",
      reqSaveRequirement: "រក្សាទុកតម្រូវការ",
      reqNoRequirementsConfigured:
        "មិនទាន់បានកំណត់តម្រូវការសម្រាប់ប្រភេទ VISA នេះទេ។",
      reqRequirementVersionHistory: "ប្រវត្តិកំណែតម្រូវការ",
      reqDeleteVisaTypeQuestion: "លុបប្រភេទ VISA មែនទេ?",
      reqAboutToDelete: "អ្នកហៀបនឹងលុប",
      reqReferencedTypesArchived:
        "ប្រភេទដែលមានការយោងនឹងត្រូវបានទុកក្នុងប័ណ្ណសារដោយសុវត្ថិភាព ជំនួសឱ្យការលុបជាអចិន្ត្រៃយ៍។",
      reqMultipleFiles: "ឯកសារច្រើន",
      reqOneFile: "ឯកសារមួយ",
      reqSelectDocumentSection: "ជ្រើសរើសផ្នែកឯកសារ",
      reqSelectEmploymentSubcategory: "ជ្រើសរើសប្រភេទរងការងារ",
      reqMaximumBankFiles: "ចំនួនឯកសាររបាយការណ៍ធនាគារអតិបរមា (1-3)",
      reqTransactionReviewThresholds: "កម្រិតសម្រាប់ពិនិត្យប្រតិបត្តិការ",
      reqTransactionReviewHelp:
        "ប្រាក់ចូល និងប្រាក់ចេញនឹងត្រូវសម្គាល់នៅកម្រិតស្មើ ឬលើសកម្រិតកំណត់។ សមតុល្យនឹងត្រូវសម្គាល់នៅក្រោមកម្រិតនោះ។ ទុកវាលណាមួយឱ្យនៅទទេ ដើម្បីប្រើតម្លៃលំនាំដើមរបស់ប្រព័ន្ធ។ ការកំណត់ទាំងនេះអនុវត្តតែចំពោះលេខកូដ VISA នេះប៉ុណ្ណោះ។",
      reqMoneyInThreshold: "កម្រិតប្រាក់ចូល (USD)",
      reqMoneyOutThreshold: "កម្រិតប្រាក់ចេញ (USD)",
      reqLowBalanceThreshold: "កម្រិតសមតុល្យទាប (USD)",
      reqActive: "សកម្ម",
      reqInactive: "អសកម្ម",
      reqRequired: "ចាំបាច់",
      reqOptional: "ស្រេចចិត្ត",
      reqSavedSnapshotDescription:
        "ការផ្លាស់ប្តូរអនុវត្តចំពោះពាក្យស្នើសុំថ្មី។ ករណីដែលមានស្រាប់នឹងរក្សាទុកច្បាប់ចម្លងពិន្ទុដែលបានរក្សាទុក លុះត្រាតែមានការគណនាឡើងវិញដោយជាក់លាក់។",
      reqActiveMaximumPoints: "ពិន្ទុអតិបរមាសម្រាប់តម្រូវការសកម្ម",
      reqRemainingPoints: "នៅសល់៖ {{points}}",
      reqVisaProgramDirectory: "បញ្ជីកម្មវិធី VISA",
      reqSearchCountries: "ស្វែងរកប្រទេស",
      reqBankStatement: "របាយការណ៍ធនាគារ",
      reqNoSectionSelected: "មិនទាន់បានជ្រើសរើសផ្នែក",
      bankUnavailable: "មិនមានទិន្នន័យ",
      bankDateUnavailable: "មិនមានកាលបរិច្ឆេទ",
      bankTransactionActivity: "សកម្មភាពប្រតិបត្តិការ",
      bankBalanceUnavailable: "មិនមានសមតុល្យ",
      bankAnalysisUnavailable:
        "ការវិភាគ ABA មិនទាន់មានទេ។ សូមបញ្ចប់ដំណើរការឯកសារ ឬព្យាយាមម្តងទៀត។",
      bankTransactionUnavailable:
        "ប្រតិបត្តិការនេះលែងមាននៅក្នុងទិដ្ឋភាពទាំងអស់ទៀតហើយ។ សូមធ្វើបច្ចុប្បន្នភាពបញ្ជីប្រតិបត្តិការ ហើយព្យាយាមម្តងទៀត។",
      bankVerificationFailed: "មិនអាចបញ្ចប់ការផ្ទៀងផ្ទាត់របាយការណ៍ធនាគារបានទេ។",
      bankApplicationScore: "ពិន្ទុពាក្យស្នើសុំ",
      bankOverallVerification: "ការផ្ទៀងផ្ទាត់សរុប",
      bankMissingRequiredDocuments: "ឯកសារចាំបាច់ដែលខ្វះ",
      bankComponentEndingBalance: "សមតុល្យចុងក្រោយ",
      bankComponentStartingBalance: "សមតុល្យដើម",
      bankComponentTransactionHistory: "ប្រវត្តិប្រតិបត្តិការ",
      bankComponentTransactionPeriod: "រយៈពេលប្រតិបត្តិការ",
      bankCalculatedFinancialScore: "ពិន្ទុហិរញ្ញវត្ថុធនាគារ (បានគណនា)",
      bankUnavailableScore: "មិនមានទិន្នន័យ / {{maximum}}",
      reqDeactivate: "បិទដំណើរការ",
      reqWorking: "កំពុងដំណើរការ…",
      reqRequirementCount: "តម្រូវការ {{count}}",
      reqRefreshing: "កំពុងធ្វើបច្ចុប្បន្នភាព…",
      reqDocumentSection: "ផ្នែកឯកសារ",
      reqEmploymentSubcategory: "ប្រភេទរងការងារ",
      reqDocumentCategoryType: "ប្រភេទ / ចំណាត់ថ្នាក់ឯកសារ",
      reqMinimumDepositAmountUsd: "ប្រាក់បញ្ញើអប្បបរមា (USD)",
      reqIso2Example: "ISO-2 (JP)",
      reqConditional: "មានលក្ខខណ្ឌ",
      reqApplicable: "អនុវត្ត",
      reqSource: "ប្រភព",
      reqNotProvided: "មិនបានផ្តល់",
      reqNotSpecified: "មិនបានបញ្ជាក់",
      reqFormat: "ទម្រង់",
      reqDisabled: "បានបិទ",
      reqHistory: "ប្រវត្តិ",
      reqAdministrator: "អ្នកគ្រប់គ្រងប្រព័ន្ធ",
    },
  },
};

function RouteLoadingFallback() {
  const { t } = useTranslation();
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-h-[12rem] items-center justify-center text-sm text-slate-600"
    >
      {t("loading")}
    </div>
  );
}

const storedLanguage = localStorage.getItem("lang") === "kh" ? "kh" : "en";
const englishTranslationKeys = Object.keys(resources.en.translation);
const missingTranslationKeys = Object.fromEntries(
  Object.keys(resources).map((language) => [
    language,
    englishTranslationKeys.filter(
      (key) => !Object.hasOwn(resources[language].translation, key),
    ),
  ]),
);
const emptyTranslationKeys = Object.fromEntries(
  Object.entries(resources).map(([language, resource]) => [
    language,
    Object.entries(resource.translation)
      .filter(([, value]) => typeof value !== "string" || !value.trim())
      .map(([key]) => key),
  ]),
);

if (import.meta.env.DEV) {
  for (const [language, keys] of Object.entries(missingTranslationKeys)) {
    if (keys.length) {
      console.warn(`Missing ${language} translations: ${keys.join(", ")}`);
    }
  }
  for (const [language, keys] of Object.entries(emptyTranslationKeys)) {
    if (keys.length) {
      console.warn(`Empty ${language} translations: ${keys.join(", ")}`);
    }
  }
}

i18n.use(initReactI18next).init({
  resources,
  lng: storedLanguage,
  fallbackLng: false,
  saveMissing: import.meta.env.DEV,
  missingKeyHandler: (languages, namespace, key) => {
    if (import.meta.env.DEV) {
      console.warn(
        `Missing i18n key "${key}" in namespace "${namespace}" for ${languages.join(", ")}.`,
      );
    }
  },
  interpolation: { escapeValue: false },
});

const applyDocumentLanguage = (language) => {
  document.documentElement.lang = language === "kh" ? "km" : "en";
};
applyDocumentLanguage(storedLanguage);
i18n.on("languageChanged", applyDocumentLanguage);

const sidebarItems = [
  { key: "dashboard", labelKey: "dashboard", icon: LayoutDashboard },
  { key: "applications", labelKey: "applications", icon: BriefcaseBusiness },
  { key: "requirements", labelKey: "requirements", icon: FolderCog },
  { key: "reports", labelKey: "reports", icon: FileCheck },
  { key: "users", labelKey: "users", icon: Users },
  { key: "settings", labelKey: "settings", icon: Settings },
];

function AppShell({ onLogout, onProfileChange, profile = {} }) {
  const { t, i18n: i18nInstance } = useTranslation();
  const [onlineStatus, setOnlineStatus] = useState("offline");
  const [sidebarOpen, setSidebarOpen] = useState(
    () => window.innerWidth >= 1024,
  );
  const [darkMode, setDarkMode] = useState(
    () => localStorage.getItem("theme") === "dark",
  );
  const [preferences, setPreferences] = useState({
    language: storedLanguage,
    theme: localStorage.getItem("theme") || "light",
    dateFormat: "YYYY-MM-DD",
    timezone: "Asia/Phnom_Penh",
    notifications: {},
  });
  const [branding, setBranding] = useState({ general: {}, agency: {} });
  const [shellError, setShellError] = useState("");
  const isAdmin = String(profile.role || "").toUpperCase() === "ADMIN";
  const isStaff = ["ADMIN", "STAFF"].includes(
    String(profile.role || "").toUpperCase(),
  );

  useEffect(() => {
    const profileId = String(profile._id || profile.id || "");
    setSettingsCacheScope(`${profileId}:${getStoredAuthToken()}`);
  }, [profile._id, profile.id]);

  const applyPreferences = useCallback(
    (next) => {
      const normalized = {
        ...next,
        language: next.language === "kh" ? "kh" : "en",
      };
      setPreferences(normalized);
      setDarkMode(normalized.theme === "dark");
      localStorage.setItem("theme", normalized.theme);
      localStorage.setItem("lang", normalized.language);
      if (i18nInstance.language !== normalized.language) {
        void i18nInstance.changeLanguage(normalized.language);
      }
    },
    [i18nInstance],
  );

  const persistPreferences = useCallback(
    async (patch) => {
      const next = { ...preferences, ...patch };
      applyPreferences(next);
      setShellError("");
      try {
        const response = await api.put("/settings/preferences", next);
        invalidateSettingsCache("preferences");
        applyPreferences({ ...next, ...response.data });
      } catch (error) {
        setShellError(
          error?.response?.data?.message ||
            error?.message ||
            t("preferenceCouldNotBeSaved"),
        );
      }
    },
    [applyPreferences, preferences, t],
  );

  useEffect(() => {
    let active = true;
    const requests = [fetchSettingsPreferences()];
    if (isStaff) requests.push(fetchGlobalSettings());
    Promise.allSettled(requests).then((results) => {
      if (!active) return;
      const preferenceResult = results[0];
      if (preferenceResult.status === "fulfilled") {
        const next = preferenceResult.value;
        applyPreferences(next);
      }
      if (isStaff && results[1].status === "fulfilled") {
        setBranding({
          general: results[1].value.general || {},
          agency: results[1].value.agency || {},
        });
      }
    });
    return () => {
      active = false;
    };
  }, [applyPreferences, isStaff]);

  useEffect(() => {
    const handleResize = () => {
      if (window.innerWidth >= 1024) setSidebarOpen(true);
      else if (window.innerWidth < 768) setSidebarOpen(false);
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  useEffect(() => {
    const profileId = String(profile._id || profile.id || "");
    return startActivityTracking(setOnlineStatus, profileId);
  }, [profile._id, profile.id]);

  return (
    <div className={`workspace-ui ${darkMode ? "theme-dark" : "theme-light"}`}>
      <div className="h-screen overflow-hidden bg-slate-100 text-slate-900">
        <div className="flex h-full min-h-0 overflow-hidden">
          {sidebarOpen && (
            <button
              type="button"
              aria-label={t("closeNavigation")}
              className="fixed inset-0 z-30 bg-slate-950/45 lg:hidden"
              onClick={() => setSidebarOpen(false)}
            />
          )}
          <aside
            data-workspace-nav
            className={`workspace-sidebar fixed inset-y-0 left-0 z-40 shrink-0 transition-all duration-200 lg:sticky lg:top-0 lg:z-auto lg:h-screen lg:self-start ${
              sidebarOpen
                ? "is-expanded translate-x-0"
                : "is-collapsed -translate-x-full lg:translate-x-0"
            }`}
          >
            <div className="workspace-sidebar__brand">
              <div className="workspace-sidebar__identity">
                <img
                  src={branding.agency.logoDataUrl || "/global-eagle-logo.jpg"}
                  alt={
                    branding.agency.name
                      ? `${branding.agency.name} logo`
                      : "Global Eagle logo"
                  }
                  className="workspace-sidebar__logo"
                />
                <div
                  className={`workspace-sidebar__brand-copy ${
                    sidebarOpen ? "is-visible" : ""
                  }`}
                  aria-hidden={!sidebarOpen}
                >
                  <strong>GLOBAL EAGLE</strong>
                  <span>{branding.general.appName || "AGENCY WORKSPACE"}</span>
                </div>
              </div>
              {sidebarOpen && (
                <button
                  aria-label={t("closeNavigation")}
                  aria-controls="workspace-primary-navigation"
                  aria-expanded={sidebarOpen}
                  className="workspace-sidebar__collapse"
                  onClick={() => setSidebarOpen(false)}
                  title={t("closeNavigation")}
                  type="button"
                >
                  <Menu aria-hidden="true" size={17} strokeWidth={1.9} />
                </button>
              )}
            </div>

            <nav
              aria-label={t("primaryNavigation")}
              className="workspace-sidebar__navigation"
              id="workspace-primary-navigation"
            >
              {sidebarItems
                .filter(({ key }) => key !== "users" || isAdmin)
                .map(({ key, labelKey, icon: Icon }) => (
                  <NavLink
                    key={key}
                    to={`/${key === "dashboard" ? "" : key}`}
                    end={
                      key === "dashboard" ||
                      key === "users" ||
                      key === "settings"
                    }
                    aria-label={t(labelKey)}
                    title={!sidebarOpen ? t(labelKey) : undefined}
                    className={({ isActive }) =>
                      `workspace-nav-link${isActive ? " is-active" : ""}${
                        sidebarOpen ? "" : " is-collapsed"
                      }`
                    }
                    onClick={() => {
                      if (window.innerWidth < 1024) setSidebarOpen(false);
                    }}
                    onMouseEnter={() => {
                      if (key === "users") {
                        void loadUsersPage().catch(() => {});
                        void fetchManagementUsers(profile).catch(() => {});
                      }
                    }}
                    onFocus={() => {
                      if (key === "users") {
                        void loadUsersPage().catch(() => {});
                        void fetchManagementUsers(profile).catch(() => {});
                      }
                    }}
                  >
                    <Icon
                      aria-hidden="true"
                      className="workspace-nav-icon"
                      size={20}
                      strokeWidth={1.9}
                    />
                    <span
                      aria-hidden={!sidebarOpen}
                      className="workspace-nav-label"
                    >
                      {t(labelKey)}
                    </span>
                  </NavLink>
                ))}
            </nav>
          </aside>

          <main className="h-full min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
            <header className="workspace-toolbar">
              <div className="flex items-center gap-3">
                {!sidebarOpen && (
                  <button
                    type="button"
                    aria-label={t("openNavigation")}
                    aria-controls="workspace-primary-navigation"
                    aria-expanded={sidebarOpen}
                    className="workspace-mobile-menu"
                    onClick={() => setSidebarOpen(true)}
                  >
                    <Menu aria-hidden="true" size={20} strokeWidth={1.9} />
                  </button>
                )}
                <span
                  className={`workspace-name${sidebarOpen ? " is-sidebar-visible" : ""}`}
                >
                  {branding.agency.name || "GLOBAL EAGLE"}{" "}
                  <span>
                    {branding.general.appName || t("agencyWorkspace")}
                  </span>
                </span>
              </div>
              <div className="workspace-account">
                <label className="sr-only" htmlFor="workspace-language">
                  {t("chooseLanguage")}
                </label>
                <select
                  id="workspace-language"
                  className="workspace-language-select"
                  value={i18nInstance.language === "kh" ? "kh" : "en"}
                  onChange={(event) =>
                    void persistPreferences({ language: event.target.value })
                  }
                >
                  <option value="kh">{t("languageKhmer")}</option>
                  <option value="en">{t("languageEnglish")}</option>
                </select>
                <button
                  type="button"
                  className="workspace-theme-toggle"
                  onClick={() =>
                    void persistPreferences({
                      theme: darkMode ? "light" : "dark",
                    })
                  }
                  aria-label={darkMode ? t("switchToLight") : t("switchToDark")}
                  title={darkMode ? t("switchToLight") : t("switchToDark")}
                >
                  {darkMode ? (
                    <Sun aria-hidden="true" size={18} />
                  ) : (
                    <Moon aria-hidden="true" size={18} />
                  )}
                </button>
                <span className="workspace-user">
                  <span className="workspace-user-avatar-wrap">
                    {profile.avatarDataUrl ? (
                      <img
                        className="workspace-user-avatar"
                        src={profile.avatarDataUrl}
                        alt=""
                      />
                    ) : (
                      <span
                        className="workspace-user-avatar workspace-user-avatar-fallback"
                        aria-hidden="true"
                      >
                        <UserRound size={18} />
                      </span>
                    )}
                    <span
                      className={`workspace-status-dot is-${onlineStatus}`}
                      aria-label={t(
                        `onlineStatus${onlineStatus[0].toUpperCase()}${onlineStatus.slice(1)}`,
                      )}
                    />
                  </span>
                  <span className="workspace-user-copy">
                    <span className="workspace-user-name">
                      {profile.name || profile.fullName || t("account")}
                    </span>
                    <span
                      className={`workspace-presence-text is-${onlineStatus}`}
                    >
                      {t(
                        `onlineStatus${onlineStatus[0].toUpperCase()}${onlineStatus.slice(1)}`,
                      )}
                    </span>
                  </span>
                </span>
                <button type="button" onClick={onLogout}>
                  {t("logout")}
                </button>
              </div>
            </header>

            {shellError && (
              <p
                role="alert"
                className="mx-6 mt-3 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700"
              >
                {shellError}
              </p>
            )}
            <div className="workspace-content min-h-full min-w-0">
              <Suspense fallback={<RouteLoadingFallback />}>
                <Routes>
                  <Route
                    path="/"
                    element={<DashboardPage profile={profile} />}
                  />
                  <Route
                    path="/applications/:applicationId/checklist"
                    element={<ApplicationsPage profile={profile} />}
                  />
                  <Route
                    path="/applications"
                    element={<ApplicationsPage profile={profile} />}
                  />
                  <Route
                    path="/applications/:applicationId/results"
                    element={<VerificationResultsPage profile={profile} />}
                  />
                  <Route path="/verification" element={<VerificationPage />} />
                  <Route
                    path="/bank-statement-analysis"
                    element={<Navigate to="/applications" replace />}
                  />
                  <Route path="/requirements" element={<RequirementsPage />} />
                  <Route path="/reports" element={<ReportsPage />} />
                  <Route
                    path="/users"
                    element={
                      isAdmin ? (
                        <UsersPage profile={profile} />
                      ) : (
                        <Navigate to="/" replace />
                      )
                    }
                  />
                  <Route
                    path="/settings"
                    element={
                      <SettingsPage
                        profile={profile}
                        onPreferencesChange={applyPreferences}
                        onProfileChange={onProfileChange}
                        onGlobalSettingsChange={setBranding}
                      />
                    }
                  />
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
              </Suspense>
            </div>
          </main>
        </div>
      </div>
    </div>
  );
}

function DocumentsPage() {
  const { t } = useTranslation();
  const { data: documents = [] } = useSecureData(async () => {
    const response = await api.get("/documents");
    return response.data.documents || [];
  }, [t]);
  const [applications, setApplications] = useState([]);
  const [requirements, setRequirements] = useState([]);
  const [applicationId, setApplicationId] = useState("");
  const [requirementId, setRequirementId] = useState("");
  const [uploadedDocuments, setUploadedDocuments] = useState([]);
  const [selectedFile, setSelectedFile] = useState(null);
  const [uploadError, setUploadError] = useState("");
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    Promise.all([api.get("/visa-types/applications"), api.get("/requirements")])
      .then(([applicationsResponse, requirementsResponse]) => {
        const items = applicationsResponse.data.applications || [];
        const requirementItems = requirementsResponse.data.requirements || [];
        setApplications(items);
        setRequirements(requirementItems);
        setApplicationId(items[0]?._id || "");
        const selectedVisaTypeId =
          items[0]?.visaTypeId || items[0]?.visaType || "";
        setRequirementId(
          requirementItems.find(
            (item) => (item.visaTypeId || item.visaType) === selectedVisaTypeId,
          )?._id || "",
        );
      })
      .catch((requestError) =>
        setUploadError(
          requestError?.response?.data?.message || t("unableLoadChecklist"),
        ),
      );
  }, [t]);

  const selectedApplication = applications.find(
    (item) => item._id === applicationId,
  );
  const applicableRequirements = requirements.filter((item) => {
    const itemVisaTypeId = item.visaTypeId || item.visaType;
    const applicationVisaTypeId =
      selectedApplication?.visaTypeId || selectedApplication?.visaType;
    return !itemVisaTypeId || itemVisaTypeId === applicationVisaTypeId;
  });

  const handleUpload = async () => {
    if (!selectedFile || !applicationId) return;
    if (selectedFile.size > 10 * 1024 * 1024) {
      setUploadError(`${t("fileExceedsLimit")} 10 ${t("mb")}`);
      return;
    }
    const formData = new FormData();
    formData.append("file", selectedFile);
    formData.append("applicationId", applicationId);
    formData.append("requirementId", requirementId);
    setUploading(true);
    setUploadError("");
    try {
      const response = await api.post("/documents/upload", formData);
      setUploadedDocuments((current) => [response.data.document, ...current]);
      setSelectedFile(null);
    } catch (requestError) {
      setUploadError(
        requestError?.response?.data?.message || t("uploadFailed"),
      );
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-sm uppercase tracking-[0.14em] text-blue-600">
            {t("documents")}
          </p>
          <h1 className="mt-2 text-3xl font-bold text-slate-900">
            {t("documents")}
          </h1>
        </div>
      </div>

      <div className="grid gap-6 xl:grid-cols-[0.9fr_1.1fr]">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="rounded-2xl border-2 border-dashed border-slate-300 bg-slate-50 p-8 text-center">
            <UploadCloud className="mx-auto mb-3 h-12 w-12 text-blue-600" />
            <div className="font-medium text-slate-800">
              {t("dragDropFiles")}
            </div>
            <div className="mt-2 text-sm text-slate-500">
              PDF, JPG, PNG {t("upTo")} 10 {t("mb")}
            </div>
            <select
              aria-label={t("applicationForDocument")}
              className="mt-4 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"
              value={applicationId}
              onChange={(event) => {
                const nextId = event.target.value;
                const nextApplication = applications.find(
                  (application) => application._id === nextId,
                );
                setApplicationId(nextId);
                setRequirementId(
                  requirements.find(
                    (item) => item.visaType === nextApplication?.visaType,
                  )?._id || "",
                );
              }}
            >
              <option value="">{t("selectApplication")}</option>
              {applications.map((application) => (
                <option key={application._id} value={application._id}>
                  {application.applicationNumber}
                </option>
              ))}
            </select>
            <select
              required
              aria-label={t("documentRequirement")}
              className="mt-2 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"
              value={requirementId}
              onChange={(event) => setRequirementId(event.target.value)}
            >
              <option value="">{t("selectRequirement")}</option>
              {applicableRequirements.map((requirement) => (
                <option key={requirement._id} value={requirement._id}>
                  {requirement.name}
                  {requirement.required
                    ? ` · ${t("required")}`
                    : ` · ${t("conditionalOptional")}`}
                </option>
              ))}
            </select>
            <input
              accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
              type="file"
              className="mt-3 block w-full text-sm text-slate-500"
              onChange={(event) => setSelectedFile(event.target.files?.[0])}
            />
            <button
              type="button"
              disabled={!selectedFile || !applicationId || uploading}
              className="mt-4 rounded-xl bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              onClick={handleUpload}
            >
              {uploading ? t("uploading") : t("uploadDocument")}
            </button>
            {uploadError && (
              <div role="alert" className="mt-3 text-sm text-red-600">
                {uploadError}
              </div>
            )}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h3 className="mb-4 text-lg font-semibold text-slate-900">
            {t("documentChecklist")}
          </h3>
          <div className="space-y-3">
            {[...uploadedDocuments, ...documents].filter(
              (doc) => doc.applicationId === applicationId,
            ).length === 0 ? (
              <div className="text-slate-500">{t("noData")}</div>
            ) : (
              [...uploadedDocuments, ...documents]
                .filter((doc) => doc.applicationId === applicationId)
                .map((doc) => (
                  <div
                    key={doc._id}
                    className="flex items-center justify-between rounded-xl border border-slate-200 px-4 py-3"
                  >
                    <div>
                      <div className="font-medium text-slate-800">
                        {doc.fileName || "document.pdf"}
                      </div>
                      <div className="text-sm text-slate-500">
                        {doc.status || "PENDING"}
                      </div>
                    </div>
                    <div className="text-sm text-slate-500">
                      {doc.mimeType || "application/pdf"}
                    </div>
                  </div>
                ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function VerificationPage() {
  const { t } = useTranslation();
  const [applications, setApplications] = useState([]);
  const [applicationId, setApplicationId] = useState("");
  const [history, setHistory] = useState([]);
  const [documents, setDocuments] = useState([]);
  const [documentsLoading, setDocumentsLoading] = useState(false);
  const [naReasons, setNaReasons] = useState({});
  const [isRunning, setIsRunning] = useState(false);
  const [error, setError] = useState("");
  const [retryingDocumentId, setRetryingDocumentId] = useState("");
  const verificationInFlight = useRef(false);

  const currentDocuments = documents.filter(
    (document) =>
      !["DELETED", "REPLACED"].includes(
        String(document.status || "").toUpperCase(),
      ),
  );
  const documentsNeedingOcr = currentDocuments.filter(
    (document) =>
      isBankStatementRequirement(document) &&
      String(document.ocrStatus || "").toUpperCase() !== "NOT_REQUIRED" &&
      String(document.ocrStatus || "").toUpperCase() !== "OCR_COMPLETED",
  );
  const pendingOcrDocumentIds = currentDocuments
    .filter(
      (document) =>
        isBankStatementRequirement(document) &&
        ["OCR_PENDING", "OCR_PROCESSING"].includes(
          String(document.ocrStatus || "").toUpperCase(),
        ),
    )
    .map((document) => document._id)
    .join(",");

  useEffect(() => {
    Promise.all([api.get("/visa-types/applications"), api.get("/verification")])
      .then(([applicationsResponse, historyResponse]) => {
        const items = applicationsResponse.data.applications || [];
        setApplications(items);
        setApplicationId(items[0]?._id || "");
        setHistory(historyResponse.data.verifications || []);
      })
      .catch((requestError) =>
        setError(
          requestError?.response?.data?.message ||
            "Unable to load verification data",
        ),
      );
  }, []);

  useEffect(() => {
    if (!applicationId) {
      setDocuments([]);
      setDocumentsLoading(false);
      return undefined;
    }
    let active = true;
    setDocumentsLoading(true);
    api
      .get("/documents", { params: { applicationId } })
      .then((response) => {
        if (active) setDocuments(response.data.documents || []);
      })
      .catch((requestError) => {
        if (active) {
          setError(
            requestError?.response?.data?.message ||
              "Unable to load document processing status",
          );
        }
      })
      .finally(() => {
        if (active) setDocumentsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [applicationId]);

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
            "Unable to load document processing status",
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
  }, [pendingOcrDocumentIds]);

  const selectedHistory = history
    .filter((item) => item.applicationId === applicationId)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const latest = selectedHistory[0];
  const retryDocumentOcr = async (document) => {
    setRetryingDocumentId(document._id);
    setError("");
    try {
      const response = await api.post(`/documents/${document._id}/ocr/retry`);
      setDocuments((current) =>
        current.map((item) =>
          item._id === document._id
            ? { ...item, ...response.data.document }
            : item,
        ),
      );
    } catch (requestError) {
      setError(
        requestError?.response?.data?.message ||
          requestError?.message ||
          t("documentReadingFailed"),
      );
    } finally {
      setRetryingDocumentId("");
    }
  };
  const runVerification = async () => {
    if (
      !applicationId ||
      verificationInFlight.current ||
      documentsLoading ||
      documentsNeedingOcr.length
    ) {
      return;
    }
    verificationInFlight.current = true;
    setIsRunning(true);
    setError("");
    try {
      const notApplicableRequirements = Object.fromEntries(
        Object.entries(naReasons).filter(([, reason]) => reason.trim()),
      );
      const response = await api.post("/verification/run", {
        applicationId,
        notApplicableRequirements,
      });
      setHistory((current) => [response.data.verification, ...current]);
    } catch (requestError) {
      setError(
        requestError?.response?.data?.message ||
          t("verificationAnalysisFailed"),
      );
    } finally {
      verificationInFlight.current = false;
      setIsRunning(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-sm uppercase tracking-[0.14em] text-blue-600">
            {t("verification")}
          </p>
          <h1 className="mt-2 text-3xl font-bold text-slate-900">
            {t("visaReadinessAnalysis")}
          </h1>
        </div>
        <select
          aria-label={t("selectApplication")}
          className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"
          value={applicationId}
          onChange={(event) => setApplicationId(event.target.value)}
        >
          <option value="">{t("selectApplication")}</option>
          {applications.map((application) => (
            <option key={application._id} value={application._id}>
              {application.applicationNumber} ·{" "}
              {getCountryDisplayName(application.destination, "en")}
            </option>
          ))}
        </select>
      </div>

      <p className="text-sm text-slate-500">{t("readinessScoreDisclaimer")}</p>
      {error && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700"
        >
          {error}
        </div>
      )}
      {documentsLoading && (
        <p
          role="status"
          className="rounded-xl bg-slate-50 p-3 text-sm text-slate-600"
        >
          {t("loadingChecklist")}
        </p>
      )}
      {documentsNeedingOcr.length > 0 && (
        <section className="space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-4">
          <p role="status" className="text-sm font-medium text-amber-900">
            {t("ocrVerificationBlocked")}
          </p>
          {documentsNeedingOcr.map((document) => {
            const status = String(document.ocrStatus || "").toUpperCase();
            const percent = Math.min(
              100,
              Math.max(0, Number(document.ocrProgressPercent) || 0),
            );
            return (
              <div
                key={document._id}
                className="rounded-lg border border-amber-200 bg-white p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-slate-800">
                    {document.fileName || t("uploadedDocuments")}
                  </span>
                  <span className="text-sm text-slate-700">
                    {status === "OCR_FAILED"
                      ? document.ocrError || t("documentReadingFailed")
                      : status === "OCR_PARTIAL"
                        ? document.ocrError ||
                          document.ocrMessage ||
                          t("documentReadingFailed")
                        : status === "OCR_COMPLETED"
                          ? t("ocrCompletedReady")
                          : t("readingDocument")}
                  </span>
                </div>
                {Number(document.ocrTotalPages) > 0 && (
                  <>
                    <p className="mt-1 text-xs text-slate-600">
                      {t("ocrPagesProgress", {
                        processed: document.ocrPagesProcessed || 0,
                        total: document.ocrTotalPages,
                      })}
                      {" · "}
                      {t("ocrProgressPercent", { percent })}
                    </p>
                    <div
                      className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100"
                      role="progressbar"
                      aria-valuenow={percent}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-label={t("readingDocument")}
                    >
                      <div
                        className="h-full rounded-full bg-blue-600 transition-all"
                        style={{ width: `${percent}%` }}
                      />
                    </div>
                  </>
                )}
                {["OCR_FAILED", "OCR_PARTIAL", "UPLOADED"].includes(status) && (
                  <button
                    type="button"
                    disabled={retryingDocumentId === document._id}
                    onClick={() => retryDocumentOcr(document)}
                    className="mt-2 text-sm font-semibold text-blue-700 underline disabled:opacity-50"
                  >
                    {retryingDocumentId === document._id
                      ? t("readingDocument")
                      : t("retryOcr")}
                  </button>
                )}
              </div>
            );
          })}
        </section>
      )}

      <div className="grid gap-6 xl:grid-cols-[1.1fr_0.9fr]">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="mb-4 flex items-center gap-3">
            <div className="rounded-xl bg-blue-50 p-3 text-blue-600">
              <ShieldCheck className="h-6 w-6" />
            </div>
            <div>
              <div className="text-lg font-semibold text-slate-900">
                {t("documentReadinessScore")}
              </div>
              <div className="text-sm text-slate-500">
                {latest
                  ? `${latest.completenessScore}% · ${latest.status}`
                  : t("runAnalysisToCalculateReadiness")}
              </div>
            </div>
          </div>
          <div className="rounded-xl bg-slate-50 p-4">
            {!latest?.results?.length && (
              <div className="text-sm text-slate-500">
                {t("noAnalysisResultsForApplication")}
              </div>
            )}
            {latest?.results?.map((item) => (
              <div
                key={item.requirementId}
                className="border-b border-slate-200 py-2 text-sm last:border-0"
              >
                <div className="flex items-center justify-between">
                  <span className="text-slate-700">{item.requirementName}</span>
                  <span className="font-medium text-slate-600">
                    {item.status}
                  </span>
                </div>
                {item.conditional && item.status !== "NOT_APPLICABLE" && (
                  <input
                    aria-label={`Reason ${item.requirementName} is not applicable`}
                    className="mt-2 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                    placeholder={t("justificationNotApplicable")}
                    value={naReasons[item.requirementId] || ""}
                    onChange={(event) =>
                      setNaReasons((current) => ({
                        ...current,
                        [item.requirementId]: event.target.value,
                      }))
                    }
                  />
                )}
                {item.status === "NOT_APPLICABLE" && (
                  <div className="mt-1 text-xs text-slate-500">
                    {item.explanationEn}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-col gap-3">
            <button
              disabled={
                !applicationId ||
                isRunning ||
                documentsLoading ||
                documentsNeedingOcr.length > 0
              }
              onClick={runVerification}
              className="rounded-xl bg-blue-600 px-4 py-3 font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isRunning ? t("analyzing") : t("requestAiCheck")}
            </button>
            <button
              disabled={
                !applicationId ||
                isRunning ||
                documentsLoading ||
                documentsNeedingOcr.length > 0
              }
              onClick={runVerification}
              className="rounded-xl border border-slate-200 px-4 py-3 font-medium text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {t("recheckDocuments")}
            </button>
            <button
              disabled
              title={t("unavailableTitle")}
              className="rounded-xl border border-slate-200 px-4 py-3 font-medium text-slate-400 disabled:cursor-not-allowed"
            >
              {t("exportPdf")} · {t("unavailable")}
            </button>
          </div>
        </div>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h3 className="mb-4 text-lg font-semibold text-slate-900">
          {t("analysisRecommendations")}
        </h3>
        {!latest?.results?.length ? (
          <div className="text-slate-500">{t("noData")}</div>
        ) : (
          latest.results
            .filter((item) => item.status !== "PASS")
            .map((item) => (
              <div
                key={item.requirementId}
                className="mb-3 rounded-xl border border-slate-200 p-4"
              >
                <div className="flex items-center justify-between">
                  <div className="font-medium text-slate-800">
                    {item.requirementName} · {item.status}
                  </div>
                </div>
                <p className="mt-2 text-sm text-slate-600">
                  {item.suggestedCorrection}
                </p>
              </div>
            ))
        )}
      </div>
    </div>
  );
}

function App() {
  const { t } = useTranslation();
  const [auth, setAuth] = useState({
    status: "checking",
    profile: null,
    error: "",
  });
  const [setupRequired, setSetupRequired] = useState(false);
  useEffect(() => {
    api
      .get("/setup/status")
      .then((r) => setSetupRequired(Boolean(r.data.requiresSetup)))
      .catch(() => {});
  }, []);
  const initialRestoreStarted = useRef(false);
  const sessionToken = useRef(getStoredAuthToken());

  const restoreSession = useCallback(async () => {
    const token = getStoredAuthToken();
    if (!token) {
      sessionToken.current = "";
      stopActivityTracking();
      setAuth({ status: "signed-out", profile: null, error: "" });
      return;
    }

    setAuth({ status: "checking", profile: null, error: "" });
    try {
      const response = await api.get("/auth/me");
      if (getStoredAuthToken() !== token) {
        stopActivityTracking();
        sessionToken.current = "";
        setAuth({ status: "signed-out", profile: null, error: "" });
        return;
      }
      sessionToken.current = token;
      setAuth({
        status: "authenticated",
        profile: response.data.user || {},
        error: "",
      });
    } catch (error) {
      const status = error?.response?.status;
      const message = error?.response?.data?.message || "";
      if (status === 401 || status === 404) {
        stopActivityTracking();
        localStorage.removeItem("visadoc_token");
        localStorage.removeItem("access_token");
        sessionStorage.removeItem("visadoc_token");
        sessionStorage.removeItem("access_token");
        sessionToken.current = "";
        setAuth({ status: "signed-out", profile: null, error: "" });
        return;
      }
      if (
        status === 403 &&
        (message.includes("account has been deactivated") ||
          message.includes("account has been suspended") ||
          message.includes("login session"))
      ) {
        stopActivityTracking();
        localStorage.removeItem("visadoc_token");
        localStorage.removeItem("access_token");
        sessionStorage.removeItem("visadoc_token");
        sessionStorage.removeItem("access_token");
        sessionToken.current = "";
        setAuth({
          status: "signed-out",
          profile: null,
          error: message,
        });
        return;
      }
      setAuth({
        status: "error",
        profile: null,
        error:
          error?.response?.data?.message ||
          "Unable to verify your saved session.",
      });
    }
  }, []);

  useEffect(() => {
    if (!initialRestoreStarted.current) {
      initialRestoreStarted.current = true;
      void restoreSession();
    }
    const syncSession = () => {
      const token = getStoredAuthToken();
      if (token === sessionToken.current) {
        return;
      }
      clearSettingsCache();
      sessionToken.current = token;
      if (token) {
        void restoreSession();
      } else {
        stopActivityTracking();
        setAuth({ status: "signed-out", profile: null, error: "" });
      }
    };
    const expireSession = () => {
      clearSettingsCache();
      stopActivityTracking();
      sessionToken.current = "";
      setAuth({ status: "signed-out", profile: null, error: "" });
    };
    const accountRevoked = (event) => {
      clearSettingsCache();
      stopActivityTracking();
      sessionToken.current = "";
      setAuth({
        status: "signed-out",
        profile: null,
        error:
          event?.detail?.message ||
          "Your account has been deactivated. Please contact your administrator.",
      });
    };
    window.addEventListener("storage", syncSession);
    window.addEventListener("visadoc:auth-expired", expireSession);
    window.addEventListener("visadoc:account-revoked", accountRevoked);
    return () => {
      window.removeEventListener("storage", syncSession);
      window.removeEventListener("visadoc:auth-expired", expireSession);
      window.removeEventListener("visadoc:account-revoked", accountRevoked);
    };
  }, [restoreSession]);

  const handleLogout = () => {
    clearSettingsCache();
    void logoutActivitySession();
    localStorage.removeItem("visadoc_token");
    localStorage.removeItem("access_token");
    sessionStorage.removeItem("visadoc_token");
    sessionStorage.removeItem("access_token");
    sessionToken.current = "";
    setAuth({ status: "signed-out", profile: null, error: "" });
  };

  const handleLogin = (profile) => {
    clearSettingsCache();
    sessionToken.current = getStoredAuthToken();
    setAuth({ status: "authenticated", profile, error: "" });
  };

  const handleProfileChange = useCallback((updatedProfile) => {
    setAuth((current) => ({
      ...current,
      profile: { ...current.profile, ...updatedProfile },
    }));
  }, []);

  return (
    <BrowserRouter>
      {auth.status === "checking" ? (
        <div className="flex min-h-screen items-center justify-center text-sm text-slate-600">
          {t("checkingSession")}
        </div>
      ) : auth.status === "error" ? (
        <div className="flex min-h-screen flex-col items-center justify-center gap-3 p-6 text-center">
          <p role="alert" className="text-sm text-slate-700">
            {auth.error}
          </p>
          <button
            type="button"
            onClick={() => void restoreSession()}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            {t("retry")}
          </button>
        </div>
      ) : auth.status === "signed-out" ? (
        <Suspense fallback={<RouteLoadingFallback />}>
          {setupRequired ? (
            <FirstRunSetup
              onComplete={(profile) => {
                setSetupRequired(false);
                handleLogin(profile);
              }}
            />
          ) : (
            <Routes>
              <Route path="/forgot-password" element={<ForgotPasswordPage />} />
              <Route path="/reset-password" element={<ResetPasswordPage />} />
              <Route
                path="/"
                element={
                  <LoginPage onLogin={handleLogin} accountNotice={auth.error} />
                }
              />
              <Route
                path="/login"
                element={
                  <LoginPage onLogin={handleLogin} accountNotice={auth.error} />
                }
              />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          )}
        </Suspense>
      ) : (
        <AppShell
          profile={auth.profile}
          onProfileChange={handleProfileChange}
          onLogout={handleLogout}
        />
      )}
    </BrowserRouter>
  );
}

export default App;
