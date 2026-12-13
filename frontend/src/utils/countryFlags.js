const COUNTRY_FLAG_ASSETS = import.meta.glob(
  "../../node_modules/flag-icons/flags/4x3/*.svg",
  { eager: true, import: "default", query: "?url" },
);

export const countryFlagAsset = (countryOrIsoCode) => {
  if (
    countryOrIsoCode &&
    typeof countryOrIsoCode === "object" &&
    countryOrIsoCode.isRegion
  ) {
    return "";
  }
  const isoCode = String(
    typeof countryOrIsoCode === "string"
      ? countryOrIsoCode
      : countryOrIsoCode?.isoCode ||
          countryOrIsoCode?.iso_code ||
          countryOrIsoCode?.countryCode ||
          countryOrIsoCode?.country_code ||
          countryOrIsoCode?.code ||
          "",
  )
    .trim()
    .toUpperCase();
  if (!/^[A-Z]{2}$/.test(isoCode)) return "";
  const asset =
    COUNTRY_FLAG_ASSETS[
      `../../node_modules/flag-icons/flags/4x3/${isoCode.toLowerCase()}.svg`
    ];
  return typeof asset === "string" ? asset : asset?.default || "";
};
