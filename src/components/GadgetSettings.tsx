import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import "../styles/gadget-settings.css";

type Mode = "bar" | "card";

interface Settings {
  enabled: boolean;
  mode: Mode;
}

/// The option that turns the floating gadget on or off. Off by default.
export default function GadgetSettings() {
  const { t } = useTranslation();
  const [s, setS] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    invoke<Settings>("gadget_get").then(setS).catch((e) => setError(String(e)));
  }, []);

  // The gadget can turn itself off from its own ✕, so re-read on focus.
  useEffect(() => {
    const again = () => invoke<Settings>("gadget_get").then(setS).catch(() => {});
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, []);

  const apply = (next: Settings) => {
    setS(next);
    setError(null);
    invoke<Settings>("gadget_set", { enabled: next.enabled, mode: next.mode })
      .then(setS)
      .catch((e) => setError(String(e)));
  };

  if (!s) return error ? <p className="gs-error">{error}</p> : null;

  return (
    <div className="gs-card">
      <label className="gs-main">
        <input type="checkbox" checked={s.enabled} onChange={(e) => apply({ ...s, enabled: e.target.checked })} />
        <span>
          <strong>{t("about.gadget.title")}</strong>
          <span className="gs-sub">{t("about.gadget.sub")}</span>
        </span>
      </label>
      <div className="gs-modes" role="radiogroup" aria-label={t("about.gadget.size_label")}>
        {(["bar", "card"] as Mode[]).map((m) => (
          <button
            key={m}
            role="radio"
            aria-checked={s.mode === m}
            className={`filter-tab ${s.mode === m ? "is-active" : ""}`}
            disabled={!s.enabled}
            onClick={() => apply({ ...s, mode: m })}
          >
            {m === "bar" ? t("about.gadget.bar") : t("about.gadget.card")}
          </button>
        ))}
        <span className="gs-sub">{t("about.gadget.drag_hint")}</span>
      </div>
      {error && <p className="gs-error">{error}</p>}
    </div>
  );
}
