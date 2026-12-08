import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import test from "node:test";
import khmerCountryNames from "i18n-iso-countries/langs/km.json" with {
  type: "json",
};

import {
  buildCountryOptions,
  filterCountryOptions,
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

test("every supported ISO country code has a local flag SVG", () => {
  const countryCodes = Object.keys(khmerCountryNames.countries).filter((code) =>
    /^[A-Z]{2}$/.test(code),
  );
  const missingFlags = countryCodes.filter((code) => !flagAssets.has(code));

  assert.equal(countryCodes.length, 250);
  assert.deepEqual(missingFlags, []);
});
