export const VISA_TYPE_OPTIONS = [
  {
    value: "FOREIGN_VISA",
    labelKey: "foreignVisa",
    descriptionKey: "foreignVisaDescription",
  },
  {
    value: "KHMER_VISA",
    labelKey: "khmerVisa",
    descriptionKey: "khmerVisaDescription",
  },
];

export const isVisaType = (value) =>
  VISA_TYPE_OPTIONS.some(
    (option) => option.value === String(value || "").trim().toUpperCase(),
  );

export const isActiveVisaProgram = (visa) => {
  if (typeof visa?.active === "boolean") return visa.active;
  if (visa?.active != null) {
    return ["true", "1", "yes", "active"].includes(
      String(visa.active).trim().toLowerCase(),
    );
  }
  const status = String(visa?.status || "").trim().toUpperCase();
  if (status) return status === "ACTIVE";
  return true;
};

export const isCambodianNationality = (nationality) =>
  [
    "KH",
    "KHM",
    "CAMBODIA",
    "CAMBODIAN",
    "CAMBODIAN CITIZEN",
  ].includes(
    String(nationality || "")
      .trim()
      .replaceAll("_", " ")
      .split(/\s+/)
      .join(" ")
      .toUpperCase(),
  );

export const getVisaTypeForNationality = (nationality) => {
  if (!String(nationality || "").trim()) return "";
  return isCambodianNationality(nationality)
    ? "KHMER_VISA"
    : "FOREIGN_VISA";
};

export const getVisaProgramsForType = (visaTypes, visaType) => {
  if (!isVisaType(visaType)) return [];
  const normalizedType = String(visaType).trim().toUpperCase();
  return visaTypes.filter(
    (visa) =>
      isActiveVisaProgram(visa) &&
      String(visa.visa_type || "").trim().toUpperCase() === normalizedType,
  );
};

export const getEligibleVisaTypes = (visaTypes, nationality) => {
  const expectedType = getVisaTypeForNationality(nationality);
  return expectedType ? getVisaProgramsForType(visaTypes, expectedType) : [];
};

