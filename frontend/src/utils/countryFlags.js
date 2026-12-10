const COUNTRY_FLAG_ASSETS = import.meta.glob(
  "../../node_modules/flag-icons/flags/4x3/*.svg",
  { eager: true, import: "default", query: "?url" },
);

export const countryFlagAsset = (countryOrIsoCode) => {
  const isoCode = String(
    typeof countryOrIsoCode === "string"
      ? countryOrIsoCode
      : countryOrIsoCode?.isoCode || "",
  )
    .trim()
    .toUpperCase();
  if (!/^[A-Z]{2}$/.test(isoCode)) return "";
  return (
    COUNTRY_FLAG_ASSETS[
      `../../node_modules/flag-icons/flags/4x3/${isoCode.toLowerCase()}.svg`
    ] || ""
  );
};
