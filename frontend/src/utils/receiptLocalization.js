const DOCUMENT_TRANSLATIONS = new Map([
  ["passport", "លិខិតឆ្លងដែន"],
  ["passportdocument", "លិខិតឆ្លងដែន"],
  ["photo", "រូបថត"],
  ["applicantphoto", "រូបថត"],
  ["photograph", "រូបថត"],
  ["nationalid", "អត្តសញ្ញាណប័ណ្ណ"],
  ["nationalidcard", "អត្តសញ្ញាណប័ណ្ណ"],
  ["idcard", "អត្តសញ្ញាណប័ណ្ណ"],
  ["bankstatement", "របាយការណ៍ធនាគារ"],
  ["marriagecertificate", "សំបុត្រអាពាហ៍ពិពាហ៍"],
  ["familybook", "សៀវភៅគ្រួសារ"],
  ["birthcertificate", "សំបុត្រកំណើត"],
]);

const STATUS_TRANSLATIONS = new Map([
  ["VERIFIED", "បានផ្ទៀងផ្ទាត់"],
  ["PASS", "បានផ្ទៀងផ្ទាត់"],
  ["MISSING", "ខ្វះឯកសារ"],
  ["NOT_UPLOADED", "ខ្វះឯកសារ"],
  ["OPTIONAL", "ជាជម្រើស"],
  ["NEEDS_REVIEW", "ត្រូវការត្រួតពិនិត្យបន្ថែម"],
  ["PENDING_REVIEW", "ត្រូវការត្រួតពិនិត្យបន្ថែម"],
  ["REJECTED", "មិនត្រូវបានទទួលស្គាល់"],
  ["FAIL", "មិនត្រូវបានទទួលស្គាល់"],
  ["PROCESSING", "កំពុងដំណើរការ"],
  ["INSUFFICIENT_DATA", "ទិន្នន័យមិនគ្រប់គ្រាន់"],
  ["READY_FOR_STAFF_REVIEW", "រង់ចាំការត្រួតពិនិត្យពីបុគ្គលិក"],
  ["PENDING", "កំពុងរង់ចាំ"],
  ["SUBMITTED", "បានដាក់ស្នើ"],
  ["DRAFT", "សេចក្តីព្រាង"],
  ["UNAVAILABLE", "មិនមានទិន្នន័យ"],
  ["RECORDED", "បានកត់ត្រា"],
]);

export function receiptLanguageFromAppLanguage(language) {
  return language === "kh" ? "khmer" : "english";
}

export function localizeReceiptText(english, khmer, language = "bilingual") {
  if (language === "khmer") {
    return khmer;
  }
  if (language === "english") {
    return english;
  }
  return `${english} / ${khmer}`;
}

export function bilingualDocumentName(name, language = "bilingual") {
  const english = String(name ?? "");
  const key = english.toLowerCase().replace(/[^a-z0-9]/g, "");
  const translation =
    DOCUMENT_TRANSLATIONS.get(key) ||
    (key.startsWith("bankstatement")
      ? DOCUMENT_TRANSLATIONS.get("bankstatement")
      : null);
  return translation
    ? localizeReceiptText(english, translation, language)
    : english;
}

export function bilingualStatusLabel(status, language = "bilingual") {
  const normalized = String(status || "UNAVAILABLE")
    .trim()
    .toUpperCase();
  const english = normalized.replaceAll("_", " ");
  const khmer = STATUS_TRANSLATIONS.get(normalized);
  return khmer
    ? localizeReceiptText(english, khmer, language)
    : english;
}
