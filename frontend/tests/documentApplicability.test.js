import test from "node:test";
import assert from "node:assert/strict";

import {
  applicableDocumentRequirements,
  calculateApplicantAge,
  requiredApplicantConditionFields,
  requiredApplicantConditionFieldsForApplicant,
  requirementMatchesApplicant,
} from "../src/utils/documentApplicability.js";

test("age ranges use completed age and include their boundaries", () => {
  assert.equal(
    calculateApplicantAge("2000-06-15", new Date("2026-06-14T00:00:00Z")),
    25,
  );
  assert.equal(
    requirementMatchesApplicant(
      { applicabilityConditions: { minAge: 26, maxAge: 40 } },
      { age: 26 },
    ),
    true,
  );
  assert.equal(
    requirementMatchesApplicant(
      { applicabilityConditions: { minAge: 26, maxAge: 40 } },
      { age: 25 },
    ),
    false,
  );
});

test("female-specific requirements use the fixed 18 through 30 age range", () => {
  const femaleRequirement = { applicabilityConditions: { gender: "female" } };
  for (const age of [18, 25, 30]) {
    assert.equal(
      requirementMatchesApplicant(femaleRequirement, { gender: "female", age }),
      true,
      `age ${age} should be eligible`,
    );
  }
  for (const age of [17, 31]) {
    assert.equal(
      requirementMatchesApplicant(femaleRequirement, { gender: "female", age }),
      false,
      `age ${age} should not match a female-specific requirement`,
    );
  }

  const maleRequirement = { applicabilityConditions: { gender: "male" } };
  for (const age of [17, 31]) {
    assert.equal(
      requirementMatchesApplicant(maleRequirement, { gender: "male", age }),
      true,
    );
  }
  const everyoneRequirement = {
    applicabilityConditions: { maritalStatus: "married" },
  };
  for (const age of [17, 31]) {
    assert.equal(
      requirementMatchesApplicant(everyoneRequirement, {
        gender: "female",
        maritalStatus: "married",
        age,
      }),
      true,
    );
  }
});

test("fixed female age rule fails closed for missing or invalid DOB ages", () => {
  const requirement = { applicabilityConditions: { gender: "female" } };
  assert.equal(calculateApplicantAge("not-a-date"), null);
  assert.equal(
    requirementMatchesApplicant(requirement, { gender: "female", age: null }),
    false,
  );
  assert.equal(
    requirementMatchesApplicant(requirement, { gender: "female", age: Number.NaN }),
    false,
  );
});

test("legacy snake-case age bounds remain enforced in addition to fixed female age", () => {
  const requirement = {
    applicabilityConditions: { gender: "female", min_age: "21", max_age: "28" },
  };
  assert.equal(
    requirementMatchesApplicant(requirement, { gender: "female", age: 21 }),
    true,
  );
  assert.equal(
    requirementMatchesApplicant(requirement, { gender: "female", age: 29 }),
    false,
  );
  assert.equal(
    requirementMatchesApplicant(requirement, { gender: "female", age: 31 }),
    false,
  );
  assert.equal(
    requirementMatchesApplicant(
      { applicabilityConditions: {} },
      { gender: "female", age: 31 },
    ),
    true,
  );
});

test("gender, marital status, and travel-history conditions are combined", () => {
  const requirement = {
    applicabilityConditions: {
      gender: "female",
      maritalStatus: "married",
      previousTravelHistory: "yes",
    },
  };
  assert.equal(
    requirementMatchesApplicant(requirement, {
      gender: "female",
      age: 25,
      maritalStatus: "married",
      previousTravelHistory: "yes",
    }),
    true,
  );
  assert.equal(
    requirementMatchesApplicant(requirement, {
      gender: "female",
      age: 25,
      maritalStatus: "single",
      previousTravelHistory: "yes",
    }),
    false,
  );
});

test("unconditional documents remain visible and condition questions are collected", () => {
  const requirements = [
    { _id: "passport", status: "ACTIVE" },
    {
      _id: "marriage",
      status: "ACTIVE",
      applicabilityConditions: { maritalStatus: "married" },
    },
    {
      _id: "archived",
      status: "ARCHIVED",
      applicabilityConditions: { gender: "male" },
    },
  ];

  assert.deepEqual(
    applicableDocumentRequirements(requirements, {
      maritalStatus: "single",
    }).map((item) => item._id),
    ["passport"],
  );
  assert.deepEqual(
    [...requiredApplicantConditionFields(requirements)].sort(),
    ["maritalStatus"],
  );
});

test("gender-scoped rules expose their condition questions before gender is selected", () => {
  const fields = requiredApplicantConditionFieldsForApplicant(
    [
      {
        status: "ACTIVE",
        applicabilityConditions: {
          gender: "female",
          maritalStatus: "married",
          previousTravelHistory: "yes",
        },
      },
    ],
    { gender: "" },
  );

  assert.deepEqual([...fields].sort(), [
    "gender",
    "maritalStatus",
    "previousTravelHistory",
  ]);
});

