import test from "node:test";
import assert from "node:assert/strict";
import {
  applyVisaCodeInputToConfiguration,
  applyVisaCodeToConfiguration,
  DISCRETIONARY_DURATION_LABEL,
  DISCRETIONARY_DURATION_TYPE,
  durationCode,
  extractVisaCodeCountryCode,
  findVisaCodeCountry,
  generateSuggestedVisaCode,
  getVisaCodeConfigurationMismatch,
  getVisaCodeCountryPrefix,
  getVisaPurposeFromCode,
  getVisaCodeValidationError,
  parseVisaCodeConfiguration,
  replaceVisaCodeCountryPrefix,
  replaceVisaCodeConfiguration,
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
  visaFormat: "S",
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

test("suggested code encodes configuration and selected ISO country", () => {
  assert.equal(
    generateSuggestedVisaCode({ isoCode: "JP" }, defaultVisa),
    "VISA-JP | TOU | SIN-V90D-15D | S | KHM",
  );
  assert.equal(
    generateSuggestedVisaCode({ isoCode: "th" }, defaultVisa),
    "VISA-TH | TOU | SIN-V90D-15D | S | KHM",
  );
  assert.equal(
    generateSuggestedVisaCode({ isoCode: "KR" }, defaultVisa),
    "VISA-KR | TOU | SIN-V90D-15D | S | KHM",
  );
  assert.equal(
    generateSuggestedVisaCode({ isoCode: "GB" }, defaultVisa),
    "VISA-UK | TOU | SIN-V90D-15D | S | KHM",
  );
});

test("pipe-format code parsing populates the configured fields without mixing segments", () => {
  const parsed = parseVisaCodeConfiguration(
    "VISA-UZ | TOU | MUL-V90-30D | S | KHM",
  );
  assert.deepEqual(
    {
      countryCode: parsed.countryCode,
      purposeCode: parsed.purposeCode,
      entryType: parsed.entryType,
      validity: parsed.validity,
      allowedStayDays: parsed.allowedStayDays,
      visaFormat: parsed.visaFormat,
      nationality: parsed.nationality,
      complete: parsed.complete,
      errors: parsed.errors,
    },
    {
      countryCode: "UZ",
      purposeCode: "TOU",
      entryType: "Multiple",
      validity: "90 Days",
      allowedStayDays: 30,
      visaFormat: "S",
      nationality: "KHM",
      complete: true,
      errors: [],
    },
  );
  assert.equal(getVisaPurposeFromCode("TOU", ["Tourist"]), "Tourist");
  assert.equal(getVisaPurposeFromCode("BUS", ["Business"]), "Business");
  assert.equal(getVisaPurposeFromCode("VIS", ["Visit"]), "Visit");
  assert.equal(getVisaPurposeFromCode("STU", ["Student"]), "Student");
  assert.equal(getVisaPurposeFromCode("STU", ["Tourist"]), null);
  assert.equal(
    parseVisaCodeConfiguration("VISA-UZ | VI")?.errors.length,
    0,
  );
  assert.equal(
    parseVisaCodeConfiguration(
      "VISA-UZ | TOU | MUL - V90 - 30D | S | KHM",
    ).complete,
    true,
  );
  assert.equal(
    parseVisaCodeConfiguration("VISA-UZ|TOU|MUL-V90-30D|E|KHM").visaFormat,
    "E",
  );
  const singleEntry = parseVisaCodeConfiguration(
    "VISA-UZ | TOU | SIN-V90-15D | E | KHM",
  );
  assert.equal(singleEntry.entryType, "Single");
  assert.equal(singleEntry.allowedStayDays, 15);
  assert.equal(singleEntry.visaFormat, "E");
  assert.equal(
    parseVisaCodeConfiguration(
      "VISA-UZ | TOU | DOU-V90-15D | S | KHM",
    ).entryType,
    "Double",
  );
});

test("VISA code separators normalize through the same token-aware parser", () => {
  const variants = [
    "VISA-HK | TOU | SIN-V90D-30D | E | KHM",
    "VISA-HK - TOU - SIN - V90D - 30D - E - KHM",
    "VISA-HK / TOU / SIN / V90D / 30D / E / KHM",
    "VISA-HK, TOU, SIN, V90D, 30D, E, KHM",
    "VISA-HK; TOU; SIN; V90D; 30D; E; KHM",
    "VISA-HK TOU SIN V90D 30D E KHM",
    "  VISA-HK\tTOU   SIN V90D 30D E KHM  ",
    "VISA-HK|TOU|SIN-V90D-30D|E|KHM",
    "VISA-HK-TOU-SIN-V90D-30D-E-KHM",
    "VISA-HK | TOU | SIN | V90D | 30D | E | KHM",
    "VISA-HK | TOU | SIN-V90D-30D | E | FOR",
    "visa-hk|tou|sin-v90d-30d|e|khm",
    "VISA-HK / TOU / SIN / V 90 DAYS / 30 DAYS / E / KHM",
    "VISA-HK / TOU / SIN-V 90-30D / E / KHM",
  ];

  for (const code of variants) {
    const nationality = code.endsWith("FOR") ? "FOR" : "KHM";
    const parsed = parseVisaCodeConfiguration(code, {
      purposes: ["Tourist"],
    });
    assert.equal(parsed.complete, true, code);
    assert.equal(parsed.countryCode, "HK", code);
    assert.equal(parsed.purposeCode, "TOU", code);
    assert.equal(parsed.entryToken, "SIN", code);
    assert.equal(parsed.validity, "90 Days", code);
    assert.equal(parsed.allowedStayDays, 30, code);
    assert.equal(parsed.visaFormat, "E", code);
    assert.equal(parsed.nationality, nationality, code);
    assert.equal(
      parsed.canonicalCode,
      `VISA-HK | TOU | SIN-V90D-30D | E | ${nationality}`,
      code,
    );
  }
});

test("spaced duration units normalize only to supported canonical codes", () => {
  const code = "visa-hk / tou / sin / v 90 days / 30 days / e / khm";
  const { configuration, parsed } = applyVisaCodeToConfiguration(
    code,
    defaultVisa,
    ["Tourist"],
  );
  assert.equal(parsed.complete, true);
  assert.equal(parsed.durationCode, "90D");
  assert.equal(parsed.allowedStayCode, "30D");
  assert.equal(parsed.canonicalCode, "VISA-HK | TOU | SIN-V90D-30D | E | KHM");
  assert.equal(configuration.visaTypeCode, parsed.canonicalCode);

  const yearDuration = parseVisaCodeConfiguration(
    "VISA-HK / TOU / SIN / V 1 YEAR / 2 MONTHS / E / KHM",
  );
  assert.equal(yearDuration.complete, true);
  assert.equal(yearDuration.durationCode, "1Y");
  assert.equal(yearDuration.allowedStayCode, "2M");

  const unsupported = parseVisaCodeConfiguration(
    "VISA-HK | TOU | SIN-V45 DAYS-30D | E | KHM",
  );
  assert.ok(unsupported.errors.includes("visaDuration"));

  const missingStayUnit = parseVisaCodeConfiguration(
    "VISA-HK | TOU | SIN-V90-30 | E | KHM",
  );
  assert.ok(missingStayUnit.errors.includes("allowedStay"));
});

test("365 days is recognized as the existing one-year duration in the form validation flow", () => {
  const code = "VISA-CN | TOU | MUL-V365D-DIS | S | KHM";
  const { configuration, parsed } = applyVisaCodeToConfiguration(
    code,
    defaultVisa,
    ["Tourist"],
  );
  assert.equal(parsed.complete, true);
  assert.equal(parsed.validity, "1 Year");
  assert.equal(parsed.validityDays, 365);
  assert.equal(parsed.durationCode, "1Y");
  assert.equal(parsed.allowedStayType, "DISCRETIONARY");
  assert.equal(
    parsed.canonicalCode,
    "VISA-CN | TOU | MUL-V1Y-DIS | S | KHM",
  );
  assert.equal(configuration.visaTypeCode, parsed.canonicalCode);
  assert.equal(configuration.validity, "1 Year");
  assert.deepEqual(
    getVisaCodeConfigurationMismatch(code, configuration, {
      purposes: ["Tourist"],
    }),
    [],
  );
  assert.equal(
    getVisaCodeValidationError(code, [], "", { purposes: ["Tourist"] }),
    null,
  );

  const compactVariation = parseVisaCodeConfiguration(
    "visa-cn/tou/mul-v365days-dis/s/khm",
  );
  assert.equal(compactVariation.complete, true);
  assert.equal(compactVariation.canonicalCode, parsed.canonicalCode);

  for (const duration of ["V12M", "V999D"]) {
    const unsupported = parseVisaCodeConfiguration(
      `VISA-CN | TOU | MUL-${duration}-DIS | S | KHM`,
    );
    assert.ok(unsupported.errors.includes("visaDuration"), duration);
    assert.equal(unsupported.canonicalCode, "", duration);
  }
});

test("custom purpose sub-codes are free text and survive configuration edits", () => {
  const variants = [
    [
      "VISA-AU | TOU (TS) | SIN-V90D-60D | E | FOR",
      "TS",
      "VISA-AU | TOU (TS) | SIN-V90D-60D | E | FOR",
    ],
    [
      "VISA-AU | TOU (BUS) | SIN-V90D-60D | E | FOR",
      "BUS",
      "VISA-AU | TOU (BUS) | SIN-V90D-60D | E | FOR",
    ],
    [
      "VISA-AU | TOU(TS) | SIN-V90D-60D | E | FOR",
      "TS",
      "VISA-AU | TOU (TS) | SIN-V90D-60D | E | FOR",
    ],
    [
      "VISA-AU | TOU - TS | SIN-V90D-60D | E | FOR",
      "TS",
      "VISA-AU | TOU (TS) | SIN-V90D-60D | E | FOR",
    ],
    [
      "VISA-AU | TOU (ts29) | SIN-V90D-60D | E | FOR",
      "ts29",
      "VISA-AU | TOU (ts29) | SIN-V90D-60D | E | FOR",
    ],
  ];

  for (const [code, subCode, canonicalCode] of variants) {
    const parsed = parseVisaCodeConfiguration(code, {
      purposes: ["Tourist"],
    });
    assert.equal(parsed.complete, true, code);
    assert.equal(parsed.purposeCode, "TOU", code);
    assert.equal(parsed.purposeSubCode, subCode, code);
    assert.equal(parsed.errors.length, 0, code);
    assert.equal(parsed.canonicalCode, canonicalCode, code);
  }

  const { configuration } = applyVisaCodeToConfiguration(
    variants[0][0],
    defaultVisa,
    ["Tourist"],
  );
  assert.equal(
    configuration.visaTypeCode,
    "VISA-AU | TOU (TS) | SIN-V90D-60D | E | FOR",
  );
  const edited = replaceVisaCodeConfiguration(
    configuration.visaTypeCode,
    {
      ...configuration,
      entryType: "Multiple",
    },
  );
  assert.equal(
    edited,
    "VISA-AU | TOU (TS) | MUL-V90D-60D | E | FOR",
  );

  const withoutSubCode = parseVisaCodeConfiguration(
    "VISA-AU | TOU | SIN-V90D-60D | E | FOR",
    { purposes: ["Tourist"] },
  );
  assert.equal(withoutSubCode.purposeSubCode, "");
  assert.equal(withoutSubCode.complete, true);
});

test("spaced business purpose sub-codes stay attached to the purpose during validation", () => {
  const variants = [
    "VISA-KH | BUS (E) | SIN-V90D-30D | E | FOR",
    "visa-kh | bus    (E) | sin-v90d-30d | e | for",
    "VISA-KH / BUS / (E) / SIN-V90D-30D / E / FOR",
  ];
  const canonical = "VISA-KH | BUS (E) | SIN-V90D-30D | E | FOR";

  for (const code of variants) {
    const parsed = parseVisaCodeConfiguration(code, {
      purposes: ["Business"],
    });
    assert.equal(parsed.complete, true, code);
    assert.equal(parsed.purposeCode, "BUS", code);
    assert.equal(parsed.purposeSubCode, "E", code);
    assert.equal(parsed.entryToken, "SIN", code);
    assert.equal(parsed.durationCode, "90D", code);
    assert.equal(parsed.allowedStayCode, "30D", code);
    assert.equal(parsed.canonicalCode, canonical, code);
  }

  const { configuration } = applyVisaCodeToConfiguration(
    variants[0],
    defaultVisa,
    ["Business"],
  );
  assert.equal(configuration.visaTypeCode, canonical);
  assert.deepEqual(
    getVisaCodeConfigurationMismatch(variants[0], configuration, {
      purposes: ["Business"],
    }),
    [],
  );
  assert.equal(
    getVisaCodeValidationError(variants[0], [], "", {
      purposes: ["Business"],
    }),
    null,
  );

  const extraSegment = parseVisaCodeConfiguration(
    "VISA-KH | BUS (E) | SIN-V90D-30D | E | FOR | EXTRA",
    { purposes: ["Business"] },
  );
  assert.ok(extraSegment.errors.includes("codeFormat"));
  assert.equal(extraSegment.canonicalCode, "");

  const incomplete = parseVisaCodeConfiguration(
    "VISA-KH | BUS (E) | SIN-V90D-30D | E",
    { purposes: ["Business"] },
  );
  assert.equal(incomplete.complete, false);
  assert.equal(incomplete.canonicalCode, "");
});

test("typing a complete code keeps the input text unchanged while parsing fields", () => {
  const inputCode = "VISA-AU|TOU(TS)|SIN-V90D-60D|E|FOR";
  const { configuration, parsed } = applyVisaCodeInputToConfiguration(
    inputCode,
    defaultVisa,
    ["Tourist"],
  );

  assert.equal(configuration.visaTypeCode, inputCode);
  assert.equal(configuration.category, "Tourist");
  assert.equal(configuration.entryType, "Single");
  assert.equal(configuration.allowedStayDays, "60");
  assert.equal(parsed.complete, true);
  assert.equal(
    parsed.canonicalCode,
    "VISA-AU | TOU (TS) | SIN-V90D-60D | E | FOR",
  );
});

test("purpose is optional only when the remaining configuration tokens are unambiguous", () => {
  const parsed = parseVisaCodeConfiguration(
    "VISA-HK / SIN / V90D / 30D / E / KHM",
  );
  assert.equal(parsed.complete, true);
  assert.equal(parsed.purposeCode, "");
  assert.equal(
    parsed.canonicalCode,
    "VISA-HK | SIN-V90D-30D | E | KHM",
  );

  const unknownPurpose = parseVisaCodeConfiguration(
    "VISA-HK / XYZ / SIN / V90D / 30D / E / KHM",
    { purposes: ["Tourist"] },
  );
  assert.ok(unknownPurpose.errors.includes("travelPurpose"));
  assert.equal(unknownPurpose.entryToken, "SIN");
});

test("flexible separators retain unknown tokens and report their segment", () => {
  const invalidEntry = parseVisaCodeConfiguration(
    "VISA-HK / TOU / BAD / V90D / 30D / E / KHM",
    { purposes: ["Tourist"] },
  );
  assert.ok(invalidEntry.errors.includes("entryType"));
  assert.ok(invalidEntry.unrecognizedSegments.includes("BAD"));

  const malformed = parseVisaCodeConfiguration(
    "VISA-HK / TOU / SIN / V90D / 30D / E / KHM / EXTRA",
    { purposes: ["Tourist"] },
  );
  assert.ok(malformed.errors.includes("codeFormat"));
  assert.ok(malformed.unrecognizedSegments.includes("EXTRA"));
});

test("pasting a complete code populates all configuration fields immediately", () => {
  const code = "VISA-UZ | TOU | MUL-V90-30D | E | KHM";
  const countries = [
    { _id: "uz", isoCode: "UZ", name: "Uzbekistan", active: true },
  ];
  const purposes = ["Tourist", "Business", "Visit"];
  const { configuration, parsed } = applyVisaCodeToConfiguration(
    code,
    defaultVisa,
    purposes,
  );
  const country = findVisaCodeCountry(code, countries);

  assert.equal(country?._id, "uz");
  assert.equal(configuration.category, "Tourist");
  assert.equal(configuration.entryType, "Multiple");
  assert.equal(configuration.validity, "90 Days");
  assert.equal(configuration.allowedStayDays, "30");
  assert.equal(configuration.visaFormat, "E");
  assert.equal(configuration.visaClass, "E");
  assert.equal(configuration.applicantNationality, "KHM");
  assert.equal(
    configuration.visaTypeCode,
    "VISA-UZ | TOU | MUL-V90D-30D | E | KHM",
  );
  assert.equal(parsed.complete, true);
  assert.deepEqual(
    getVisaCodeConfigurationMismatch(code, configuration),
    [],
  );
});

test("configured duration and stay tokens map to the values used by the form", () => {
  const durationValues = [
    ["V30", "30 Days"],
    ["V60", "60 Days"],
    ["V90", "90 Days"],
    ["V180", "180 Days"],
    ["V1Y", "1 Year"],
    ["V2Y", "2 Years"],
    ["V5Y", "5 Years"],
    ["V10Y", "10 Years"],
  ];
  for (const [token, expected] of durationValues) {
    const parsed = parseVisaCodeConfiguration(
      `VISA-UZ | TOU | SIN-${token}-15D | S | KHM`,
    );
    assert.equal(parsed.validity, expected);
  }
  for (const days of [15, 30, 60, 90]) {
    const parsed = parseVisaCodeConfiguration(
      `VISA-UZ | TOU | SIN-V90-${days}D | S | KHM`,
    );
    assert.equal(parsed.allowedStayDays, days);
  }
  for (const months of [1, 2, 3, 6]) {
    const parsed = parseVisaCodeConfiguration(
      `VISA-UK | TOU | MUL-V10Y-${months}M | E | KHM`,
    );
    assert.equal(parsed.allowedStayMonths, months);
    assert.equal(parsed.allowedStayDays, null);
    assert.equal(parsed.allowedStayType, "FIXED");
  }

  const unsupported = parseVisaCodeConfiguration(
    "VISA-UZ | TOU | MUL-V90D-0D | E | KHM",
  );
  assert.deepEqual(unsupported.errors, ["allowedStay"]);
  assert.equal(unsupported.validity, "90 Days");
  assert.equal(unsupported.allowedStayDays, null);
  assert.equal(
    generateSuggestedVisaCode(
      { isoCode: "UZ" },
      { ...defaultVisa, allowedStayDays: "0" },
    ),
    "",
  );
});

test("allowed-stay codes accept positive day, month, and year values plus DIS", () => {
  const cases = [
    ["28D", 28, "D"],
    ["45D", 45, "D"],
    ["365D", 365, "D"],
    ["8M", 8, "M"],
    ["12M", 12, "M"],
    ["2Y", 2, "Y"],
    ["10Y", 10, "Y"],
  ];

  for (const [stayCode, value, unit] of cases) {
    const parsed = parseVisaCodeConfiguration(
      `VISA-MM | TOU | DIS-DIS-${stayCode} | E | FOR`,
    );
    assert.equal(parsed.complete, true, stayCode);
    assert.equal(parsed.allowedStayValue, value, stayCode);
    assert.equal(parsed.allowedStayUnit, unit, stayCode);
    assert.equal(parsed.allowedStayCode, stayCode, stayCode);
    assert.equal(
      parsed.allowedStayDays,
      unit === "D" ? value : null,
      stayCode,
    );
    assert.equal(
      parsed.allowedStayMonths,
      unit === "M" ? value : null,
      stayCode,
    );
  }

  const embassyStay = parseVisaCodeConfiguration(
    "VISA-MM | TOU | DIS-DIS-DIS | E | FOR",
  );
  assert.equal(embassyStay.complete, true);
  assert.equal(embassyStay.allowedStayValue, null);
  assert.equal(embassyStay.allowedStayUnit, "EMBASSY_DETERMINED");
  assert.equal(embassyStay.allowedStayCode, "DIS");
});

test("year durations and month-based stays parse, persist, and generate distinctly", () => {
  const examples = [
    {
      code: "VISA-UK | TOU | MUL - V10Y - 6M | E | KHM",
      validity: "10 Years",
      validityDays: 3650,
      allowedStayMonths: 6,
      visaFormat: "E",
    },
    {
      code: "VISA-UK | TOU | MUL-V5Y-3M | S | KHM",
      validity: "5 Years",
      validityDays: 1825,
      allowedStayMonths: 3,
      visaFormat: "S",
    },
  ];

  for (const expected of examples) {
    const parsed = parseVisaCodeConfiguration(expected.code);
    assert.equal(parsed.complete, true, expected.code);
    assert.equal(parsed.countryCode, "UK");
    assert.equal(parsed.entryType, "Multiple");
    assert.equal(parsed.validity, expected.validity);
    assert.equal(parsed.validityDays, expected.validityDays);
    assert.equal(parsed.allowedStayType, "FIXED");
    assert.equal(parsed.allowedStayDays, null);
    assert.equal(parsed.allowedStayMonths, expected.allowedStayMonths);
    assert.equal(parsed.visaFormat, expected.visaFormat);
    assert.deepEqual(parsed.errors, []);

    const { configuration } = applyVisaCodeToConfiguration(
      expected.code,
      defaultVisa,
      ["Tourist"],
    );
    assert.equal(configuration.allowedStayDays, null);
    assert.equal(
      configuration.allowedStayMonths,
      String(expected.allowedStayMonths),
    );
    assert.equal(configuration.visaFormat, expected.visaFormat);
    assert.deepEqual(
      getVisaCodeConfigurationMismatch(expected.code, configuration),
      [],
    );
    assert.ok(
      getVisaCodeConfigurationMismatch(expected.code, {
        ...configuration,
        allowedStayValue: expected.allowedStayMonths + 1,
      }).includes("allowedStayDays"),
    );
    assert.equal(
      generateSuggestedVisaCode({ isoCode: "GB" }, configuration),
      expected.code.replace(/\s*-\s*/g, "-"),
    );
  }
});

test("DIS duration is independent from allowed stay and generates consistently", () => {
  const code = "VISA-IN | TOU | DOU-DIS-30D | E | KHM";
  const parsed = parseVisaCodeConfiguration(code);
  assert.equal(parsed.complete, true);
  assert.equal(parsed.entryType, "Double");
  assert.equal(parsed.validity, DISCRETIONARY_DURATION_LABEL);
  assert.equal(parsed.validityDays, null);
  assert.equal(parsed.durationCode, "DIS");
  assert.equal(parsed.durationType, DISCRETIONARY_DURATION_TYPE);
  assert.equal(parsed.allowedStayDays, 30);

  const { configuration } = applyVisaCodeToConfiguration(
    code,
    defaultVisa,
    ["Tourist"],
  );
  assert.equal(configuration.validity, DISCRETIONARY_DURATION_LABEL);
  assert.equal(configuration.durationType, DISCRETIONARY_DURATION_TYPE);
  assert.equal(configuration.allowedStayDays, "30");
  assert.deepEqual(getVisaCodeConfigurationMismatch(code, configuration), []);
  assert.equal(
    generateSuggestedVisaCode(
      { isoCode: "IN" },
      {
        ...configuration,
        entryType: "Double",
        allowedStayDays: "30",
      },
    ),
    code,
  );
  assert.equal(
    replaceVisaCodeConfiguration(code, {
      ...configuration,
      allowedStayValue: 60,
      allowedStayCode: "60D",
      allowedStayDays: "60",
    }),
    "VISA-IN | TOU | DOU-DIS-60D | E | KHM",
  );
});

test("DIS is accepted independently in entry, duration, and allowed-stay positions", () => {
  const cases = [
    {
      segments: "DIS-DIS-DIS",
      entryType: DISCRETIONARY_DURATION_LABEL,
      validity: DISCRETIONARY_DURATION_LABEL,
      allowedStayType: DISCRETIONARY_DURATION_TYPE,
      allowedStayDays: null,
    },
    {
      segments: "SIN-DIS-DIS",
      entryType: "Single",
      validity: DISCRETIONARY_DURATION_LABEL,
      allowedStayType: DISCRETIONARY_DURATION_TYPE,
      allowedStayDays: null,
    },
    {
      segments: "DOU-DIS-30D",
      entryType: "Double",
      validity: DISCRETIONARY_DURATION_LABEL,
      allowedStayType: "FIXED",
      allowedStayDays: 30,
    },
    {
      segments: "MUL-V90-30D",
      entryType: "Multiple",
      validity: "90 Days",
      allowedStayType: "FIXED",
      allowedStayDays: 30,
    },
    {
      segments: "DIS-V90-60D",
      entryType: DISCRETIONARY_DURATION_LABEL,
      validity: "90 Days",
      allowedStayType: "FIXED",
      allowedStayDays: 60,
    },
    {
      segments: "MUL-DIS-15D",
      entryType: "Multiple",
      validity: DISCRETIONARY_DURATION_LABEL,
      allowedStayType: "FIXED",
      allowedStayDays: 15,
    },
    {
      segments: "MUL-V90-DIS",
      entryType: "Multiple",
      validity: "90 Days",
      allowedStayType: DISCRETIONARY_DURATION_TYPE,
      allowedStayDays: null,
    },
  ];

  for (const expected of cases) {
    const code = `VISA-NZ | TOU | ${expected.segments} | E | KHM`;
    const parsed = parseVisaCodeConfiguration(code);
    assert.equal(
      findVisaCodeCountry(code, [
        { isoCode: "NZ", name: "New Zealand", active: true },
      ])?.name,
      "New Zealand",
    );
    assert.equal(parsed.complete, true, code);
    assert.equal(parsed.countryCode, "NZ");
    assert.equal(parsed.entryType, expected.entryType);
    assert.equal(parsed.validity, expected.validity);
    assert.equal(parsed.allowedStayType, expected.allowedStayType);
    assert.equal(parsed.allowedStayDays, expected.allowedStayDays);
    assert.deepEqual(parsed.errors, []);

    const { configuration } = applyVisaCodeToConfiguration(
      code,
      defaultVisa,
      ["Tourist"],
    );
    assert.equal(configuration.visaTypeCode, parsed.canonicalCode);
    assert.deepEqual(getVisaCodeConfigurationMismatch(code, configuration), []);
    assert.equal(
      generateSuggestedVisaCode({ isoCode: "NZ" }, configuration),
      parsed.canonicalCode,
    );
  }

  const allDiscretionaryCode =
    "VISA-NZ | TOU | DIS-DIS-DIS | E | KHM";
  assert.equal(
    replaceVisaCodeConfiguration(allDiscretionaryCode, {
      ...defaultVisa,
      entryType: "Single",
      validity: "90 Days",
      allowedStayType: "FIXED",
      allowedStayDays: "30",
      visaFormat: "E",
      visaClass: "E",
    }),
    "VISA-NZ | TOU | SIN-V90D-30D | E | KHM",
  );

  const generatedCode = "VISA-NZ-TOU-DIS-DIS-DIS-E-KHM";
  const generated = parseVisaCodeConfiguration(generatedCode);
  assert.equal(generated.complete, true);
  assert.equal(generated.entryType, DISCRETIONARY_DURATION_LABEL);
  assert.equal(generated.durationType, DISCRETIONARY_DURATION_TYPE);
  assert.equal(generated.allowedStayType, DISCRETIONARY_DURATION_TYPE);
  assert.equal(
    parseVisaCodeConfiguration(
      "VISA-NZ | TOU | SIN-V90-30D | DIS | KHM",
    ).complete,
    false,
  );
  assert.ok(
    parseVisaCodeConfiguration(
      "VISA-NZ | TOU | SIN-V90-30D | DIS | KHM",
    ).errors.includes("visaFormat"),
  );

  let typedConfiguration = { ...defaultVisa };
  for (let index = 1; index <= allDiscretionaryCode.length; index += 1) {
    typedConfiguration = applyVisaCodeToConfiguration(
      allDiscretionaryCode.slice(0, index),
      typedConfiguration,
      ["Tourist"],
    ).configuration;
  }
  assert.equal(typedConfiguration.entryType, DISCRETIONARY_DURATION_LABEL);
  assert.equal(typedConfiguration.validity, DISCRETIONARY_DURATION_LABEL);
  assert.equal(
    typedConfiguration.allowedStayType,
    DISCRETIONARY_DURATION_TYPE,
  );
  assert.equal(typedConfiguration.allowedStayDays, null);
});

test("character-by-character input converges to the same parsed form values", () => {
  const code = "VISA-UZ | TOU | MUL-V90-30D | E | KHM";
  let configuration = { ...defaultVisa };
  for (let index = 1; index <= code.length; index += 1) {
    configuration = applyVisaCodeToConfiguration(
      code.slice(0, index),
      configuration,
      ["Tourist", "Business", "Visit"],
    ).configuration;
  }

  assert.equal(configuration.entryType, "Multiple");
  assert.equal(configuration.validity, "90 Days");
  assert.equal(configuration.allowedStayDays, "30");
  assert.equal(configuration.visaFormat, "E");
  assert.equal(configuration.applicantNationality, "KHM");
});

test("partial and invalid VISA code input does not guess incomplete segments", () => {
  assert.equal(
    parseVisaCodeConfiguration("VISA-U")?.countryCode,
    "",
  );
  assert.equal(
    parseVisaCodeConfiguration("VISA-UZ")?.countryCode,
    "UZ",
  );
  const partial = parseVisaCodeConfiguration("VISA-UZ | TOU");
  assert.equal(partial.purposeCode, "TOU");
  assert.equal(partial.entryType, "");
  assert.equal(partial.complete, false);

  const invalid = parseVisaCodeConfiguration(
    "VISA-UZ | TOU | BAD-V90-30D | X | KHM",
  );
  assert.deepEqual(invalid.errors, ["entryType", "visaFormat"]);
  assert.equal(invalid.entryType, "");
  assert.equal(invalid.visaFormat, "");
  assert.ok(
    parseVisaCodeConfiguration("VISA-UZ | TOU | S-V90-30D | E | KHM")
      .errors.includes("entryType"),
  );
});

test("invalid VISA code segments report their own segment", () => {
  const invalidCodes = [
    ["VISA-UK | TO | MUL-V90-30D | E | KHM", "travelPurpose"],
    ["VISA-UK | TOU | BAD-V90-30D | E | KHM", "entryType"],
    ["VISA-UK | TOU | MUL-V45-30D | E | KHM", "visaDuration"],
    ["VISA-UK | TOU | MUL-V90-0M | E | KHM", "allowedStay"],
    ["VISA-UK | TOU | MUL-V90-30D | X | KHM", "visaFormat"],
    ["VISA-UK | TOU | MUL-V90-30D | E | KH", "nationality"],
  ];
  for (const [code, segment] of invalidCodes) {
    assert.ok(
      parseVisaCodeConfiguration(code).errors.includes(segment),
      `${segment} should be rejected in ${code}`,
    );
  }
});

test("manual configuration updates preserve recognized segments and flag mismatches", () => {
  const code = "VISA-UZ | TOU | SIN-V90-15D | S | KHM";
  const configuration = {
    ...defaultVisa,
    entryType: "Multiple",
    allowedStayDays: "30",
    visaFormat: "E",
    visaClass: "E",
  };
  const updated = replaceVisaCodeConfiguration(code, configuration);
  assert.equal(updated, "VISA-UZ | TOU | MUL-V90D-30D | E | KHM");
  assert.deepEqual(getVisaCodeConfigurationMismatch(updated, configuration), []);
  assert.ok(
    getVisaCodeConfigurationMismatch(code, configuration).includes("entryType"),
  );
});

test("legacy generated codes remain readable", () => {
  const parsed = parseVisaCodeConfiguration(
    "VISA-UZ-TOU-MUL-V90D-30D-E-KHM",
  );
  assert.equal(parsed.format, "generated");
  assert.equal(parsed.countryCode, "UZ");
  assert.equal(parsed.entryType, "Multiple");
  assert.equal(parsed.validity, "90 Days");
  assert.equal(parsed.allowedStayDays, 30);
  assert.equal(parsed.visaFormat, "E");
  assert.equal(parsed.complete, true);
});

test("legacy nine-segment codes keep a 30D stay in the days field", () => {
  const code = "VISA-KH-TOU-T-SIN-V90D-30D-E-FOR";
  const parsed = parseVisaCodeConfiguration(code);
  assert.equal(parsed.format, "generated-extended");
  assert.equal(parsed.countryCode, "KH");
  assert.equal(parsed.entryType, "Single");
  assert.equal(parsed.validity, "90 Days");
  assert.equal(parsed.allowedStayType, "FIXED");
  assert.equal(parsed.allowedStayDays, 30);
  assert.equal(parsed.allowedStayMonths, null);
  assert.equal(parsed.visaFormat, "E");
  assert.equal(parsed.nationality, "FOR");
  assert.deepEqual(parsed.unrecognizedSegments, ["T"]);
  assert.equal(parsed.complete, true);
  assert.deepEqual(parsed.errors, []);

  const configuration = applyVisaCodeToConfiguration(
    code,
    {
      ...defaultVisa,
      visa_type: "FOREIGN_VISA",
      allowedStayDays: "",
      allowedStayMonths: "30",
    },
    ["Tourist"],
  ).configuration;
  assert.equal(configuration.allowedStayDays, "30");
  assert.equal(configuration.allowedStayMonths, null);
  assert.equal(configuration.allowedStayType, "FIXED");
  assert.equal(configuration.visa_type, "FOREIGN_VISA");
  assert.equal(configuration.applicantNationality, "FOR");
  assert.deepEqual(
    getVisaCodeConfigurationMismatch(code, configuration),
    [],
  );
});

test("China pipe codes keep destination, entry, stay, and format in separate fields", () => {
  const parsed = parseVisaCodeConfiguration(
    "VISA-CN | TOU | SIN-V90D-30D | S | KHM",
  );
  assert.equal(parsed.complete, true);
  assert.equal(parsed.countryCode, "CN");
  assert.equal(parsed.purposeCode, "TOU");
  assert.equal(parsed.entryType, "Single");
  assert.equal(parsed.validity, "90 Days");
  assert.equal(parsed.allowedStayDays, 30);
  assert.equal(parsed.allowedStayMonths, null);
  assert.equal(parsed.visaFormat, "S");
  assert.equal(parsed.nationality, "KHM");
  assert.deepEqual(parsed.errors, []);
});

test("country changes replace only the VISA country prefix", () => {
  const unitedKingdom = { isoCode: "GB" };
  assert.equal(getVisaCodeCountryPrefix(unitedKingdom), "UK");
  assert.equal(
    replaceVisaCodeCountryPrefix("VISA-CN-TOU-SIN-V90D", unitedKingdom),
    "VISA-UK-TOU-SIN-V90D",
  );
  assert.equal(
    replaceVisaCodeCountryPrefix("VISA-TOURIST-001", { isoCode: "JP" }),
    "VISA-JP-TOURIST-001",
  );
  assert.equal(
    replaceVisaCodeCountryPrefix("", unitedKingdom),
    "VISA-UK",
  );
});

test("duration codes normalize days and years", () => {
  assert.equal(durationCode("90 Days"), "90D");
  assert.equal(durationCode("365 Days"), "1Y");
  assert.equal(durationCode("2 Years"), "2Y");
  assert.equal(durationCode("unknown"), "");
});

test("VISA code country parsing supports standard and extended prefixes", () => {
  assert.equal(extractVisaCodeCountryCode("VISA-AU"), "AU");
  assert.equal(extractVisaCodeCountryCode("visa-us"), "US");
  assert.equal(extractVisaCodeCountryCode("VISA-KH"), "KH");
  assert.equal(extractVisaCodeCountryCode("VISA-GB"), "GB");
  assert.equal(
    extractVisaCodeCountryCode(
      "VISA-AU1 TOU (TS) | DIS-DIS-3M|E|KHM",
    ),
    "AU",
  );
  assert.equal(extractVisaCodeCountryCode("VISA-TOURIST-001|KHM"), "");
  assert.equal(extractVisaCodeCountryCode("VISA-AUS"), "");
});

test("VISA country detection resolves only matching active country records", () => {
  const countries = [
    { _id: "au", isoCode: "AU", name: "Australia", active: true },
    { _id: "us", isoCode: "US", name: "United States", active: true },
    { _id: "kh", isoCode: "KH", name: "Cambodia", active: true },
    { _id: "gb", isoCode: "GB", name: "United Kingdom", active: true },
    { _id: "hk", isoCode: "HK", name: "Hong Kong", active: true },
    { _id: "xx", isoCode: "XX", name: "Archived", active: false },
  ];

  assert.equal(findVisaCodeCountry("VISA-AU", countries)._id, "au");
  assert.equal(findVisaCodeCountry("VISA-US", countries)._id, "us");
  assert.equal(findVisaCodeCountry("VISA-KH", countries)._id, "kh");
  assert.equal(findVisaCodeCountry("VISA-GB", countries)._id, "gb");
  assert.equal(findVisaCodeCountry("VISA-UK", countries)._id, "gb");
  assert.equal(
    findVisaCodeCountry(
      "VISA-AU1 TOU (TS) | DIS-DIS-3M|E|KHM",
      countries,
    )._id,
    "au",
  );
  assert.equal(findVisaCodeCountry("VISA-XX", countries), null);
  assert.equal(findVisaCodeCountry("VISA-TOURIST-001|KHM", countries), null);
});

test("custom VISA codes allow spaces, punctuation, and country-independent formats", () => {
  const codes = [
    "VISA-AU1 TOU (TS) | DIS-DIS-3M|E|KHM",
    "VISA-AU1|TOU|KHM",
    "VISA-JP-CONDITIONAL",
    "VISA-TOURIST-001|KHM",
    "Visa agency / custom (segment) | Khm",
  ];

  for (const code of codes) {
    assert.equal(getVisaCodeValidationError(code), null);
  }
  assert.equal(parseVisaCodeConfiguration("VISA-JP-CONDITIONAL"), null);
  assert.equal(getVisaCodeValidationError(`  ${codes[0]}  `), null);
  assert.equal(getVisaCodeValidationError("X".repeat(101)), null);
});

test("VISA code validation rejects only blank values and duplicate codes", () => {
  const savedVisas = [
    { _id: "saved-1", visaTypeCode: "VISA-AU1 TOU (TS) | DIS-DIS-3M|E|KHM" },
  ];

  assert.deepEqual(getVisaCodeValidationError("", []), {
    key: "visaCodeRequired",
  });
  assert.deepEqual(getVisaCodeValidationError(" \t ", []), {
    key: "visaCodeRequired",
  });
  assert.deepEqual(
    getVisaCodeValidationError(
      savedVisas[0].visaTypeCode.toLowerCase(),
      savedVisas,
    ),
    { key: "visaCodeDuplicate" },
  );
  assert.equal(
    getVisaCodeValidationError(
      `${savedVisas[0].visaTypeCode} (Updated)`,
      savedVisas,
      "saved-1",
    ),
    null,
  );
  assert.deepEqual(
    getVisaCodeValidationError(
      "VISA-HK / TOU / SIN / V90D / 30D / E / KHM",
      [
        {
          _id: "saved-2",
          visaTypeCode: "VISA-HK | TOU | SIN-V90D-30D | E | KHM",
        },
      ],
    ),
    { key: "visaCodeDuplicate" },
  );
});
