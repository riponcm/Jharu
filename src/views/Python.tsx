import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { formatBytes, formatNumber } from "../format";
import ConfirmClean from "../components/ConfirmClean";
import type { CleanOutcome, PyEnv, PyReport } from "../types";

export default function Python({ onRecovered }: { onRecovered: (bytes: number) => void }) {
  const { t } = useTranslation();
  const [report, setReport] = useState<PyReport | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<PyEnv | null>(null);
  const [working, setWorking] = useState(false);

  const scan = async () => {
    setScanning(true);
    setError(null);
    try {
      setReport(await invoke<PyReport>("python_scan"));
    } catch (e) {
      setError(String(e));
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    scan();
  }, []);

  const removeEnv = async (path: string) => {
    setWorking(true);
    setConfirming(null);
    try {
      const outcome = await invoke<CleanOutcome>("clean_paths", { paths: [path], source: "Python" });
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
            kind: "environment",
            title: t("python.confirm_title", { name: confirming.name }),
            items: [confirming.path],
            bytes: confirming.size_bytes,
            risky: confirming.stale_days == null || confirming.stale_days < 90,
          }}
          busy={working}
          onConfirm={() => removeEnv(confirming.path)}
          onCancel={() => setConfirming(null)}
        />
      )}

      <div className="view-head">
        <div>
          <h2 className="view-title">{t("python.title")}</h2>
          <p className="view-sub">{t("python.sub")}</p>
        </div>
        <button className="btn" onClick={scan} disabled={scanning}>
          {scanning ? t("python.scanning") : t("python.rescan")}
        </button>
      </div>

      {error && (
        <div className="banner-error">
          <span>{error}</span>
          <button className="btn-ghost" onClick={() => setError(null)}>{t("python.dismiss")}</button>
        </div>
      )}

      {scanning && !report && (
        <div className="empty-state">
          <div className="spinner" />
          <p>{t("python.scanning_empty")}</p>
        </div>
      )}

      {report && (
        <>
          <section className="metrics">
            <div className="metric">
              <span className="metric-label">{t("python.metrics.all")}</span>
              <span className="metric-value">{formatBytes(report.total_bytes)}</span>
            </div>
            <div className="metric accent">
              <span className="metric-label">{t("python.metrics.wasted")}</span>
              <span className="metric-value">{formatBytes(report.wasted_bytes)}</span>
            </div>
            <div className="metric">
              <span className="metric-label">{t("python.metrics.count")}</span>
              <span className="metric-value">{formatNumber(report.envs.length)}</span>
            </div>
          </section>

          {report.duplicates.length > 0 && (
            <section>
              <h2 className="section-title">{t("python.duplicates_title")}</h2>
              <div className="findings">
                {report.duplicates.slice(0, 12).map((d) => (
                  <div key={d.name} className="dup-row">
                    <span className="finding-name">{d.name}</span>
                    <span className="badge stale">{t("python.copies", { count: d.copies })}</span>
                    <div className="child-bar">
                      <div
                        className="child-fill"
                        style={{
                          width: `${Math.max(
                            2,
                            (d.wasted_bytes / (report.duplicates[0]?.wasted_bytes || 1)) * 100
                          )}%`,
                        }}
                      />
                    </div>
                    <span className="child-size">
                      {t("python.dup_total", { size: formatBytes(d.total_bytes) })}
                    </span>
                    <span className="dup-waste">
                      {t("python.dup_wasted", { size: formatBytes(d.wasted_bytes) })}
                    </span>
                  </div>
                ))}
              </div>
              <p className="footnote">{t("python.duplicates_footnote")}</p>
            </section>
          )}

          <section>
            <h2 className="section-title">
              {t("python.environments_section")}{" "}
              <span className="count">{formatNumber(report.envs.length)}</span>
            </h2>
            <div className="findings">
              {report.envs.length === 0 && (
                <div className="empty-state"><p>{t("python.empty")}</p></div>
              )}
              {report.envs.map((env) => (
                <div key={env.path} className="finding">
                  <div className="finding-row">
                    <button
                      className="expander"
                      onClick={() => setExpanded(expanded === env.path ? null : env.path)}
                      aria-label={t("python.toggle_packages")}
                    >
                      {expanded === env.path ? "▾" : "▸"}
                    </button>
                    <div className="finding-main">
                      <div className="finding-title">
                        <span className="finding-name">{env.name}</span>
                        <span className="badge cat-dev_cache">{env.kind}</span>
                        {env.stale_days != null && env.stale_days > 90 && (
                          <span className="badge safety-caution">
                            {t("python.untouched_months", {
                              count: Math.round(env.stale_days / 30),
                            })}
                          </span>
                        )}
                      </div>
                      <code className="finding-path">{env.path}</code>
                    </div>
                    <div className="finding-size">
                      <span className="size">{formatBytes(env.size_bytes)}</span>
                      <span className="files">
                        {t("python.packages", {
                          count: env.packages.length,
                          formatted: formatNumber(env.packages.length),
                        })}
                      </span>
                    </div>
                    <div className="finding-actions">
                      <button
                        className="btn-ghost"
                        onClick={() => invoke("reveal_path", { path: env.path }).catch(() => {})}
                      >
                        {t("python.explore")}
                      </button>
                      <button className="btn-clean" onClick={() => setConfirming(env)}>
                        {t("python.remove")}
                      </button>
                    </div>
                  </div>
                  {expanded === env.path && (
                    <div className="finding-detail">
                      <div className="children">
                        {env.packages.map((p) => (
                          <div key={p.path} className="child">
                            <span className="child-name">{p.name}</span>
                            <div className="child-bar">
                              <div
                                className="child-fill"
                                style={{
                                  width: `${Math.max(
                                    1,
                                    (p.size_bytes / (env.packages[0]?.size_bytes || 1)) * 100
                                  )}%`,
                                }}
                              />
                            </div>
                            <span className="child-size">{formatBytes(p.size_bytes)}</span>
                            <span />
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>
        </>
      )}
    </>
  );
}
