import { useTranslation } from "react-i18next";

export default function RequirementScoringFields({ item, onChange }) {
  const { t } = useTranslation();
  const mode = item.scoringMode || "FIXED";
  const jsonValue = (v) =>
    typeof v === "string" ? v : JSON.stringify(v || null, null, 2);
  return (
    <div className="integration-requirement-fields">
      <label>
        {t("scoringMode")}
        <select
          value={mode}
          onChange={(e) =>
            onChange({
              ...item,
              scoringMode: e.target.value,
              minimumEarnedPoints: item.minimumEarnedPoints || "0.00",
              qualityScorer:
                e.target.value === "DYNAMIC"
                  ? item.qualityScorer && item.qualityScorer !== "FIXED"
                    ? item.qualityScorer
                    : /bank.*statement/i.test(item.name)
                      ? "ABA_STATEMENT_V1"
                      : "MANUAL_RUBRIC"
                  : "FIXED",
            })
          }
        >
          <option value="FIXED">{t("fixedPointsAfterVerification")}</option>
          <option value="DYNAMIC">{t("variableQualityRange")}</option>
        </select>
      </label>
      <label>
        {mode === "DYNAMIC"
          ? t("minimumEarnedPoints")
          : t("fixedAllocation")}
        <input
          type="number"
          min="0"
          max={Number(item.weight) || 100}
          step="0.01"
          disabled={mode === "FIXED"}
          value={
            mode === "FIXED" ? item.weight : (item.minimumEarnedPoints ?? 0)
          }
          onChange={(e) =>
            onChange({ ...item, minimumEarnedPoints: e.target.value })
          }
        />
      </label>
      <label>
        {t("qualityScorer")}
        <select
          disabled={mode === "FIXED"}
          value={
            mode === "FIXED" ? "FIXED" : item.qualityScorer || "MANUAL_RUBRIC"
          }
          onChange={(e) =>
            onChange({
              ...item,
              qualityScorer: e.target.value,
              qualityScorerVersion: "1.0",
              mappingVersion:
                e.target.value === "ABA_STATEMENT_V1"
                  ? "bank-linear-1-to-10-v1"
                  : null,
            })
          }
        >
          <option value="FIXED">{t("fixedVerification")}</option>
          <option value="ABA_STATEMENT_V1">{t("abaStatementReader")}</option>
          <option value="MANUAL_RUBRIC">{t("reviewedQualityRubric")}</option>
        </select>
      </label>
      <label>
        {t("alternativeSlotGroup")}
        <input
          value={item.alternativeGroupId || ""}
          onChange={(e) =>
            onChange({ ...item, alternativeGroupId: e.target.value || null })
          }
          placeholder={t("alternativeGroupPlaceholder")}
        />
      </label>
      <label>
        {t("sourceKind")}
        <select
          value={item.sourceKind || "INTERNAL"}
          onChange={(e) => onChange({ ...item, sourceKind: e.target.value })}
        >
          <option value="INTERNAL">{t("internalAgencyPolicy")}</option>
          <option value="OFFICIAL">{t("officiallySourcedRule")}</option>
        </select>
      </label>
      <label>
        {t("ruleSourceReference")}
        <input
          value={item.source || ""}
          onChange={(e) => onChange({ ...item, source: e.target.value })}
          placeholder={t("sourceReferencePlaceholder")}
        />
      </label>
      <label className="integration-checkbox">
        <input
          type="checkbox"
          checked={item.requiredForFinalAssessment ?? item.required}
          onChange={(e) =>
            onChange({ ...item, requiredForFinalAssessment: e.target.checked })
          }
        />
        {t("requiredForFinalEvidenceAssessment")}
      </label>
      <details>
        <summary>{t("rubricApplicabilityEvidenceRules")}</summary>
        <label>
          {t("qualityRubricJson")}
          <textarea
            value={jsonValue(item.qualityRubric)}
            onChange={(e) =>
              onChange({ ...item, qualityRubric: e.target.value })
            }
            placeholder={
              '{"version":"1","levels":[{"id":"strong","quality":"1","label":"Strong evidence"}]}'
            }
          />
        </label>
        <label>
          {t("applicabilityRuleJson")}
          <textarea
            value={jsonValue(item.applicabilityRule)}
            onChange={(e) =>
              onChange({ ...item, applicabilityRule: e.target.value })
            }
          />
        </label>
        <label>
          {t("evidenceRulesJson")}
          <textarea
            value={jsonValue(item.evidenceRules)}
            onChange={(e) =>
              onChange({ ...item, evidenceRules: e.target.value })
            }
          />
        </label>
        <p className="integration-profile-explanation">
          {t("scoringProfileExplanation")}
        </p>
      </details>
    </div>
  );
}
