const cleanCodePart = (value) =>
  String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Z0-9]/gi, "")
    .toUpperCase();

const VISA_CODE_TO_ISO_ALIASES = Object.freeze({ UK: "GB" });
const ISO_TO_VISA_CODE_ALIASES = Object.freeze({ GB: "UK" });
export const DISCRETIONARY_DURATION_LABEL = "As determined by Embassy";
export const DISCRETIONARY_DURATION_TYPE = "DISCRETIONARY";

const normalizeDurationCode = (duration, unit) =>
  duration === 365 && unit === "D" ? "1Y" : `${duration}${unit}`;

export const getVisaCodeCountryPrefix = (country) => {
  const isoCode = String(country?.isoCode || country?.iso_code || "")
    .trim()
    .toUpperCase();
  if (!/^[A-Z]{2}$/.test(isoCode)) return "";
  return ISO_TO_VISA_CODE_ALIASES[isoCode] || isoCode;
};

export const replaceVisaCodeCountryPrefix = (code, country) => {
  const countryPrefix = getVisaCodeCountryPrefix(country);
  if (!countryPrefix) return String(code || "");

  const value = String(code || "");
  const prefixMatch = /^(VISA-)([A-Z]{2})(?=$|[^A-Z])/i.exec(value);
  if (prefixMatch) {
    return `VISA-${countryPrefix}${value.slice(prefixMatch[0].length)}`;
  }

  const visaMarker = /^VISA-/i.exec(value);
  if (visaMarker) {
    const remainingCode = value.slice(visaMarker[0].length);
    return `VISA-${countryPrefix}${remainingCode ? `-${remainingCode}` : ""}`;
  }
  return `VISA-${countryPrefix}${value ? `-${value}` : ""}`;
};

export const durationCode = (validity) => {
  const normalized = String(validity || "").trim().toUpperCase();
  if (
    normalized === "DIS" ||
    normalized === "DISCRETIONARY" ||
    normalized === DISCRETIONARY_DURATION_LABEL.toUpperCase()
  ) {
    return "DIS";
  }
  const match = String(validity || "").match(
    /^(\d+)\s*(D|DAY|DAYS|Y|YEAR|YEARS)$/i,
  );
  if (!match) return "";
  const duration = Number(match[1]);
  if (!Number.isSafeInteger(duration) || duration < 1) return "";
  const unit = match[2].toUpperCase().startsWith("Y") ? "Y" : "D";
  return normalizeDurationCode(duration, unit);
};

const ENTRY_TYPES_BY_CODE = Object.freeze({
  SIN: "Single",
  DOU: "Double",
  MUL: "Multiple",
  DIS: DISCRETIONARY_DURATION_LABEL,
});
const SUPPORTED_PIPE_DURATION_CODES = new Set([
  "30D",
  "60D",
  "90D",
  "180D",
  "1Y",
  "2Y",
  "5Y",
  "10Y",
  "DIS",
]);
const ENTRY_CODES_BY_TYPE = Object.freeze({
  single: "SIN",
  "single entry": "SIN",
  sin: "SIN",
  double: "DOU",
  "double entry": "DOU",
  dou: "DOU",
  multiple: "MUL",
  "multiple entry": "MUL",
  mul: "MUL",
  "as determined by embassy": "DIS",
  discretionary: "DIS",
  dis: "DIS",
});
const SUPPORTED_PURPOSE_CODES = new Set([
  "TOU",
  "BUS",
  "VIS",
  "TRA",
  "STU",
  "MED",
  "FAM",
]);

const entryCodeForType = (entryType) =>
  ENTRY_CODES_BY_TYPE[String(entryType || "").trim().toLowerCase()] || "";

const parseAllowedStayToken = (token) => {
  const normalized = String(token || "").trim().toUpperCase();
  if (normalized === "DIS") {
    return {
      allowedStayValue: null,
      allowedStayUnit: "EMBASSY_DETERMINED",
      allowedStayCode: "DIS",
      allowedStayDays: null,
      allowedStayMonths: null,
      allowedStayType: DISCRETIONARY_DURATION_TYPE,
    };
  }
  const match = /^(\d+)([DMY])$/.exec(normalized);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isSafeInteger(value) || value < 1) return null;
  const unit = match[2];
  return {
    allowedStayValue: value,
    allowedStayUnit: unit,
    allowedStayCode: `${value}${unit}`,
    allowedStayDays: unit === "D" ? value : null,
    allowedStayMonths: unit === "M" ? value : null,
    allowedStayType: "FIXED",
  };
};

const isDiscretionaryValue = (value) => {
  const normalized = String(value || "").trim().toUpperCase();
  return (
    normalized === "DIS" ||
    normalized === "DISCRETIONARY" ||
    normalized === DISCRETIONARY_DURATION_LABEL.toUpperCase()
  );
};

