import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  genderForVisaCodeChange,
  isChinaVisaCode,
  isValidApplicantGender,
} from "../src/utils/applicationGender.js";

const applicationCreatorSource = readFileSync(
  new URL("../src/components/ApplicationCreator.jsx", import.meta.url),
  "utf8",
);
const requirementsManagementSource = readFileSync(
  new URL("../src/pages/PremiumRequirementsPage.jsx", import.meta.url),
  "utf8",
);

test("gender is conditional on a VISA-CN code prefix", () => {
  assert.equal(isChinaVisaCode("VISA-CN"), true);
  assert.equal(isChinaVisaCode("visa-cn-tourist-001"), true);
  assert.equal(isChinaVisaCode("VISA-US-TOU"), false);
  assert.equal(isChinaVisaCode("VISA-KH-TOU"), false);
});

test("only male and female are valid applicant gender values", () => {
  assert.equal(isValidApplicantGender("male"), true);
  assert.equal(isValidApplicantGender("female"), true);
  assert.equal(isValidApplicantGender("Male"), false);
  assert.equal(isValidApplicantGender(""), false);
});

test("gender clears when switching away from China VISA and stays cleared on return", () => {
  assert.equal(
    genderForVisaCodeChange("male", "VISA-CN-TOU", "VISA-CN-BUS"),
    "male",
  );
  assert.equal(
    genderForVisaCodeChange("male", "VISA-CN-TOU", "VISA-US-TOU"),
    "",
  );
  assert.equal(
    genderForVisaCodeChange("", "VISA-US-TOU", "VISA-CN-TOU"),
    "",
  );
});

test("ApplicationCreator gates, validates, and persists the conditional gender", () => {
  assert.match(applicationCreatorSource, /\{requestsGender && \(\s*<fieldset/);
  assert.match(
    applicationCreatorSource,
    /requiresChinaGender && !isValidApplicantGender\(gender\)/,
  );
  assert.match(
    applicationCreatorSource,
    /genderForVisaCodeChange\([\s\S]*?selectedVisaType\?\.visaTypeCode/,
  );
  assert.match(
    applicationCreatorSource,
    /\.\.\.\(requiresChinaGender \? \{ gender \} : \{\}\)/,
  );
  assert.match(
    applicationCreatorSource,
    /gender: requiresChinaGender \? gender : ""/,
  );
  assert.match(
    applicationCreatorSource,
    /isFemaleChinaApplicant = requiresChinaGender && gender === "female"/,
  );
  assert.match(
    applicationCreatorSource,
    /isFemaleChinaApplicant \|\| documentConditionFields\.has\("maritalStatus"\)/,
  );
  assert.match(
    applicationCreatorSource,
    /isFemaleChinaApplicant[\s\S]*documentConditionFields\.has\("previousTravelHistory"\)/,
  );
  assert.match(
    applicationCreatorSource,
    /applicableDocumentRequirements\(requirements, applicantConditionValues\)/,
  );
  assert.match(
    applicationCreatorSource,
    /age: calculateApplicantAge\(applicant\.dateOfBirth\)/,
  );
  assert.doesNotMatch(applicationCreatorSource, /serverApplicableRequirements/);
  assert.match(
    applicationCreatorSource,
    /if \([\s\S]*!hasDocuments[\s\S]*hasApplicableEmploymentRequirements[\s\S]*\) \{\s*return null;/,
  );
});

test("Requirements Management does not expose configurable age bounds", () => {
  assert.doesNotMatch(requirementsManagementSource, /t\("ageRange"\)/);
  assert.doesNotMatch(requirementsManagementSource, /t\("minimumAge"\)/);
  assert.doesNotMatch(requirementsManagementSource, /t\("maximumAge"\)/);
});
