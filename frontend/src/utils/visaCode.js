const cleanCodePart = (value) =>
  String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Z0-9]/gi, "")
    .toUpperCase();

export const durationCode = (validity) => {
  const match = String(validity || "").match(
    /^(\d+)\s*(D|DAY|DAYS|Y|YEAR|YEARS)$/i,
  );
  if (!match) return "";
  const unit = match[2].toUpperCase().startsWith("Y") ? "Y" : "D";
  return `${Number(match[1])}${unit}`;
};

export const generateSuggestedVisaCode = (country, visa) => {
  const countryCode = cleanCodePart(country?.isoCode);
  const categoryCode = cleanCodePart(visa?.categoryCode || visa?.category).slice(
    0,
    3,
  );
  const entryCode = cleanCodePart(visa?.entryType).slice(0, 3);
  const validity = durationCode(visa?.validity);
  const stayDays = Number(visa?.allowedStayDays);
  const visaClass = cleanCodePart(visa?.visaClass).replace(/^V/, "");
  const nationality = cleanCodePart(visa?.applicantNationality);

  if (
    !/^[A-Z]{2}$/.test(countryCode) ||
    !categoryCode ||
    !entryCode ||
    !validity ||
    !Number.isInteger(stayDays) ||
    stayDays < 0 ||
    !visaClass ||
    !nationality
  ) {
    return "";
  }

  return `VISA-${countryCode}-${categoryCode}-${entryCode}-V${validity}-${stayDays}D-V${visaClass}-${nationality}`;
};

export const detectVisaCodeCountryPrefix = (code) => {
  const normalizedCode = String(code || "")
    .trim()
    .toUpperCase();
  if (!normalizedCode) return { status: "empty" };
  if ("VISA-".startsWith(normalizedCode)) return { status: "incomplete" };
  if (!normalizedCode.startsWith("VISA-")) return { status: "invalid" };

  const remainder = normalizedCode.slice("VISA-".length);
  const countryCode = remainder.split("-")[0];
  if (!countryCode) {
    return {
      status: remainder.includes("-") ? "invalid" : "incomplete",
    };
  }
  if (
    countryCode.length === 1 &&
    /^[A-Z]$/.test(countryCode) &&
    !remainder.includes("-")
  ) {
    return { status: "incomplete" };
  }
  if (!/^[A-Z]{2}$/.test(countryCode)) return { status: "invalid" };
  return { status: "valid", countryCode };
};

export const replaceVisaCodeCountryPrefix = (code, countryCode) => {
  const normalizedCountryCode = cleanCodePart(countryCode);
  if (!/^[A-Z]{2}$/.test(normalizedCountryCode)) return "";

  const normalizedCode = String(code || "").trim().toUpperCase();
  if (!normalizedCode) return "";
  if (normalizedCode === "VISA") return `VISA-${normalizedCountryCode}`;
  if (normalizedCode.startsWith("VISA-")) {
    const segments = normalizedCode.split("-");
    segments[1] = normalizedCountryCode;
    return segments.join("-");
  }
  return `VISA-${normalizedCountryCode}-${normalizedCode}`;
};

export const getVisaCodeValidationError = (
  code,
  country,
  visaTypes = [],
  editingId = "",
) => {
  const normalizedCode = String(code || "").trim().toUpperCase();
  if (!normalizedCode) return { key: "visaCodeRequired" };
  if (!/^[A-Z0-9-]{1,100}$/.test(normalizedCode)) {
    return { key: "checkVisaCode" };
  }

  const countryCode = cleanCodePart(country?.isoCode);
  if (!/^[A-Z]{2}$/.test(countryCode)) {
    return { key: "countryIsoCodeUnavailable" };
  }

  const prefix = `VISA-${countryCode}-`;
  if (!normalizedCode.startsWith(prefix)) {
    return { key: "visaCodeCountryMismatch", prefix };
  }

  const duplicate = visaTypes.some(
    (visa) =>
      String(visa._id || visa.id || "") !== String(editingId || "") &&
      String(visa.visaTypeCode || "").trim().toUpperCase() === normalizedCode,
  );
  if (duplicate) return { key: "visaCodeDuplicate" };
  return null;
};