const allowedStayCodeForConfiguration = (configuration, parsed) => {
  const stayType = String(configuration.allowedStayType || "")
    .trim()
    .toUpperCase();
  const hasStayDays =
    configuration.allowedStayDays != null &&
    configuration.allowedStayDays !== "";
  const hasStayMonths =
    configuration.allowedStayMonths != null &&
    configuration.allowedStayMonths !== "";
  const stayDaysAreDiscretionary = isDiscretionaryValue(
    configuration.allowedStayDays,
  );
  const hasStructuredStay =
    configuration.allowedStayValue != null ||
    String(configuration.allowedStayUnit || "").trim() !== "" ||
    String(configuration.allowedStayCode || "").trim() !== "";
  if (hasStructuredStay) {
    const structuredStay = parseAllowedStayToken(configuration.allowedStayCode);
    if (!structuredStay) return "";
    if (
      configuration.allowedStayUnit &&
      String(configuration.allowedStayUnit).toUpperCase() !==
        structuredStay.allowedStayUnit
    ) {
      return "";
    }
    if (
      configuration.allowedStayValue != null &&
      Number(configuration.allowedStayValue) !==
        structuredStay.allowedStayValue
    ) {
      return "";
    }
    if (
      configuration.allowedStayType &&
      (isDiscretionaryValue(configuration.allowedStayType) !==
        (structuredStay.allowedStayUnit === "EMBASSY_DETERMINED"))
    ) {
      return "";
    }
    return structuredStay.allowedStayCode;
  }
  if (
    stayType &&
    stayType !== "FIXED" &&
    stayType !== DISCRETIONARY_DURATION_TYPE &&
    !isDiscretionaryValue(stayType)
  ) {
    return "";
  }
  if (
    (stayType === DISCRETIONARY_DURATION_TYPE &&
      ((hasStayDays && !stayDaysAreDiscretionary) || hasStayMonths)) ||
    (stayType === "FIXED" && stayDaysAreDiscretionary)
  ) {
    return "";
  }
  if (hasStayDays && hasStayMonths) return "";
  if (
    isDiscretionaryValue(stayType) ||
    stayDaysAreDiscretionary
  ) {
    return "DIS";
  }
  if (
    configuration.allowedStayDays != null &&
    configuration.allowedStayDays !== ""
  ) {
    const days = Number(configuration.allowedStayDays);
    return Number.isSafeInteger(days) && days > 0 ? `${days}D` : "";
  }
  if (hasStayMonths) {
    const months = Number(configuration.allowedStayMonths);
    return Number.isSafeInteger(months) && months > 0 ? `${months}M` : "";
  }
  if (stayType === "FIXED") return "";
  if (parsed.allowedStayType === DISCRETIONARY_DURATION_TYPE) return "DIS";
  return parsed.allowedStayCode || "";
};

const isSupportedAllowedStayCode = (code) => {
  return Boolean(parseAllowedStayToken(code));
};

export const normalizeVisaFormat = (value) => {
  const format = String(value || "")
    .trim()
    .toUpperCase()
    .replace(/^V(?=[ES]$)/, "");
  return format === "E" || format === "S" ? format : "";
};

const parseDurationToken = (token) => {
  if (String(token || "").trim().toUpperCase() === "DIS") {
    return {
      validity: DISCRETIONARY_DURATION_LABEL,
      validityDays: null,
      durationUnit: "DIS",
      durationCode: "DIS",
      durationType: DISCRETIONARY_DURATION_TYPE,
    };
  }
  const match = /^V?(\d+)(D|DAYS?|Y|YEARS?)?$/i.exec(
    String(token || "").trim(),
  );
  if (!match) return null;
  const duration = Number(match[1]);
  const inputUnit = (match[2] || "D").toUpperCase();
  const inputUnitCode = inputUnit.startsWith("Y") ? "Y" : "D";
  const validityDays = duration * (inputUnitCode === "Y" ? 365 : 1);
  if (
    !Number.isSafeInteger(duration) ||
    duration < 1 ||
    !Number.isSafeInteger(validityDays)
  ) {
    return null;
  }
  const durationCode = normalizeDurationCode(duration, inputUnitCode);
  const normalizedDuration = Number(durationCode.slice(0, -1));
  const unit = durationCode.endsWith("Y") ? "Y" : "D";
  return {
    validity: `${normalizedDuration} ${
      unit === "Y"
        ? normalizedDuration === 1
          ? "Year"
          : "Years"
        : normalizedDuration === 1
          ? "Day"
          : "Days"
    }`,
    validityDays,
    durationUnit: unit,
    durationCode,
    durationType: "FIXED",
  };
};

const DURATION_UNIT_ALIASES = Object.freeze({
  D: "D",
  DAY: "D",
  DAYS: "D",
  M: "M",
  MONTH: "M",
  MONTHS: "M",
  Y: "Y",
  YEAR: "Y",
  YEARS: "Y",
});

const normalizeSpacedDurationSegments = (segments) => {
  const normalized = [...segments];
  for (const index of [1, 2]) {
    let numberIndex = index;
    let prefix = "";
    if (index === 1 && normalized[index] === "V") {
      prefix = "V";
      numberIndex += 1;
    }

    const match =
      index === 1
        ? /^(V?)(\d+)$/i.exec(normalized[numberIndex] || "")
        : /^(\d+)$/.exec(normalized[numberIndex] || "");
    if (!match) continue;
    if (match.length === 3) prefix += match[1].toUpperCase();

    const unitIndex = numberIndex + 1;
    const unit = DURATION_UNIT_ALIASES[
      String(normalized[unitIndex] || "").toUpperCase()
    ];
    if (!unit) {
      if (index === 1 && normalized[index] === "V") {
        normalized[index] = `V${match[match.length - 1]}`;
        normalized.splice(index + 1, 1);
      }
      continue;
    }

    normalized[index] = `${prefix}${match[match.length - 1]}${unit}`;
    normalized.splice(index + 1, unitIndex - index);
  }
  return normalized;
};

const createParseResult = (format, countryCode = "") => ({
  format,
  structured: false,
  countryCode: countryCode.toUpperCase(),
  purposeCode: "",
  purposeSubCode: "",
  entryType: "",
  entryToken: "",
  validity: "",
  validityDays: null,
  durationUnit: "",
  durationCode: "",
  durationType: "",
  allowedStayValue: null,
  allowedStayUnit: "",
  allowedStayCode: "",
  allowedStayDays: null,
  allowedStayMonths: null,
  allowedStayType: "",
  visaFormat: "",
  nationality: "",
  originalCode: "",
  canonicalCode: "",
  tokens: [],
  unrecognizedSegments: [],
  complete: false,
  errors: [],
});

const isPartialToken = (token, candidates) =>
  candidates.some((candidate) => candidate.startsWith(token.toUpperCase()));

