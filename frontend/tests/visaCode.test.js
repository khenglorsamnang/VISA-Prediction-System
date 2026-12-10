import test from "node:test";
import assert from "node:assert/strict";
import {
  detectVisaCodeCountryPrefix,
  durationCode,
  generateSuggestedVisaCode,
  getVisaCodeValidationError,
  replaceVisaCodeCountryPrefix,
} from "../src/utils/visaCode.js";
import {
  VISA_TYPE_OPTIONS,
  getEligibleVisaTypes,
  getVisaProgramsForType,
  isActiveVisaProgram,
  isVisaType,
} from "../src/utils/visaTypes.js";

const defaultVisa = {
  category: "Tourist",
  entryType: "Single",
  validity: "90 Days",
  allowedStayDays: "15",
  visaClass: "S",
  applicantNationality: "KHM",
};

test("VISA program types expose only the supported classifications", () => {
  assert.deepEqual(
    VISA_TYPE_OPTIONS.map((option) => option.value),
    ["FOREIGN_VISA", "KHMER_VISA"],
  );
  assert.equal(isVisaType("FOREIGN_VISA"), true);
  assert.equal(isVisaType("KHMER_VISA"), true);
  assert.equal(isVisaType("OTHER"), false);
});

test("application program options match applicant nationality and exclude inactive or unclassified records", () => {
  const programs = [
    { _id: "foreign-jp", visa_type: "FOREIGN_VISA", country: "Japan", active: true },
    { _id: "khmer-jp", visa_type: "KHMER_VISA", country: "Japan", active: true },
    { _id: "foreign-th", visa_type: "FOREIGN_VISA", country: "Thailand", status: "ACTIVE" },
    { _id: "inactive", visa_type: "KHMER_VISA", active: false },
    { _id: "legacy", country: "South Korea", active: true },
  ];

  assert.deepEqual(
    getEligibleVisaTypes(programs, "KHM").map((visa) => visa._id),
    ["khmer-jp"],
  );
  assert.deepEqual(
    getEligibleVisaTypes(programs, "Cambodian").map((visa) => visa._id),
    ["khmer-jp"],
  );
  assert.deepEqual(
    getEligibleVisaTypes(programs, "United States").map((visa) => visa._id),
    ["foreign-jp", "foreign-th"],
  );
  assert.deepEqual(getEligibleVisaTypes(programs, "").map((visa) => visa._id), []);
  assert.equal(isActiveVisaProgram({ active: "false", status: "ACTIVE" }), false);
});

test("selected VISA type exposes its active codes across configured countries", () => {
  const programs = [
    {
      _id: "foreign-jp",
      countryId: "jp",
      country: "Japan",
      country_code: "JP",
      visa_type: "FOREIGN_VISA",
      active: true,
    },
    {
      _id: "khmer-jp",
      countryId: "jp",
      country: "Japan",
      country_code: "JP",
      visa_type: "KHMER_VISA",
      active: true,
    },
    {
      _id: "khmer-th",
      countryId: "th",
      country: "Thailand",
      country_code: "TH",
      visa_type: "KHMER_VISA",
      status: "ACTIVE",
    },
  ];
  assert.deepEqual(
    getVisaProgramsForType(programs, "KHMER_VISA").map((visa) => visa._id),
    ["khmer-jp", "khmer-th"],
  );
  assert.deepEqual(
    getVisaProgramsForType(programs, "FOREIGN_VISA").map((visa) => visa._id),
    ["foreign-jp"],
  );
});

test("suggested code follows the existing VISA code format and selected ISO country", () => {
  assert.equal(
    generateSuggestedVisaCode({ isoCode: "JP" }, defaultVisa),
    "VISA-JP-TOU-SIN-V90D-15D-VS-KHM",
  );
  assert.match(
    generateSuggestedVisaCode({ isoCode: "th" }, defaultVisa),
    /^VISA-TH-/,
  );
  assert.match(
    generateSuggestedVisaCode({ isoCode: "KR" }, defaultVisa),
    /^VISA-KR-/,
  );
});

test("duration codes normalize days and years", () => {
  assert.equal(durationCode("90 Days"), "90D");
  assert.equal(durationCode("2 Years"), "2Y");
  assert.equal(durationCode("unknown"), "");
});

test("country prefix detection supports any ISO alpha-2 code and validates partial input", () => {
  assert.deepEqual(detectVisaCodeCountryPrefix("VISA-CH-TOU-SIN"), {
    status: "valid",
    countryCode: "CH",
  });
  assert.deepEqual(detectVisaCodeCountryPrefix("VISA-J"), {
    status: "incomplete",
  });
  assert.deepEqual(detectVisaCodeCountryPrefix("VISA-1P-TOU"), {
    status: "invalid",
  });
  assert.deepEqual(detectVisaCodeCountryPrefix("VISA-JPN-TOU"), {
    status: "invalid",
  });
});

test("changing country preserves the remaining manually entered VISA code segments", () => {
  assert.equal(
    replaceVisaCodeCountryPrefix("VISA-JP-CUSTOM-90D-KHM", "CN"),
    "VISA-CN-CUSTOM-90D-KHM",
  );
  assert.equal(
    replaceVisaCodeCountryPrefix("custom-segment", "TH"),
    "VISA-TH-CUSTOM-SEGMENT",
  );
});

test("VISA code validation checks required value, country prefix, and duplicates", () => {
  const country = { isoCode: "JP" };
  const savedVisas = [
    { _id: "saved-1", visaTypeCode: "VISA-JP-TOU-SIN-V90D-15D-VS-KHM" },
  ];

  assert.deepEqual(getVisaCodeValidationError("", country), {
    key: "visaCodeRequired",
  });
  assert.deepEqual(
    getVisaCodeValidationError("VISA-JP/TOU", country),
    { key: "checkVisaCode" },
  );
  assert.deepEqual(
    getVisaCodeValidationError("VISA-JP-TOU-SIN-V90D-15D-VS-KHM", {
      isoCode: "JPN",
    }),
    { key: "countryIsoCodeUnavailable" },
  );
  assert.deepEqual(
    getVisaCodeValidationError("VISA-TH-TOU-SIN-V90D-15D-VS-KHM", country),
    { key: "visaCodeCountryMismatch", prefix: "VISA-JP-" },
  );
  assert.deepEqual(
    getVisaCodeValidationError(savedVisas[0].visaTypeCode, country, savedVisas),
    { key: "visaCodeDuplicate" },
  );
  assert.equal(
    getVisaCodeValidationError(
      savedVisas[0].visaTypeCode,
      country,
      savedVisas,
      "saved-1",
    ),
    null,
  );
});
