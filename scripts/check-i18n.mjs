#!/usr/bin/env node
/**
 * Validates every `src/locales/<lang>.json` against `src/locales/en.json`.
 *
 * - Ensures `_meta` (`name`, `englishName`, `dir`) is present.
 * - Checks for missing base keys and unknown/stale keys.
 * - Understands i18next plural suffixes (`_zero`, `_one`, `_two`, `_few`, `_many`, `_other`)
 *   using `Intl.PluralRules(lang)` so languages with 1, 2, 4, or 6 plural forms are
 *   validated according to their actual grammar.
 * - Treats `_windows` context variants as optional overrides (languages like German use
 *   "Papierkorb" on both macOS and Windows, so the base key suffices).
 * - Verifies `{{placeholder}}` tokens match the English source string.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOCALES_DIR = path.resolve(__dirname, "../src/locales");
const REF_LANG = "en";
const PLURAL_SUFFIXES = new Set(["zero", "one", "two", "few", "many", "other"]);
const CONTEXT_SUFFIXES = new Set(["windows"]);

function flatten(obj, prefix = "", out = new Map()) {
  for (const [k, v] of Object.entries(obj)) {
    if (prefix === "" && k === "_meta") continue;
    const key = prefix ? `${prefix}.${k}` : k;
    if (v !== null && typeof v === "object" && !Array.isArray(v)) {
      flatten(v, key, out);
    } else {
      out.set(key, String(v));
    }
  }
  return out;
}

/**
 * Splits a flattened i18next key into `{ base, context, plural }`.
 * Examples:
 *   "app.nav.bin_windows" -> { base: "app.nav.bin", context: "windows", plural: null }
 *   "gadget.confirm_summary_windows_other" -> { base: "gadget.confirm_summary", context: "windows", plural: "other" }
 *   "gadget.processes_one" -> { base: "gadget.processes", context: null, plural: "one" }
 */
function parseKey(fullKey) {
  const dotIdx = fullKey.lastIndexOf(".");
  const ns = dotIdx >= 0 ? fullKey.slice(0, dotIdx + 1) : "";
  let leaf = dotIdx >= 0 ? fullKey.slice(dotIdx + 1) : fullKey;

  let plural = null;
  const lastUnderscore = leaf.lastIndexOf("_");
  if (lastUnderscore > 0) {
    const suffix = leaf.slice(lastUnderscore + 1);
    if (PLURAL_SUFFIXES.has(suffix)) {
      plural = suffix;
      leaf = leaf.slice(0, lastUnderscore);
    }
  }

  let context = null;
  const ctxUnderscore = leaf.lastIndexOf("_");
  if (ctxUnderscore > 0) {
    const suffix = leaf.slice(ctxUnderscore + 1);
    if (CONTEXT_SUFFIXES.has(suffix)) {
      context = suffix;
      leaf = leaf.slice(0, ctxUnderscore);
    }
  }

  return { base: `${ns}${leaf}`, context, plural };
}

function placeholders(str) {
  const set = new Set();
  for (const m of str.matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)) {
    set.add(m[1]);
  }
  return set;
}

function pluralCategoriesFor(lang) {
  try {
    return new Intl.PluralRules(lang).resolvedOptions().pluralCategories;
  } catch {
    return ["one", "other"];
  }
}

const files = fs
  .readdirSync(LOCALES_DIR)
  .filter((f) => f.endsWith(".json"))
  .sort();

if (!files.includes(`${REF_LANG}.json`)) {
  console.error(`Reference file ${REF_LANG}.json not found in ${LOCALES_DIR}`);
  process.exit(1);
}

const refRaw = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, `${REF_LANG}.json`), "utf8"));
const refFlat = flatten(refRaw);

// Group reference keys by base key.
const refBases = new Map();
for (const [fullKey, val] of refFlat.entries()) {
  const { base, context, plural } = parseKey(fullKey);
  if (!refBases.has(base)) {
    refBases.set(base, { isPlural: false, contexts: new Set(), vars: new Set() });
  }
  const info = refBases.get(base);
  if (plural) info.isPlural = true;
  if (context) info.contexts.add(context);
  for (const p of placeholders(val)) info.vars.add(p);
}

let errors = 0;

for (const file of files) {
  const lang = path.basename(file, ".json");
  const raw = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, file), "utf8"));
  const meta = raw._meta;
  if (!meta || typeof meta.name !== "string" || !meta.name.trim()) {
    console.error(`[${lang}] Missing _meta.name`);
    errors++;
  }
  if (!meta || typeof meta.englishName !== "string" || !meta.englishName.trim()) {
    console.error(`[${lang}] Missing _meta.englishName`);
    errors++;
  }
  if (!meta || !["ltr", "rtl"].includes(meta.dir)) {
    console.error(`[${lang}] _meta.dir must be "ltr" or "rtl"`);
    errors++;
  }

  const flat = flatten(raw);
  const byBase = new Map();

  for (const [fullKey, val] of flat.entries()) {
    const { base, context, plural } = parseKey(fullKey);
    if (!refBases.has(base)) {
      console.error(`[${lang}] Unknown key "${fullKey}" (not in ${REF_LANG}.json)`);
      errors++;
      continue;
    }
    const refInfo = refBases.get(base);
    if (context && !refInfo.contexts.has(context)) {
      console.error(`[${lang}] Unexpected context "_${context}" on "${fullKey}"`);
      errors++;
    }
    if (Boolean(plural) !== refInfo.isPlural) {
      console.error(
        `[${lang}] Plural mismatch on "${fullKey}" (expected plural=${refInfo.isPlural})`,
      );
      errors++;
    }

    const vars = placeholders(val);
    for (const v of vars) {
      if (!refInfo.vars.has(v)) {
        console.error(`[${lang}] Unknown placeholder "{{${v}}}" in "${fullKey}"`);
        errors++;
      }
    }
    for (const expectedVar of refInfo.vars) {
      // Singular forms (e.g. _zero, _one, _two) may legitimately omit {{count}}.
      if (expectedVar === "count" && plural && plural !== "other") continue;
      if (!vars.has(expectedVar)) {
        console.error(`[${lang}] Missing placeholder "{{${expectedVar}}}" in "${fullKey}"`);
        errors++;
      }
    }

    if (!byBase.has(base)) {
      byBase.set(base, { plurals: new Set(), hasPlain: false });
    }
    const entry = byBase.get(base);
    if (!context) {
      if (plural) entry.plurals.add(plural);
      else entry.hasPlain = true;
    }
  }

  const requiredPlurals = pluralCategoriesFor(lang);
  for (const [base, refInfo] of refBases.entries()) {
    const entry = byBase.get(base);
    if (!entry) {
      console.error(`[${lang}] Missing translation for "${base}"`);
      errors++;
      continue;
    }
    if (refInfo.isPlural) {
      for (const cat of requiredPlurals) {
        if (!entry.plurals.has(cat)) {
          console.error(`[${lang}] Missing plural form "${base}_${cat}" for locale "${lang}"`);
          errors++;
        }
      }
    } else if (!entry.hasPlain) {
      console.error(`[${lang}] Missing base key "${base}"`);
      errors++;
    }
  }

  console.log(`✓ ${file} (${meta?.name ?? lang}): ${flat.size} strings checked`);
}

if (errors > 0) {
  console.error(`\n✖ i18n check failed with ${errors} error(s).`);
  process.exit(1);
}
console.log(`\n✓ All ${files.length} locale file(s) are valid and in sync.`);
