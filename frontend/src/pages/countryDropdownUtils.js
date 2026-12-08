import isoCountries from "i18n-iso-countries";
import khmerCountryNames from "i18n-iso-countries/langs/km.json" with {
  type: "json",
};

isoCountries.registerLocale(khmerCountryNames);

const countryDisplayName = (country, language) => {
  const isoCode = String(country.isoCode || "").toUpperCase();
  if (language !== "kh" || !/^[A-Z]{2}$/.test(isoCode)) {
    return country.name || "";
  }
  return isoCountries.getName(isoCode, "km") || country.name || "";
};

export const buildCountryOptions = (countries, language) => {
  const collator = new Intl.Collator(language === "kh" ? "km-KH" : "en", {
    sensitivity: "base",
  });
  return countries
    .map((country) => ({
      ...country,
      displayName: countryDisplayName(country, language),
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
    [country.displayName, country.name, country.isoCode].some((value) =>
      String(value || "").toLocaleLowerCase(locale).includes(normalizedQuery),
    ),
  );
};
