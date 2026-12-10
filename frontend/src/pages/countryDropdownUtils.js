import isoCountries from "i18n-iso-countries";
import khmerCountryNames from "i18n-iso-countries/langs/km.json" with { type: "json" };

isoCountries.registerLocale(khmerCountryNames);

export const SUPPORTED_COUNTRY_CODES_BY_VISA_TYPE = Object.freeze({
  KHMER_VISA: Object.freeze([
    "CN",
    "HK",
    "AU",
    "JP",
    "KR",
    "US",
    "CA",
    "TW",
    "GB",
    "FR",
    "IN",
    "RU",
    "NZ",
    "AE",
    "PK",
    "UZ",
  ]),
  FOREIGN_VISA: Object.freeze([
    "KH",
    "JP",
    "KR",
    "HK",
    "VN",
    "TH",
    "AU",
    "MY",
    "US",
    "CA",
    "GB",
    "CN",
    "MM",
    "TR",
    "PH",
    "RU",
    "AE",
    "NZ",
    "PK",
    "SG",
  ]),
});

const COUNTRY_DISPLAY_NAME_OVERRIDES = Object.freeze({
  AE: "UAE (Dubai)",
  FR: "Schengen",
  KR: "Korea",
  RU: "Russia",
  TW: "Taiwan",
});

const COUNTRY_CODES_BY_OFFICIAL_NAME = Object.freeze({
  france: "FR",
  "korea, republic of": "KR",
  "russian federation": "RU",
  "taiwan, province of china": "TW",
});

export const getSupportedCountriesForVisaType = (countries, visaType) => {
  const supportedCodes =
    SUPPORTED_COUNTRY_CODES_BY_VISA_TYPE[
      String(visaType || "")
        .trim()
        .toUpperCase()
    ];
  if (!supportedCodes) return [];

  const supportedCodeSet = new Set(supportedCodes);
  return countries.filter(
    (country) =>
      country.active &&
      supportedCodeSet.has(
        String(country.isoCode || "")
          .trim()
          .toUpperCase(),
      ),
  );
};

export const getSelectableCountriesForVisaType = (countries, visaType) => {
  const normalizedVisaType = String(visaType || "")
    .trim()
    .toUpperCase();
  const supportedCountries = getSupportedCountriesForVisaType(
    countries,
    normalizedVisaType,
  );
  if (normalizedVisaType !== "FOREIGN_VISA") return supportedCountries;

  // The FOREIGN_VISA Schengen option reuses the existing France record and FR prefix.
  const france = countries.find(
    (country) =>
      country.active &&
      String(country.isoCode || "")
        .trim()
        .toUpperCase() === "FR",
  );
  if (
    !france ||
    supportedCountries.some((country) => country._id === france._id)
  ) {
    return supportedCountries;
  }
  return [...supportedCountries, france];
};

export const getCountryDisplayName = (countryOrName, language = "en") => {
  const country =
    countryOrName && typeof countryOrName === "object"
      ? countryOrName
      : { name: countryOrName };
  const name = String(
    country.name || country.destination || country.country || "",
  ).trim();
  const normalizedName = name.toLocaleLowerCase("en");
  const isoCode = String(
    country.isoCode ||
      country.iso_code ||
      country.countryCode ||
      country.country_code ||
      COUNTRY_CODES_BY_OFFICIAL_NAME[normalizedName] ||
      "",
  )
    .trim()
    .toUpperCase();

  if (COUNTRY_DISPLAY_NAME_OVERRIDES[isoCode]) {
    return COUNTRY_DISPLAY_NAME_OVERRIDES[isoCode];
  }
  if (language !== "kh" || !/^[A-Z]{2}$/.test(isoCode)) {
    return name;
  }
  return isoCountries.getName(isoCode, "km") || name;
};

export const getCountryDisplayNameForVisaType = (
  country,
  visaType,
  language = "en",
) => {
  const isoCode = String(
    country?.isoCode ||
      country?.iso_code ||
      country?.countryCode ||
      country?.country_code ||
      "",
  )
    .trim()
    .toUpperCase();
  if (
    String(visaType || "")
      .trim()
      .toUpperCase() === "FOREIGN_VISA" &&
    isoCode === "FR"
  ) {
    return "Schengen";
  }
  return getCountryDisplayName(country, language);
};

export const buildCountryOptions = (countries, language) => {
  const collator = new Intl.Collator(language === "kh" ? "km-KH" : "en", {
    sensitivity: "base",
  });
  return countries
    .map((country) => ({
      ...country,
      displayName: getCountryDisplayName(country, language),
    }))
    .sort((left, right) =>
      collator.compare(left.displayName, right.displayName),
    );
};

export const filterCountryOptions = (options, query, language) => {
  const locale = language === "kh" ? "km-KH" : "en";
  const normalizedQuery = query.trim().toLocaleLowerCase(locale);
  if (!normalizedQuery) return options;
  return options.filter((country) =>
    [
      country.displayName,
      country.name,
      country.isoCode,
      ...(country.searchAliases || []),
    ].some((value) =>
      String(value || "")
        .toLocaleLowerCase(locale)
        .includes(normalizedQuery),
    ),
  );
};
