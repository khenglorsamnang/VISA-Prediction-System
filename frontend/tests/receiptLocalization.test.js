import assert from "node:assert/strict";
import test from "node:test";

import {
  bilingualDocumentName,
  bilingualStatusLabel,
  localizeReceiptText,
  receiptLanguageFromAppLanguage,
} from "../src/utils/receiptLocalization.js";

test("receipt language follows the application language by default", () => {
  assert.equal(receiptLanguageFromAppLanguage("kh"), "khmer");
  assert.equal(receiptLanguageFromAppLanguage("en"), "english");
});

test("adds Khmer equivalents to known configured document names", () => {
  assert.equal(
    bilingualDocumentName("Passport"),
    "Passport / លិខិតឆ្លងដែន",
  );
  assert.equal(bilingualDocumentName("Photo"), "Photo / រូបថត");
  assert.equal(
    bilingualDocumentName("National ID Card"),
    "National ID Card / អត្តសញ្ញាណប័ណ្ណ",
  );
  assert.equal(
    bilingualDocumentName("Bank Statement (3 Months)"),
    "Bank Statement (3 Months) / របាយការណ៍ធនាគារ",
  );
  assert.equal(
    bilingualDocumentName("Marriage Certificate"),
    "Marriage Certificate / សំបុត្រអាពាហ៍ពិពាហ៍",
  );
  assert.equal(
    bilingualDocumentName("Family Book"),
    "Family Book / សៀវភៅគ្រួសារ",
  );
  assert.equal(
    bilingualDocumentName("Birth Certificate"),
    "Birth Certificate / សំបុត្រកំណើត",
  );
});

test("preserves unknown document names and actual status values", () => {
  assert.equal(bilingualDocumentName("Custom Evidence 17"), "Custom Evidence 17");
  assert.equal(
    bilingualStatusLabel("NEEDS_REVIEW"),
    "NEEDS REVIEW / ត្រូវការត្រួតពិនិត្យបន្ថែម",
  );
  assert.equal(
    bilingualStatusLabel("VERIFIED"),
    "VERIFIED / បានផ្ទៀងផ្ទាត់",
  );
  assert.equal(bilingualStatusLabel("MISSING"), "MISSING / ខ្វះឯកសារ");
  assert.equal(bilingualStatusLabel("OPTIONAL"), "OPTIONAL / ជាជម្រើស");
  assert.equal(
    bilingualStatusLabel("REJECTED"),
    "REJECTED / មិនត្រូវបានទទួលស្គាល់",
  );
});

test("localizes receipt labels, document names, and statuses by selected language", () => {
  assert.equal(localizeReceiptText("Applicant Name", "ឈ្មោះអ្នកដាក់ពាក្យ", "khmer"), "ឈ្មោះអ្នកដាក់ពាក្យ");
  assert.equal(localizeReceiptText("Applicant Name", "ឈ្មោះអ្នកដាក់ពាក្យ", "english"), "Applicant Name");
  assert.equal(
    bilingualDocumentName("Passport", "khmer"),
    "លិខិតឆ្លងដែន",
  );
  assert.equal(
    bilingualDocumentName("Passport", "english"),
    "Passport",
  );
  assert.equal(
    bilingualStatusLabel("VERIFIED", "khmer"),
    "បានផ្ទៀងផ្ទាត់",
  );
  assert.equal(
    bilingualStatusLabel("VERIFIED", "english"),
    "VERIFIED",
  );
  assert.equal(bilingualStatusLabel("UNLISTED_STATUS", "khmer"), "UNLISTED STATUS");
});
