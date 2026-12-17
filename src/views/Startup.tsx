import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { formatBytes, formatNumber } from "../format";
import { PLATFORM_CONTEXT, translateBackendText } from "../i18n";
import type { Reason, Safety } from "../types";
import "../styles/startup.css";

type ImpactLevel = "none" | "low" | "medium" | "high" | "unknown";

interface StartupEntry {
  id: string;
  name: string;
  description: string | null;
  publisher: string | null;
  command: string;
  target: string | null;
  target_exists: boolean | null;
  kind: string;
  kind_label: string;
  scope: "user" | "machine";
  location: string;
  enabled: boolean | null;
  disabled_at: number | null;
  can_toggle: boolean;
  needs_admin: boolean;
  read_only_note: string | null;
  size_bytes: number | null;
  running: boolean;
  memory_bytes: number | null;
  impact: { level: ImpactLevel; text: string };
  safety: Safety;
  summary: string;
  reasons: Reason[];
}

interface StartupReport {
  supported: boolean;
  elevated: boolean;
  entries: StartupEntry[];
  hidden_system_tasks: number;
  notes: string[];
}

interface StartupOutcome {
  changed: string[];
  skipped: { id: string; name: string; why: string }[];
  admin_declined: boolean;
  errors: string[];
}

type Filter = "all" | "on" | "off" | "missing" | "listed";

const IMPACT_BADGE: Record<ImpactLevel, string> = {
  high: "safety-risky",
  medium: "safety-caution",
  low: "",
  none: "",
  unknown: "",
};

type BusyKind = "admin" | "on" | "off";

