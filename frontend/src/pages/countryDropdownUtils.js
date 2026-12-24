import isoCountries from "i18n-iso-countries";
import englishCountryNames from "i18n-iso-countries/langs/en.json" with { type: "json" };
import khmerCountryNames from "i18n-iso-countries/langs/km.json" with { type: "json" };
import {
  extractVisaCodeCountryCode,
  findVisaCodeCountry,
} from "../utils/visaCode.js";

isoCountries.registerLocale(englishCountryNames);
isoCountries.registerLocale(khmerCountryNames);

const destination = (name, isoCode, options = {}) =>
  Object.freeze({ name, isoCode, ...options });

export const VISA_DESTINATIONS_BY_TYPE = Object.freeze({
  KHMER_VISA: Object.freeze([
    destination("China", "CN"),
    destination("Hong Kong", "HK"),
    destination("Australia", "AU"),
    destination("Japan", "JP"),
    destination("Korea", "KR"),
    destination("United States", "US"),
    destination("Canada", "CA"),
    destination("Taiwan", "TW"),
    destination("United Kingdom", "GB"),
    destination("Schengen / France", "FR"),
    destination("India", "IN"),
    destination("Russia", "RU"),
    destination("New Zealand", "NZ"),
    destination("UAE (Dubai)", "AE"),
    destination("Pakistan", "PK"),
    destination("Uzbekistan", "UZ"),
    destination("Türkiye", "TR"),
  ]),
  FOREIGN_VISA: Object.freeze([
    destination("Cambodia", "KH"),
    destination("Japan", "JP"),
    destination("Korea", "KR"),
    destination("Hong Kong", "HK"),
    destination("Vietnam", "VN"),
    destination("Thailand", "TH"),
    destination("Australia", "AU"),
    destination("Malaysia", "MY"),
    destination("United States", "US"),
    destination("Canada", "CA"),
    destination("United Kingdom", "GB"),
    destination("Schengen", null, {
      recordIsoCode: "FR",
      isRegion: true,
    }),
    destination("China", "CN"),
    destination("Myanmar", "MM"),
    destination("Turkey", "TR"),
    destination("Philippines", "PH"),
    destination("Russia", "RU"),
    destination("UAE (Dubai)", "AE"),
    destination("New Zealand", "NZ"),
    destination("Pakistan", "PK"),
    destination("India", "IN"),
    destination("Indonesia", "ID"),
  ]),
});

const VISA_DESTINATION_NAMES = new Set(
  Object.values(VISA_DESTINATIONS_BY_TYPE)
    .flat()
    .map(({ name }) => name),
);

export const SUPPORTED_COUNTRY_CODES_BY_VISA_TYPE = Object.freeze(
  Object.fromEntries(
    Object.entries(VISA_DESTINATIONS_BY_TYPE).map(
      ([visaType, destinations]) => [
        visaType,
        Object.freeze(
          destinations.map(({ isoCode }) => isoCode).filter(Boolean),
        ),
      ],
    ),
  ),
);

const COUNTRY_DISPLAY_NAME_OVERRIDES = Object.freeze({
  AE: "UAE (Dubai)",
  FR: "Schengen / France",
  GB: "United Kingdom",
  KR: "Korea",
  RU: "Russia",
  TW: "Taiwan",
});

const KHMER_DESTINATION_NAMES = Object.freeze({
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
  Thailand: "ថៃ",
  Taiwan: "តៃវ៉ាន់",
  Turkey: "តួកគី",
  "UAE (Dubai)": "អេមីរ៉ាតអារ៉ាប់រួម (ឌូបៃ)",
  "United Kingdom": "ចក្រភពអង់គ្លេស",
  "United States": "សហរដ្ឋអាមេរិក",
  Uzbekistan: "អ៊ូសបេគីស្ថាន",
  Vietnam: "វៀតណាម",
});

const NATIONALITY_DISPLAY_NAME_OVERRIDES = Object.freeze({
  CN: "China",
  US: "United States",
});

