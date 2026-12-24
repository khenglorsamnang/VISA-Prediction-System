import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import test from "node:test";
import khmerCountryNames from "i18n-iso-countries/langs/km.json" with {
  type: "json",
};

import {
  buildCountryOptions,
  filterCountryOptions,
  getCountryDisplayName,
  getCountryDisplayNameForVisaType,
  getVisaDestinationFilterOptions,
  getVisaDestinationForCountryId,
  getVisaDestinationOptions,
  getNationalityCountryOptions,
  getSelectableCountriesForVisaType,
  resolveVisaCodeCountrySelection,
  getSupportedCountriesForVisaType,
  normalizeNationalityCountryCode,
  visaMatchesDestination,
  VISA_DESTINATIONS_BY_TYPE,
  SUPPORTED_COUNTRY_CODES_BY_VISA_TYPE,
} from "../src/pages/countryDropdownUtils.js";
import { getVisaTypeForNationality } from "../src/utils/visaTypes.js";
import { generateSuggestedVisaCode } from "../src/utils/visaCode.js";

const flagAssets = new Set(
  readdirSync(new URL("../node_modules/flag-icons/flags/4x3/", import.meta.url))
    .map((fileName) => fileName.replace(/\.svg$/, "").toUpperCase()),
);
const countries = [
  { _id: "jp", isoCode: "JP", name: "Japan" },
  { _id: "hk", isoCode: "HK", name: "Hong Kong" },
  { _id: "kh", isoCode: "KH", name: "Cambodia" },
  { _id: "us", isoCode: "US", name: "United States" },
];

test("country options sort by the active display name", () => {
  const options = buildCountryOptions(countries, "en");

  assert.deepEqual(
    options.map((country) => country.displayName),
    ["Cambodia", "Hong Kong", "Japan", "United States"],
  );
});

test("Khmer names are localized and searchable with English names or ISO codes", () => {
  const options = buildCountryOptions(countries, "kh");

  assert.equal(
    options.find((country) => country.isoCode === "JP").displayName,
    "ជប៉ុន",
  );
  assert.equal(
    options.find((country) => country.isoCode === "KH").displayName,
    "កម្ពុជា",
  );
  assert.equal(
    options.find((country) => country.isoCode === "HK").displayName,
    "ហុងកុង",
  );
  assert.deepEqual(
    filterCountryOptions(options, "កម្ពុជា", "kh").map((country) => country.isoCode),
    ["KH"],
  );
  assert.deepEqual(
    filterCountryOptions(options, "Japan", "kh").map((country) => country.isoCode),
    ["JP"],
  );
  assert.deepEqual(
    filterCountryOptions(options, "HK", "kh").map((country) => country.isoCode),
    ["HK"],
  );
});

test("missing localized names fall back to the English country name", () => {
  const options = buildCountryOptions(
    [{ _id: "unknown", isoCode: "ZZ", name: "Example Territory" }],
    "kh",
  );

  assert.equal(options[0].displayName, "Example Territory");
});

test("nationality options cover the ISO dataset and filter names and alpha-2 codes", () => {
  const options = getNationalityCountryOptions("en");
  const testedCountries = {
    AD: "Andorra",
    KH: "Cambodia",
    US: "United States",
    GB: "United Kingdom",
    TH: "Thailand",
    VN: "Vietnam",
    CN: "China",
    JP: "Japan",
  };

  assert.equal(options.length, 250);
  for (const [isoCode, name] of Object.entries(testedCountries)) {
    assert.equal(
      options.find((country) => country.isoCode === isoCode)?.displayName,
      name,
    );
    assert.deepEqual(
      filterCountryOptions(options, isoCode, "en").map(
        (country) => country.isoCode,
      ),
      [isoCode],
    );
    assert.ok(
      filterCountryOptions(options, name, "en").some(
        (country) => country.isoCode === isoCode,
      ),
      `${name} should be searchable`,
    );
  }
  assert.deepEqual(filterCountryOptions(options, "zzzz-no-country", "en"), []);
});