test("VISA-CN checklist keeps three base documents and matches configured female rules", () => {
  const requirements = [
    { _id: "passport", name: "Passport", category: "personal" },
    { _id: "photo", name: "Photo 4x6", category: "personal" },
    { _id: "national-id", name: "National ID Card", category: "personal" },
    {
      _id: "female-extra",
      name: "Female Supporting Document",
      category: "other",
      applicabilityConditions: { gender: "female" },
    },
    {
      _id: "marriage",
      name: "Marriage Certificate",
      category: "family",
      applicabilityConditions: {
        gender: "female",
        maritalStatus: "married",
      },
    },
    {
      _id: "travel-history-yes",
      name: "Previous Travel Evidence",
      category: "other",
      applicabilityConditions: {
        gender: "female",
        previousTravelHistory: "yes",
      },
    },
    {
      _id: "age-range",
      name: "Age-specific Evidence",
      category: "other",
      applicabilityConditions: {
        gender: "female",
        minAge: 25,
        maxAge: 35,
      },
    },
  ];
  const matchingIds = (applicant) =>
    applicableDocumentRequirements(requirements, applicant).map(
      ({ _id }) => _id,
    );

  assert.deepEqual(matchingIds({ gender: "male", age: 30 }), [
    "passport",
    "photo",
    "national-id",
  ]);
  assert.deepEqual(
    matchingIds({
      gender: "female",
      maritalStatus: "single",
      previousTravelHistory: "no",
      age: 30,
    }),
    ["passport", "photo", "national-id", "female-extra", "age-range"],
  );
  assert.deepEqual(
    matchingIds({
      gender: "female",
      maritalStatus: "married",
      previousTravelHistory: "yes",
      age: 30,
    }),
    [
      "passport",
      "photo",
      "national-id",
      "female-extra",
      "marriage",
      "travel-history-yes",
      "age-range",
    ],
  );
  assert.equal(
    matchingIds({
      gender: "female",
      maritalStatus: "single",
      previousTravelHistory: "no",
      age: 36,
    }).includes("age-range"),
    false,
  );
  assert.equal(
    matchingIds({
      gender: "female",
      maritalStatus: "single",
      previousTravelHistory: "no",
      age: 36,
    }).includes("female-extra"),
    false,
  );
  assert.equal(
    matchingIds({
      gender: "female",
      maritalStatus: "single",
      previousTravelHistory: "no",
      age: 30,
    }).includes("marriage"),
    false,
  );
  // Re-running the pure applicability calculation on changed answers updates
  // the checklist immediately; no response from a prior selection is reused.
  assert.equal(
    matchingIds({ gender: "male", age: 30 }).includes("female-extra"),
    false,
  );
});

test("saved VISA-CN configuration applies every configured condition with AND logic", () => {
  const configuredRequirements = [
    { _id: "passport", name: "Passport", status: "ACTIVE", required: true },
    { _id: "photo", name: "Photo 4x6", status: "ACTIVE", required: true },
    { _id: "national-id", name: "National ID Card", status: "ACTIVE", required: true },
    {
      _id: "marriage",
      name: "Marriage Certificate",
      status: "ACTIVE",
      required: true,
      applicabilityConditions: {
        gender: "female",
        minAge: "18",
        maxAge: "30",
        maritalStatus: "married",
      },
    },
    ...["bank", "deposit"].map((id) => ({
      _id: id,
      name: id,
      status: "ACTIVE",
      required: true,
      applicabilityConditions: {
        gender: "female",
        minAge: "18",
        maxAge: "30",
        maritalStatus: "single",
        previousTravelHistory: "no",
      },
    })),
    {
      _id: "inactive-female",
      status: "INACTIVE",
      applicabilityConditions: { gender: "female" },
    },
  ];
  const names = (applicant) =>
    applicableDocumentRequirements(configuredRequirements, applicant).map(
      (item) => item.name,
    );
  const base = ["Passport", "Photo 4x6", "National ID Card"];

  assert.deepEqual(
    names({
      gender: "female",
      age: 25,
      maritalStatus: "single",
      previousTravelHistory: "yes",
    }),
    base,
  );
  assert.deepEqual(
    names({
      gender: "female",
      age: 25,
      maritalStatus: "single",
      previousTravelHistory: "no",
    }),
    [...base, "bank", "deposit"],
  );
  assert.deepEqual(
    names({
      gender: "female",
      age: 25,
      maritalStatus: "married",
      previousTravelHistory: "yes",
    }),
    [...base, "Marriage Certificate"],
  );
  assert.deepEqual(
    names({
      gender: "female",
      age: 25,
      maritalStatus: "married",
      previousTravelHistory: "no",
    }),
    [...base, "Marriage Certificate"],
  );
  assert.deepEqual(names({ gender: "male", age: 17 }), base);
  assert.deepEqual(names({ gender: "male", age: 31 }), base);
  assert.deepEqual(
    names({
      gender: "female",
      age: 18,
      maritalStatus: "married",
      previousTravelHistory: "yes",
    }),
    [...base, "Marriage Certificate"],
  );
  assert.deepEqual(
    names({
      gender: "female",
      age: 30,
      maritalStatus: "single",
      previousTravelHistory: "no",
    }),
    [...base, "bank", "deposit"],
  );
  assert.deepEqual(
    names({
      gender: "female",
      age: 17,
      maritalStatus: "single",
      previousTravelHistory: "no",
    }),
    base,
  );
  assert.deepEqual(
    names({
      gender: "female",
      age: 31,
      maritalStatus: "married",
      previousTravelHistory: "yes",
    }),
    base,
  );
});
