import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import i18n from "i18next";
import { useTranslation } from "react-i18next";
import {
  ArrowRight,
  Check,
  Eye,
  EyeOff,
  LoaderCircle,
  Moon,
  ShieldCheck,
  Sun,
} from "lucide-react";
import { api } from "./pageUtils";
import "./LoginPage.css";

export function LoginIllustration() {
  return (
    <img
      className="login-illustration"
      src="/global-eagle-agency.jpg"
      alt=""
    />
  );
}

function LoginPage({ onLogin, accountNotice = "" }) {
  const { t } = useTranslation();
  const [isRegister, setIsRegister] = useState(false);
  const [formData, setFormData] = useState({
    name: "",
    email: "",
    password: "",
  });
  const [error, setError] = useState(accountNotice);
  const [info, setInfo] = useState("");
  const [rememberMe, setRememberMe] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [theme, setTheme] = useState(() =>
    localStorage.getItem("theme") === "dark" ? "dark" : "light",
  );
  const submitLock = useRef(false);
  const navigate = useNavigate();

  const onSubmit = async (event) => {
    event.preventDefault();
    if (submitLock.current) return;
    submitLock.current = true;
    setIsSubmitting(true);
    setError("");
    setInfo("");
    try {
      const endpoint = isRegister ? "/auth/register" : "/auth/login";
      const payload = isRegister
        ? formData
        : { email: formData.email, password: formData.password };
      const response = await api.post(endpoint, payload);
      if (isRegister) {
        setInfo(t("registrationPendingApproval"));
        setIsRegister(false);
        setFormData((current) => ({ ...current, password: "" }));
        return;
      }
      const token = response?.data?.access_token || response?.data?.token;
      if (!token) {
        throw new Error("Authentication token missing from server response.");
      }
      const serverSessionId = response?.data?.sessionId;
      if (serverSessionId) {
        sessionStorage.setItem("visadoc_activity_session", serverSessionId);
      }
      localStorage.removeItem("visadoc_token");
      localStorage.removeItem("access_token");
      sessionStorage.removeItem("visadoc_token");
      sessionStorage.removeItem("access_token");
      const tokenStorage = rememberMe ? localStorage : sessionStorage;
      tokenStorage.setItem("visadoc_token", token);
      tokenStorage.setItem("access_token", token);
      localStorage.setItem("lang", i18n.language || "en");
      onLogin(response?.data?.user || {});
      navigate("/");
    } catch (requestError) {
      setError(requestError?.response?.data?.message || t("loginFailed"));
    } finally {
      submitLock.current = false;
      setIsSubmitting(false);
    }
  };

  const toggleTheme = () => {
    setTheme((current) => {
      const nextTheme = current === "dark" ? "light" : "dark";
      localStorage.setItem("theme", nextTheme);
      return nextTheme;
    });
  };

  return (
    <div className={`workspace-ui workspace-login theme-${theme}`}>
      <aside className="login-visual-panel">
        <div className="login-brand">
          <img src="/global-eagle-logo.jpg" alt="" />
          <div>
            <span className="login-brand-name">GLOBAL EAGLE</span>
            <span className="login-brand-caption">{t("loginVisualEyebrow")}</span>
          </div>
        </div>

        <div className="login-visual-content">
          <div className="login-visual-copy">
            <span className="login-visual-kicker">
              <ShieldCheck aria-hidden="true" size={16} />
              {t("secureWorkflow")}
            </span>
            <p className="login-visual-title">{t("loginVisualTitle")}</p>
            <p>{t("loginVisualCopy")}</p>
          </div>
          <div className="login-illustration-wrap">
            <LoginIllustration />
          </div>
          <div className="login-visual-footnote">
            <span className="login-footnote-check">
              <Check aria-hidden="true" size={15} />
            </span>
            <span>{t("loginVisualFootnote")}</span>
          </div>
        </div>

        <span className="login-decoration login-decoration-one" />
        <span className="login-decoration login-decoration-two" />
      </aside>

      <main className="login-panel">
        <div
          className="login-toolbar"
          role="group"
          aria-label={t("loginPreferences")}
        >
          <button
            type="button"
            className="login-toolbar-button"
            onClick={toggleTheme}
            aria-label={theme === "dark" ? t("switchToLight") : t("switchToDark")}
            aria-pressed={theme === "dark"}
          >
            {theme === "dark" ? (
              <Sun aria-hidden="true" size={17} />
            ) : (
              <Moon aria-hidden="true" size={17} />
            )}
          </button>
          <label className="sr-only" htmlFor="login-language">
            {t("chooseLanguage")}
          </label>
          <select
            id="login-language"
            value={i18n.language === "kh" ? "kh" : "en"}
            onChange={(event) => {
              const nextLanguage = event.target.value;
              void i18n.changeLanguage(nextLanguage);
              localStorage.setItem("lang", nextLanguage);
            }}
            className="login-language-select"
          >
            <option value="kh">{t("languageKhmer")}</option>
            <option value="en">{t("languageEnglish")}</option>
          </select>
        </div>

        <section className="login-card" aria-labelledby="login-heading">
          <div className="login-card-brand">
            <img src="/global-eagle-logo.jpg" alt="" />
            <span>GLOBAL EAGLE</span>
          </div>

          <header className="login-card-heading">
            <span className="login-card-eyebrow">{t("loginVisualEyebrow")}</span>
            <h1 id="login-heading">
              {isRegister ? t("requestAccess") : t("welcomeBack")}
            </h1>
            <p>
              {isRegister
                ? t("requestAccessDescription")
                : t("signInToContinue")}
            </p>
          </header>

          <form
            className="login-form"
            onSubmit={onSubmit}
            aria-busy={isSubmitting}
          >
            {isRegister && (
              <label className="login-field" htmlFor="login-name">
                <span>{t("fullName")}</span>
                <input
                  id="login-name"
                  required
                  autoComplete="name"
                  disabled={isSubmitting}
                  value={formData.name}
                  onChange={(event) =>
                    setFormData((current) => ({
                      ...current,
                      name: event.target.value,
                    }))
                  }
                />
              </label>
            )}

            <label className="login-field" htmlFor="login-email">
              <span>{t("email")}</span>
              <input
                id="login-email"
                required
                type="email"
                autoComplete="email"
                placeholder={i18n.language === "kh" ? "name@example.com" : "you@agency.com"}
                disabled={isSubmitting}
                value={formData.email}
                onChange={(event) =>
                  setFormData((current) => ({
                    ...current,
                    email: event.target.value,
                  }))
                }
              />
            </label>

            <label className="login-field" htmlFor="login-password">
              <span>{t("password")}</span>
              <span className="login-password-wrap">
                <input
                  id="login-password"
                  required
                  type={showPassword ? "text" : "password"}
                  autoComplete={
                    isRegister ? "new-password" : "current-password"
                  }
                  disabled={isSubmitting}
                  value={formData.password}
                  onChange={(event) =>
                    setFormData((current) => ({
                      ...current,
                      password: event.target.value,
                    }))
                  }
                />
                <button
                  type="button"
                  className="login-password-toggle"
                  onClick={() => setShowPassword((visible) => !visible)}
                  aria-label={
                    showPassword ? t("hidePassword") : t("showPassword")
                  }
                  aria-controls="login-password"
                  aria-pressed={showPassword}
                  disabled={isSubmitting}
                >
                  {showPassword ? (
                    <EyeOff aria-hidden="true" size={18} />
                  ) : (
                    <Eye aria-hidden="true" size={18} />
                  )}
                </button>
              </span>
            </label>

            {!isRegister && (
              <div className="login-options">
                <label className="login-remember">
                  <input
                    type="checkbox"
                    checked={rememberMe}
                    disabled={isSubmitting}
                    onChange={(event) => setRememberMe(event.target.checked)}
                  />
                  <span>{t("rememberMe")}</span>
                </label>
                <button
                  type="button"
                  className="login-forgot-button"
                  onClick={() => navigate("/forgot-password")}
                  disabled={isSubmitting}
                >
                  {t("forgotPassword")}
                </button>
              </div>
            )}

            {error && (
              <div
                id="login-error"
                role="alert"
                className="login-message login-message-error"
              >
                {error}
              </div>
            )}
            {info && (
              <div
                role="status"
                className="login-message login-message-info"
              >
                {info}
              </div>
            )}

            <button
              type="submit"
              className="login-submit"
              disabled={isSubmitting}
            >
              <span>
                {isSubmitting
                  ? isRegister
                    ? t("submittingRequest")
                    : t("signingIn")
                  : isRegister
                    ? t("requestAccess")
                    : t("login")}
              </span>
              {isSubmitting ? (
                <LoaderCircle
                  aria-hidden="true"
                  className="login-spinner"
                  size={19}
                />
              ) : (
                <ArrowRight
                  aria-hidden="true"
                  className="login-submit-arrow"
                  size={19}
                />
              )}
            </button>
          </form>

          <p className="login-switch">
            {isRegister ? t("alreadyHaveAccount") : t("needAccount")}{" "}
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => {
                setError("");
                setInfo("");
                setIsRegister((current) => !current);
              }}
            >
              {isRegister ? t("login") : t("requestAccess")}
            </button>
          </p>

          <div className="login-card-security">
            <ShieldCheck aria-hidden="true" size={15} />
            <span>{t("loginSecurityNote")}</span>
          </div>
        </section>

        <p className="login-panel-footer">{t("loginFooter")}</p>
      </main>
    </div>
  );
}

export default LoginPage;