test("nationality options localize display names and normalize legacy codes", () => {
  const options = getNationalityCountryOptions("kh");

  assert.equal(
    options.find((country) => country.isoCode === "KH")?.displayName,
    "កម្ពុជា",
  );
  assert.deepEqual(
    filterCountryOptions(options, "កម្ពុជា", "kh").map(
      (country) => country.isoCode,
    ),
    ["KH"],
  );
  assert.deepEqual(
    filterCountryOptions(options, "Cambodia", "kh").map(
      (country) => country.isoCode,
    ),
    ["KH"],
  );
  assert.equal(normalizeNationalityCountryCode("KHM"), "KH");
  assert.equal(normalizeNationalityCountryCode("Cambodia"), "KH");
  assert.equal(normalizeNationalityCountryCode("Cambodian"), "KH");
  assert.equal(normalizeNationalityCountryCode("uk"), "GB");
  assert.equal(getVisaTypeForNationality("KH"), "KHMER_VISA");
});

test("country display aliases preserve ISO codes and search official names", () => {
  const options = buildCountryOptions(
    [
      { _id: "kr", isoCode: "KR", name: "Korea, Republic of" },
      { _id: "ru", isoCode: "RU", name: "Russian Federation" },
      { _id: "tw", isoCode: "TW", name: "Taiwan, Province of China" },
      { _id: "fr", isoCode: "FR", name: "France" },
      { _id: "ae", isoCode: "AE", name: "United Arab Emirates" },
    ],
    "en",
  );
  const searchResults = (query) =>
    filterCountryOptions(options, query, "en").map((country) => country.isoCode);

  assert.deepEqual(
    Object.fromEntries(
      options.map(({ isoCode, displayName }) => [isoCode, displayName]),
    ),
    {
      AE: "UAE (Dubai)",
      FR: "Schengen / France",
      KR: "Korea",
      RU: "Russia",
      TW: "Taiwan",
    },
  );
  assert.deepEqual(searchResults("UAE (Dubai)"), ["AE"]);
  assert.deepEqual(searchResults("United Arab Emirates"), ["AE"]);
  assert.deepEqual(searchResults("AE"), ["AE"]);
  assert.deepEqual(searchResults("Dubai"), ["AE"]);
  assert.deepEqual(searchResults("Korea"), ["KR"]);
  assert.deepEqual(searchResults("Korea, Republic of"), ["KR"]);
  assert.deepEqual(searchResults("Russia"), ["RU"]);
  assert.deepEqual(searchResults("Russian Federation"), ["RU"]);
  assert.deepEqual(searchResults("Taiwan"), ["TW"]);
  assert.deepEqual(searchResults("Taiwan, Province of China"), ["TW"]);
  assert.deepEqual(searchResults("Schengen"), ["FR"]);
  assert.deepEqual(searchResults("France"), ["FR"]);
  assert.deepEqual(searchResults("FR"), ["FR"]);
  assert.equal(getCountryDisplayName("Korea, Republic of"), "Korea");
  assert.equal(
    getCountryDisplayName("Taiwan, Province of China"),
    "Taiwan",
  );
});

