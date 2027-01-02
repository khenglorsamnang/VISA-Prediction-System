import { useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import i18n from "i18next";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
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
import {
  getForgotPasswordResponseKind,
  getPasswordResetRetryMinutes,
  requestPasswordReset,
} from "./authRequests";
import { LoginIllustration } from "./LoginPage";
import "./LoginPage.css";
import "./PasswordRecoveryPage.css";

function PasswordRecoveryLayout({ children }) {
  const { t } = useTranslation();
  const [theme, setTheme] = useState(() =>
    localStorage.getItem("theme") === "dark" ? "dark" : "light",
  );

  const toggleLanguage = () => {
    const nextLanguage = i18n.language === "kh" ? "en" : "kh";
    i18n.changeLanguage(nextLanguage);
    localStorage.setItem("lang", nextLanguage);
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
            <span className="login-brand-caption">
              {t("loginVisualEyebrow")}
            </span>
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
            aria-label={
              theme === "dark" ? t("switchToLight") : t("switchToDark")
            }
            aria-pressed={theme === "dark"}
          >
            {theme === "dark" ? (
              <Sun aria-hidden="true" size={17} />
            ) : (
              <Moon aria-hidden="true" size={17} />
            )}
          </button>
          <button
            type="button"
            onClick={toggleLanguage}
            aria-label={t("language")}
            className="login-language-button"
          >
            {i18n.language === "kh" ? "English" : "ខ្មែរ"}
          </button>
        </div>

        <section className="login-card recovery-card">{children}</section>
        <p className="login-panel-footer">{t("loginFooter")}</p>
      </main>
    </div>
  );
}

function RecoveryBrand({ heading, description }) {
  const { t } = useTranslation();

  return (
    <>
      <div className="login-card-brand">
        <img src="/global-eagle-logo.jpg" alt="" />
        <span>GLOBAL EAGLE</span>
      </div>
      <header className="login-card-heading">
        <span className="login-card-eyebrow">{t("loginVisualEyebrow")}</span>
        <h1>{t(heading)}</h1>
        <p>{t(description)}</p>
      </header>
    </>
  );
}

function FeedbackMessage({ error, status }) {
  if (error) {
    return (
      <div className="login-message login-message-error" role="alert">
        {error}
      </div>
    );
  }
  if (status) {
    return (
      <div className="login-message login-message-info" role="status">
        {status}
      </div>
    );
  }
  return null;
}

export function ForgotPasswordPage() {
  const { t } = useTranslation();
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitLock = useRef(false);

  const onSubmit = async (event) => {
    event.preventDefault();
    if (submitLock.current) return;
    submitLock.current = true;
    setIsSubmitting(true);
    setError("");
    setStatus("");
    try {
      const response = await requestPasswordReset(api, email);
      const responseKind = getForgotPasswordResponseKind(response);
      if (responseKind === "success") {
        setStatus(t("passwordResetInstructionsSent"));
      } else {
        setError(t("passwordResetRequestFailed"));
      }
    } catch (requestError) {
      const responseKind = getForgotPasswordResponseKind(requestError);
      if (responseKind === "unregistered") {
        setError(t("passwordResetUnregistered"));
      } else if (responseKind === "delivery_failed") {
        setError(t("passwordResetDeliveryFailed"));
      } else if (responseKind === "unavailable") {
        setError(t("passwordResetUnavailable"));
      } else if (responseKind === "rate_limited") {
        setError(
          t("passwordResetRateLimited", {
            minutes: getPasswordResetRetryMinutes(requestError),
          }),
        );
      } else {
        setError(t("passwordResetRequestFailed"));
      }
    } finally {
      submitLock.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <PasswordRecoveryLayout>
      <RecoveryBrand
        heading="forgotPasswordHeading"
        description="forgotPasswordDescription"
      />
      <form className="login-form" onSubmit={onSubmit} aria-busy={isSubmitting}>
        <label className="login-field" htmlFor="forgot-password-email">
          <span>{t("email")}</span>
          <input
            id="forgot-password-email"
            type="email"
            autoComplete="email"
            maxLength={254}
            required
            disabled={isSubmitting}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </label>
        <FeedbackMessage error={error} status={status} />
        <button className="login-submit" type="submit" disabled={isSubmitting}>
          <span>
            {isSubmitting ? t("sendingResetLink") : t("sendResetLink")}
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
      <p className="login-switch recovery-back">
        <Link to="/">
          <ArrowLeft aria-hidden="true" size={14} />
          {t("backToLogin")}
        </Link>
      </p>
      <div className="login-card-security">
        <ShieldCheck aria-hidden="true" size={15} />
        <span>{t("loginSecurityNote")}</span>
      </div>
    </PasswordRecoveryLayout>
  );
}

export function ResetPasswordPage() {
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmation, setShowConfirmation] = useState(false);
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isComplete, setIsComplete] = useState(false);
  const submitLock = useRef(false);
  const token = new URLSearchParams(location.hash.slice(1)).get("token") || "";

  const onSubmit = async (event) => {
    event.preventDefault();
    if (submitLock.current || !token) return;
    setError("");
    if (password !== confirmation) {
      setError(t("passwordMismatch"));
      return;
    }
    const passwordBytes = new TextEncoder().encode(password).length;
    if (password.length < 8 || passwordBytes > 72) {
      setError(t("passwordResetPasswordRules"));
      return;
    }

    submitLock.current = true;
    setIsSubmitting(true);
    try {
      await api.post("/auth/reset-password", {
        token,
        password,
        confirmPassword: confirmation,
      });
      setIsComplete(true);
      setPassword("");
      setConfirmation("");
      navigate("/reset-password", { replace: true });
    } catch (requestError) {
      const responseStatus = requestError?.response?.status;
      if (responseStatus === 400) {
        setError(t("passwordResetInvalid"));
      } else if (responseStatus === 429) {
        setError(t("passwordResetRateLimited"));
      } else {
        setError(t("passwordResetRequestFailed"));
      }
    } finally {
      submitLock.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <PasswordRecoveryLayout>
      <RecoveryBrand
        heading="resetPasswordHeading"
        description="resetPasswordDescription"
      />
      {isComplete ? (
        <>
          <FeedbackMessage status={t("passwordResetSuccess")} />
          <p className="login-switch recovery-back">
            <Link to="/">{t("backToLogin")}</Link>
          </p>
        </>
      ) : token ? (
        <form
          className="login-form"
          onSubmit={onSubmit}
          aria-busy={isSubmitting}
        >
          <label className="login-field" htmlFor="reset-password">
            <span>{t("newPassword")}</span>
            <span className="login-password-wrap">
              <input
                id="reset-password"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                minLength={8}
                maxLength={72}
                required
                disabled={isSubmitting}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
              <button
                type="button"
                className="login-password-toggle"
                onClick={() => setShowPassword((visible) => !visible)}
                aria-label={
                  showPassword ? t("hidePassword") : t("showPassword")
                }
                aria-controls="reset-password"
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
          <p className="recovery-password-hint">
            {t("passwordResetPasswordRules")}
          </p>
          <label className="login-field" htmlFor="confirm-reset-password">
            <span>{t("confirmNewPassword")}</span>
            <span className="login-password-wrap">
              <input
                id="confirm-reset-password"
                type={showConfirmation ? "text" : "password"}
                autoComplete="new-password"
                minLength={8}
                maxLength={72}
                required
                disabled={isSubmitting}
                value={confirmation}
                onChange={(event) => setConfirmation(event.target.value)}
              />
              <button
                type="button"
                className="login-password-toggle"
                onClick={() => setShowConfirmation((visible) => !visible)}
                aria-label={
                  showConfirmation ? t("hidePassword") : t("showPassword")
                }
                aria-controls="confirm-reset-password"
                aria-pressed={showConfirmation}
                disabled={isSubmitting}
              >
                {showConfirmation ? (
                  <EyeOff aria-hidden="true" size={18} />
                ) : (
                  <Eye aria-hidden="true" size={18} />
                )}
              </button>
            </span>
          </label>
          <FeedbackMessage error={error} />
          <button
            className="login-submit"
            type="submit"
            disabled={isSubmitting}
          >
            <span>
              {isSubmitting ? t("resettingPassword") : t("resetPasswordButton")}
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
      ) : (
        <FeedbackMessage status={t("passwordResetInvalid")} />
      )}
      {!isComplete && (
        <p className="login-switch recovery-back">
          <Link to="/">
            <ArrowLeft aria-hidden="true" size={14} />
            {t("backToLogin")}
          </Link>
        </p>
      )}
      <div className="login-card-security">
        <ShieldCheck aria-hidden="true" size={15} />
        <span>{t("loginSecurityNote")}</span>
      </div>
    </PasswordRecoveryLayout>
  );
}
