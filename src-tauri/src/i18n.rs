//! Shared localization support for the Rust backend.
//!
//! All translations live in one place (`src/locales/<lang>.json`), shared by
//! the React frontend and Rust. `build.rs` embeds every `src/locales/*.json`
//! automatically at compile time so adding a new language requires only a new
//! JSON file — no Rust or TypeScript registration list.
//!
//! Most UI strings and scan findings are rendered in React (so switching the
//! language updates already-completed scans immediately without rescanning).
//! Rust uses this module to:
//! 1. Persist the user's language choice (`locale.json`) and broadcast changes
//!    (`locale-changed`) to both the main window and the floating gadget.
//! 2. Translate OS notifications sent directly from background threads
//!    (`autocare.rs`).
//! 3. Provide [`Msg`] (`{ key, params }`) for backend modules migrating away
//!    from hardcoded English prose.

use crate::spacehistory;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use tauri::Emitter;

include!(concat!(env!("OUT_DIR"), "/locales.rs"));

pub const EVENT_LOCALE_CHANGED: &str = "locale-changed";
pub const DEFAULT_LANG: &str = "en";
pub const SYSTEM_LANG: &str = "system";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(default)]
pub struct LocaleSettings {
    /// `"system"` (default — follow OS / WebView locale) or an explicit locale
    /// code such as `"en"` or `"de"`.
    pub language: String,
}

impl Default for LocaleSettings {
    fn default() -> Self {
        LocaleSettings {
            language: SYSTEM_LANG.into(),
        }
    }
}

#[derive(Serialize, Clone, Debug)]
pub struct LocaleChangedPayload {
    pub language: String,
    pub resolved: String,
}

/// A structured translatable message `{ key, params }` that backend scanners
/// can send over IPC so the frontend translates it live in the active language.
#[allow(dead_code)]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct Msg {
    pub key: String,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub params: BTreeMap<String, Value>,
}

#[allow(dead_code)]
impl Msg {
    pub fn new(key: impl Into<String>) -> Self {
        Msg {
            key: key.into(),
            params: BTreeMap::new(),
        }
    }

    pub fn param(mut self, name: impl Into<String>, value: impl Into<Value>) -> Self {
        self.params.insert(name.into(), value.into());
        self
    }
}

fn catalogs() -> &'static HashMap<String, Value> {
    static CATALOGS: OnceLock<HashMap<String, Value>> = OnceLock::new();
    CATALOGS.get_or_init(|| {
        let mut map = HashMap::new();
        for (code, raw) in EMBEDDED_LOCALES {
            if let Ok(val) = serde_json::from_str::<Value>(raw) {
                map.insert((*code).to_string(), val);
            }
        }
        map
    })
}

fn active_lang_cell() -> &'static Mutex<String> {
    static ACTIVE: OnceLock<Mutex<String>> = OnceLock::new();
    ACTIVE.get_or_init(|| Mutex::new(DEFAULT_LANG.to_string()))
}

/// Matches a BCP-47 tag (e.g. `"de-DE"`, `"de_AT"`, `"en-US"`) to the best
/// available catalog in `src/locales/*.json`, falling back to `"en"`.
pub fn resolve_lang(tag: &str) -> String {
    let trimmed = tag.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case(SYSTEM_LANG) {
        return DEFAULT_LANG.to_string();
    }
    let normalized = trimmed.replace('_', "-");
    let cats = catalogs();
    if let Some((k, _)) = cats.iter().find(|(k, _)| k.eq_ignore_ascii_case(&normalized)) {
        return k.clone();
    }
    let base = normalized.split('-').next().unwrap_or(DEFAULT_LANG);
    if let Some((k, _)) = cats.iter().find(|(k, _)| k.eq_ignore_ascii_case(base)) {
        return k.clone();
    }
    DEFAULT_LANG.to_string()
}

pub fn current_lang() -> String {
    active_lang_cell()
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| DEFAULT_LANG.to_string())
}

pub fn set_active_lang(tag: &str) -> String {
    let resolved = resolve_lang(tag);
    if let Ok(mut guard) = active_lang_cell().lock() {
        *guard = resolved.clone();
    }
    resolved
}

fn settings_file(dir: &Path) -> PathBuf {
    dir.join("locale.json")
}

pub fn load(dir: &Path) -> LocaleSettings {
    std::fs::read_to_string(settings_file(dir))
        .ok()
        .and_then(|t| serde_json::from_str::<LocaleSettings>(&t).ok())
        .map(sanitize)
        .unwrap_or_default()
}

fn sanitize(mut s: LocaleSettings) -> LocaleSettings {
    let lang = s.language.trim();
    if lang.is_empty() || lang.eq_ignore_ascii_case(SYSTEM_LANG) {
        s.language = SYSTEM_LANG.into();
    } else if catalogs().keys().any(|k| k.eq_ignore_ascii_case(lang)) {
        s.language = resolve_lang(lang);
    } else {
        s.language = SYSTEM_LANG.into();
    }
    s
}