const parsePurposeToken = (value) => {
  const token = String(value || "").trim();
  const parenthesized = /^([A-Z0-9]{3})\s*\(([A-Z0-9]+)\)$/i.exec(token);
  if (parenthesized) {
    return {
      purposeCode: parenthesized[1].toUpperCase(),
      purposeSubCode: parenthesized[2],
    };
  }
  const separated = /^([A-Z0-9]{3})\s*-\s*([A-Z0-9]+)$/i.exec(token);
  if (separated) {
    return {
      purposeCode: separated[1].toUpperCase(),
      purposeSubCode: separated[2],
    };
  }
  return { purposeCode: token.toUpperCase(), purposeSubCode: "" };
};

const customPurposeSubCode = (value) => {
  const token = String(value || "").trim();
  const parenthesized = /^\(([A-Z0-9]+)\)$/i.exec(token);
  const candidate = parenthesized ? parenthesized[1] : token;
  if (!/^[A-Z0-9]+$/i.test(candidate)) return "";
  const normalized = candidate.toUpperCase();
  if (
    ENTRY_TYPES_BY_CODE[normalized] ||
    ["E", "S", "VE", "VS"].includes(normalized) ||
    parseDurationToken(normalized) ||
    /^\d+[DM]$/.test(normalized)
  ) {
    return "";
  }
  return candidate;
};

const formatPurposeToken = (purposeCode, purposeSubCode = "") =>
  `${purposeCode}${purposeSubCode ? ` (${purposeSubCode})` : ""}`;

const parseFlexibleStructuredCode = (value, options = {}) => {
  const prefixMatch = /^(VISA-([A-Z]{2}))(?=$|[\s|/,;-])/i.exec(value);
  if (!prefixMatch) return null;

  const remainder = value
    .slice(prefixMatch[0].length)
    .replace(/^[\s|/,;-]+/, "");
  if (!remainder) {
    if (value.length === prefixMatch[0].length) return null;
    const incomplete = createParseResult("flexible", prefixMatch[2]);
    incomplete.structured = true;
    incomplete.originalCode = value;
    return incomplete;
  }

  const rawTokens = remainder.split(/[\s|/,;-]+/).filter(Boolean);
  const tokens = rawTokens.map((token) => token.toUpperCase());
  const firstToken = tokens[0] || "";
  const hasSpacedPurposeSubCode =
    /^[A-Z0-9]{3}$/i.test(rawTokens[0] || "") &&
    /^\([A-Z0-9]+\)$/i.test(rawTokens[1] || "");
  const purposeTokenCount = hasSpacedPurposeSubCode ? 2 : 1;
  const firstPurposeValue = hasSpacedPurposeSubCode
    ? `${rawTokens[0]} ${rawTokens[1]}`
    : rawTokens[0];
  const firstPurposeToken = parsePurposeToken(firstPurposeValue);
  const firstPurposeCode = firstPurposeToken.purposeCode;
  const hasConfiguredPurpose =
    Array.isArray(options.purposes) &&
    options.purposes.some(
      (purpose) => cleanCodePart(purpose).slice(0, 3) === firstPurposeCode,
    );
  const firstIsKnownSegment =
    Object.prototype.hasOwnProperty.call(
      ENTRY_TYPES_BY_CODE,
      firstPurposeCode,
    ) ||
    SUPPORTED_PURPOSE_CODES.has(firstPurposeCode) ||
    hasConfiguredPurpose;
  const hasExplicitFieldSeparator = /[\s|/,;]/.test(remainder);
  if (
    tokens.length < 5 &&
    !firstIsKnownSegment &&
    !hasExplicitFieldSeparator
  ) {
    return null;
  }
  const hasAlternativeSeparator = /[,;/]/.test(value);
  const hasPipeSeparator = value.includes("|");
  const format = hasPipeSeparator
    ? "pipe"
    : hasAlternativeSeparator || /\s/.test(remainder)
      ? "flexible"
      : "generated";
  const parsed = createParseResult(format, prefixMatch[2]);
  parsed.structured = true;
  parsed.originalCode = value;
  parsed.tokens = tokens;

  const registeredPurposeCodes = new Set(SUPPORTED_PURPOSE_CODES);
  const configuredPurposeCodes = new Set();
  if (Array.isArray(options.purposes)) {
    options.purposes.forEach((purpose) => {
      const code = cleanCodePart(purpose).slice(0, 3);
      if (/^[A-Z0-9]{3}$/.test(code)) {
        registeredPurposeCodes.add(code);
        configuredPurposeCodes.add(code);
      }
    });
  }
  const firstIsEntry = Object.prototype.hasOwnProperty.call(
    ENTRY_TYPES_BY_CODE,
    firstPurposeCode,
  );
  const hasPurpose =
    registeredPurposeCodes.has(firstPurposeCode) ||
    (!firstIsEntry && tokens.length >= 6) ||
    (hasExplicitFieldSeparator &&
      !firstIsEntry &&
      /^[A-Z0-9]{2,3}$/.test(firstPurposeCode));
  let segmentTokens = hasPurpose ? tokens.slice(purposeTokenCount) : [...tokens];
  let rawSegmentTokens = hasPurpose
    ? rawTokens.slice(purposeTokenCount)
    : [...rawTokens];

  if (hasPurpose) {
    if (/^[A-Z0-9]{3}$/.test(firstPurposeCode)) {
      parsed.purposeCode = firstPurposeCode;
      parsed.purposeSubCode = firstPurposeToken.purposeSubCode;
      if (
        (Array.isArray(options.purposes) &&
          !configuredPurposeCodes.has(firstPurposeCode)) ||
        (!Array.isArray(options.purposes) &&
          !SUPPORTED_PURPOSE_CODES.has(firstPurposeCode))
      ) {
        parsed.errors.push("travelPurpose");
        parsed.unrecognizedSegments.push(firstPurposeCode);
      }
    } else {
      parsed.errors.push("travelPurpose");
      parsed.unrecognizedSegments.push(firstToken);
    }
  }

  if (hasPurpose && segmentTokens[0] === "T" && segmentTokens.length >= 6) {
    parsed.format = "generated-extended";
    parsed.unrecognizedSegments.push("T");
    segmentTokens = segmentTokens.slice(1);
    rawSegmentTokens = rawSegmentTokens.slice(1);
  }

  if (hasPurpose && !parsed.purposeSubCode && segmentTokens.length) {
    const subCode = customPurposeSubCode(rawSegmentTokens[0]);
    const parenthesizedSubCode = /^\([A-Z0-9]+\)$/i.test(rawSegmentTokens[0]);
    if (
      subCode &&
      (parenthesizedSubCode ||
        Object.prototype.hasOwnProperty.call(
          ENTRY_TYPES_BY_CODE,
          segmentTokens[1],
        ))
    ) {
      parsed.purposeSubCode = subCode;
      segmentTokens = segmentTokens.slice(1);
      rawSegmentTokens = rawSegmentTokens.slice(1);
    }
  }

  segmentTokens = normalizeSpacedDurationSegments(segmentTokens);

  const [entryToken, durationToken, stayToken, formatToken, nationalityToken, ...extraTokens] =
    segmentTokens;
  if (extraTokens.length) {
    parsed.errors.push("codeFormat");
    parsed.unrecognizedSegments.push(...extraTokens);
  }

  if (entryToken) {
    if (ENTRY_TYPES_BY_CODE[entryToken]) {
      parsed.entryToken = entryToken;
      parsed.entryType = ENTRY_TYPES_BY_CODE[entryToken];
    } else {
      parsed.errors.push("entryType");
      parsed.unrecognizedSegments.push(entryToken);
    }
  }

  if (durationToken) {
    const duration = parseDurationToken(durationToken);
    if (
      duration &&
      SUPPORTED_PIPE_DURATION_CODES.has(duration.durationCode)
    ) {
      parsed.validity = duration.validity;
      parsed.validityDays = duration.validityDays;
      parsed.durationUnit = duration.durationUnit;
      parsed.durationCode = duration.durationCode;
      parsed.durationType = duration.durationType;
    } else {
      parsed.errors.push("visaDuration");
      parsed.unrecognizedSegments.push(durationToken);
    }
  }

  if (stayToken) {
    const allowedStay = parseAllowedStayToken(stayToken);
    if (allowedStay) Object.assign(parsed, allowedStay);
    else {
      parsed.errors.push("allowedStay");
      parsed.unrecognizedSegments.push(stayToken);
    }
  }

  if (formatToken) {
    const normalizedFormat = normalizeVisaFormat(formatToken);
    if (normalizedFormat) parsed.visaFormat = normalizedFormat;
    else {
      parsed.errors.push("visaFormat");
      parsed.unrecognizedSegments.push(formatToken);
    }
  }

  if (nationalityToken) {
    if (/^[A-Z0-9]{3}$/.test(nationalityToken)) {
      parsed.nationality = nationalityToken;
    } else {
      parsed.errors.push("nationality");
      parsed.unrecognizedSegments.push(nationalityToken);
    }
  }

  parsed.complete =
    Boolean(
      parsed.entryType &&
        parsed.validity &&
        parsed.allowedStayType &&
        parsed.visaFormat &&
        parsed.nationality,
    ) && parsed.errors.length === 0;

  if (parsed.complete && !parsed.unrecognizedSegments.length) {
    const durationCode =
      parsed.durationCode === "DIS"
        ? "DIS"
        : `V${parsed.durationCode}`;
    const stayCode = parsed.allowedStayCode;
    parsed.canonicalCode = [
      `VISA-${parsed.countryCode}`,
      ...(parsed.purposeCode
        ? [formatPurposeToken(parsed.purposeCode, parsed.purposeSubCode)]
        : []),
      `${parsed.entryToken}-${durationCode}-${stayCode}`,
      parsed.visaFormat,
      parsed.nationality,
    ].join(" | ");
  }
  return parsed;
};

