import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export interface LocaleMeta {
  code: string;
  name: string;
  englishName: string;
  dir: "ltr" | "rtl";
}

export interface LocaleSettings {
  language: string;
}

export interface TranslatableMsg {
  key: string;
  params?: Record<string, unknown>;
}

interface RawLocaleFile {
  _meta?: {
    name?: string;
    englishName?: string;
    dir?: "ltr" | "rtl";
  };
  [key: string]: unknown;
}

const STORAGE_KEY = "jharu.language";
const EVENT_LOCALE_CHANGED = "locale-changed";
export const SYSTEM_LANGUAGE = "system";
export const DEFAULT_LANGUAGE = "en";
export const PLATFORM_CONTEXT: "windows" | undefined = /Windows/i.test(navigator.userAgent)
  ? "windows"
  : undefined;

// Auto-discover every `src/locales/<lang>.json` file at build time so adding a
// new language requires only dropping a new JSON file into `src/locales/`.
const modules = import.meta.glob<RawLocaleFile>("../locales/*.json", {
  eager: true,
  import: "default",
});

const resources: Record<string, { translation: Record<string, unknown> }> = {};
const discovered: LocaleMeta[] = [];

for (const [path, content] of Object.entries(modules)) {
  const match = path.match(/\/([^/]+)\.json$/);
  if (!match) continue;
  const code = match[1];
  resources[code] = { translation: content };
  discovered.push({
    code,
    name: content._meta?.name ?? code,
    englishName: content._meta?.englishName ?? content._meta?.name ?? code,
    dir: content._meta?.dir === "rtl" ? "rtl" : "ltr",
  });
}

discovered.sort((a, b) => {
  if (a.code === DEFAULT_LANGUAGE) return -1;
  if (b.code === DEFAULT_LANGUAGE) return 1;
  return a.name.localeCompare(b.name);
});

export const AVAILABLE_LANGUAGES: readonly LocaleMeta[] = discovered;

/// Matches a browser/OS BCP-47 tag (e.g. "de-DE", "en-GB") to an available
/// catalog in `src/locales/`, falling back to "en".
export function resolveLocaleTag(tag: string | null | undefined): string {
  if (!tag) return DEFAULT_LANGUAGE;
  const normalized = tag.trim().replace(/_/g, "-");
  if (!normalized) return DEFAULT_LANGUAGE;

  const exact = AVAILABLE_LANGUAGES.find(
    (l) => l.code.toLowerCase() === normalized.toLowerCase(),
  );
  if (exact) return exact.code;

  const base = normalized.split("-")[0].toLowerCase();
  const byBase = AVAILABLE_LANGUAGES.find((l) => l.code.toLowerCase() === base);
  return byBase ? byBase.code : DEFAULT_LANGUAGE;
}

export function detectSystemLanguage(): string {
  const candidates =
    typeof navigator !== "undefined" && navigator.languages?.length
      ? navigator.languages
      : [typeof navigator !== "undefined" ? navigator.language : DEFAULT_LANGUAGE];

  for (const candidate of candidates) {
    const normalized = (candidate ?? "").trim().replace(/_/g, "-");
    if (!normalized) continue;
    const exact = AVAILABLE_LANGUAGES.find(
      (l) => l.code.toLowerCase() === normalized.toLowerCase(),
    );
    if (exact) return exact.code;
    const base = normalized.split("-")[0].toLowerCase();
    const byBase = AVAILABLE_LANGUAGES.find((l) => l.code.toLowerCase() === base);
    if (byBase) return byBase.code;
  }
  return DEFAULT_LANGUAGE;
}

function readCachedChoice(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) || SYSTEM_LANGUAGE;
  } catch {
    return SYSTEM_LANGUAGE;
  }
}

function writeCachedChoice(choice: string) {
  try {
    localStorage.setItem(STORAGE_KEY, choice);
  } catch {
    // Ignore storage failures in restricted WebViews.
  }
}

export function resolveChoice(choice: string): string {
  if (!choice || choice === SYSTEM_LANGUAGE) {
    return detectSystemLanguage();
  }
  return resolveLocaleTag(choice);
}

function applyDocumentAttributes(langCode: string) {
  if (typeof document === "undefined") return;
  const meta = AVAILABLE_LANGUAGES.find((l) => l.code === langCode);
  document.documentElement.lang = langCode;
  document.documentElement.dir = meta?.dir ?? "ltr";
}