test("VISA destination options match the exact categories and requested order", () => {
  const allSupportedCodes = new Set(
    Object.values(SUPPORTED_COUNTRY_CODES_BY_VISA_TYPE).flat(),
  );
  const countryNames = {
    AE: "United Arab Emirates",
    FR: "France",
    GB: "United Kingdom",
    HK: "Hong Kong",
    KR: "Korea, Republic of",
    RU: "Russian Federation",
    TW: "Taiwan, Province of China",
    US: "United States",
  };
  const countryRecords = [...new Set([...allSupportedCodes, "FR", "MX"])].map(
    (isoCode) => ({
    _id: isoCode,
    isoCode,
    name: countryNames[isoCode] || isoCode,
    active: true,
    }),
  );
  const khmerCountries = getSupportedCountriesForVisaType(
    countryRecords,
    "KHMER_VISA",
  );
  const foreignCountries = getSupportedCountriesForVisaType(
    countryRecords,
    "FOREIGN_VISA",
  );
  const foreignSelectableCountries = getSelectableCountriesForVisaType(
    countryRecords,
    "FOREIGN_VISA",
  );
  const khmerOptions = getVisaDestinationOptions(
    countryRecords,
    "KHMER_VISA",
    "en",
  );
  const foreignOptions = getVisaDestinationOptions(
    countryRecords,
    "FOREIGN_VISA",
    "en",
  );

  const khmerNames = [
    "China",
    "Hong Kong",
    "Australia",
    "Japan",
    "Korea",
    "United States",
    "Canada",
    "Taiwan",
    "United Kingdom",
    "Schengen / France",
    "India",
    "Russia",
    "New Zealand",
    "UAE (Dubai)",
    "Pakistan",
    "Uzbekistan",
    "Türkiye",
  ];
  const foreignNames = [
    "Cambodia",
    "Japan",
    "Korea",
    "Hong Kong",
    "Vietnam",
    "Thailand",
    "Australia",
    "Malaysia",
    "United States",
    "Canada",
    "United Kingdom",
    "Schengen",
    "China",
    "Myanmar",
    "Turkey",
    "Philippines",
    "Russia",
    "UAE (Dubai)",
    "New Zealand",
    "Pakistan",
    "India",
    "Indonesia",
  ];
  assert.equal(khmerOptions.length, 17);
  assert.equal(foreignOptions.length, 22);
  assert.equal(foreignSelectableCountries.length, 22);
  assert.deepEqual(
    khmerOptions.map(({ destinationName }) => destinationName),
    khmerNames,
  );
  assert.deepEqual(
    foreignOptions.map(({ destinationName }) => destinationName),
    foreignNames,
  );
  assert.equal(
    new Set(khmerOptions.map(({ destinationName }) => destinationName)).size,
    17,
  );
  assert.equal(
    new Set(foreignOptions.map(({ destinationName }) => destinationName)).size,
    22,
  );
  const turkiyeOption = khmerOptions.find(({ isoCode }) => isoCode === "TR");
  assert.equal(turkiyeOption?.displayName, "Türkiye");
  assert.ok(flagAssets.has(turkiyeOption?.isoCode));
  assert.deepEqual(
    khmerOptions.map(({ isoCode }) => isoCode),
    SUPPORTED_COUNTRY_CODES_BY_VISA_TYPE.KHMER_VISA,
  );
  assert.deepEqual(
    foreignCountries.map(({ isoCode }) => isoCode),
    SUPPORTED_COUNTRY_CODES_BY_VISA_TYPE.FOREIGN_VISA,
  );
  assert.equal(khmerCountries.length, 17);
  assert.equal(foreignCountries.length, 21);
  for (const [name, isoCode] of [
    ["India", "IN"],
    ["Indonesia", "ID"],
  ]) {
    const option = foreignOptions.find(
      ({ destinationName }) => destinationName === name,
    );
    assert.equal(option?.isoCode, isoCode);
    assert.ok(flagAssets.has(isoCode));
  }
  assert.deepEqual(
    VISA_DESTINATIONS_BY_TYPE.FOREIGN_VISA[11],
    { name: "Schengen", isoCode: null, recordIsoCode: "FR", isRegion: true },
  );
  assert.equal(getSupportedCountriesForVisaType(countryRecords, "").length, 0);
  assert.deepEqual(
    getSupportedCountriesForVisaType(
      [{ _id: "KH", isoCode: "KH", name: "Cambodia", active: false }],
      "FOREIGN_VISA",
    ),
    [],
  );

  const schengen = foreignOptions.find(
    ({ destinationName }) => destinationName === "Schengen",
  );
  assert.equal(schengen._id, "FR");
  assert.equal(schengen.isoCode, "");
  assert.equal(schengen.isRegion, true);
  assert.equal(
    getCountryDisplayNameForVisaType(schengen, "FOREIGN_VISA"),
    "Schengen",
  );
  assert.equal(
    getCountryDisplayNameForVisaType(
      khmerOptions.find(({ isoCode }) => isoCode === "FR"),
      "KHMER_VISA",
    ),
    "Schengen / France",
  );
  for (const query of ["Schengen", "France"]) {
    assert.deepEqual(
      filterCountryOptions(foreignOptions, query, "en").map(
        ({ destinationName }) => destinationName,
      ),
      ["Schengen"],
    );
  }
  assert.deepEqual(
    filterCountryOptions(foreignOptions, "SG", "en").map(
      ({ destinationName }) => destinationName,
    ),
    [],
  );
  assert.deepEqual(
    filterCountryOptions(foreignOptions, "KH", "en").map(
      ({ destinationName }) => destinationName,
    ),
    ["Cambodia"],
  );
  assert.deepEqual(
    filterCountryOptions(foreignOptions, "IN", "en").map(
      ({ destinationName }) => destinationName,
    ),
    ["India"],
  );
  assert.deepEqual(
    filterCountryOptions(foreignOptions, "Indonesia", "en").map(
      ({ destinationName }) => destinationName,
    ),
    ["Indonesia"],
  );
  assert.deepEqual(
    filterCountryOptions(foreignOptions, "ID", "en").map(
      ({ destinationName }) => destinationName,
    ),
    ["Indonesia"],
  );

  const taiwanId = khmerOptions.find(
    ({ isoCode }) => isoCode === "TW",
  )._id;
  assert.equal(
    getVisaDestinationForCountryId(
      countryRecords,
      "FOREIGN_VISA",
      taiwanId,
    ),
    undefined,
  );
  assert.equal(
    getVisaDestinationForCountryId(
      countryRecords,
      "FOREIGN_VISA",
      schengen._id,
    ).destinationName,
    "Schengen",
  );
  assert.equal(
    getVisaDestinationForCountryId(
      countryRecords,
      "KHMER_VISA",
      schengen._id,
    ).destinationName,
    "Schengen / France",
  );

  const khmerLocalized = getVisaDestinationOptions(
    countryRecords,
    "KHMER_VISA",
    "kh",
  );
  const foreignLocalized = getVisaDestinationOptions(
    countryRecords,
    "FOREIGN_VISA",
    "kh",
  );
  const khmerTranslations = {
    Australia: "អូស្ត្រាលី",
    Cambodia: "កម្ពុជា",
    Canada: "កាណាដា",
    China: "ចិន",
    "Hong Kong": "ហុងកុង",
    India: "ឥណ្ឌា",
    Indonesia: "ឥណ្ឌូនេស៊ី",
    Japan: "ជប៉ុន",
    Korea: "កូរ៉េ",
    Malaysia: "ម៉ាឡេស៊ី",
    Myanmar: "មីយ៉ាន់ម៉ា",
    "New Zealand": "នូវែលសេឡង់",
    Pakistan: "ប៉ាគីស្ថាន",
    Philippines: "ហ្វីលីពីន",
    Russia: "រុស្ស៊ី",
    Schengen: "តំបន់ Schengen",
    "Schengen / France": "តំបន់ Schengen / បារាំង",
    Taiwan: "តៃវ៉ាន់",
    Thailand: "ថៃ",
    Turkey: "តួកគី",
    Türkiye: "Türkiye",
    "UAE (Dubai)": "អេមីរ៉ាតអារ៉ាប់រួម (ឌូបៃ)",
    "United Kingdom": "ចក្រភពអង់គ្លេស",
    "United States": "សហរដ្ឋអាមេរិក",
    Uzbekistan: "អ៊ូសបេគីស្ថាន",
    Vietnam: "វៀតណាម",
  };
  for (const country of [...khmerLocalized, ...foreignLocalized]) {
    assert.equal(
      country.displayName,
      khmerTranslations[country.destinationName],
      `${country.destinationName} should have the requested Khmer label`,
    );
  }
  for (const [name, isoCode, displayName] of [
    ["India", "IN", "ឥណ្ឌា"],
    ["Indonesia", "ID", "ឥណ្ឌូនេស៊ី"],
  ]) {
    const localized = foreignLocalized.find(
      ({ destinationName }) => destinationName === name,
    );
    assert.equal(localized?.isoCode, isoCode);
    assert.equal(localized?.displayName, displayName);
    assert.ok(
      filterCountryOptions(foreignLocalized, displayName, "kh").some(
        ({ destinationName }) => destinationName === name,
      ),
    );
    assert.ok(
      filterCountryOptions(foreignLocalized, name, "kh").some(
        ({ destinationName }) => destinationName === name,
      ),
    );
  }
  assert.deepEqual(
    khmerOptions.map(({ displayName }) => displayName),
    khmerNames,
  );
  assert.deepEqual(
    foreignOptions.map(({ displayName }) => displayName),
    foreignNames,
  );

  const reloadedOptions = getVisaDestinationOptions(
    countryRecords,
    "FOREIGN_VISA",
    "en",
  );
  assert.equal(
    reloadedOptions.find(({ destinationName }) => destinationName === "Schengen")
      ._id,
    schengen._id,
  );
});

