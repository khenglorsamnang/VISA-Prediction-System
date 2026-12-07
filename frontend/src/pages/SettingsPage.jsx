import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  Activity,
  Bell,
  Building2,
  Check,
  ChevronRight,
  CircleHelp,
  Cloud,
  Database,
  FileCog,
  Globe2,
  LockKeyhole,
  Palette,
  Save,
  Settings2,
  ShieldCheck,
  UserRound,
  UsersRound,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { api } from "./pageUtils";
import "./SettingsPage.css";

const EMPTY_GLOBAL = { general: {}, agency: {} };
const NOOP = () => {};
const EMPTY_NOTIFICATIONS = {
  visaApplications: true,
  documentUploads: true,
  verificationCompleted: true,
  applicationStatusChanges: true,
  verificationFailures: true,
  systemAlerts: true,
};
const DEFAULT_PREFERENCES = {
  language: "en",
  theme: "light",
  dateFormat: "YYYY-MM-DD",
  timezone: "Asia/Phnom_Penh",
  notifications: EMPTY_NOTIFICATIONS,
};

const SECTIONS = [
  { id: "general", labelKey: "settingsGeneral", icon: Settings2, adminOnly: true },
  { id: "agency", labelKey: "settingsAgencyProfile", icon: Building2, adminOnly: true },
  { id: "account", labelKey: "settingsAccountProfile", icon: UserRound },
  { id: "users", labelKey: "settingsUsersPermissions", icon: UsersRound, adminOnly: true },
  { id: "security", labelKey: "settingsSecurity", icon: ShieldCheck },
  { id: "notifications", labelKey: "settingsNotifications", icon: Bell },
  { id: "appearance", labelKey: "settingsAppearancePreferences", icon: Palette },
  { id: "system", labelKey: "settingsSystemConfiguration", icon: FileCog, adminOnly: true },
  { id: "data", labelKey: "settingsDataBackup", icon: Database, adminOnly: true },
  { id: "activity", labelKey: "settingsActivityLogs", icon: Activity },
];

const NOTIFICATION_ITEMS = [
  ["visaApplications", "settingsNewVisaApplications", "settingsNewVisaApplicationsDescription"],
  ["documentUploads", "settingsNewDocumentUploads", "settingsNewDocumentUploadsDescription"],
  ["verificationCompleted", "settingsVerificationCompleted", "settingsVerificationCompletedDescription"],
  ["applicationStatusChanges", "settingsApplicationStatusChanges", "settingsApplicationStatusChangesDescription"],
  ["verificationFailures", "settingsVerificationFailures", "settingsVerificationFailuresDescription"],
  ["systemAlerts", "settingsSystemAlerts", "settingsSystemAlertsDescription"],
];

const SETTINGS_ERROR_KEYS = {
  "Use a PNG, JPEG, or WebP image": "settingsErrorImageFormat",
  "Image must be smaller than 2 MB": "settingsErrorImageSize",
  "The image data is invalid": "settingsErrorImageInvalid",
  "The image content does not match its file type": "settingsErrorImageContent",
  "Language must be en or kh": "settingsErrorLanguage",
  "Unsupported date format": "settingsErrorDateFormat",
  "Unknown time zone": "settingsErrorTimeZone",
  "Enter a valid phone number": "settingsErrorPhone",
  "Enter a valid email address": "settingsErrorEmail",
  "Website must start with http:// or https://": "settingsErrorWebsite",
  "Theme must be light or dark": "settingsErrorTheme",
  "Settings are unavailable": "settingsErrorUnavailable",
  "No settings were provided": "settingsErrorNoSettings",
  "Settings could not be saved": "settingsErrorSettingsSave",
  "General settings could not be reset": "settingsErrorGeneralReset",
  "Preferences are unavailable": "settingsErrorUnavailable",
  "User not found": "settingsErrorUserNotFound",
  "No profile fields were provided": "settingsErrorNoProfileFields",
  "Name cannot be empty": "settingsErrorNameEmpty",
  "Profile could not be saved": "settingsErrorProfileSave",
  "Email address is already in use": "settingsErrorEmailInUse",
  "Password could not be changed": "settingsErrorPasswordChange",
  "Current password is incorrect": "settingsErrorCurrentPassword",
  "Choose a different password": "settingsErrorChooseDifferentPassword",
  "Database backup failed": "settingsErrorDatabaseBackup",
  "Backup history is unavailable": "settingsErrorBackupHistory",
  "Backup is unavailable": "settingsErrorBackupUnavailable",
  "Backup not found": "settingsErrorBackupNotFound",
  "Backup file not found": "settingsErrorBackupFileNotFound",
  "Application data export failed": "settingsErrorExport",
  "Activity history is unavailable": "settingsErrorActivityHistory",
  "Password changed": "settingsPasswordChanged",
};

