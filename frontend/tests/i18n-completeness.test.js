import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import {
  DOCUMENT_CATEGORY_SECTIONS,
  EMPLOYMENT_DOCUMENT_SUBCATEGORIES,
} from "../src/components/requirementSelection.js";

const frontendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceRoot = path.join(frontendRoot, "src");
const appPagesPath = path.join(sourceRoot, "pages", "AppPages.jsx");
const appPagesSource = fs.readFileSync(appPagesPath, "utf8");
const workspaceStyles = fs.readFileSync(
  path.join(sourceRoot, "Workspace.css"),
  "utf8",
);

function findObjectEnd(source, start) {
  let depth = 0;
  let quote = "";
  let escaped = false;
  for (let index = start; index < source.length; index += 1) {
    const character = source[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === quote) quote = "";
      continue;
    }
    if (character === '"' || character === "'" || character === "`") {
      quote = character;
    } else if (character === "{") {
      depth += 1;
    } else if (character === "}") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  throw new Error("Could not find the end of the i18next resources object.");
}

function loadResources() {
  const marker = "const resources =";
  const declaration = appPagesSource.indexOf(marker);
  assert.notEqual(declaration, -1, "AppPages.jsx must define the shared i18next resources.");
  const objectStart = appPagesSource.indexOf("{", declaration + marker.length);
  const objectEnd = findObjectEnd(appPagesSource, objectStart);
  return vm.runInNewContext(`(${appPagesSource.slice(objectStart, objectEnd)})`);
}

function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return walk(entryPath);
    return /\.(js|jsx)$/.test(entry.name) ? [entryPath] : [];
  });
}

const resources = loadResources();
const localeKeys = Object.fromEntries(
  Object.entries(resources).map(([locale, resource]) => [
    locale,
    Object.keys(resource.translation).sort(),
  ]),
);

function findTranslationReferences() {
  const references = [];
  const callPattern = /\b(?:t|i18n\.t)\(\s*(["'`])([^"'`]+)\1/g;
  const transPattern = /<Trans\b[^>]*\bi18nKey\s*=\s*(["'])([^"']+)\1/g;
  for (const file of walk(sourceRoot)) {
    const source = fs.readFileSync(file, "utf8");
    for (const match of source.matchAll(callPattern)) {
      if (!match[2].includes("${")) references.push({ file, key: match[2] });
    }
    for (const match of source.matchAll(transPattern)) {
      if (!match[2].includes("${")) references.push({ file, key: match[2] });
    }
  }
  return references;
}

function isProtectedUiLiteral(value) {
  const text = value.trim();
  if (!text || /[\u1780-\u17ff]/.test(text)) return true;
  if (new Set([
    "YYYY-MM-DD",
    "DD/MM/YYYY",
    "MM/DD/YYYY",
    "https://",
    "https://...",
  ]).has(text)) return true;
  if (/^(GLOBAL EAGLE|VISA|VISA INVOICE|OCR|API|ID|PDF|JPG|JPEG|PNG|WebP|MongoDB|JWT|2FA|UTC|KHM|V|S)$/i.test(text)) return true;
  if (/^(?:\d{4}-\d{2}-\d{2}|[\w.+-]+@[\w.-]+)$/.test(text)) return true;
  return false;
}

function findRawJsxText() {
  const findings = [];
  const textPattern = />([^<>{}]+)</gs;
  const attributePattern = /\b(aria-label|placeholder|title|alt)\s*=\s*(["'])(.*?)\2/gs;
  for (const file of walk(sourceRoot)) {
    const source = fs.readFileSync(file, "utf8");
    const candidates = [
      ...[...source.matchAll(textPattern)].map((match) => ({ value: match[1], index: match.index })),
      ...[...source.matchAll(attributePattern)].map((match) => ({ value: match[3], index: match.index })),
    ];
    for (const candidate of candidates) {
      const value = candidate.value.replace(/\s+/g, " ").trim();
      if (
        !/[A-Za-z]/.test(value)
        || value.length > 180
        || /[;{}()=<>]/.test(value)
        || /^\d+\s*&&\s*[A-Za-z]/.test(value)
        || isProtectedUiLiteral(value)
      ) continue;
      const line = source.slice(0, candidate.index).split("\n").length;
      if (
        file.endsWith(path.join("pages", "VerificationResultsPage.jsx"))
        && line >= 1660
        && line <= 1780
      ) continue;
      findings.push({
        file: path.relative(sourceRoot, file),
        line,
        value,
      });
    }
  }
  return findings;
}

test("English and Khmer translation keys match and contain no empty values", () => {
  assert.deepEqual(localeKeys.kh, localeKeys.en, "Khmer translation keys must match English.");
  for (const [locale, resource] of Object.entries(resources)) {
    const emptyKeys = Object.entries(resource.translation)
      .filter(([, value]) => typeof value !== "string" || !value.trim())
      .map(([key]) => key);
    assert.deepEqual(emptyKeys, [], `${locale} translations must not be empty.`);
  }
});

test("literal translation references exist in every supported locale", () => {
  const missing = findTranslationReferences().filter(({ key }) =>
    Object.keys(resources).some((locale) => !Object.hasOwn(resources[locale].translation, key)),
  );
  assert.deepEqual(
    missing.map(({ file, key }) => `${path.relative(sourceRoot, file)}: ${key}`),
    [],
    "Every literal t() and Trans key must exist in English and Khmer.",
  );
});

test("dynamic requirement category and option keys exist in every locale", () => {
  const dynamicKeys = [
    ...DOCUMENT_CATEGORY_SECTIONS.map(
      ({ key }) => `documentCategory${key[0].toUpperCase()}${key.slice(1)}`,
    ),
    ...EMPLOYMENT_DOCUMENT_SUBCATEGORIES.map(
      ({ key }) => `employmentSubcategory${key[0].toUpperCase()}${key.slice(1)}`,
    ),
    "tourist",
    "business",
    "student",
    "work",
    "transit",
    "single",
    "double",
    "multiple",
  ];
  for (const locale of Object.keys(resources)) {
    const missing = dynamicKeys.filter(
      (key) => !Object.hasOwn(resources[locale].translation, key),
    );
    assert.deepEqual(missing, [], `${locale} is missing dynamic labels.`);
  }
});

test("Khmer selection does not silently fall back to English", () => {
  assert.match(appPagesSource, /fallbackLng:\s*false/);
});

test("language changes set the document language used by Khmer styling", () => {
  assert.match(
    appPagesSource,
    /document\.documentElement\.lang\s*=\s*language\s*===\s*"kh"\s*\?\s*"km"\s*:\s*"en"/,
  );
  assert.match(
    appPagesSource,
    /i18n\.on\("languageChanged",\s*applyDocumentLanguage\)/,
  );
  assert.match(workspaceStyles, /html\[lang="km"\]\s+\.workspace-ui/);
  assert.match(workspaceStyles, /font-family:\s*"Noto Sans Khmer"/);
});

test("Settings page has no untranslated static UI text", () => {
  const findings = findRawJsxText().filter(({ file }) =>
    file === path.join("pages", "SettingsPage.jsx"),
  );
  assert.deepEqual(
    findings.map(({ line, value }) => `${line}: ${value}`),
    [],
  );
});

test("static JSX text uses i18next instead of hardcoded user-facing copy", () => {
  const findings = findRawJsxText();
  assert.deepEqual(
    findings.map(({ file, line, value }) => `${file}:${line}: ${value}`),
    [],
    "Untranslated static JSX candidates must be moved to shared i18next resources.",
  );
});
