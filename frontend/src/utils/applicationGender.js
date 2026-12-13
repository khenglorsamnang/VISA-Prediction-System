const VALID_GENDERS = new Set(["male", "female"]);

export const isChinaVisaCode = (visaCode) =>
  String(visaCode || "")
    .trim()
    .toUpperCase()
    .startsWith("VISA-CN");

export const isValidApplicantGender = (gender) => VALID_GENDERS.has(gender);

export const genderForVisaCodeChange = (
  gender,
  previousVisaCode,
  nextVisaCode,
) =>
  isChinaVisaCode(previousVisaCode) &&
  isChinaVisaCode(nextVisaCode) &&
  isValidApplicantGender(gender)
    ? gender
    : "";