const parsePipeCode = (value, pipeParts) => {
  const firstPart = pipeParts[0].trim();
  const prefixMatch = /^VISA-([A-Z]{2})$/i.exec(firstPart);
  const partialPrefixMatch = /^VISA-([A-Z]{0,1})$/i.exec(firstPart);
  if (!prefixMatch && !partialPrefixMatch) return null;

  const parsed = createParseResult("pipe", prefixMatch?.[1] || "");
  if (!prefixMatch) return parsed;
  if (pipeParts.length === 1) return parsed;
  if (pipeParts.length > 5) parsed.errors.push("codeFormat");

  const purposeToken = parsePurposeToken(pipeParts[1]);
  const purpose = purposeToken.purposeCode;
  if (/^[A-Z0-9]{3}$/.test(purpose)) {
    parsed.purposeCode = purpose;
    parsed.purposeSubCode = purposeToken.purposeSubCode;
  } else if (
    (purpose &&
      (purpose.length > 3 ||
        !/^[A-Z0-9]*$/.test(purpose) ||
        !isPartialToken(
          purpose,
          ["TOU", "BUS", "VIS", "TRA", "STU", "MED", "FAM"],
        ))) ||
    (pipeParts.length > 2 && !/^[A-Z0-9]{3}$/.test(purpose))
  ) {
    parsed.errors.push("travelPurpose");
  }

  const configuration = String(pipeParts[2] || "").trim().toUpperCase();
  if (configuration) {
    const configParts = configuration.split("-").map((part) => part.trim());
    const entryToken = configParts[0];
    if (ENTRY_TYPES_BY_CODE[entryToken]) {
      parsed.entryToken = entryToken;
      parsed.entryType = ENTRY_TYPES_BY_CODE[entryToken];
    } else if (
      entryToken &&
      (!isPartialToken(entryToken, Object.keys(ENTRY_TYPES_BY_CODE)) ||
        configParts.length > 1)
    ) {
      parsed.errors.push("entryType");
    }

    if (configParts.length >= 2) {
      const duration = parseDurationToken(configParts[1]);
      const durationCode = duration?.durationCode || "";
      if (
        duration &&
        configParts.length >= 3 &&
        SUPPORTED_PIPE_DURATION_CODES.has(durationCode)
      ) {
        parsed.validity = duration.validity;
        parsed.validityDays = duration.validityDays;
        parsed.durationUnit = duration.durationUnit;
        parsed.durationCode = duration.durationCode;
        parsed.durationType = duration.durationType;
      } else if (duration && !SUPPORTED_PIPE_DURATION_CODES.has(durationCode)) {
        parsed.errors.push("visaDuration");
      } else if (
        (configParts[1] &&
          !(/^(?:V?\d+[DY]?|DIS)$/i.test(configParts[1]))) ||
        (configParts.length >= 3 && !duration)
      ) {
        parsed.errors.push("visaDuration");
      }
    }

    if (configParts.length >= 3) {
      const allowedStay = parseAllowedStayToken(configParts[2]);
      if (allowedStay) Object.assign(parsed, allowedStay);
      else if (configParts[2] || pipeParts.length >= 4) {
        parsed.errors.push("allowedStay");
      }
    }
    if (configParts.length > 3) parsed.errors.push("codeFormat");
  }

  const format = String(pipeParts[3] || "").trim().toUpperCase();
  if (format) {
    if (format === "E" || format === "S") parsed.visaFormat = format;
    else parsed.errors.push("visaFormat");
  }

  const nationality = String(pipeParts[4] || "").trim().toUpperCase();
  if (/^[A-Z0-9]{3}$/.test(nationality)) {
    parsed.nationality = nationality;
  } else if (
    nationality &&
    (nationality.length > 3 ||
      !/^[A-Z0-9]*$/.test(nationality) ||
      (pipeParts.length === 5 && !/^[A-Z0-9]{3}$/.test(nationality)))
  ) {
    parsed.errors.push("nationality");
  }

  parsed.complete =
    pipeParts.length === 5 &&
    Boolean(
      parsed.purposeCode &&
        parsed.entryType &&
        parsed.validity &&
        parsed.allowedStayType &&
        parsed.visaFormat &&
        parsed.nationality,
    ) &&
    parsed.errors.length === 0;
  return parsed;
};