test("directory country filter contains only unique configured destinations", () => {
  const allCodes = new Set([
    ...Object.values(SUPPORTED_COUNTRY_CODES_BY_VISA_TYPE).flat(),
    "FR",
    "MX",
  ]);
  const countryRecords = [...allCodes].map((isoCode) => ({
    _id: isoCode,
    isoCode,
    name: isoCode,
  }));
  const options = getVisaDestinationFilterOptions(countryRecords);
  const names = [
    "China",
    "Hong Kong",
    "Australia",
    "Japan",
    "Korea",
    "United States",
    "Canada",
    "Taiwan",
    "United Kingdom",
    "Schengen / France",
    "India",
    "Russia",
    "New Zealand",
    "UAE (Dubai)",
    "Pakistan",
    "Uzbekistan",
    "Türkiye",
    "Cambodia",
    "Vietnam",
    "Thailand",
    "Malaysia",
    "Schengen",
    "Myanmar",
    "Turkey",
    "Philippines",
    "Indonesia",
  ];

  assert.deepEqual(
    options.map(({ value }) => value),
    names,
  );
  assert.equal(new Set(options.map(({ value }) => value)).size, 26);
  assert.equal(
    options.find(({ value }) => value === "Schengen")?.isRegion,
    true,
  );
  assert.equal(
    options.find(({ value }) => value === "Schengen")?.isoCode,
    "",
  );
  assert.equal(
    options.find(({ value }) => value === "Schengen / France")?.isoCode,
    "FR",
  );

  const schengen = options.find(({ value }) => value === "Schengen");
  const schengenFrance = options.find(
    ({ value }) => value === "Schengen / France",
  );
  assert.equal(
    visaMatchesDestination(
      { destination: "Schengen", countryId: "FR" },
      schengen,
    ),
    true,
  );
  assert.equal(
    visaMatchesDestination(
      { destination: "Schengen", countryId: "FR" },
      schengenFrance,
    ),
    false,
  );
  assert.equal(
    visaMatchesDestination(
      { destination: "Schengen / France", countryId: "FR" },
      schengenFrance,
    ),
    true,
  );
  assert.equal(
    visaMatchesDestination(
      { destination: "France", countryId: "FR" },
      schengenFrance,
    ),
    true,
  );
  assert.equal(
    options.find(({ value }) => value === "Schengen")?.label,
    "Schengen",
  );
  assert.equal(
    getVisaDestinationFilterOptions(countryRecords, "kh").find(
      ({ value }) => value === "Schengen",
    )?.label,
    "តំបន់ Schengen",
  );
  assert.equal(
    visaMatchesDestination(
      { destination: "Mexico", countryId: "MX" },
      options.find(({ value }) => value === "China"),
    ),
    false,
  );
});