function localizeSettingsMessage(message, t) {
  const key = SETTINGS_ERROR_KEYS[message];
  return key ? t(key) : message;
}

function messageFrom(error, fallbackKey, t) {
  const serverMessage = error?.response?.data?.message || error?.response?.data?.detail;
  if (typeof serverMessage === "string" && serverMessage.trim()) {
    return localizeSettingsMessage(serverMessage, t);
  }
  if (error?.code === "ERR_NETWORK") return t("settingsErrorNetwork");
  return t(fallbackKey);
}

function formatDate(value, locale, preferences) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const options = { timeZone: preferences.timezone || "Asia/Phnom_Penh" };
  const parts = new Intl.DateTimeFormat(locale, {
    ...options,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const dateParts = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const dateText = preferences.dateFormat === "DD/MM/YYYY"
    ? `${dateParts.day}/${dateParts.month}/${dateParts.year}`
    : preferences.dateFormat === "MM/DD/YYYY"
      ? `${dateParts.month}/${dateParts.day}/${dateParts.year}`
      : `${dateParts.year}-${dateParts.month}-${dateParts.day}`;
  const timeText = new Intl.DateTimeFormat(locale, {
    ...options,
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
  return `${dateText}, ${timeText}`;
}

function Field({ label, hint, children }) {
  return (
    <label className="settings-field">
      <span className="settings-field-label">{label}</span>
      {children}
      {hint && <span className="settings-field-hint">{hint}</span>}
    </label>
  );
}

function TextInput({ value, onChange, ...props }) {
  return (
    <input
      {...props}
      value={value ?? ""}
      onChange={(event) => onChange(event.target.value)}
      className="settings-input"
    />
  );
}

function SelectInput({ value, onChange, children, ...props }) {
  return (
    <select
      {...props}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="settings-input"
    >
      {children}
    </select>
  );
}

function SectionHeading({ title, description, icon: Icon }) {
  return (
    <div className="settings-section-heading">
      <div className="settings-section-icon"><Icon size={19} /></div>
      <div>
        <h2>{title}</h2>
        <p>{description}</p>
      </div>
    </div>
  );
}

function SaveButton({ saving, children }) {
  const { t } = useTranslation();
  return (
    <button className="settings-primary-button" type="submit" disabled={saving}>
      {saving ? <span className="settings-spinner" /> : <Save size={16} />}
      {saving ? t("settingsSaving") : children || t("settingsSaveChanges")}
    </button>
  );
}

function StatusPill({ value }) {
  const { t } = useTranslation();
  const statusKey = {
    connected: "settingsStatusConnected",
    disconnected: "settingsStatusDisconnected",
    healthy: "settingsStatusHealthy",
    configured: "settingsStatusConfigured",
    enabled: "settingsEnabled",
    unavailable: "settingsStatusUnavailable",
    success: "settingsStatusSuccess",
    failure: "settingsStatusFailed",
    completed: "settingsStatusCompleted",
    failed: "settingsStatusFailed",
    "in progress": "settingsStatusInProgress",
  }[String(value || "").toLowerCase()];
  const good = ["connected", "healthy", "configured"].includes(String(value || "").toLowerCase());
  return (
    <span className={`settings-status ${good ? "is-good" : "is-muted"}`}>
      <span />
      {statusKey ? t(statusKey) : value || t("settingsNotReported")}
    </span>
  );
}

export default function SettingsPage({
  profile = {},
  onPreferencesChange = NOOP,
  onProfileChange = NOOP,
  onGlobalSettingsChange = NOOP,
}) {
  const { t, i18n } = useTranslation();
  const isAdmin = String(profile.role || "").toUpperCase() === "ADMIN";
  const isStaff = ["ADMIN", "STAFF"].includes(
    String(profile.role || "").toUpperCase(),
  );
  const visibleSections = useMemo(
    () => SECTIONS.filter((section) => !section.adminOnly || isAdmin),
    [isAdmin],
  );
  const [activeSection, setActiveSection] = useState(isAdmin ? "general" : "account");
  const [globalSettings, setGlobalSettings] = useState(EMPTY_GLOBAL);
  const [preferences, setPreferences] = useState(DEFAULT_PREFERENCES);
  const [system, setSystem] = useState(null);
  const [backups, setBackups] = useState([]);
  const [activity, setActivity] = useState([]);
  const [account, setAccount] = useState({
    fullName: profile.fullName || profile.name || "",
    email: profile.email || "",
    phone: profile.phone || "",
    avatarDataUrl: profile.avatarDataUrl || "",
  });
  const [password, setPassword] = useState({ currentPassword: "", newPassword: "" });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const preferenceWriteSequence = useRef(0);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setError("");
      const requests = [
        api.get("/settings/preferences"),
        api.get("/settings/activity"),
        ...(isStaff ? [api.get("/settings/global")] : []),
        ...(isAdmin
          ? [api.get("/settings/system"), api.get("/settings/backups")]
          : []),
      ];
      const results = await Promise.allSettled(requests);
      if (!active) return;
      let index = 0;
      const preferenceResult = results[index++];
      if (preferenceResult.status === "fulfilled") {
        const next = {
          ...DEFAULT_PREFERENCES,
          ...preferenceResult.value.data,
          notifications: {
            ...EMPTY_NOTIFICATIONS,
            ...preferenceResult.value.data.notifications,
          },
        };
        setPreferences(next);
      } else {
        setError(messageFrom(preferenceResult.reason, "settingsErrorPreferencesLoad", t));
      }
      const activityResult = results[index++];
      if (activityResult.status === "fulfilled") {
        setActivity(activityResult.value.data.activity || []);
      } else {
        setError((current) => current || messageFrom(activityResult.reason, "settingsErrorActivityLoad", t));
      }
      if (isStaff) {
        const globalResult = results[index++];
        if (globalResult.status === "fulfilled") {
          const value = {
            general: globalResult.value.data.general || {},
            agency: globalResult.value.data.agency || {},
          };
          setGlobalSettings(value);
          onGlobalSettingsChange(value);
        } else {
          setError((current) => current || messageFrom(globalResult.reason, "settingsErrorAgencyLoad", t));
        }
      }
      if (isAdmin) {
        const systemResult = results[index++];
        const backupsResult = results[index++];
        if (systemResult.status === "fulfilled") setSystem(systemResult.value.data);
        else setError((current) => current || messageFrom(systemResult.reason, "settingsErrorSystemLoad", t));
        if (backupsResult.status === "fulfilled") setBackups(backupsResult.value.data.backups || []);
        else setError((current) => current || messageFrom(backupsResult.reason, "settingsErrorBackupsLoad", t));
      }
      setLoading(false);
    }
    void load();
    return () => { active = false; };
  }, [isAdmin, isStaff, onGlobalSettingsChange, t]);

  const updateGlobal = (section, field, value) => {
    setGlobalSettings((current) => ({
      ...current,
      [section]: { ...current[section], [field]: value },
    }));
    setNotice("");
  };

  const updatePreference = (field, value) => {
    const next = { ...preferences, [field]: value };
    setPreferences(next);
    setNotice("");
    if (field === "theme" || field === "language") {
      const requestSequence = ++preferenceWriteSequence.current;
      onPreferencesChange(next);
      setError("");
      api.put("/settings/preferences", next)
        .then((response) => {
          if (requestSequence === preferenceWriteSequence.current) {
            const saved = { ...next, ...response.data };
            setPreferences(saved);
            onPreferencesChange(saved);
            setNotice(t(field === "theme" ? "settingsPreferenceSavedTheme" : "settingsPreferenceSavedLanguage"));
          }
        })
        .catch((requestError) => {
          if (requestSequence === preferenceWriteSequence.current) {
            setError(messageFrom(requestError, "settingsErrorPreferenceSave", t));
          }
        });
    }
  };

  const saveGlobal = async (event, section) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await api.patch("/settings/global", {
        [section]: globalSettings[section],
      });
      const next = {
        general: response.data.general || {},
        agency: response.data.agency || {},
      };
      setGlobalSettings(next);
      onGlobalSettingsChange(next);
      setNotice(t(section === "agency" ? "settingsAgencySaved" : "settingsGeneralSaved"));
    } catch (requestError) {
      setError(messageFrom(requestError, "settingsErrorSettingsSave", t));
    } finally {
      setSaving(false);
    }
  };

  const resetGeneral = async () => {
    if (!window.confirm(t("settingsResetConfirm"))) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await api.delete("/settings/global/general");
      const next = { general: response.data.general || {}, agency: response.data.agency || {} };
      setGlobalSettings(next);
      onGlobalSettingsChange(next);
      setNotice(t("settingsGeneralReset"));
    } catch (requestError) {
      setError(messageFrom(requestError, "settingsErrorSettingsReset", t));
    } finally {
      setSaving(false);
    }
  };

  const savePreferences = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await api.put("/settings/preferences", preferences);
      const next = { ...DEFAULT_PREFERENCES, ...response.data };
      setPreferences(next);
      onPreferencesChange(next);
      setNotice(t("settingsPreferencesSaved"));
    } catch (requestError) {
      setError(messageFrom(requestError, "settingsErrorPreferencesSave", t));
    } finally {
      setSaving(false);
    }
  };

  const readImage = (file, onLoaded) => {
    if (!file) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      setError(t("settingsErrorImageFormat"));
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setError(t("settingsErrorImageSize"));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      onLoaded(String(reader.result || ""));
      setError("");
    };
    reader.onerror = () => setError(t("settingsErrorImageRead"));
    reader.readAsDataURL(file);
  };

  const saveProfile = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await api.patch("/settings/profile", account);
      const user = response.data.user || {};
      setAccount({
        fullName: user.fullName || user.name || "",
        email: user.email || "",
        phone: user.phone || "",
        avatarDataUrl: user.avatarDataUrl || "",
      });
      onProfileChange(user);
      setNotice(t("settingsProfileUpdated"));
      await refreshActivity();
    } catch (requestError) {
      setError(messageFrom(requestError, "settingsErrorProfileSave", t));
    } finally {
      setSaving(false);
    }
  };

  const changePassword = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await api.post("/settings/password", password);
      setPassword({ currentPassword: "", newPassword: "" });
      setNotice(localizeSettingsMessage(response.data.message || "Password changed", t));
      await refreshActivity();
    } catch (requestError) {
      setError(messageFrom(requestError, "settingsErrorPasswordChange", t));
    } finally {
      setSaving(false);
    }
  };

  async function refreshActivity() {
    const response = await api.get("/settings/activity");
    setActivity(response.data.activity || []);
  }

  const saveBackup = async () => {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await api.post("/settings/backups");
      const record = response.data;
      setBackups((current) => [record, ...current]);
      setNotice(t("settingsBackupCompleted", { count: record.documentCount }));
    } catch (requestError) {
      setError(messageFrom(requestError, "settingsErrorBackup", t));
    } finally {
      setSaving(false);
    }
  };

  const downloadFile = async (url, filename) => {
    setSaving(true);
    setError("");
    try {
      const response = await api.get(url, { responseType: "blob" });
      const objectUrl = URL.createObjectURL(response.data);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(objectUrl);
      setNotice(t("settingsDownloadReady"));
    } catch (requestError) {
      setError(messageFrom(requestError, "settingsErrorDownload", t));
    } finally {
      setSaving(false);
    }
  };

  const currentSection = visibleSections.find((section) => section.id === activeSection);
  const locale = i18n.language === "kh" ? "km-KH" : "en-US";
  const general = globalSettings.general || {};
  const agency = globalSettings.agency || {};

  return (
    <div className={`settings-page ${i18n.language === "kh" ? "is-khmer" : ""}`}>
      <header className="settings-page-header">
        <div>
          <div className="settings-eyebrow"><span /> {t("settingsWorkspaceControlCenter")}</div>
          <h1>{t("settings")}</h1>
          <p>{t("settingsHeaderDescription")}</p>
        </div>
        <div className="settings-header-mark"><ShieldCheck size={23} /><span>GLOBAL EAGLE<br /><small>{t("settingsAgencyWorkspace")}</small></span></div>
      </header>

      <div className="settings-layout">
        <nav className="settings-navigation" aria-label={t("settingsSectionsAria")}>
          <p className="settings-nav-caption">{t("settingsNavCaption")}</p>
          {visibleSections.map(({ id, labelKey, icon: Icon }) => (
            <button
              className={`settings-nav-item ${activeSection === id ? "is-active" : ""}`}
              key={id}
              type="button"
              onClick={() => { setActiveSection(id); setError(""); setNotice(""); }}
            >
              <Icon size={17} />
              <span>{t(labelKey)}</span>
              {activeSection === id && <ChevronRight className="settings-nav-chevron" size={15} />}
            </button>
          ))}
          <div className="settings-support-card">
            <CircleHelp size={17} />
            <strong>{t("settingsNeedAssistance")}</strong>
            <span>{t("settingsContactAdmin")}</span>
          </div>
        </nav>

        <section className="settings-content" aria-live="polite">
          <div className="settings-content-top">
            <div>
              <p className="settings-breadcrumb">{t("settingsWorkspace")} <span>/</span> {t("settings")} <span>/</span> {currentSection ? t(currentSection.labelKey) : ""}</p>
              <h2>{currentSection ? t(currentSection.labelKey) : ""}</h2>
            </div>
            <div className="settings-role-badge"><LockKeyhole size={14} /> {t(isAdmin ? "settingsAdministrator" : isStaff ? "settingsStaffAccess" : "settingsPersonalSettings")}</div>
          </div>

          {error && <div className="settings-alert is-error" role="alert">{error}</div>}
          {notice && <div className="settings-alert is-success" role="status"><Check size={16} />{notice}</div>}
          {loading && <div className="settings-loading"><span className="settings-spinner" /> {t("settingsLoading")}</div>}

          {!loading && activeSection === "general" && isAdmin && (
            <form className="settings-card" onSubmit={(event) => saveGlobal(event, "general")}>
              <SectionHeading icon={Globe2} title={t("settingsWorkspaceDefaults")} description={t("settingsWorkspaceDefaultsDescription")} />
              <div className="settings-form-grid">
                <Field label={t("settingsApplicationName")} hint={t("settingsApplicationNameHint")}>
                  <TextInput value={general.appName} onChange={(value) => updateGlobal("general", "appName", value)} maxLength={100} placeholder={t("settingsAppNamePlaceholder")} />
                </Field>
                <Field label={t("settingsDefaultLanguage")}>
                  <SelectInput value={general.language || "en"} onChange={(value) => updateGlobal("general", "language", value)}>
                    <option value="en">{t("languageEnglish")}</option><option value="kh">{t("languageKhmer")}</option>
                  </SelectInput>
                </Field>
                <Field label={t("settingsDefaultDateFormat")}>
                  <SelectInput value={general.dateFormat || "YYYY-MM-DD"} onChange={(value) => updateGlobal("general", "dateFormat", value)}>
                    <option value="YYYY-MM-DD">YYYY-MM-DD</option><option value="DD/MM/YYYY">DD/MM/YYYY</option><option value="MM/DD/YYYY">MM/DD/YYYY</option>
                  </SelectInput>
                </Field>
                <Field label={t("settingsTimeZone")}>
                  <SelectInput value={general.timezone || "Asia/Phnom_Penh"} onChange={(value) => updateGlobal("general", "timezone", value)}>
                    <option value="Asia/Phnom_Penh">{t("settingsTimezonePhnomPenh")}</option><option value="UTC">UTC</option><option value="Asia/Bangkok">{t("settingsTimezoneBangkok")}</option><option value="Asia/Singapore">{t("settingsTimezoneSingapore")}</option><option value="America/New_York">{t("settingsTimezoneNewYork")}</option>
                  </SelectInput>
                </Field>
              </div>
              <div className="settings-form-footer">
                <button className="settings-secondary-button" type="button" onClick={resetGeneral} disabled={saving}>{t("settingsResetToDefaults")}</button>
                <SaveButton saving={saving} />
              </div>
            </form>
          )}

          {!loading && activeSection === "agency" && isAdmin && (
            <form className="settings-card" onSubmit={(event) => saveGlobal(event, "agency")}>
              <SectionHeading icon={Building2} title={t("settingsAgencyInformation")} description={t("settingsAgencyInformationDescription")} />
              <div className="settings-logo-row">
                <div className="settings-logo-preview">
                  {agency.logoDataUrl ? <img src={agency.logoDataUrl} alt={t("settingsAgencyLogo")} /> : <Building2 size={26} />}
                </div>
                <div><strong>{t("settingsAgencyLogo")}</strong><p>{t("settingsImageLimit")}</p></div>
                <label className="settings-secondary-button settings-file-button">
                  {t("settingsUploadLogo")}
                  <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => readImage(event.target.files?.[0], (value) => updateGlobal("agency", "logoDataUrl", value))} />
                </label>
              </div>
              <div className="settings-form-grid">
                <Field label={t("settingsAgencyName")}><TextInput value={agency.name} onChange={(value) => updateGlobal("agency", "name", value)} required maxLength={120} placeholder={t("settingsOfficialAgencyNamePlaceholder")} /></Field>
                <Field label={t("settingsOfficialEmail")}><TextInput type="email" value={agency.officialEmail} onChange={(value) => updateGlobal("agency", "officialEmail", value)} maxLength={254} placeholder="name@agency.example" /></Field>
                <Field label={t("settingsBusinessPhone")}><TextInput type="tel" value={agency.phone} onChange={(value) => updateGlobal("agency", "phone", value)} maxLength={32} placeholder="+855 ..." /></Field>
                <Field label={t("settingsWebsite")}><TextInput type="url" value={agency.website} onChange={(value) => updateGlobal("agency", "website", value)} maxLength={200} placeholder="https://" /></Field>
                <Field label={t("settingsBusinessAddress")}><TextInput value={agency.businessAddress} onChange={(value) => updateGlobal("agency", "businessAddress", value)} maxLength={500} placeholder={t("settingsAddressPlaceholder")} /></Field>
                <Field label={t("settingsBusinessDescription")}><textarea className="settings-input settings-textarea" value={agency.description || ""} onChange={(event) => updateGlobal("agency", "description", event.target.value)} maxLength={2000} rows={4} placeholder={t("settingsAgencyDescriptionPlaceholder")} /></Field>
              </div>
              <div className="settings-form-footer"><span className="settings-muted-note">{t("settingsAgencyChangesNote")}</span><SaveButton saving={saving} /></div>
            </form>
          )}

          {!loading && activeSection === "account" && (
            <form className="settings-card" onSubmit={saveProfile}>
              <SectionHeading icon={UserRound} title={t("settingsYourProfile")} description={t("settingsYourProfileDescription")} />
              <div className="settings-avatar-row">
                <div className="settings-avatar">
                  {account.avatarDataUrl ? <img src={account.avatarDataUrl} alt={t("settingsProfilePicture")} /> : <UserRound size={25} />}
                </div>
                <div><strong>{t("settingsProfilePicture")}</strong><p>{t("settingsImageLimit")}</p></div>
                <label className="settings-secondary-button settings-file-button">{t("settingsUploadPicture")}<input type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => readImage(event.target.files?.[0], (value) => setAccount((current) => ({ ...current, avatarDataUrl: value })))} /></label>
              </div>
              <div className="settings-form-grid">
                <Field label={t("settingsFullName")}><TextInput value={account.fullName} onChange={(value) => setAccount((current) => ({ ...current, fullName: value }))} required maxLength={120} /></Field>
                <Field label={t("settingsEmailAddress")}><TextInput type="email" value={account.email} onChange={(value) => setAccount((current) => ({ ...current, email: value }))} required maxLength={254} /></Field>
                <Field label={t("settingsPhoneNumber")}><TextInput type="tel" value={account.phone} onChange={(value) => setAccount((current) => ({ ...current, phone: value }))} maxLength={32} placeholder="+855 ..." /></Field>
              </div>
              <div className="settings-form-footer"><span className="settings-muted-note">{t("settingsSecuritySeparate")}</span><SaveButton saving={saving} /></div>
            </form>
          )}

          {!loading && activeSection === "users" && isAdmin && (
            <div className="settings-card">
              <SectionHeading icon={UsersRound} title={t("settingsUserManagement")} description={t("settingsUserManagementDescription")} />
              <div className="settings-integration-card">
                <div className="settings-integration-icon"><UsersRound size={21} /></div>
                <div><strong>{t("settingsUsersPermissionsTitle")}</strong><p>{t("settingsUserManagementDescriptionDetails")}</p><span className="settings-inline-status"><Check size={14} /> {t("settingsConnectedUserDirectory")}</span></div>
                <Link to="/users" className="settings-primary-button">{t("settingsOpenUserManagement")} <ChevronRight size={16} /></Link>
              </div>
              <div className="settings-info-callout"><ShieldCheck size={17} /><span>{t("settingsWorkspaceRoles")}</span></div>
            </div>
          )}

          {!loading && activeSection === "security" && (
            <div className="settings-card">
              <SectionHeading icon={ShieldCheck} title={t("settingsAccountSecurity")} description={t("settingsAccountSecurityDescription")} />
              <form className="settings-narrow-form" onSubmit={changePassword}>
                <h3>{t("settingsChangePassword")}</h3>
                <Field label={t("settingsCurrentPassword")}><TextInput type="password" autoComplete="current-password" value={password.currentPassword} onChange={(value) => setPassword((current) => ({ ...current, currentPassword: value }))} required maxLength={128} /></Field>
                <Field label={t("settingsNewPassword")} hint={t("settingsPasswordHint")}><TextInput type="password" autoComplete="new-password" value={password.newPassword} onChange={(value) => setPassword((current) => ({ ...current, newPassword: value }))} required minLength={8} maxLength={128} /></Field>
                <div className="settings-form-footer"><span className="settings-muted-note">{t("settingsSessionsNotRevoked")}</span><SaveButton saving={saving} /></div>
              </form>
              <div className="settings-security-list">
                <div><ShieldCheck size={18} /><span><strong>{t("settingsPasswordHashing")}</strong><small>{t("settingsBcryptHashes")}</small></span><StatusPill value="Enabled" /></div>
                <div><LockKeyhole size={18} /><span><strong>{t("settingsTwoFactor")}</strong><small>{t("settingsNoTwoFactorProvider")}</small></span><span className="settings-feature-unavailable">{t("settingsNotAvailable")}</span></div>
                <div><Activity size={18} /><span><strong>{t("settingsActiveSessionManagement")}</strong><small>{t("settingsStatelessJwt")}</small></span><span className="settings-feature-unavailable">{t("settingsNotAvailable")}</span></div>
              </div>
            </div>
          )}

          {!loading && activeSection === "notifications" && (
            <form className="settings-card" onSubmit={savePreferences}>
              <SectionHeading icon={Bell} title={t("settingsNotificationPreferences")} description={t("settingsNotificationPreferencesDescription")} />
              <div className="settings-info-callout"><Bell size={17} /><span>{t("settingsNotificationAvailability")}</span></div>
              <div className="settings-toggle-list">
                {NOTIFICATION_ITEMS.map(([key, titleKey, descriptionKey]) => (
                  <label key={key} className="settings-toggle-row">
                    <span><strong>{t(titleKey)}</strong><small>{t(descriptionKey)}</small></span>
                    <input type="checkbox" checked={preferences.notifications?.[key] ?? true} onChange={(event) => setPreferences((current) => ({ ...current, notifications: { ...current.notifications, [key]: event.target.checked } }))} />
                  </label>
                ))}
              </div>
              <div className="settings-form-footer"><span className="settings-muted-note">{t("settingsAccountLevelPreferences")}</span><SaveButton saving={saving} /></div>
            </form>
          )}

          {!loading && activeSection === "appearance" && (
            <form className="settings-card" onSubmit={savePreferences}>
              <SectionHeading icon={Palette} title={t("settingsAppearancePreferences")} description={t("settingsAppearanceDescription")} />
              <div className="settings-form-grid">
                <Field label={t("settingsLanguage")}>
                  <SelectInput value={preferences.language} onChange={(value) => updatePreference("language", value)}><option value="en">{t("languageEnglish")}</option><option value="kh">{t("languageKhmer")}</option></SelectInput>
                </Field>
                <Field label={t("settingsTheme")}>
                  <SelectInput value={preferences.theme} onChange={(value) => updatePreference("theme", value)}><option value="light">{t("settingsLight")}</option><option value="dark">{t("settingsDark")}</option></SelectInput>
                </Field>
                <Field label={t("settingsDefaultDateFormat")}>
                  <SelectInput value={preferences.dateFormat} onChange={(value) => updatePreference("dateFormat", value)}><option value="YYYY-MM-DD">YYYY-MM-DD</option><option value="DD/MM/YYYY">DD/MM/YYYY</option><option value="MM/DD/YYYY">MM/DD/YYYY</option></SelectInput>
                </Field>
                <Field label={t("settingsTimeZone")}>
                  <SelectInput value={preferences.timezone} onChange={(value) => updatePreference("timezone", value)}>
                    <option value="Asia/Phnom_Penh">{t("settingsTimezonePhnomPenh")}</option><option value="UTC">UTC</option><option value="Asia/Bangkok">{t("settingsTimezoneBangkok")}</option><option value="Asia/Singapore">{t("settingsTimezoneSingapore")}</option><option value="America/New_York">{t("settingsTimezoneNewYork")}</option>
                  </SelectInput>
                </Field>
              </div>
              <div className="settings-theme-preview">
                <div className={`settings-preview-window ${preferences.theme === "dark" ? "is-dark" : ""}`}><span /><span /><span /><div /></div>
                <div><strong>{t(preferences.theme === "dark" ? "settingsDarkWorkspace" : "settingsLightWorkspace")}</strong><p>{t("settingsThemeImmediate")}</p></div>
              </div>
              <div className="settings-form-footer"><span className="settings-muted-note">{t("settingsLanguageThemeSaved")}</span><SaveButton saving={saving} /></div>
            </form>
          )}

          {!loading && activeSection === "system" && isAdmin && (
            <div className="settings-card">
              <SectionHeading icon={FileCog} title={t("settingsSystemConfiguration")} description={t("settingsSystemDescription")} />
              {!system ? <p className="settings-muted-note">{t("settingsSystemLoadFailed")}</p> : (
                <>
                  <div className="settings-system-overview">
                    <div><span>{t("settingsDatabase")}</span><strong><Database size={17} /> MongoDB</strong><StatusPill value={system.database?.status} /></div>
                    <div><span>{t("settingsOcrService")}</span><strong><FileCog size={17} /> {t("settingsLocalOcr")}</strong><StatusPill value={system.ocr?.status} /></div>
                    <div><span>{t("settingsVerification")}</span><strong><ShieldCheck size={17} /> {t("settingsRequirementsBased")}</strong><StatusPill value={system.verification?.status} /></div>
                  </div>
                  <h3 className="settings-subheading">{t("settingsOcrUploadConfiguration")}</h3>
                  <div className="settings-config-list">
                    <div><span>{t("settingsOcrProvider")}</span><strong>{system.ocr?.provider === "Local OCR service" ? t("settingsLocalOcrService") : system.ocr?.provider || t("settingsNotReported")}</strong></div>
                    <div><span>{t("settingsOcrLanguages")}</span><strong>{system.ocr?.languages?.map((language) => language === "English" ? t("languageEnglish") : language === "Khmer" ? t("languageKhmer") : language).join(", ") || t("settingsNotReported")}</strong></div>
                    <div><span>{t("settingsMaximumUploadSize")}</span><strong>{system.ocr?.maxUploadBytes ? `${(system.ocr.maxUploadBytes / 1024 / 1024).toFixed(0)} MB` : t("settingsNotReported")}</strong></div>
                    <div><span>{t("settingsProcessingTimeout")}</span><strong>{system.ocr?.processingTimeoutSeconds ? t("settingsSeconds", { count: system.ocr.processingTimeoutSeconds }) : t("settingsNotReported")}</strong></div>
                    <div><span>{t("settingsPdfPageLimit")}</span><strong>{system.uploads?.pageLimit ?? t("settingsNoGlobalLimit")}</strong></div>
                    <div><span>{t("settingsAllowedTypes")}</span><strong>{system.uploads?.allowedFileTypes?.join(", ") || t("settingsNotReported")}</strong></div>
                  </div>
                  <div className="settings-info-callout"><ShieldCheck size={17} /><span>{t("settingsReadOnlyConfiguration")}</span></div>
                </>
              )}
            </div>
          )}

          {!loading && activeSection === "data" && isAdmin && (
            <div className="settings-card">
              <SectionHeading icon={Database} title={t("settingsDataBackup")} description={t("settingsDataBackupDescription")} />
              <div className="settings-data-status">
                <div className="settings-data-icon"><Database size={20} /></div>
                <div><strong>{t("settingsMongoConnection")}</strong><p>{t("settingsCredentialsHidden")}</p></div>
                <StatusPill value={system?.database?.status} />
              </div>
              <div className="settings-action-grid">
                <article><Cloud size={19} /><h3>{t("settingsCreateDatabaseBackup")}</h3><p>{t("settingsBackupDescription")}</p><button className="settings-primary-button" type="button" disabled={saving || system?.database?.status !== "connected"} onClick={saveBackup}>{saving ? t("settingsWorking") : t("settingsCreateBackup")}</button></article>
                <article><Database size={19} /><h3>{t("settingsExportApplicationData")}</h3><p>{t("settingsExportDescription")}</p><button className="settings-secondary-button" type="button" disabled={saving || system?.database?.status !== "connected"} onClick={() => downloadFile("/settings/export", "global-eagle-data-export.zip")}>{t("settingsExportData")}</button></article>
              </div>
              <h3 className="settings-subheading">{t("settingsBackupHistory")}</h3>
              <p className="settings-muted-note settings-last-backup">
                {t("settingsLastSuccessfulBackup", { date: backups[0] ? formatDate(backups[0].createdAt, locale, preferences) : t("settingsUnavailable") })}
              </p>
              {backups.length === 0 ? <div className="settings-empty-state">{t("settingsNoSuccessfulBackups")}</div> : (
                <div className="settings-table-wrap"><table className="settings-table"><thead><tr><th>{t("settingsCompleted")}</th><th>{t("settingsRecords")}</th><th>{t("settingsStatus")}</th><th /></tr></thead><tbody>
                  {backups.map((backup) => <tr key={backup._id}><td>{formatDate(backup.createdAt, locale, preferences)}</td><td>{backup.documentCount ?? "—"}</td><td><StatusPill value={backup.status} /></td><td><button className="settings-table-action" type="button" onClick={() => downloadFile(`/settings/backups/${encodeURIComponent(backup._id)}/download`, backup.fileName || "database-backup.zip")}>{t("settingsDownload")}</button></td></tr>)}
                </tbody></table></div>
              )}
              <div className="settings-info-callout"><CircleHelp size={17} /><span>{t("settingsBackupPrivacy")}</span></div>
            </div>
          )}

          {!loading && activeSection === "activity" && (
            <div className="settings-card">
              <SectionHeading icon={Activity} title={t("settingsActivityLogs")} description={t(isAdmin ? "settingsActivityDescriptionAdmin" : "settingsActivityDescriptionPersonal")} />
              {activity.length === 0 ? <div className="settings-empty-state">{t("settingsNoActivity")}</div> : (
                <div className="settings-table-wrap"><table className="settings-table"><thead><tr><th>{t("settingsUser")}</th><th>{t("settingsAction")}</th><th>{t("settingsModule")}</th><th>{t("settingsDateTime")}</th><th>{t("settingsResult")}</th></tr></thead><tbody>
                  {activity.map((item) => <tr key={item._id}><td>{item.userEmail || "—"}</td><td>{item.action}</td><td>{item.module}</td><td>{formatDate(item.createdAt, locale, preferences)}</td><td><StatusPill value={item.result} /></td></tr>)}
                </tbody></table></div>
              )}
              <p className="settings-muted-note settings-audit-note">{t("settingsAuditHistoryNote")}</p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