const parseGeneratedCode = (value) => {
  const parts = value.split("-").map((part) => part.trim());
  if (
    parts[0]?.toUpperCase() !== "VISA" ||
    !/^[A-Z]{2}$/i.test(parts[1] || "")
  ) {
    return null;
  }
  const parsed = createParseResult("generated", parts[1]);
  if (parts.length > 8) parsed.errors.push("codeFormat");

  const purpose = String(parts[2] || "").toUpperCase();
  if (/^[A-Z0-9]{3}$/.test(purpose)) parsed.purposeCode = purpose;
  else if (purpose && (purpose.length > 3 || !/^[A-Z0-9]*$/.test(purpose))) {
    parsed.errors.push("travelPurpose");
  }

  const entryToken = String(parts[3] || "").toUpperCase();
  if (ENTRY_TYPES_BY_CODE[entryToken]) {
    parsed.entryToken = entryToken;
    parsed.entryType = ENTRY_TYPES_BY_CODE[entryToken];
  } else if (
    entryToken &&
    !isPartialToken(entryToken, Object.keys(ENTRY_TYPES_BY_CODE))
  ) {
    parsed.errors.push("entryType");
  }

  if (parts.length >= 6) {
    const duration = parseDurationToken(parts[4]);
    if (duration) {
      parsed.validity = duration.validity;
      parsed.validityDays = duration.validityDays;
      parsed.durationUnit = duration.durationUnit;
      parsed.durationCode = duration.durationCode;
      parsed.durationType = duration.durationType;
    } else if (parts[4]) {
      parsed.errors.push("visaDuration");
    }
    const allowedStay = parseAllowedStayToken(parts[5]);
    if (allowedStay) Object.assign(parsed, allowedStay);
    else if (parts[5]) parsed.errors.push("allowedStay");
  }

  const format = String(parts[6] || "").toUpperCase();
  if (format) {
    const normalized = normalizeVisaFormat(format);
    if (normalized) parsed.visaFormat = normalized;
    else parsed.errors.push("visaFormat");
  }
  const nationality = String(parts[7] || "").toUpperCase();
  if (/^[A-Z0-9]{3}$/.test(nationality)) parsed.nationality = nationality;
  else if (
    nationality &&
    (nationality.length > 3 ||
      !/^[A-Z0-9]*$/.test(nationality) ||
      (parts.length === 8 && !/^[A-Z0-9]{3}$/.test(nationality)))
  ) {
    parsed.errors.push("nationality");
  }

  parsed.complete =
    parts.length === 8 &&
    Boolean(
      parsed.purposeCode &&
        parsed.entryType &&
        parsed.validity &&
        parsed.allowedStayType &&
        parsed.visaFormat &&
        parsed.nationality,
    ) &&
    parsed.errors.length === 0;
  return parsed;
};

