import { useTranslation } from "react-i18next";

export default function SettingsPage() {
  const { t } = useTranslation();

  return (
    <div>
      <h1 className="mt-2 text-3xl font-bold text-slate-900">
        {t("settings")}
      </h1>
    </div>
  );
}
