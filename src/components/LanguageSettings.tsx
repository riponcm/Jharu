import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AVAILABLE_LANGUAGES,
  SYSTEM_LANGUAGE,
  detectSystemLanguage,
  getLanguageChoice,
  onLanguageChoiceChange,
  setAppLanguage,
} from "../i18n";
import "../styles/gadget-settings.css";

/// Language selector shown in the About / Settings view. Lists "System default"
/// plus every language automatically discovered from `src/locales/*.json`.
export default function LanguageSettings() {
  const { t } = useTranslation();
  const [choice, setChoice] = useState<string>(() => getLanguageChoice());

  useEffect(() => onLanguageChoiceChange(setChoice), []);

  const systemCode = detectSystemLanguage();
  const systemMeta = AVAILABLE_LANGUAGES.find((l) => l.code === systemCode);
  const systemName = systemMeta?.name ?? systemCode;

  return (
    <div className="gs-card">
      <div className="gs-row">
        <div className="gs-copy">
          <strong>{t("about.language.title")}</strong>
          <span className="gs-sub">{t("about.language.sub")}</span>
        </div>
        <select
          className="gs-select"
          aria-label={t("about.language.title")}
          value={choice}
          onChange={(e) => {
            const next = e.target.value;
            setChoice(next);
            void setAppLanguage(next);
          }}
        >
          <option value={SYSTEM_LANGUAGE}>
            {t("about.language.system", { name: systemName })}
          </option>
          {AVAILABLE_LANGUAGES.map((lang) => (
            <option key={lang.code} value={lang.code}>
              {lang.name === lang.englishName
                ? lang.name
                : `${lang.name} (${lang.englishName})`}
            </option>
          ))}
        </select>
      </div>
      <span className="gs-sub">{t("about.language.contribute_hint")}</span>
    </div>
  );
}