const parseExtendedGeneratedCode = (value) => {
  const parts = value.split("-").map((part) => part.trim());
  if (
    parts[0]?.toUpperCase() !== "VISA" ||
    !/^[A-Z]{2}$/i.test(parts[1] || "")
  ) {
    return null;
  }

  const parsed = createParseResult("generated-extended", parts[1]);
  if (parts.length > 9) parsed.errors.push("codeFormat");

  const purpose = String(parts[2] || "").toUpperCase();
  if (/^[A-Z0-9]{3}$/.test(purpose)) parsed.purposeCode = purpose;
  else if (purpose && (purpose.length > 3 || !/^[A-Z0-9]*$/.test(purpose))) {
    parsed.errors.push("travelPurpose");
  }

  const qualifier = String(parts[3] || "").toUpperCase();
  if (qualifier && /^[A-Z0-9]+$/.test(qualifier)) {
    parsed.unrecognizedSegments.push(qualifier);
  } else if (parts.length === 9) {
    parsed.errors.push("codeFormat");
  }

  const entryToken = String(parts[4] || "").toUpperCase();
  if (ENTRY_TYPES_BY_CODE[entryToken]) {
    parsed.entryToken = entryToken;
    parsed.entryType = ENTRY_TYPES_BY_CODE[entryToken];
  } else if (
    entryToken &&
    !isPartialToken(entryToken, Object.keys(ENTRY_TYPES_BY_CODE))
  ) {
    parsed.errors.push("entryType");
  }

  const duration = parseDurationToken(parts[5]);
  if (duration) {
    parsed.validity = duration.validity;
    parsed.validityDays = duration.validityDays;
    parsed.durationUnit = duration.durationUnit;
    parsed.durationCode = duration.durationCode;
    parsed.durationType = duration.durationType;
  } else if (parts[5]) {
    parsed.errors.push("visaDuration");
  }

  const stayToken = String(parts[6] || "");
  const allowedStay = parseAllowedStayToken(stayToken);
  if (allowedStay) Object.assign(parsed, allowedStay);
  else if (stayToken) parsed.errors.push("allowedStay");

  const format = String(parts[7] || "").toUpperCase();
  if (format) {
    const normalized = normalizeVisaFormat(format);
    if (normalized) parsed.visaFormat = normalized;
    else parsed.errors.push("visaFormat");
  }

  const nationality = String(parts[8] || "").toUpperCase();
  if (/^[A-Z0-9]{3}$/.test(nationality)) {
    parsed.nationality = nationality;
    if (nationality === "FOR") parsed.unrecognizedSegments.push(nationality);
  } else if (nationality) {
    parsed.errors.push("nationality");
  }

  parsed.complete =
    parts.length === 9 &&
    Boolean(
      parsed.purposeCode &&
        qualifier &&
        parsed.entryType &&
        parsed.validity &&
        parsed.allowedStayType &&
        parsed.visaFormat &&
        parsed.nationality,
    ) &&
    parsed.errors.length === 0;
  return parsed;
};

export const parseVisaCodeConfiguration = (code, options = {}) => {
  const value = String(code || "").trim();
  if (!value) return null;

  if (/^VISA-[A-Z]{0,1}$/i.test(value)) {
    const prefixMatch = /^VISA-([A-Z]{2})$/i.exec(value);
    return createParseResult("pipe", prefixMatch?.[1] || "");
  }

  if (value.includes("|") && value.split("|").length === 2) {
    const partialPipeResult = parsePipeCode(value, value.split("|"));
    if (partialPipeResult) return partialPipeResult;
  }

  const tokenResult = parseFlexibleStructuredCode(value, options);
  if (tokenResult) return tokenResult;

  const pipeParts = value.split("|");
  const pipeResult = parsePipeCode(value, pipeParts);
  if (pipeResult) return pipeResult;
  if (/^VISA-[A-Z]{2}(?=$|[\s|/,;-])/i.test(value)) return null;
  const generatedParts = value.split("-");
  if (String(generatedParts[3] || "").trim().toUpperCase() === "T") {
    return parseExtendedGeneratedCode(value);
  }
  return parseGeneratedCode(value);
};

export const getVisaPurposeCode = (purpose) =>
  cleanCodePart(purpose).slice(0, 3);

export const getVisaPurposeFromCode = (purposeCode, purposes = []) =>
  purposes.find(
    (purpose) =>
      getVisaPurposeCode(purpose) === String(purposeCode || "").toUpperCase(),
  ) || null;

export const applyVisaCodeToConfiguration = (
  code,
  configuration = {},
  purposes = [],
) => {
  const updatedConfiguration = {
    ...configuration,
    visaTypeCode: String(code || ""),
  };
  const parsed = parseVisaCodeConfiguration(code, { purposes });
  if (!parsed) return { configuration: updatedConfiguration, parsed };
  if (parsed.canonicalCode) {
    updatedConfiguration.visaTypeCode = parsed.canonicalCode;
  }

  const purpose = getVisaPurposeFromCode(parsed.purposeCode, purposes);
  if (purpose) updatedConfiguration.category = purpose;
  if (parsed.entryType) updatedConfiguration.entryType = parsed.entryType;
  if (parsed.validity) updatedConfiguration.validity = parsed.validity;
  if (parsed.durationType) {
    updatedConfiguration.durationType = parsed.durationType;
  }
  if (parsed.allowedStayType) {
    updatedConfiguration.allowedStayType = parsed.allowedStayType;
    updatedConfiguration.allowedStayValue = parsed.allowedStayValue;
    updatedConfiguration.allowedStayUnit = parsed.allowedStayUnit;
    updatedConfiguration.allowedStayCode = parsed.allowedStayCode;
    updatedConfiguration.allowedStayDays =
      parsed.allowedStayUnit === "D" ? String(parsed.allowedStayValue) : null;
    updatedConfiguration.allowedStayMonths =
      parsed.allowedStayUnit === "M" ? String(parsed.allowedStayValue) : null;
  }
  if (parsed.visaFormat) {
    updatedConfiguration.visaFormat = parsed.visaFormat;
    updatedConfiguration.visaClass = parsed.visaFormat;
  }
  if (parsed.nationality) {
    updatedConfiguration.applicantNationality = parsed.nationality;
  }

  return { configuration: updatedConfiguration, parsed };
};

export const applyVisaCodeInputToConfiguration = (
  code,
  configuration = {},
  purposes = [],
) => {
  const result = applyVisaCodeToConfiguration(code, configuration, purposes);
  return {
    ...result,
    configuration: {
      ...result.configuration,
      visaTypeCode: String(code || ""),
    },
  };
};

const preserveWhitespace = (original, value) => {
  const match = /^(\s*)(.*?)(\s*)$/.exec(original);
  return `${match?.[1] || ""}${value}${match?.[3] || ""}`;
};