test("VISA code and selected country stay synchronized within the VISA type", () => {
  const countryRecords = [
    ...new Set([
      ...Object.values(SUPPORTED_COUNTRY_CODES_BY_VISA_TYPE).flat(),
      "FR",
    ]),
  ].map((isoCode) => ({
    _id: isoCode,
    isoCode,
    name: isoCode === "GB" ? "United Kingdom" : isoCode,
    active: true,
  }));
  const resolve = (code, visaType, currentCountryId = "") =>
    resolveVisaCodeCountrySelection(
      code,
      countryRecords,
      visaType,
      currentCountryId,
    );

  for (const [prefix, isoCode, visaType] of [
    ["UK", "GB", "FOREIGN_VISA"],
    ["CN", "CN", "FOREIGN_VISA"],
    ["IN", "IN", "FOREIGN_VISA"],
    ["ID", "ID", "FOREIGN_VISA"],
    ["JP", "JP", "KHMER_VISA"],
    ["CA", "CA", "KHMER_VISA"],
    ["AU", "AU", "KHMER_VISA"],
  ]) {
    const result = resolve(`VISA-${prefix}`, visaType);
    assert.equal(result.country?._id, isoCode);
    assert.equal(result.destination?._id, isoCode);
    assert.equal(result.errorKey, "");
    if (prefix === "IN" || prefix === "ID") {
      assert.equal(
        generateSuggestedVisaCode(result.destination, {
          category: "Tourist",
          entryType: "Single",
          validity: "90 Days",
          allowedStayDays: "15",
          visaFormat: "E",
          applicantNationality: "FOR",
        }),
        `VISA-${prefix} | TOU | SIN-V90D-15D | E | FOR`,
      );
    }
  }

  const turkiyeKhmer = resolve("VISA-TR", "KHMER_VISA");
  assert.equal(turkiyeKhmer.country?.isoCode, "TR");
  assert.equal(turkiyeKhmer.destination?.destinationName, "Türkiye");
  assert.equal(turkiyeKhmer.errorKey, "");

  const turkeyForeign = resolve("VISA-TR", "FOREIGN_VISA");
  assert.equal(turkeyForeign.destination?.destinationName, "Turkey");

  const standaloneEu = resolve(
    "VISA-EU | SVS(C) | DIS-DIS-DIS | S | KHM",
    "FOREIGN_VISA",
  );
  assert.equal(standaloneEu.prefix, "EU");
  assert.equal(standaloneEu.errorKey, "");

  const unknownPrefix = resolve("VISA-XX", "FOREIGN_VISA", "JP");
  assert.equal(unknownPrefix.destination, null);
  assert.equal(unknownPrefix.errorKey, "visaCodeUnknownCountryPrefix");

  const unsupportedDestination = resolve("VISA-UZ", "FOREIGN_VISA", "UZ");
  assert.equal(unsupportedDestination.country?._id, "UZ");
  assert.equal(unsupportedDestination.destination, null);
  assert.equal(
    unsupportedDestination.errorKey,
    "visaCodeCountryNotSupportedForType",
  );

  const correctedType = resolve("VISA-UZ", "KHMER_VISA");
  assert.equal(correctedType.destination?.destinationName, "Uzbekistan");
  const switchingToForeign = resolve("VISA-KH", "FOREIGN_VISA", "KH");
  const switchingToKhmer = resolve("VISA-KH", "KHMER_VISA", "KH");
  assert.equal(switchingToForeign.destination?.destinationName, "Cambodia");
  assert.equal(switchingToKhmer.destination, null);

  const editedRecord = resolve("VISA-UK", "FOREIGN_VISA", "CA");
  assert.equal(editedRecord.destination?.destinationName, "United Kingdom");
  const editedWithoutPrefix = resolve("", "FOREIGN_VISA", "CA");
  assert.equal(editedWithoutPrefix.destination?.destinationName, "Canada");
});

test("every supported ISO country code has a local flag SVG", () => {
  const countryCodes = Object.keys(khmerCountryNames.countries).filter((code) =>
    /^[A-Z]{2}$/.test(code),
  );
  const missingFlags = countryCodes.filter((code) => !flagAssets.has(code));

  assert.equal(countryCodes.length, 250);
  assert.deepEqual(missingFlags, []);
  const supportedIsoCodes = Object.values(
    SUPPORTED_COUNTRY_CODES_BY_VISA_TYPE,
  ).flat();
  assert.deepEqual(
    supportedIsoCodes.filter((isoCode) => !flagAssets.has(isoCode)),
    [],
  );
  assert.equal(
    VISA_DESTINATIONS_BY_TYPE.FOREIGN_VISA.find(
      ({ name }) => name === "Schengen",
    ).isoCode,
    null,
  );
});