fn save(dir: &Path, s: &LocaleSettings) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(s).unwrap_or_default();
    std::fs::write(settings_file(dir), json)
        .map_err(|e| format!("Could not save language settings: {e}"))
}

fn dir_of(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    spacehistory::data_dir(app).ok_or_else(|| "Jharu could not open its data folder.".to_string())
}

/// Initializes active backend locale from `locale.json` on startup.
pub fn init(app: &tauri::AppHandle) {
    if let Ok(dir) = dir_of(app) {
        let s = load(&dir);
        if s.language != SYSTEM_LANG {
            set_active_lang(&s.language);
        }
    }
}

fn lookup_path<'a>(root: &'a Value, dotted_key: &str) -> Option<&'a str> {
    let mut cur = root;
    for part in dotted_key.split('.') {
        cur = cur.get(part)?;
    }
    cur.as_str()
}

fn lookup_with_platform<'a>(root: &'a Value, dotted_key: &str) -> Option<&'a str> {
    #[cfg(target_os = "windows")]
    {
        let win_key = format!("{dotted_key}_windows");
        if let Some(s) = lookup_path(root, &win_key) {
            return Some(s);
        }
    }
    lookup_path(root, dotted_key)
}

/// Translates `key` in a specific `lang` with `{{placeholder}}` substitution
/// and automatic fallback to `"en"`.
pub fn t_lang(lang: &str, key: &str, args: &[(&str, &str)]) -> String {
    let cats = catalogs();
    let resolved = resolve_lang(lang);
    let template = cats
        .get(&resolved)
        .and_then(|v| lookup_with_platform(v, key))
        .or_else(|| cats.get(DEFAULT_LANG).and_then(|v| lookup_with_platform(v, key)))
        .unwrap_or(key);

    let mut out = template.to_string();
    for (k, v) in args {
        let token = format!("{{{{{k}}}}}");
        out = out.replace(&token, v);
    }
    out
}

/// Translates `key` using the currently active language.
pub fn t(key: &str, args: &[(&str, &str)]) -> String {
    let lang = current_lang();
    t_lang(&lang, key, args)
}

/// Localized duration string for notification forecasts (matching
/// `spacehistory::when` semantics in every language).
pub fn when_lang(lang: &str, days: u64) -> String {
    match days {
        0 => t_lang(lang, "notifications.when_less_than_day", &[]),
        1 => t_lang(lang, "notifications.when_one_day", &[]),
        2..=13 => {
            let n = days.to_string();
            t_lang(lang, "notifications.when_days", &[("count", &n)])
        }
        14..=59 => {
            let n = ((days as f64 / 7.0).round() as u64).to_string();
            t_lang(lang, "notifications.when_weeks", &[("count", &n)])
        }
        60..=729 => {
            let n = ((days as f64 / 30.4).round() as u64).to_string();
            t_lang(lang, "notifications.when_months", &[("count", &n)])
        }
        _ => {
            let mut n = format!("{:.1}", days as f64 / 365.0);
            if resolve_lang(lang) == "de" {
                n = n.replace('.', ",");
            }
            t_lang(lang, "notifications.when_years", &[("count", &n)])
        }
    }
}

#[tauri::command]
pub fn locale_get(app: tauri::AppHandle) -> LocaleSettings {
    dir_of(&app).map(|d| load(&d)).unwrap_or_default()
}

#[tauri::command]
pub fn locale_set(
    app: tauri::AppHandle,
    language: String,
    resolved: String,
) -> Result<LocaleSettings, String> {
    let dir = dir_of(&app)?;
    let settings = sanitize(LocaleSettings { language });
    save(&dir, &settings)?;
    let active = if settings.language == SYSTEM_LANG {
        set_active_lang(&resolved)
    } else {
        set_active_lang(&settings.language)
    };
    let _ = app.emit(
        EVENT_LOCALE_CHANGED,
        LocaleChangedPayload {
            language: settings.language.clone(),
            resolved: active,
        },
    );
    Ok(settings)
}

/// Called by the frontend on startup when `language == "system"`, so background
/// notifications in Rust use the OS/WebView language detected by the frontend.
#[tauri::command]
pub fn locale_sync(resolved: String) -> String {
    set_active_lang(&resolved)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_bcp47_tags_with_english_fallback() {
        assert_eq!(resolve_lang("en-US"), "en");
        assert_eq!(resolve_lang("de-DE"), "de");
        assert_eq!(resolve_lang("de_AT"), "de");
        assert_eq!(resolve_lang("zz-ZZ"), "en");
        assert_eq!(resolve_lang("system"), "en");
    }

    #[test]
    fn translates_and_falls_back_cleanly() {
        let en = t_lang(
            "en",
            "notifications.low_space_title",
            &[("mount", "C:\\")],
        );
        assert_eq!(en, "C:\\ is running low on space");

        let de = t_lang(
            "de",
            "notifications.low_space_title",
            &[("mount", "C:\\")],
        );
        assert!(de.contains("C:\\"), "{de}");
        assert_ne!(de, en);
    }
}