export const replaceVisaCodeConfiguration = (code, configuration = {}) => {
  const original = String(code || "");
  const parsed = parseVisaCodeConfiguration(original);
  if (!parsed) return original;

  const entryCode = entryCodeForType(configuration.entryType);
  const duration = durationCode(configuration.validity);
  const allowedStayCode = allowedStayCodeForConfiguration(configuration, parsed);
  const visaFormat = normalizeVisaFormat(
    configuration.visaFormat || configuration.visaClass,
  );
  const purposeCode = getVisaPurposeCode(
    configuration.categoryCode || configuration.category,
  );
  const nationality = cleanCodePart(configuration.applicantNationality);
  const nextPurpose =
    purposeCode && /^[A-Z0-9]{3}$/.test(purposeCode)
      ? purposeCode
      : parsed.purposeCode;
  const nextEntryCode = entryCode || parsed.entryToken;
  const nextDuration = duration || parsed.durationCode;
  const nextFormat = visaFormat || parsed.visaFormat;
  const nextNationality =
    /^[A-Z0-9]{3}$/.test(nationality) ? nationality : parsed.nationality;

  if (parsed.canonicalCode) {
    const updatedDuration =
      nextDuration === "DIS" ? "DIS" : `V${nextDuration}`;
    const updatedStay =
      allowedStayCode || parsed.allowedStayCode;
    return [
      `VISA-${parsed.countryCode}`,
      ...(nextPurpose
        ? [formatPurposeToken(nextPurpose, parsed.purposeSubCode)]
        : []),
      `${nextEntryCode}-${updatedDuration}-${updatedStay}`,
      nextFormat || parsed.visaFormat,
      nextNationality || parsed.nationality,
    ].join(" | ");
  }

  if (parsed.format === "pipe") {
    const parts = original.split("|");
    if (parsed.purposeCode && nextPurpose) {
      parts[1] = preserveWhitespace(
        parts[1],
        formatPurposeToken(nextPurpose, parsed.purposeSubCode),
      );
    }
    if (parts.length > 2) {
      const configParts = String(parts[2]).trim().split("-");
      if (parsed.entryType && nextEntryCode) configParts[0] = nextEntryCode;
      if (parsed.validity && nextDuration) {
        if (nextDuration === "DIS") {
          configParts[1] = "DIS";
        } else {
          const durationValue = nextDuration.slice(0, -1);
          const durationUnit = nextDuration.endsWith("Y") ? "Y" : "";
          configParts[1] = `V${durationValue}${durationUnit}`;
        }
      }
      if (parsed.allowedStayType && allowedStayCode) {
        configParts[2] = allowedStayCode;
      }
      parts[2] = preserveWhitespace(parts[2], configParts.join("-"));
    }
    if (parsed.visaFormat && nextFormat) {
      parts[3] = preserveWhitespace(parts[3], nextFormat);
    }
    if (parsed.nationality && nextNationality) {
      parts[4] = preserveWhitespace(parts[4], nextNationality);
    }
    return parts.join("|");
  }

  if (parsed.format === "generated") {
    const parts = original.split("-");
    if (parsed.purposeCode && nextPurpose) parts[2] = nextPurpose;
    if (parsed.entryType && nextEntryCode) parts[3] = nextEntryCode;
    if (parsed.validity && nextDuration) {
      if (nextDuration === "DIS") {
        parts[4] = "DIS";
      } else {
        const durationValue = nextDuration.slice(0, -1);
        const durationUnit = nextDuration.endsWith("Y") ? "Y" : "D";
        parts[4] = `V${durationValue}${durationUnit}`;
      }
    }
    if (parsed.allowedStayType && allowedStayCode) {
      parts[5] = allowedStayCode;
    }
    if (parsed.visaFormat && nextFormat) {
      parts[6] = `${parts[6].startsWith("V") ? "V" : ""}${nextFormat}`;
    }
    if (parsed.nationality && nextNationality) parts[7] = nextNationality;
    return parts.join("-");
  }
  return original;
};