const initialChoice = readCachedChoice();
const initialResolved = resolveChoice(initialChoice);

void i18n.use(initReactI18next).init({
  resources,
  lng: initialResolved,
  fallbackLng: DEFAULT_LANGUAGE,
  interpolation: {
    escapeValue: false,
  },
});

applyDocumentAttributes(initialResolved);
i18n.on("languageChanged", applyDocumentAttributes);

let currentChoice = initialChoice;
const choiceListeners = new Set<(choice: string) => void>();

export function getLanguageChoice(): string {
  return currentChoice;
}

export function onLanguageChoiceChange(fn: (choice: string) => void): () => void {
  choiceListeners.add(fn);
  return () => {
    choiceListeners.delete(fn);
  };
}

function notifyChoice(choice: string) {
  currentChoice = choice;
  for (const fn of choiceListeners) fn(choice);
}

async function applyChoiceLocally(choice: string, resolvedOverride?: string) {
  const normalizedChoice =
    !choice || choice === SYSTEM_LANGUAGE ? SYSTEM_LANGUAGE : resolveLocaleTag(choice);
  const resolved = resolvedOverride || resolveChoice(normalizedChoice);
  writeCachedChoice(normalizedChoice);
  notifyChoice(normalizedChoice);
  if (i18n.language !== resolved) {
    await i18n.changeLanguage(resolved);
  } else {
    applyDocumentAttributes(resolved);
  }
}

/// Persists the chosen language ("system" or a locale code) in Rust and
/// broadcasts the update to all open Jharu windows (main + floating gadget).
export async function setAppLanguage(choice: string): Promise<void> {
  const normalizedChoice =
    !choice || choice === SYSTEM_LANGUAGE ? SYSTEM_LANGUAGE : resolveLocaleTag(choice);
  const resolved = resolveChoice(normalizedChoice);
  await applyChoiceLocally(normalizedChoice, resolved);
  try {
    await invoke<LocaleSettings>("locale_set", {
      language: normalizedChoice,
      resolved,
    });
  } catch {
    // Running outside Tauri (e.g. `npm run dev` in a browser): localStorage is enough.
  }
}

let syncStarted = false;

/// Loads the saved language preference from Rust on startup and subscribes to
/// cross-window `locale-changed` events so main window and gadget stay in sync.
export function initLocaleSync(): void {
  if (syncStarted) return;
  syncStarted = true;

  invoke<LocaleSettings>("locale_get")
    .then(async (s) => {
      const choice = s?.language || SYSTEM_LANGUAGE;
      const resolved = resolveChoice(choice);
      await applyChoiceLocally(choice, resolved);
      if (choice === SYSTEM_LANGUAGE) {
        invoke("locale_sync", { resolved }).catch(() => {});
      }
    })
    .catch(() => {});

  listen<{ language: string; resolved: string }>(EVENT_LOCALE_CHANGED, (event) => {
    void applyChoiceLocally(event.payload.language, event.payload.resolved);
  }).catch(() => {});

  if (typeof window !== "undefined") {
    window.addEventListener("storage", (e) => {
      if (e.key === STORAGE_KEY && e.newValue) {
        void applyChoiceLocally(e.newValue);
      }
    });
  }
}

/// Translates a backend rule name by `rule_id` with fallback to the backend string.
export function translateRuleName(ruleId: string, fallback: string): string {
  const key = `rules.${ruleId}.name`;
  return i18n.exists(key) ? String(i18n.t(key as never)) : fallback;
}

/// Translates a backend rule description by `rule_id` with fallback to the backend string.
export function translateRuleDescription(ruleId: string, fallback: string): string {
  const key = `rules.${ruleId}.description`;
  return i18n.exists(key) ? String(i18n.t(key as never)) : fallback;
}

/// Helper for Stage 3 backend migration: accepts either a structured
/// `{ key, params }` message or a plain fallback string.
export function translateMsg(msg: TranslatableMsg | string, fallback?: string): string {
  if (typeof msg === "string") return msg;
  if (i18n.exists(msg.key)) {
    return String(
      i18n.t(msg.key as never, {
        context: PLATFORM_CONTEXT,
        ...(msg.params ?? {}),
      } as never),
    );
  }
  return fallback ?? msg.key;
}

export { translateBackendText } from "./backend";
export default i18n;