const LEGACY_NATIONALITY_CODE_ALIASES = Object.freeze({ UK: "GB" });

const COUNTRY_CODES_BY_OFFICIAL_NAME = Object.freeze({
  france: "FR",
  "korea, republic of": "KR",
  "russian federation": "RU",
  "taiwan, province of china": "TW",
});

export const getSupportedCountriesForVisaType = (countries, visaType) => {
  const destinations =
    VISA_DESTINATIONS_BY_TYPE[
      String(visaType || "")
        .trim()
        .toUpperCase()
    ] || [];
  return destinations
    .filter(({ isoCode }) => isoCode)
    .map(({ isoCode }) =>
      countries.find(
        (country) =>
          country.active !== false &&
          String(country.isoCode || "")
            .trim()
            .toUpperCase() === isoCode,
      ),
    )
    .filter(Boolean);
};

export const getSelectableCountriesForVisaType = (countries, visaType) => {
  const destinations =
    VISA_DESTINATIONS_BY_TYPE[
      String(visaType || "")
        .trim()
        .toUpperCase()
    ] || [];

  return destinations
    .map((item) => {
      const country = countries.find(
        (candidate) =>
          candidate.active !== false &&
          String(candidate.isoCode || "")
            .trim()
            .toUpperCase() === (item.isoCode || item.recordIsoCode),
      );
      if (!country) return null;

      return {
        ...country,
        isoCode: item.isoCode || "",
        destinationName: item.name,
        isRegion: Boolean(item.isRegion),
      };
    })
    .filter(Boolean);
};

export const getCountryDisplayName = (countryOrName, language = "en") => {
  const country =
    countryOrName && typeof countryOrName === "object"
      ? countryOrName
      : { name: countryOrName };
  const name = String(
    country.destinationName ||
      country.name ||
      country.destination ||
      country.country ||
      "",
  ).trim();
  if (country.destinationName) {
    return language === "kh" ? KHMER_DESTINATION_NAMES[name] || name : name;
  }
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

  const englishName = COUNTRY_DISPLAY_NAME_OVERRIDES[isoCode] || name;
  if (language === "kh" && KHMER_DESTINATION_NAMES[englishName]) {
    return KHMER_DESTINATION_NAMES[englishName];
  }
  if (language !== "kh" || !/^[A-Z]{2}$/.test(isoCode)) {
    return englishName;
  }
  return isoCountries.getName(isoCode, "km") || englishName;
};

export const getCountryDisplayNameForVisaType = (
  country,
  visaType,
  language = "en",
) => {
  if (!country) return "";
  if (country?.destinationName) {
    return getCountryDisplayName(country, language);
  }
  const destination = getSelectableCountriesForVisaType([country], visaType)[0];
  return getCountryDisplayName(destination || country, language);
};

export const getVisaDestinationOptions = (countries, visaType, language) =>
  getSelectableCountriesForVisaType(countries, visaType).map((country) => ({
    ...country,
    displayName: getCountryDisplayName(country, language),
    searchAliases: [
      country.destinationName,
      country.name,
      getCountryDisplayName(country, "en"),
    ],
  }));

export const getVisaDestinationFilterOptions = (countries, language = "en") => {
  const destinations = new Map();
  Object.values(VISA_DESTINATIONS_BY_TYPE)
    .flat()
    .forEach((destination) => {
      if (destinations.has(destination.name)) return;
      const countryCode = destination.isoCode || destination.recordIsoCode;
      const country = countries.find(
        (candidate) =>
          String(candidate.isoCode || "")
            .trim()
            .toUpperCase() === countryCode,
      );
      destinations.set(destination.name, {
        value: destination.name,
        label: getCountryDisplayName(
          { destinationName: destination.name },
          language,
        ),
        isoCode: destination.isoCode || "",
        isRegion: Boolean(destination.isRegion),
        countryId: country?._id || "",
      });
    });
  return [...destinations.values()];
};