export const getVisaCodeConfigurationMismatch = (
  code,
  configuration = {},
  options = {},
) => {
  const parsed = parseVisaCodeConfiguration(code, options);
  if (!parsed?.complete) return [];

  const mismatches = [];
  const expectedEntryCode = entryCodeForType(configuration.entryType);
  const expectedDuration = durationCode(configuration.validity);
  const expectedDurationType = String(configuration.durationType || "")
    .trim()
    .toUpperCase();
  const expectedFormat = normalizeVisaFormat(
    configuration.visaFormat || configuration.visaClass,
  );
  const expectedPurpose = getVisaPurposeCode(
    configuration.categoryCode || configuration.category,
  );
  const expectedNationality = cleanCodePart(
    configuration.applicantNationality || "",
  );
  if (expectedEntryCode && expectedEntryCode !== parsed.entryToken) {
    mismatches.push("entryType");
  }
  if (
    (expectedDuration && expectedDuration !== parsed.durationCode) ||
    (expectedDurationType === DISCRETIONARY_DURATION_TYPE &&
      parsed.durationType !== DISCRETIONARY_DURATION_TYPE) ||
    (expectedDurationType === "FIXED" &&
      parsed.durationType === DISCRETIONARY_DURATION_TYPE)
  ) {
    mismatches.push("validity");
  }
  if (
    configuration.validityDays != null &&
    Number(configuration.validityDays) !== parsed.validityDays
  ) {
    mismatches.push("validityDays");
  }
  const hasStructuredStay =
    configuration.allowedStayValue != null ||
    String(configuration.allowedStayUnit || "").trim() !== "" ||
    String(configuration.allowedStayCode || "").trim() !== "";
  if (hasStructuredStay) {
    if (
      allowedStayCodeForConfiguration(configuration, parsed) !==
      parsed.allowedStayCode
    ) {
      mismatches.push("allowedStayDays");
    }
  } else {
    const expectedStayType = configuration.allowedStayType;
    const normalizedExpectedStayType = String(expectedStayType || "")
      .trim()
      .toUpperCase();
    const hasExpectedStayDays =
      configuration.allowedStayDays != null &&
      configuration.allowedStayDays !== "";
    const hasExpectedStayMonths =
      configuration.allowedStayMonths != null &&
      configuration.allowedStayMonths !== "";
    const expectedStayDaysAreDiscretionary = isDiscretionaryValue(
      configuration.allowedStayDays,
    );
    const expectedStayMonthsAreDiscretionary = isDiscretionaryValue(
      configuration.allowedStayMonths,
    );
    const expectedStayIsDiscretionary =
      isDiscretionaryValue(expectedStayType) ||
      expectedStayDaysAreDiscretionary ||
      expectedStayMonthsAreDiscretionary;
    const invalidExpectedStayType =
      normalizedExpectedStayType &&
      normalizedExpectedStayType !== "FIXED" &&
      !isDiscretionaryValue(normalizedExpectedStayType);
    const conflictingStayValues =
      (hasExpectedStayDays && hasExpectedStayMonths) ||
      (normalizedExpectedStayType === "FIXED" &&
        (expectedStayDaysAreDiscretionary ||
          expectedStayMonthsAreDiscretionary)) ||
      (isDiscretionaryValue(expectedStayType) &&
        ((hasExpectedStayDays && !expectedStayDaysAreDiscretionary) ||
          hasExpectedStayMonths));
    if (invalidExpectedStayType || conflictingStayValues) {
      mismatches.push("allowedStayDays");
    } else if (expectedStayIsDiscretionary) {
      if (parsed.allowedStayType !== DISCRETIONARY_DURATION_TYPE) {
        mismatches.push("allowedStayDays");
      }
    } else if (
      normalizedExpectedStayType === "FIXED" ||
      hasExpectedStayDays ||
      hasExpectedStayMonths
    ) {
      const daysMismatch =
        hasExpectedStayDays &&
        Number(configuration.allowedStayDays) !== parsed.allowedStayDays;
      const monthsMismatch =
        hasExpectedStayMonths &&
        Number(configuration.allowedStayMonths) !== parsed.allowedStayMonths;
      if (
        parsed.allowedStayType !== "FIXED" ||
        (!hasExpectedStayDays && !hasExpectedStayMonths) ||
        daysMismatch ||
        monthsMismatch
      ) {
        mismatches.push("allowedStayDays");
      }
    }
  }
  if (expectedFormat && expectedFormat !== parsed.visaFormat) {
    mismatches.push("visaFormat");
  }
  if (
    expectedPurpose &&
    parsed.purposeCode &&
    expectedPurpose !== parsed.purposeCode
  ) {
    mismatches.push("category");
  }
  if (expectedNationality && expectedNationality !== parsed.nationality) {
    mismatches.push("applicantNationality");
  }
  return mismatches;
};

export const generateSuggestedVisaCode = (country, visa) => {
  const countryCode = getVisaCodeCountryPrefix(country);
  const categoryCode = getVisaPurposeCode(
    visa?.categoryCode || visa?.category,
  );
  const entryCode = entryCodeForType(visa?.entryType);
  const validity = durationCode(visa?.validity);
  const configuredDurationType = String(visa?.durationType || "")
    .trim()
    .toUpperCase();
  const durationTypeMatchesValue =
    !configuredDurationType ||
    (configuredDurationType === DISCRETIONARY_DURATION_TYPE
      ? validity === "DIS"
      : configuredDurationType === "FIXED" && validity !== "DIS");
  const stayCode = allowedStayCodeForConfiguration(visa || {}, {
    allowedStayDays: null,
    allowedStayType: "",
  });
  const visaFormat = normalizeVisaFormat(visa?.visaFormat || visa?.visaClass);
  const nationality = cleanCodePart(visa?.applicantNationality);

  if (
    !/^[A-Z]{2}$/.test(countryCode) ||
    !/^[A-Z0-9]{3}$/.test(categoryCode) ||
    !entryCode ||
    !SUPPORTED_PIPE_DURATION_CODES.has(validity) ||
    !durationTypeMatchesValue ||
    !isSupportedAllowedStayCode(stayCode) ||
    !visaFormat ||
    !/^[A-Z0-9]{3}$/.test(nationality)
  ) {
    return "";
  }

  const durationToken =
    validity === "DIS"
      ? "DIS"
      : `V${validity.slice(0, -1)}${validity.endsWith("Y") ? "Y" : "D"}`;
  return `VISA-${countryCode} | ${categoryCode} | ${entryCode}-${durationToken}-${stayCode} | ${visaFormat} | ${nationality}`;
};

export const extractVisaCodeCountryCode = (code) => {
  const match = String(code || "")
    .trim()
    .match(/^VISA-([A-Z]{2})(?=$|[^A-Z])/i);
  return match ? match[1].toUpperCase() : "";
};

export const findVisaCodeCountry = (code, countries) => {
  const countryCode = extractVisaCodeCountryCode(code);
  if (!countryCode) return null;
  const isoCountryCode =
    VISA_CODE_TO_ISO_ALIASES[countryCode] || countryCode;
  return (
    countries.find(
      (country) =>
        country.active !== false &&
        String(country.isoCode || country.iso_code || "")
          .trim()
          .toUpperCase() === isoCountryCode,
    ) || null
  );
};

export const getVisaCodeValidationError = (
  code,
  visaTypes = [],
  editingId = "",
  options = {},
) => {
  const parsedCode = parseVisaCodeConfiguration(code, options);
  const normalizedCode = (
    parsedCode?.canonicalCode ||
    (typeof code === "string" ? code.trim() : "")
  ).toLocaleLowerCase();
  if (!normalizedCode) return { key: "visaCodeRequired" };

  const duplicate = visaTypes.some(
    (visa) => {
      if (String(visa._id || visa.id || "") === String(editingId || "")) {
        return false;
      }
      const savedCode = String(visa.visaTypeCode || "").trim();
      const parsedSavedCode = parseVisaCodeConfiguration(savedCode, options);
      return (
        (parsedSavedCode?.canonicalCode || savedCode).toLocaleLowerCase() ===
        normalizedCode
      );
    },
  );
  if (duplicate) return { key: "visaCodeDuplicate" };
  return null;
};
