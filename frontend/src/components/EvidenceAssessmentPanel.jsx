import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, RefreshCw, ShieldCheck } from "lucide-react";
import { api } from "../pages/pageUtils";
import "./Integration.css";

function points(value, locale, unavailable) {
  if (
    value === null ||
    value === undefined ||
    value === "" ||
    !Number.isFinite(Number(value))
  )
    return unavailable;
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(
    Number(value),
  );
}

function recordedTime(value, locale, unavailable) {
  if (!value) return unavailable;
  // MongoDB's naive datetimes represent UTC; never reinterpret them as browser-local time.
  const timestamp = String(value);
  const date = new Date(
    /(?:Z|[+-]\d{2}:\d{2})$/i.test(timestamp) ? timestamp : `${timestamp}Z`,
  );
  if (Number.isNaN(date.getTime())) return unavailable;
  return date.toLocaleString(locale, {
    timeZone: "Asia/Phnom_Penh",
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function AssessmentHistory({ entries = [] }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language === "kh" ? "km-KH" : "en-GB";
  const unavailable = t("evidenceUnavailable");
  const ordered = [...entries]
    .filter((entry) => entry && typeof entry === "object")
    .sort((left, right) =>
      String(right.createdAt || "").localeCompare(String(left.createdAt || "")),
    );
  if (!ordered.length)
    return (
      <details className="mt-5">
        <summary>{t("evidenceAssessmentHistory")} (0)</summary>
        <p className="integration-note">{t("evidenceNoAssessmentHistory")}</p>
      </details>
    );
  const slotKey = (slot) =>
    String(slot.slotId || slot.requirementId || slot.name || "");
  const total = (assessment) =>
    assessment?.earnedPoints ??
    assessment?.confirmedReadinessPoints ??
    assessment?.documentAssessmentScore;
  return (
    <details className="mt-5">
      <summary>
        {t("evidenceAssessmentHistory")} ({ordered.length})
      </summary>
      <p className="integration-note">{t("evidenceHistoryDescription")}</p>
      {ordered.map((entry, index) => {
        const previous = entry.previousAssessment;
        const next = entry.assessment;
        const origin = entry.previousAssessmentOrigin || "UNAVAILABLE";
        const previousSlots = new Map(
          (previous?.requirementScores || []).map((slot) => [
            slotKey(slot),
            slot,
          ]),
        );
        const nextSlots = new Map(
          (next?.requirementScores || []).map((slot) => [slotKey(slot), slot]),
        );
        const keys = [
          ...new Set([...previousSlots.keys(), ...nextSlots.keys()]),
        ];
        const previousLabel =
          origin === "RECONSTRUCTED_CURRENT_EVIDENCE"
            ? t("evidencePreviousPolicyReconstructed")
            : origin === "PERSISTED_ASSESSMENT"
              ? t("evidenceSavedPreviousAssessment")
              : t("evidencePreviousAssessmentUnavailable");
        return (
          <details
            className="mt-4 border-t border-slate-200 pt-3"
            key={`${entry.createdAt || "undated"}-${entry.policyVersionId || "review"}-${index}`}
          >
            <summary>
              {recordedTime(
                entry.createdAt,
                locale,
                t("evidenceTimeUnavailable"),
              )}{" "}
              ·{" "}
              {entry.previousPolicyVersionId
                ? t("evidencePolicyReassessment")
                : t("evidenceReview")}{" "}
              · {points(total(next), locale, unavailable)}
              {total(next) == null ? "" : ` ${t("evidencePoints")}`}
            </summary>
            <p className="integration-note">
              <strong>{t("evidenceReason")}:</strong>{" "}
              {entry.reason || t("evidenceNoReasonRecorded")}
              <br />
              <strong>{t("evidenceReviewer")}:</strong>{" "}
              {entry.reviewedBy || t("evidenceNotRecorded")}
            </p>
            {origin === "RECONSTRUCTED_CURRENT_EVIDENCE" && (
              <p className="integration-warning">
                <strong>{t("evidenceReconstructedWarning")}</strong>{" "}
                {entry.previousAssessmentNote || t("evidenceReconstructedNote")}
              </p>
            )}
            {origin === "UNAVAILABLE" && (
              <p className="integration-note">
                {entry.previousAssessmentNote ||
                  t("evidencePreviousUnavailableNote")}
              </p>
            )}
            <div
              className="integration-table-wrap"
              role="region"
              aria-label={`${t("evidenceAssessmentComparison")} ${index + 1}`}
              tabIndex={0}
            >
              <table className="integration-table">
                <thead>
                  <tr>
                    <th>{t("evidenceComparison")}</th>
                    <th>{previousLabel}</th>
                    <th>{t("evidenceRecordedNewAssessment")}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>{t("evidencePolicyVersion")}</td>
                    <td className="integration-description">
                      {entry.previousPolicySnapshot?.version ||
                        entry.previousPolicyVersionId ||
                        unavailable}
                    </td>
                    <td className="integration-description">
                      {next?.policyVersion ||
                        entry.policyVersionId ||
                        unavailable}
                    </td>
                  </tr>
                  <tr>
                    <td>{t("evidencePolicyReference")}</td>
                    <td className="integration-description">
                      {entry.previousPolicyVersionId ||
                        entry.previousPolicySnapshot?.id ||
                        unavailable}
                    </td>
                    <td className="integration-description">
                      {entry.policyVersionId || unavailable}
                    </td>
                  </tr>
                  <tr>
                    <td>{t("evidenceConfirmedPoints")}</td>
                    <td>{points(total(previous), locale, unavailable)}</td>
                    <td>{points(total(next), locale, unavailable)}</td>
                  </tr>
                  {keys.map((key) => {
                    const before = previousSlots.get(key);
                    const after = nextSlots.get(key);
                    return (
                      <tr key={key}>
                        <td className="integration-description">
                          {after?.name || before?.name || key}
                        </td>
                        <td>
                          {before
                            ? `${points(before.earnedPoints, locale, unavailable)} / ${points(before.configuredPoints ?? before.maximumEarnedPoints, locale, unavailable)}`
                            : previous
                              ? t("evidenceNotInPreviousProfile")
                              : unavailable}
                        </td>
                        <td>
                          {after
                            ? `${points(after.earnedPoints, locale, unavailable)} / ${points(after.configuredPoints ?? after.maximumEarnedPoints, locale, unavailable)}`
                            : next
                              ? t("evidenceNotInNewAssessment")
                              : unavailable}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </details>
        );
      })}
    </details>
  );
}

function QualityReview({
  slot,
  requirement,
  documents,
  applicationId,
  onChange,
}) {
  const { t } = useTranslation();
  const [documentId, setDocumentId] = useState(
    slot.selectedDocumentId || slot.documentIds?.[0] || "",
  );
  const [scores, setScores] = useState({});
  const [level, setLevel] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const rubric = requirement?.qualityRubric || {};
  const options = documents.filter((d) =>
    slot.documentIds?.includes(d.documentId),
  );
  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api.post(
        `/policy-profiles/applications/${applicationId}/review-requirement`,
        {
          slotId: slot.slotId,
          documentId,
          reason,
          ...(rubric.levels ? { levelId: level } : { criterionScores: scores }),
        },
      );
      setReason("");
      await onChange();
    } catch (err) {
      setError(err.response?.data?.message || err.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={save} className="integration-quality-form">
      <h3 className="font-semibold mb-3">
        {t("evidenceReview")}: {slot.name}
      </h3>
      <p className="integration-note">
        {t("evidenceQualityReviewDescription")}
      </p>
      <div className="integration-form-grid">
        <label>
          {t("evidenceDocument")}
          <select
            required
            value={documentId}
            onChange={(e) => {
              setDocumentId(e.target.value);
              setReason("");
              setScores({});
              setLevel("");
            }}
          >
            <option value="">{t("evidenceChooseUploadedDocument")}</option>
            {options.map((d) => (
              <option key={d.documentId} value={d.documentId}>
                {d.fileName} · {d.status}
              </option>
            ))}
          </select>
        </label>
        {rubric.levels ? (
          <label>
            {t("evidenceRubricLevel")}
            <select
              required
              value={level}
              onChange={(e) => setLevel(e.target.value)}
            >
              <option value="">{t("evidenceChooseLevel")}</option>
              {rubric.levels.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.label || l.id} · {(Number(l.quality) * 100).toFixed(0)}%{" "}
                  {t("evidenceQuality")}
                </option>
              ))}
            </select>
          </label>
        ) : (
          rubric.criteria?.map((c) => (
            <label key={c.id}>
              {c.label || c.id} (0–{c.maximumPoints})
              <input
                required
                type="number"
                min="0"
                max={c.maximumPoints}
                step="0.01"
                value={scores[c.id] ?? ""}
                onChange={(e) =>
                  setScores((s) => ({ ...s, [c.id]: e.target.value }))
                }
              />
            </label>
          ))
        )}
      </div>
      <label>
        {t("evidenceReasonAndReferences")}
        <textarea
          required
          minLength={8}
          rows={2}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      {error && (
        <p role="alert" className="integration-error">
          {error}
        </p>
      )}
      <div className="integration-actions">
        <button
          disabled={busy || !documentId || reason.trim().length < 8}
          type="submit"
        >
          <Check size={16} />
          {t("evidenceRecordReview")}
        </button>
      </div>
    </form>
  );
}

export default function EvidenceAssessmentPanel({
  results,
  applicationId,
  canManage,
  canRecalculate,
  onChange,
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language === "kh" ? "km-KH" : "en-US";
  const unavailable = t("evidenceUnavailable");
  const summary = results.summary || {};
  const application = results.application || {};
  const prediction = results.prediction || {};
  const slots = summary.requirementScores || [];
  const canonical = ["evidence-v3", "document-requirements-v3"].includes(
    summary.scoringVersion,
  );
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reviewSlot, setReviewSlot] = useState("");
  async function download(kind) {
    setError("");
    try {
      const r = await api.get(`/assessments/${applicationId}/exports/${kind}`, {
        responseType: "blob",
      });
      const url = URL.createObjectURL(r.data);
      const a = document.createElement("a");
      a.href = url;
      a.download = `evidence-assessment.${kind}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setError(t("evidenceExportError"));
    }
  }
  async function verify() {
    setBusy(true);
    setError("");
    try {
      await api.post("/verification/run", { applicationId });
      await onChange();
    } catch (e) {
      setError(e.response?.data?.message || e.message);
    } finally {
      setBusy(false);
    }
  }
  async function reassess(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api.post(
        `/requirements/applications/${applicationId}/recalculate`,
        { reason },
      );
      setReason("");
      await onChange();
    } catch (err) {
      setError(err.response?.data?.message || err.message);
    } finally {
      setBusy(false);
    }
  }
  const probability =
    prediction.approvalProbabilityNormalized ??
    (prediction.approvalProbability == null
      ? null
      : Number(prediction.approvalProbability) / 100);
  const earnedPoints =
    summary.confirmedReadinessPoints ??
    summary.earnedPoints ??
    summary.documentAssessmentScore ??
    0;
  const maximumPoints =
    summary.maximumPoints ?? summary.totalAvailablePoints ?? 0;
  const documentPercentage = summary.documentAssessmentScore;
  const gateCount = (summary.gates || []).length;
  return (
    <section
      className="integration-panel"
      aria-label={t("evidenceCanonicalAssessment")}
    >
      <div className="integration-heading">
        <div>
          <h2>{t("evidenceDocumentAssessment")}</h2>
          <p>{t("evidenceScoreAndReviewStatus")}</p>
        </div>
        <ShieldCheck size={23} />
      </div>
      {error && (
        <p role="alert" className="integration-error">
          {error}
        </p>
      )}
      <div className="integration-disclosure-grid">
        <div className="integration-assessment-score">
          <small>{t("evidenceDocumentScore")}</small>
          <strong className="integration-number">
            {points(earnedPoints, locale, unavailable)}{" "}
            <small>/ {points(maximumPoints, locale, unavailable)}</small>
          </strong>
          <div className="integration-score-meta">
            <span>
              {documentPercentage == null
                ? t("evidencePercentageUnavailable")
                : `${points(documentPercentage, locale, unavailable)}%`}
            </span>
            <span
              className={
                summary.status === "VERIFIED" ? "is-complete" : "needs-review"
              }
            >
              {canonical
                ? summary.status || t("evidenceReviewRequired")
                : t("evidenceLegacyAssessment")}
            </span>
          </div>
          {summary.completionRange &&
            Number(summary.completionRange.upper) >
              Number(summary.completionRange.lower) && (
              <p className="integration-note">
                {t("evidencePossibleAfterReview", {
                  lower: summary.completionRange.lower,
                  upper: summary.completionRange.upper,
                })}
              </p>
            )}
        </div>
        <div className="integration-probability">
          <small>{t("evidenceEstimatedVisaApprovalProbability")}</small>
          <strong className="integration-number">
            {probability == null || prediction.status !== "COMPLETED"
              ? unavailable
              : `${(probability * 100).toFixed(1)}%`}
          </strong>
          <p className="integration-note">
            {prediction.status === "STALE"
              ? t("evidenceAssessmentOutOfDate")
              : probability == null
                ? t("evidenceNoValidatedEstimate")
                : t("evidenceModelVersion", {
                    version: prediction.modelVersion || "—",
                  })}
          </p>
        </div>
      </div>
      {gateCount > 0 && (
        <details className="integration-warning">
          <summary>
            {t("evidenceItemsNeedReview", { count: gateCount })}
          </summary>
          {(summary.gates || []).map((g, i) => (
            <div className="mt-2" key={g.slotId || i}>
              <strong>{g.name || t("evidenceAssessmentGate")}</strong>
              <ul className="list-disc pl-5">
                {(g.reasons || [g.reason || g]).map((r, j) => (
                  <li key={j}>{String(r)}</li>
                ))}
              </ul>
            </div>
          ))}
        </details>
      )}
      <details className="integration-assessment-details">
        <summary>
          {t("evidenceScoringBreakdown", { count: slots.length })}
        </summary>
        <dl className="integration-note">
          <dt>{t("evidenceRequirementsConfiguration")}</dt>
          <dd>
            {application.requirementsConfigurationVersion ??
              t("evidenceLegacySnapshot")}
          </dd>
          <dt>{t("evidenceNormalizedScore")}</dt>
          <dd>
            {summary.confirmedReadinessNormalized == null
              ? unavailable
              : Number(summary.confirmedReadinessNormalized).toLocaleString(
                  locale,
                  { maximumFractionDigits: 4 },
                )}
          </dd>
        </dl>
        <div
          className="integration-table-wrap"
          role="region"
          aria-label={t("evidencePointsLedger")}
          tabIndex={0}
        >
          <table className="integration-table">
            <thead>
              <tr>
                <th>{t("evidenceRequirement")}</th>
                <th>{t("evidenceMode")}</th>
                <th>{t("evidenceQuality")}</th>
                <th>{t("evidencePoints")}</th>
                <th>{t("evidenceMaximum")}</th>
                <th>{t("evidenceStatus")}</th>
              </tr>
            </thead>
            <tbody>
              {slots.map((s, i) => (
                <tr key={s.slotId || s.requirementId || i}>
                  <td className="integration-description">
                    {s.name}
                    <small className="block text-slate-500">
                      {s.required
                        ? t("evidenceRequired")
                        : t("evidenceOptional")}
                    </small>
                  </td>
                  <td>{s.scoringMode || t("evidenceLegacy")}</td>
                  <td>
                    {s.quality == null
                      ? t("evidenceUnknown")
                      : `${Number(s.quality * 100).toLocaleString(locale, { maximumFractionDigits: 2 })}%`}
                  </td>
                  <td>{s.earnedPoints ?? 0}</td>
                  <td>{s.configuredPoints ?? s.maximumEarnedPoints ?? 0}</td>
                  <td className="integration-description">
                    {s.status}
                    {s.reasons?.length > 0 && <p>{s.reasons.join("; ")}</p>}
                    {canManage &&
                      canonical &&
                      results.requirements?.some(
                        (r) =>
                          r.requirementId === s.requirementId &&
                          r.qualityScorer === "MANUAL_RUBRIC",
                      ) && (
                        <button
                          type="button"
                          onClick={() =>
                            setReviewSlot(
                              reviewSlot === s.slotId ? "" : s.slotId,
                            )
                          }
                        >
                          {t("evidenceReviewQualityRubric")}
                        </button>
                      )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      {canManage &&
        canonical &&
        reviewSlot &&
        slots
          .filter((s) => s.slotId === reviewSlot)
          .map((s) => (
            <QualityReview
              key={`${s.slotId}-${s.selectedDocumentId}`}
              slot={s}
              requirement={results.requirements?.find(
                (r) => r.requirementId === s.requirementId,
              )}
              documents={results.documents || []}
              applicationId={applicationId}
              onChange={onChange}
            />
          ))}
      <details className="integration-assessment-details">
        <summary>{t("evidenceExportAssessment")}</summary>
        <div className="integration-actions">
          {["json", "csv", "html"].map((kind) => (
            <button type="button" key={kind} onClick={() => download(kind)}>
              {t("evidenceExportFormat", { format: kind.toUpperCase() })}
            </button>
          ))}
        </div>
      </details>
      <AssessmentHistory entries={results.assessmentHistory || []} />
      {canManage && (
        <>
          <div className="integration-actions">
            <button type="button" disabled={busy} onClick={verify}>
              <RefreshCw size={16} />
              {t("evidenceRefreshAssessment")}
            </button>
          </div>
          {canRecalculate && (
            <details className="mt-5">
              <summary>{t("evidenceRecalculateTitle")}</summary>
              <p className="integration-note">
                {t("evidenceRecalculateDescription")}
              </p>
              <form onSubmit={reassess} className="integration-review-form">
                <label>
                  {t("evidenceRecalculationReason")}
                  <input
                    required
                    minLength={5}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </label>
                <div className="integration-actions">
                  <button
                    disabled={busy || reason.trim().length < 5}
                    type="submit"
                  >
                    {t("evidenceRecalculateAction")}
                  </button>
                </div>
              </form>
            </details>
          )}
        </>
      )}
    </section>
  );
}