export const visaMatchesDestination = (visa, destinationOption) => {
  if (!destinationOption?.value) return true;
  const visaDestination = String(visa?.destination || "").trim();
  if (visaDestination === destinationOption.value) return true;
  if (
    destinationOption.isRegion ||
    VISA_DESTINATION_NAMES.has(visaDestination)
  ) {
    return false;
  }
  const visaCountryId = visa?.countryId?._id || visa?.countryId;
  return (
    Boolean(destinationOption.countryId) &&
    String(visaCountryId || "") === String(destinationOption.countryId)
  );
};

export const getVisaDestinationForCountryId = (
  countries,
  visaType,
  countryId,
) =>
  getSelectableCountriesForVisaType(countries, visaType).find(
    (country) => String(country._id) === String(countryId),
  );

export const resolveVisaCodeCountrySelection = (
  code,
  countries,
  visaType,
  currentCountryId = "",
) => {
  const prefix = extractVisaCodeCountryCode(code);
  if (!prefix || prefix === "EU") {
    const destination = currentCountryId
      ? getVisaDestinationForCountryId(countries, visaType, currentCountryId)
      : null;
    return {
      country: destination
        ? countries.find(
            (country) => String(country._id) === String(destination._id),
          ) || null
        : null,
      destination: destination || null,
      errorKey: "",
      prefix,
    };
  }

  const country = findVisaCodeCountry(code, countries);
  if (!country) {
    return {
      country: null,
      destination: null,
      errorKey: "visaCodeUnknownCountryPrefix",
      prefix,
    };
  }

  const destination = getVisaDestinationForCountryId(
    countries,
    visaType,
    country._id,
  );
  if (!destination) {
    return {
      country,
      destination: null,
      errorKey: "visaCodeCountryNotSupportedForType",
      prefix,
    };
  }

  return { country, destination, errorKey: "", prefix };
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

export const getNationalityCountryOptions = (language = "en") => {
  const locale = language === "kh" ? "km" : "en";
  const collator = new Intl.Collator(language === "kh" ? "km-KH" : "en", {
    sensitivity: "base",
  });
  return Object.keys(isoCountries.getAlpha2Codes())
    .map((isoCode) => {
      const officialName = isoCountries.getName(isoCode, "en") || isoCode;
      const name = NATIONALITY_DISPLAY_NAME_OVERRIDES[isoCode] || officialName;
      return {
        isoCode,
        name,
        displayName:
          locale === "en"
            ? name
            : isoCountries.getName(isoCode, locale) || name,
        searchAliases: officialName === name ? [] : [officialName],
      };
    })
    .sort((left, right) =>
      collator.compare(left.displayName, right.displayName),
    );
};

export const normalizeNationalityCountryCode = (nationality) => {
  const value = String(nationality || "").trim();
  const normalizedCode = value.toUpperCase();
  if (/^[A-Z]{2}$/.test(normalizedCode)) {
    const alpha2Code =
      LEGACY_NATIONALITY_CODE_ALIASES[normalizedCode] || normalizedCode;
    return isoCountries.getAlpha2Codes()[alpha2Code] ? alpha2Code : value;
  }
  if (/^[A-Z]{3}$/.test(normalizedCode)) {
    return isoCountries.alpha3ToAlpha2(normalizedCode) || value;
  }
  if (["CAMBODIAN", "CAMBODIAN CITIZEN"].includes(normalizedCode)) {
    return "KH";
  }
  return (
    isoCountries.getAlpha2Code(value, "en") ||
    isoCountries.getAlpha2Code(value, "km") ||
    value
  );
};

export const filterCountryOptions = (options, query, language) => {
  const locale = language === "kh" ? "km-KH" : "en";
  const normalizedQuery = query.trim().toLocaleLowerCase(locale);
  if (!normalizedQuery) return options;
  if (/^[a-z]{2}$/i.test(normalizedQuery)) {
    const exactCodeMatch = options.find(
      (country) =>
        String(country.isoCode || "").toUpperCase() ===
        normalizedQuery.toUpperCase(),
    );
    if (exactCodeMatch) return [exactCodeMatch];
  }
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
