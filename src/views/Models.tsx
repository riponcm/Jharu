import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { formatBytes, formatNumber } from "../format";
import { translateBackendText } from "../i18n";
import ConfirmClean from "../components/ConfirmClean";
import type { CleanOutcome, ModelEntry, ModelReport } from "../types";

type Filter = "all" | "unused";

export default function Models({ onRecovered }: { onRecovered: (bytes: number) => void }) {
  const { t, i18n } = useTranslation();
  const [report, setReport] = useState<ModelReport | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [working, setWorking] = useState(false);

  const ageLabel = (days: number | null): string => {
    if (days == null) return t("models.age.unknown");
    if (days < 1) return t("models.age.today");
    if (days < 30) return t("models.age.days_ago", { count: days });
    if (days < 365) return t("models.age.months_ago", { count: Math.round(days / 30) });
    const years = new Intl.NumberFormat(i18n.resolvedLanguage || i18n.language || "en", {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    }).format(days / 365);
    return t("models.age.years_ago", { years });
  };

  const scan = async () => {
    setScanning(true);
    setError(null);
    setSelected(new Set());
    try {
      setReport(await invoke<ModelReport>("model_scan"));
    } catch (e) {
      setError(String(e));
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    scan();
  }, []);

  const visible = useMemo(() => {
    if (!report) return [];
    return filter === "unused"
      ? report.models.filter((m) => !m.used_since_download)
      : report.models;
  }, [report, filter]);

  const toggle = (name: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const selectAllUnused = () => {
    if (!report) return;
    setSelected(new Set(report.models.filter((m) => !m.used_since_download).map((m) => m.name)));
  };

  const selectedModels: ModelEntry[] =
    report?.models.filter((m) => selected.has(m.name)) ?? [];
  const selectedBytes = selectedModels.reduce((a, m) => a + m.exclusive_bytes, 0);

  const removeSelected = async () => {
    setWorking(true);
    setConfirming(false);
    try {
      const paths = selectedModels.flatMap((m) => m.paths);
      const outcome = await invoke<CleanOutcome>("clean_paths", { paths, source: "ML models" });
      if (outcome.errors.length) setError(outcome.errors.join("; "));
      onRecovered(outcome.freed_bytes);
      await scan();
    } catch (e) {
      setError(String(e));
    } finally {
      setWorking(false);
    }
  };

  return (
    <>
      {confirming && (
        <ConfirmClean
          request={{
            kind: "model",
            title: t("models.confirm_title", { count: selectedModels.length }),
            items: selectedModels.map((m) => m.name),
            bytes: selectedBytes,
            risky: selectedModels.some((m) => m.used_since_download),
          }}
          busy={working}
          onConfirm={removeSelected}
          onCancel={() => setConfirming(false)}
        />
      )}

      <div className="view-head">
        <div>
          <h2 className="view-title">{t("models.title")}</h2>
          <p className="view-sub">{t("models.sub")}</p>
        </div>
        <button className="btn" onClick={scan} disabled={scanning}>
          {scanning ? t("models.scanning") : t("models.rescan")}
        </button>
      </div>

      {error && (
        <div className="banner-error">
          <span>{error}</span>
          <button className="btn-ghost" onClick={() => setError(null)}>{t("models.dismiss")}</button>
        </div>
      )}

      {scanning && !report && (
        <div className="empty-state">
          <div className="spinner" />
          <p>{t("models.scanning_empty")}</p>
        </div>
      )}

      {report && (
        <>
          <section className="metrics">
            <div className="metric">
              <span className="metric-label">{t("models.metrics.all")}</span>
              <span className="metric-value">{formatBytes(report.total_bytes)}</span>
            </div>
            <div className="metric accent">
              <span className="metric-label">{t("models.metrics.never_loaded")}</span>
              <span className="metric-value">
                {report.usage_tracking_reliable ? formatBytes(report.unused_bytes) : "—"}
              </span>
            </div>
            <div className="metric">
              <span className="metric-label">{t("models.metrics.found")}</span>
              <span className="metric-value">{formatNumber(report.models.length)}</span>
            </div>
          </section>

          <div className="banner-info">
            {t("models.info_safe")}
            {!report.usage_tracking_reliable && (
              <>
                {" "}
                {t("models.info_no_atime")}
              </>
            )}
          </div>

          <div className="filter-row">
            <div className="filter-tabs">
              <button
                className={`filter-tab ${filter === "all" ? "is-active" : ""}`}
                onClick={() => setFilter("all")}
              >
                {t("models.filter_all", { count: report.models.length })}
              </button>
              <button
                className={`filter-tab ${filter === "unused" ? "is-active" : ""}`}
                onClick={() => setFilter("unused")}
              >
                {t("models.filter_unused", {
                  count: report.models.filter((m) => !m.used_since_download).length,
                })}
              </button>
            </div>
            <div className="confirm">
              {report.usage_tracking_reliable && (
                <button className="btn-ghost" onClick={selectAllUnused}>
                  {t("models.select_all_unused")}
                </button>
              )}
              {selected.size > 0 && (
                <button className="btn-clean" onClick={() => setConfirming(true)}>
                  {t("models.remove_selected", {
                    count: selected.size,
                    size: formatBytes(selectedBytes),
                  })}
                </button>
              )}
            </div>
          </div>

          <div className="findings">
            {visible.length === 0 && (
              <div className="empty-state"><p>{t("models.empty")}</p></div>
            )}
            {visible.map((m) => (
              <label key={m.name} className="model-row">
                <input
                  type="checkbox"
                  checked={selected.has(m.name)}
                  onChange={() => toggle(m.name)}
                />
                <div className="model-main">
                  <div className="finding-title">
                    <span className="finding-name">{m.name}</span>
                    <span className="badge cat-ml_models">{m.provider}</span>
                    {report.usage_tracking_reliable &&
                      (m.used_since_download ? (
                        <span className="badge safety-safe">
                          {t("models.in_use_read", { age: ageLabel(m.last_used_days) })}
                        </span>
                      ) : (
                        <span className="badge safety-caution">{t("models.never_loaded_badge")}</span>
                      ))}
                  </div>
                  <span className="model-meta">
                    {t("models.downloaded_age", { age: ageLabel(m.downloaded_days) })}
                    {m.note && ` · ${translateBackendText(m.note)}`}
                  </span>
                </div>
                <div className="finding-size">
                  <span className="size">{formatBytes(m.size_bytes)}</span>
                  {m.exclusive_bytes !== m.size_bytes && (
                    <span className="files">
                      {t("models.reclaimable", { size: formatBytes(m.exclusive_bytes) })}
                    </span>
                  )}
                </div>
                <button
                  className="btn-ghost sm"
                  onClick={(e) => {
                    e.preventDefault();
                    invoke("reveal_path", { path: m.paths[0] }).catch(() => {});
                  }}
                >
                  {t("models.show")}
                </button>
              </label>
            ))}
          </div>
        </>
      )}
    </>
  );
}
