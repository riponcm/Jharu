import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { formatBytes, formatNumber } from "../format";
import { translateBackendText, translateRuleDescription, translateRuleName } from "../i18n";
import ConfirmClean from "../components/ConfirmClean";
import type { CleanOutcome, Finding, ScanResult } from "../types";

export default function DevClean({ onRecovered }: { onRecovered: (bytes: number) => void }) {
  const { t } = useTranslation();
  const [result, setResult] = useState<ScanResult | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<Finding | null>(null);
  const [cleaning, setCleaning] = useState<string | null>(null);

  const runScan = async () => {
    setScanning(true);
    setError(null);
    try {
      const scanned = await invoke<ScanResult>("scan_system");
      setResult(scanned);
      // Where the scan could only estimate what clearing frees (hard links
      // to elsewhere, as in uv's cache), fetch the exact figure afterwards.
      for (const f of scanned.findings.filter((x) => !x.reclaimable_exact)) {
        invoke<number>("reclaimable_size", { path: f.path })
          .then((exact) =>
            setResult((r) =>
              r && {
                ...r,
                findings: r.findings.map((x) =>
                  x.path === f.path
                    ? { ...x, reclaimable_bytes: Math.min(exact, x.size_bytes), reclaimable_exact: true }
                    : x
                ),
              }
            )
          )
          .catch(() => {});
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    runScan();
  }, []);

  const stats = useMemo(() => {
    if (!result) return null;
    const sum = (f: (x: Finding) => boolean) =>
      result.findings.filter(f).reduce((a, x) => a + x.size_bytes, 0);
    const total = sum(() => true);
    // What clearing really frees, not the folders' size: a uv cache linked
    // into virtualenvs is large but frees little.
    const reclaimable = result.findings
      .filter((x) => x.safety !== "risky")
      .reduce((a, x) => a + x.reclaimable_bytes, 0);
    const ml = sum((x) => x.category === "ml_models");
    const dev = sum((x) => x.category === "dev_cache");
    const appData = sum((x) => x.category === "app_data");
    const used = result.disk_total - result.disk_free;
    const real = Math.max(0, used - total);
    return { total, reclaimable, ml, dev, appData, used, real };
  }, [result]);

  const clean = async (finding: Finding) => {
    setCleaning(finding.path);
    setConfirming(null);
    setExpanded(null);
    try {
      const outcome = await invoke<CleanOutcome>("clean_paths", {
        paths: [finding.path],
        // The Recycle Bin tab calls only what was rated safe here a safe cache.
        source: finding.safety === "safe" ? "Dev clean" : "Dev clean (not rated safe)",
      });
      if (outcome.errors.length) setError(outcome.errors.join("; "));
      onRecovered(outcome.freed_bytes);
      setResult((r) =>
        r ? { ...r, findings: r.findings.filter((f) => f.path !== finding.path) } : r
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setCleaning(null);
    }
  };

  const reveal = (path: string) =>
    invoke("reveal_path", { path }).catch((e) => setError(String(e)));

  const segments =
    stats && result
      ? [
          { label: t("dev_clean.segments.real"), size: stats.real, cls: "seg-real" },
          { label: t("dev_clean.segments.ml"), size: stats.ml, cls: "seg-ml" },
          { label: t("dev_clean.segments.dev"), size: stats.dev, cls: "seg-dev" },
          { label: t("dev_clean.segments.app"), size: stats.appData, cls: "seg-app" },
          { label: t("dev_clean.segments.free"), size: result.disk_free, cls: "seg-free" },
        ]
      : [];

  return (
    <>
      {confirming && (
        <ConfirmClean
          request={{
            kind: confirming.category === "ml_models" ? "model" : "cache",
            title: t("dev_clean.clean_title", {
              name: translateRuleName(confirming.rule_id, confirming.name),
            }),
            items: [confirming.path],
            bytes: confirming.reclaimable_bytes,
            risky: confirming.safety === "risky",
          }}
          busy={cleaning === confirming.path}
          onConfirm={() => clean(confirming)}
          onCancel={() => setConfirming(null)}
        />
      )}

      <div className="view-head">
        <div>
          <h2 className="view-title">{t("dev_clean.title")}</h2>
          <p className="view-sub">{t("dev_clean.sub")}</p>
        </div>
        <button className="btn" onClick={runScan} disabled={scanning}>
          {scanning ? t("dev_clean.scanning") : t("dev_clean.rescan")}
        </button>
      </div>

      {error && (
        <div className="banner-error">
          <span>{error}</span>
          <button className="btn-ghost" onClick={() => setError(null)}>
            {t("dev_clean.dismiss")}
          </button>
        </div>
      )}

      {scanning && !result && (
        <div className="empty-state">
          <div className="spinner" />
          <p>{t("dev_clean.scanning_empty")}</p>
        </div>
      )}

      {result && stats && (
        <>
          <section className="metrics">
            <div className="metric accent">
              <span className="metric-label">{t("dev_clean.metrics.reclaimable")}</span>
              <span className="metric-value">{formatBytes(stats.reclaimable)}</span>
            </div>
            <div className="metric">
              <span className="metric-label">{t("dev_clean.metrics.ml_data")}</span>
              <span className="metric-value">{formatBytes(stats.ml)}</span>
            </div>
            <div className="metric">
              <span className="metric-label">{t("dev_clean.metrics.dev_caches")}</span>
              <span className="metric-value">{formatBytes(stats.dev)}</span>
            </div>
            <div className="metric">
              <span className="metric-label">{t("dev_clean.metrics.disk_used")}</span>
              <span className="metric-value">
                {formatBytes(stats.used)}
                <span className="metric-sub"> / {formatBytes(result.disk_total)}</span>
              </span>
            </div>
          </section>

          <section>
            <h2 className="section-title">{t("dev_clean.storage_breakdown")}</h2>
            <div className="breakdown">
              {segments.map((s) => (
                <div
                  key={s.cls}
                  className={`seg ${s.cls}`}
                  style={{ width: `${(s.size / result.disk_total) * 100}%` }}
                  title={`${s.label} · ${formatBytes(s.size)}`}
                />
              ))}
            </div>
            <div className="legend">
              {segments.map((s) => (
                <span key={s.cls} className="legend-item">
                  <i className={`dot ${s.cls}`} />
                  {s.label} · {formatBytes(s.size)}
                </span>
              ))}
            </div>
          </section>

          <section>
            <h2 className="section-title">
              {t("dev_clean.findings")} <span className="count">{result.findings.length}</span>
            </h2>
            <div className="findings">
              {result.findings.length === 0 && (
                <div className="empty-state"><p>{t("dev_clean.empty_clean")}</p></div>
              )}
              {result.findings.map((f) => {
                const ruleName = translateRuleName(f.rule_id, f.name);
                const ruleDesc = translateRuleDescription(f.rule_id, f.description);
                return (
                  <div key={f.path} className="finding">
                    <div className="finding-row">
                      <button
                        className="expander"
                        onClick={() => setExpanded(expanded === f.path ? null : f.path)}
                        aria-label={t("dev_clean.toggle_details")}
                      >
                        {expanded === f.path ? "▾" : "▸"}
                      </button>
                      <div className="finding-main">
                        <div className="finding-title">
                          <span className="finding-name">{ruleName}</span>
                          <span className={`badge cat-${f.category}`}>
                            {t(`dev_clean.categories.${f.category}`)}
                          </span>
                          <span className={`badge safety-${f.safety}`}>
                            {t(`dev_clean.safety.${f.safety}`)}
                          </span>
                          {f.stale_days != null && f.stale_days > 90 && (
                            <span className="badge stale">
                              {t("dev_clean.unused_months", { count: Math.round(f.stale_days / 30) })}
                            </span>
                          )}
                          {f.read_error && (
                            <span className="badge safety-risky" title={f.read_error}>
                              {t("dev_clean.partly_unreadable")}
                            </span>
                          )}
                        </div>
                        <code className="finding-path">{f.path}</code>
                        <ul className="safety-reasons">
                          {f.reasons.map((r) => (
                            <li key={r.text} className={`reason-${r.level}`}>
                              <span className="reason-mark" aria-hidden>
                                {r.level === "ok" ? "✓" : r.level === "warn" ? "!" : "✕"}
                              </span>
                              {translateBackendText(r.text)}
                            </li>
                          ))}
                        </ul>
                        {f.size_bytes - f.reclaimable_bytes >= 1e8 && (
                          <p className="finding-desc">
                            {t(
                              f.reclaimable_exact
                                ? "dev_clean.hardlink_exact"
                                : "dev_clean.hardlink_estimate",
                              {
                                reclaimable: formatBytes(f.reclaimable_bytes),
                                shared: formatBytes(f.size_bytes - f.reclaimable_bytes),
                              },
                            )}
                          </p>
                        )}
                      </div>
                      <div className="finding-size">
                        <span className="size">{formatBytes(f.size_bytes)}</span>
                        <span className="files">
                          {t("dev_clean.files", {
                            count: f.file_count,
                            formatted: formatNumber(f.file_count),
                          })}
                        </span>
                      </div>
                      <div className="finding-actions">
                        <button className="btn-ghost" onClick={() => reveal(f.path)}>
                          {t("dev_clean.explore")}
                        </button>
                        <button
                          className="btn-clean"
                          disabled={cleaning === f.path}
                          onClick={() => setConfirming(f)}
                        >
                          {cleaning === f.path ? t("dev_clean.cleaning") : t("dev_clean.clean")}
                        </button>
                      </div>
                    </div>
                    {expanded === f.path && (
                      <div className="finding-detail">
                        <p className="finding-desc">{ruleDesc}</p>
                        {f.children.length > 0 && (
                          <div className="children">
                            {f.children.map((c) => (
                              <div key={c.path} className="child">
                                <span className="child-name">{c.name}</span>
                                <div className="child-bar">
                                  <div
                                    className="child-fill"
                                    style={{ width: `${(c.size_bytes / f.size_bytes) * 100}%` }}
                                  />
                                </div>
                                <span className="child-size">{formatBytes(c.size_bytes)}</span>
                                <button className="btn-ghost sm" onClick={() => reveal(c.path)}>
                                  {t("dev_clean.show")}
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        </>
      )}
    </>
  );
}