export default function Startup() {
  const { t, i18n } = useTranslation();
  const [report, setReport] = useState<StartupReport | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<BusyKind | null>(null);
  const [outcome, setOutcome] = useState<{ enable: boolean; result: StartupOutcome } | null>(null);

  const scan = async () => {
    setScanning(true);
    setError(null);
    try {
      const r = await invoke<StartupReport>("startup_scan");
      setReport(r);
      // Only entries whose program is gone are preselected.
      setSelected(
        new Set(
          r.entries
            .filter((e) => e.can_toggle && e.enabled !== false && e.safety === "safe")
            .map((e) => e.id)
        )
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    scan();
  }, []);

  const entries = report?.entries ?? [];
  const byId = useMemo(() => new Map(entries.map((e) => [e.id, e])), [entries]);

  const switchable = (e: StartupEntry, enable: boolean) =>
    e.can_toggle && (enable ? e.enabled !== true : e.enabled !== false && e.safety !== "risky");

  const apply = async (ids: string[], enable: boolean) => {
    setConfirming(false);
    setOutcome(null);
    setError(null);
    const needsAdmin = ids.some((id) => byId.get(id)?.needs_admin);
    setBusy(needsAdmin ? "admin" : enable ? "on" : "off");
    try {
      const result = await invoke<StartupOutcome>("set_startup_enabled", { ids, enable });
      setOutcome({ enable, result });
      if (result.errors.length) setError(result.errors.join("; "));
      await scan();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  };

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const selectedEntries = entries.filter((e) => selected.has(e.id) && switchable(e, false));
  const adminCount = selectedEntries.filter((e) => e.needs_admin).length;

  const shown = entries.filter((e) => {
    switch (filter) {
      case "on":
        return e.enabled !== false;
      case "off":
        return e.enabled === false;
      case "missing":
        return e.target_exists === false;
      case "listed":
        return !e.can_toggle;
      default:
        return true;
    }
  });

  const onCount = entries.filter((e) => e.enabled !== false).length;
  const offCount = entries.filter((e) => e.enabled === false).length;
  const missingCount = entries.filter((e) => e.target_exists === false).length;
  const listedCount = entries.filter((e) => !e.can_toggle).length;
  const heavyCount = entries.filter(
    (e) => e.enabled !== false && (e.impact.level === "high" || e.impact.level === "medium")
  ).length;

  const locale = i18n.resolvedLanguage || i18n.language || "en";
  const dateLabel = (unixSeconds: number): string =>
    new Date(unixSeconds * 1000).toLocaleDateString(locale);
  const busyLabel =
    busy === "admin"
      ? t("startup.busy_admin")
      : busy === "on"
        ? t("startup.busy_on")
        : busy === "off"
          ? t("startup.busy_off")
          : null;

  return (
    <>
      {confirming && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={() => setConfirming(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="modal-title">
              {t("startup.confirm_modal.title", {
                count: selectedEntries.length,
                formatted: formatNumber(selectedEntries.length),
              })}
            </h3>
            <p className="modal-body">
              {t("startup.confirm_modal.body")}
            </p>
            {adminCount > 0 && (
              <p className="modal-body">
                {t("startup.confirm_modal.admin_note", {
                  count: adminCount,
                  formatted: formatNumber(adminCount),
                })}
              </p>
            )}
            <div className="modal-items">
              {selectedEntries.slice(0, 4).map((e) => (
                <code key={e.id} className="modal-item">{e.name}</code>
              ))}
              {selectedEntries.length > 4 && (
                <span className="modal-more">
                  {t("startup.confirm_modal.more", {
                    count: selectedEntries.length - 4,
                    formatted: formatNumber(selectedEntries.length - 4),
                  })}
                </span>
              )}
            </div>
            <div className="modal-actions">
              <button className="btn" onClick={() => setConfirming(false)} disabled={busy != null}>
                {t("startup.confirm_modal.cancel")}
              </button>
              <button
                className="btn-danger"
                onClick={() => apply(selectedEntries.map((e) => e.id), false)}
                disabled={busy != null}
              >
                {busyLabel ?? t("startup.confirm_modal.confirm")}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="view-head">
        <div>
          <h2 className="view-title">{t("startup.title")}</h2>
          <p className="view-sub">{t("startup.sub")}</p>
        </div>
        <button className="btn" onClick={scan} disabled={scanning || busy != null}>
          {scanning ? t("startup.scanning") : t("startup.rescan")}
        </button>
      </div>

      {error && (
        <div className="banner-error">
          <span>{error}</span>
          <button className="btn-ghost" onClick={() => setError(null)}>
            {t("startup.dismiss")}
          </button>
        </div>
      )}

      {busyLabel && <div className="banner-info">{busyLabel}</div>}

      {outcome && !busy && (
        <div className="banner-info">
          {outcome.result.changed.length > 0 && (
            <>
              {t(outcome.enable ? "startup.outcome.turned_on" : "startup.outcome.turned_off", {
                count: outcome.result.changed.length,
              })}
              <button
                className="btn-ghost sm su-undo"
                onClick={() => apply(outcome.result.changed, !outcome.enable)}
              >
                {t("startup.outcome.undo")}
              </button>{" "}
            </>
          )}
          {outcome.result.admin_declined && (
            <>{t("startup.outcome.admin_declined")} </>
          )}
          {outcome.result.skipped.length > 0 && (
            <>
              {t("startup.outcome.skipped_heading", {
                formatted: formatNumber(outcome.result.skipped.length),
              })}
              <ul className="wt-reasons">
                {outcome.result.skipped.map((s) => (
                  <li key={s.id}>
                    {s.name}: {s.why}
                  </li>
                ))}
              </ul>
            </>
          )}
          {outcome.result.changed.length === 0 &&
            outcome.result.skipped.length === 0 &&
            !outcome.result.admin_declined &&
            t("startup.outcome.nothing_changed")}
        </div>
      )}

      {scanning && !report && (
        <div className="empty-state">
          <div className="spinner" />
          <p>{t("startup.scanning_empty")}</p>
        </div>
      )}

      {report && !report.supported && (
        <div className="banner-info">{t("startup.unsupported")}</div>
      )}

      {report && report.supported && (
        <>
          <section className="metrics">
            <div className="metric">
              <span className="metric-label">{t("startup.metrics.entries")}</span>
              <span className="metric-value">{formatNumber(entries.length)}</span>
            </div>
            <div className="metric">
              <span className="metric-label">{t("startup.metrics.on_at_signin")}</span>
              <span className="metric-value">{formatNumber(onCount)}</span>
            </div>
            <div className="metric accent">
              <span className="metric-label">{t("startup.metrics.likely_heavy")}</span>
              <span className="metric-value">{formatNumber(heavyCount)}</span>
            </div>
            <div className="metric">
              <span className="metric-label">{t("startup.metrics.program_missing")}</span>
              <span className="metric-value">{formatNumber(missingCount)}</span>
            </div>
          </section>

          <div className="banner-info">
            {t("startup.impact_note", { context: PLATFORM_CONTEXT })}
          </div>

          {report.notes.map((n) => (
            <div key={n} className="banner-info">{n}</div>
          ))}

          <div className="filter-row">
            <div className="filter-tabs">
              {(
                [
                  ["all", t("startup.filters.all", { formatted: formatNumber(entries.length) })],
                  ["on", t("startup.filters.on", { formatted: formatNumber(onCount) })],
                  ["off", t("startup.filters.off", { formatted: formatNumber(offCount) })],
                  ["missing", t("startup.filters.missing", { formatted: formatNumber(missingCount) })],
                  ["listed", t("startup.filters.listed", { formatted: formatNumber(listedCount) })],
                ] as [Filter, string][]
              ).map(([id, label]) => (
                <button
                  key={id}
                  className={`filter-tab ${filter === id ? "is-active" : ""}`}
                  onClick={() => setFilter(id)}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="confirm">
              {selectedEntries.length > 0 && (
                <button className="btn-clean" disabled={busy != null} onClick={() => setConfirming(true)}>
                  {t("startup.turn_off_selected", { formatted: formatNumber(selectedEntries.length) })}
                </button>
              )}
            </div>
          </div>

          {shown.length === 0 && (
            <div className="empty-state">
              <p>{t("startup.empty_list")}</p>
            </div>
          )}

          {shown.length > 0 && (
            <div className="findings">
              {shown.map((e) => {
                const off = e.enabled === false;
                const canOff = switchable(e, false);
                const canOn = switchable(e, true);
                return (
                  <div key={e.id} className={`model-row su-row ${off ? "is-off" : ""}`}>
                    <input
                      type="checkbox"
                      checked={selected.has(e.id) && canOff}
                      disabled={!canOff || busy != null}
                      onChange={() => toggle(e.id)}
                      title={
                        canOff
                          ? undefined
                          : e.can_toggle && !off
                            ? t("startup.protected_checkbox_hint")
                            : (e.read_only_note ?? t("startup.not_available"))
                      }
                    />
                    <div className="model-main">
                      <div className="finding-title">
                        <span className="finding-name">{e.name}</span>
                        <span className={`badge safety-${e.safety}`}>{e.summary}</span>
                        <span className="badge cat-dev_cache">
                          {e.enabled === null
                            ? t("startup.state_unclear")
                            : off
                              ? t("startup.state_off")
                              : t("startup.state_on")}
                        </span>
                        <span className={`badge ${IMPACT_BADGE[e.impact.level]}`}>
                          {t(`startup.impact.${e.impact.level}`)}
                        </span>
                        {e.running && <span className="badge">{t("startup.running_now")}</span>}
                      </div>
                      <span className="su-publisher">
                        {e.publisher ?? t("startup.publisher_unknown")} · {e.kind_label} ·{" "}
                        {e.scope === "machine" ? t("startup.scope_machine") : t("startup.scope_user")}
                        {e.size_bytes != null &&
                          ` · ${t("startup.size_on_disk", { size: formatBytes(e.size_bytes) })}`}
                        {off &&
                          e.disabled_at != null &&
                          ` · ${t("startup.turned_off_on", { date: dateLabel(e.disabled_at) })}`}
                      </span>
                      <code className="finding-path">{e.command || e.location}</code>
                      <p className="su-impact">{e.impact.text}</p>
                      <ul className="safety-reasons">
                        {e.reasons.map((r) => (
                          <li key={r.text} className={`reason-${r.level}`}>
                            <span className="reason-mark" aria-hidden>
                              {r.level === "ok" ? "✓" : r.level === "warn" ? "!" : "✕"}
                            </span>
                            {translateBackendText(r.text)}
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div className="su-actions">
                      {canOff && (
                        <button
                          className="btn sm"
                          disabled={busy != null}
                          onClick={() => apply([e.id], false)}
                          title={e.needs_admin ? t("startup.needs_admin_hint") : undefined}
                        >
                          {t("startup.turn_off_btn")}
                        </button>
                      )}
                      {canOn && (
                        <button
                          className="btn sm"
                          disabled={busy != null}
                          onClick={() => apply([e.id], true)}
                          title={e.needs_admin ? t("startup.needs_admin_hint") : undefined}
                        >
                          {t("startup.turn_on_btn")}
                        </button>
                      )}
                      {!canOff && !canOn && (
                        <span className="su-note">
                          {e.can_toggle ? t("startup.protected_note") : e.read_only_note}
                        </span>
                      )}
                      {e.target && e.target_exists && (
                        <button
                          className="btn-ghost sm"
                          onClick={() =>
                            invoke("reveal_path", { path: e.target }).catch((err) => setError(String(err)))
                          }
                        >
                          {t("startup.show")}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <p className="footnote">
            {report.hidden_system_tasks > 0 &&
              `${t("startup.hidden_system_tasks", {
                count: report.hidden_system_tasks,
                formatted: formatNumber(report.hidden_system_tasks),
              })} `}
            {t("startup.footnote")}
          </p>
        </>
      )}
    </>
  );
}
