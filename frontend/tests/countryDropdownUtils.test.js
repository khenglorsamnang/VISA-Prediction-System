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
  getSelectableCountriesForVisaType,
  getSupportedCountriesForVisaType,
  SUPPORTED_COUNTRY_CODES_BY_VISA_TYPE,
} from "../src/pages/countryDropdownUtils.js";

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

test("supported country options are limited to the configured VISA Type lists", () => {
  const allSupportedCodes = new Set(
    Object.values(SUPPORTED_COUNTRY_CODES_BY_VISA_TYPE).flat(),
  );
  const countryRecords = [...allSupportedCodes, "MX"].map((isoCode) => ({
    _id: isoCode,
    isoCode,
    name: { KH: "Cambodia", SG: "Singapore" }[isoCode] || isoCode,
    active: true,
  }));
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

  assert.equal(khmerCountries.length, 16);
  assert.equal(foreignCountries.length, 20);
  assert.equal(foreignSelectableCountries.length, 21);
  const france = foreignSelectableCountries.find(
    (country) => country.isoCode === "FR",
  );
  assert.equal(france._id, "FR");
  assert.equal(
    getCountryDisplayNameForVisaType(france, "FOREIGN_VISA"),
    "Schengen",
  );
  assert.equal(
    getCountryDisplayNameForVisaType(france, "KHMER_VISA"),
    "Schengen / France",
  );
  assert.deepEqual(
    new Set(khmerCountries.map((country) => country.isoCode)),
    new Set(SUPPORTED_COUNTRY_CODES_BY_VISA_TYPE.KHMER_VISA),
  );
  assert.deepEqual(
    new Set(foreignCountries.map((country) => country.isoCode)),
    new Set(SUPPORTED_COUNTRY_CODES_BY_VISA_TYPE.FOREIGN_VISA),
  );
  assert.equal(getSupportedCountriesForVisaType(countryRecords, "").length, 0);
  assert.deepEqual(
    getSupportedCountriesForVisaType(
      [{ _id: "SG", isoCode: "SG", name: "Singapore", active: false }],
      "FOREIGN_VISA",
    ),
    [],
  );

  const foreignOptions = buildCountryOptions(foreignCountries, "en");
  const foreignSelectableOptions = buildCountryOptions(
    foreignSelectableCountries,
    "en",
  ).map((country) => ({
    ...country,
    displayName: getCountryDisplayNameForVisaType(
      country,
      "FOREIGN_VISA",
      "en",
    ),
    searchAliases: [getCountryDisplayName(country, "en")],
  }));
  for (const query of ["Schengen", "Schengen / France", "France", "FR"]) {
    assert.deepEqual(
      filterCountryOptions(foreignSelectableOptions, query, "en").map(
        (country) => country.isoCode,
      ),
      ["FR"],
    );
  }
  assert.deepEqual(
    filterCountryOptions(foreignOptions, "Singapore", "en").map(
      (country) => country.isoCode,
    ),
    ["SG"],
  );
  assert.deepEqual(
    filterCountryOptions(foreignOptions, "KH", "en").map(
      (country) => country.isoCode,
    ),
    ["KH"],
  );
});

test("every supported ISO country code has a local flag SVG", () => {
  const countryCodes = Object.keys(khmerCountryNames.countries).filter((code) =>
    /^[A-Z]{2}$/.test(code),
  );
  const missingFlags = countryCodes.filter((code) => !flagAssets.has(code));

  assert.equal(countryCodes.length, 250);
  assert.deepEqual(missingFlags, []);
});
