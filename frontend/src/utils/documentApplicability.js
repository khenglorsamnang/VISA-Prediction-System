const CONDITION_FIELDS = [
  "gender",
  "maritalStatus",
  "previousTravelHistory",
];
const FEMALE_MIN_AGE = 18;
const FEMALE_MAX_AGE = 30;

function legacyAgeBounds(conditions) {
  const minimums = [conditions.minAge, conditions.min_age]
    .filter((value) => value != null && value !== "")
    .map(Number);
  const maximums = [conditions.maxAge, conditions.max_age]
    .filter((value) => value != null && value !== "")
    .map(Number);
  const minimum = minimums.length ? Math.max(...minimums) : null;
  const maximum = maximums.length ? Math.min(...maximums) : null;
  return {
    minimum,
    maximum,
    invalid:
      [...minimums, ...maximums].some((value) => !Number.isFinite(value)) ||
      (minimum !== null && maximum !== null && minimum > maximum),
  };
}

export function calculateApplicantAge(dateOfBirth, asOf = new Date()) {
  if (!dateOfBirth) return null;
  const birthDate = new Date(
    `${String(dateOfBirth).slice(0, 10)}T00:00:00.000Z`,
  );
  if (Number.isNaN(birthDate.getTime())) return null;

  let age = asOf.getUTCFullYear() - birthDate.getUTCFullYear();
  if (
    asOf.getUTCMonth() < birthDate.getUTCMonth() ||
    (asOf.getUTCMonth() === birthDate.getUTCMonth() &&
      asOf.getUTCDate() < birthDate.getUTCDate())
  ) {
    age -= 1;
  }
  return age >= 0 ? age : null;
}

export function requiredApplicantConditionFields(requirements) {
  const required = new Set();
  for (const requirement of requirements || []) {
    if (String(requirement.status || "ACTIVE").toUpperCase() !== "ACTIVE") {
      continue;
    }
    const conditions = requirement.applicabilityConditions || {};
    for (const field of ["gender", "maritalStatus", "previousTravelHistory"]) {
      if (conditions[field]) required.add(field);
    }
  }
  return required;
}

export function requiredApplicantConditionFieldsForApplicant(
  requirements,
  applicant,
) {
  const required = new Set();
  for (const requirement of requirements || []) {
    if (String(requirement.status || "ACTIVE").toUpperCase() !== "ACTIVE") {
      continue;
    }
    const conditions = requirement.applicabilityConditions || {};
    // A gender-scoped rule only asks follow-up questions after that gender is
    // selected. This keeps female-only questions out of the male workflow.
    if (
      conditions.gender &&
      applicant.gender &&
      conditions.gender !== applicant.gender
    ) {
      continue;
    }
    const age = Number(applicant.age);
    const bounds = legacyAgeBounds({ ...requirement, ...conditions });
    if (bounds.invalid) continue;
    if (Number.isFinite(age)) {
      if (bounds.minimum !== null && age < bounds.minimum) continue;
      if (bounds.maximum !== null && age > bounds.maximum) continue;
    } else if (bounds.minimum !== null || bounds.maximum !== null) {
      continue;
    }
    if (conditions.gender === "female" && applicant.gender === "female") {
      if (!Number.isFinite(age) || age < FEMALE_MIN_AGE || age > FEMALE_MAX_AGE) {
        continue;
      }
    }
    for (const field of ["gender", "maritalStatus", "previousTravelHistory"]) {
      if (conditions[field]) required.add(field);
    }
  }
  return required;
}

export function requirementMatchesApplicant(requirement, applicant) {
  const conditions = requirement.applicabilityConditions || {};
  const bounds = legacyAgeBounds({ ...requirement, ...conditions });
  const hasConditions = CONDITION_FIELDS.some(
    (field) => conditions[field] !== undefined && conditions[field] !== "",
  ) || bounds.minimum !== null || bounds.maximum !== null;
  if (!hasConditions) return true;
  if (bounds.invalid) return false;

  if (conditions.gender && conditions.gender !== applicant.gender) return false;
  if (
    conditions.maritalStatus &&
    conditions.maritalStatus !== applicant.maritalStatus
  ) {
    return false;
  }
  if (
    conditions.previousTravelHistory &&
    conditions.previousTravelHistory !== applicant.previousTravelHistory
  ) {
    return false;
  }

  const age = Number(applicant.age);
  if (bounds.minimum !== null || bounds.maximum !== null) {
    if (!Number.isFinite(age)) return false;
    if (bounds.minimum !== null && age < bounds.minimum) return false;
    if (bounds.maximum !== null && age > bounds.maximum) return false;
  }
  if (conditions.gender === "female" && applicant.gender === "female") {
    if (!Number.isFinite(age) || age < FEMALE_MIN_AGE || age > FEMALE_MAX_AGE) {
      return false;
    }
  }
  return true;
}

export function applicableDocumentRequirements(requirements, applicant) {
  return (requirements || []).filter(
    (requirement) =>
      String(requirement.status || "ACTIVE").toUpperCase() === "ACTIVE" &&
      requirementMatchesApplicant(requirement, applicant),
  );
}

export function documentConditionFields() {
  return CONDITION_FIELDS.slice();
}
