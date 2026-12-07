import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import { api } from "../pages/pageUtils";
import "./Integration.css";
export default function FirstRunSetup({ onComplete }) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(e) {
    e.preventDefault();
    setError("");
    if (password !== confirmation) {
      setError(t("passwordMismatch"));
      return;
    }
    setBusy(true);
    try {
      const r = await api.post("/setup/initialize", { name, email, password });
      sessionStorage.setItem(
        "visadoc_token",
        r.data.access_token || r.data.token,
      );
      setPassword("");
      setConfirmation("");
      onComplete(r.data.user);
    } catch (err) {
      setError(err.response?.data?.message || err.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="min-h-screen flex items-center justify-center p-5 bg-slate-50">
      <section className="integration-panel w-full max-w-lg">
        <ShieldCheck size={32} className="text-blue-700 mb-5" />
        <h1 className="text-2xl font-semibold">{t("firstRunTitle")}</h1>
        <p className="integration-note mt-3">{t("firstRunDescription")}</p>
        <form className="integration-review-form mt-6" onSubmit={submit}>
          <label>
            {t("firstRunName")}
            <input
              required
              autoComplete="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            {t("administratorEmail")}
            <input
              required
              type="email"
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
          <label>
            {t("passwordMinimum")}
            <input
              required
              type="password"
              minLength={12}
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          <label>
            {t("confirmPassword")}
            <input
              required
              type="password"
              minLength={12}
              autoComplete="new-password"
              value={confirmation}
              onChange={(e) => setConfirmation(e.target.value)}
            />
          </label>
          {error && (
            <p role="alert" className="integration-error">
              {error}
            </p>
          )}
          <button type="submit" className="integration-action" disabled={busy}>
            {busy
              ? t("creatingWorkspace")
              : t("createAdministratorContinue")}
          </button>
        </form>
        <p className="integration-note mt-5">{t("firstRunPrivacyNote")}</p>
      </section>
    </main>
  );
}
