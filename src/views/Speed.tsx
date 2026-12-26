import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { formatBytes, formatNumber } from "../format";
import { PLATFORM_CONTEXT, translateBackendText } from "../i18n";
import type { Reason, Safety } from "../types";
import GadgetSettings from "../components/GadgetSettings";
import "../styles/speed.css";

interface Member {
  pid: number;
  start: number;
}

interface ProcessGroup {
  id: string;
  name: string;
  file: string;
  publisher: string | null;
  exe: string | null;
  members: Member[];
  process_count: number;
  child_count: number;
  cpu_percent: number;
  memory_bytes: number;
  disk_read_per_sec: number;
  disk_write_per_sec: number;
  has_window: boolean | null;
  window_count: number;
  not_responding: boolean;
  owner: "you" | "other" | "unknown";
  runs_as_you: boolean;
  started: number;
  safety: Safety;
  summary: string;
  reasons: Reason[];
  offered: boolean;
}

interface Totals {
  cpu_percent: number;
  memory_used: number;
  memory_total: number;
  swap_used: number;
  swap_total: number;
  disk_read_per_sec: number;
  disk_write_per_sec: number;
  process_count: number;
}

interface ProcessReport {
  supported: boolean;
  windows_known: boolean;
  totals: Totals;
  groups: ProcessGroup[];
  notes: string[];
}

type Status = "exited" | "still_running" | "no_window" | "skipped" | "failed";

interface ItemResult {
  id: string;
  name: string;
  status: Status;
  message: string;
  exited: number[];
  running: number[];
}

interface CloseOutcome {
  results: ItemResult[];
  cancelled: boolean;
}

type Sort = "cpu" | "memory" | "disk";
type Filter = "all" | "heavy" | "window" | "background";

/// How often the numbers refresh while this tab is showing.
const POLL_MS = 2000;
/// Row order is only rearranged this often, and never while the mouse is over
/// the list, so a row does not move as it is being clicked.
const REORDER_MS = 10000;
/// What counts as heavy for the "Heavy" filter.
const HEAVY_CPU = 5;
const HEAVY_MEMORY = 500 * 1024 * 1024;
const HEAVY_DISK = 5 * 1024 * 1024;

const diskOf = (g: ProcessGroup) => g.disk_read_per_sec + g.disk_write_per_sec;
const isHeavy = (g: ProcessGroup) =>
  g.cpu_percent >= HEAVY_CPU || g.memory_bytes >= HEAVY_MEMORY || diskOf(g) >= HEAVY_DISK;

const SORTERS: Record<Sort, (g: ProcessGroup) => number> = {
  cpu: (g) => g.cpu_percent,
  memory: (g) => g.memory_bytes,
  disk: diskOf,
};

function formatPct(n: number, locale: string): string {
  const digits = n < 10 ? 1 : 0;
  const formatted = new Intl.NumberFormat(locale, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(n);
  return `${formatted}%`;
}

function Meter({ value, label }: { value: number; label: string }) {
  const { t } = useTranslation();
  const v = Math.min(100, Math.max(0, value));
  return (
    <div className="sp-meter" role="img" aria-label={t("speed.meter_aria", { label, pct: Math.round(v) })}>
      <div className={`sp-meter-fill ${v >= 90 ? "is-hot" : v >= 75 ? "is-warm" : ""}`} style={{ width: `${v}%` }} />
    </div>
  );
}

function Summary({ totals }: { totals: Totals }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage || i18n.language || "en";
  const memPct = totals.memory_total ? (totals.memory_used / totals.memory_total) * 100 : 0;
  const swapPct = totals.swap_total ? (totals.swap_used / totals.swap_total) * 100 : 0;
  const perSec = (n: number) => t("speed.per_sec", { size: formatBytes(n) });
  return (
    <section className="sp-summary" aria-label={t("speed.summary.aria_live_load")}>
      <div className="sp-tile">
        <span className="metric-label">{t("speed.summary.cpu")}</span>
        <span className="sp-value">{formatPct(totals.cpu_percent, locale)}</span>
        <Meter value={totals.cpu_percent} label={t("speed.summary.cpu")} />
      </div>
      <div className="sp-tile">
        <span className="metric-label">{t("speed.summary.memory")}</span>
        <span className="sp-value">
          {formatBytes(totals.memory_used)}{" "}
          <span className="metric-sub">
            {t("speed.summary.of_total", { total: formatBytes(totals.memory_total) })}
          </span>
        </span>
        <Meter value={memPct} label={t("speed.summary.memory")} />
      </div>
      <div className="sp-tile">
        <span className="metric-label">{t("speed.summary.swap")}</span>
        <span className="sp-value">
          {formatBytes(totals.swap_used)}{" "}
          <span className="metric-sub">
            {t("speed.summary.of_total", { total: formatBytes(totals.swap_total) })}
          </span>
        </span>
        <Meter value={swapPct} label={t("speed.summary.swap_short")} />
      </div>
      <div className="sp-tile">
        <span className="metric-label">{t("speed.summary.disk_activity")}</span>
        <span className="sp-value sp-value-sm">
          <span title={t("speed.summary.read")}>↓ {perSec(totals.disk_read_per_sec)}</span>
          <span title={t("speed.summary.written")}>↑ {perSec(totals.disk_write_per_sec)}</span>
        </span>
        <span className="metric-sub">{t("speed.summary.disk_sub")}</span>
      </div>
      <div className="sp-tile">
        <span className="metric-label">{t("speed.summary.processes")}</span>
        <span className="sp-value">{formatNumber(totals.process_count)}</span>
      </div>
    </section>
  );
}

export default function Speed() {
  const { t, i18n } = useTranslation();
  const [report, setReport] = useState<ProcessReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = useState<Sort>("cpu");
  const [filter, setFilter] = useState<Filter>("all");
  const [order, setOrder] = useState<string[]>([]);
  const [closing, setClosing] = useState<{ id: string; token: string } | null>(null);
  const [forcing, setForcing] = useState<string | null>(null);
  const [confirmForce, setConfirmForce] = useState<ProcessGroup | null>(null);
  const [results, setResults] = useState<Record<string, ItemResult>>({});
  const [notices, setNotices] = useState<string[]>([]);
  const [open, setOpen] = useState<Set<string>>(new Set());

  const root = useRef<HTMLDivElement>(null);
  const hovering = useRef(false);
  const inflight = useRef(false);
  const lastPoll = useRef(0);
  const lastOrder = useRef(0);
  // Read inside the poller, which must not be re-created as these change.
  const view = useRef({ sort, filter, confirm: false });
  view.current = { sort, filter, confirm: confirmForce != null };

  const arrange = useCallback((r: ProcessReport, force: boolean) => {
    const { sort, filter } = view.current;
    const now = Date.now();
    const settled = !hovering.current && !view.current.confirm;
    if (!force && !(settled && now - lastOrder.current >= REORDER_MS)) return;
    lastOrder.current = now;
    const shownIn = r.groups.filter((g) => {
      switch (filter) {
        case "heavy":
          return isHeavy(g);
        case "window":
          return g.has_window === true;
        case "background":
          return g.has_window === false;
        default:
          return true;
      }
    });
    setOrder(shownIn.sort((a, b) => SORTERS[sort](b) - SORTERS[sort](a)).map((g) => g.id));
  }, []);

  const poll = useCallback(async () => {
    if (inflight.current) return;
    inflight.current = true;
    try {
      const r = await invoke<ProcessReport>("process_list");
      setReport(r);
      setError(null);
      arrange(r, lastOrder.current === 0);
    } catch (e) {
      setError(String(e));
    } finally {
      inflight.current = false;
      lastPoll.current = Date.now();
    }
  }, [arrange]);

  // Refreshes every two seconds, but only while this tab is showing: the view
  // stays mounted behind other tabs, where its numbers would be wasted work.
  useEffect(() => {
    const tick = () => {
      const showing = !document.hidden && root.current != null && root.current.offsetParent !== null;
      if (showing && Date.now() - lastPoll.current >= POLL_MS) poll();
    };
    tick();
    const timer = window.setInterval(tick, 500);
    return () => window.clearInterval(timer);
  }, [poll]);

  // A new sort or filter rearranges at once.
  useEffect(() => {
    if (report) arrange(report, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sort, filter]);

  const byId = useMemo(() => new Map((report?.groups ?? []).map((g) => [g.id, g])), [report]);

  // Rows in the frozen order; programs that appeared since are added at the
  // end until the next rearrangement.
  const shown = useMemo(() => {
    const listed = order.map((id) => byId.get(id)).filter((g): g is ProcessGroup => g != null);
    return listed;
  }, [order, byId]);

  // A program that has ended no longer needs its message under the row.
  useEffect(() => {
    if (!report) return;
    setResults((prev) => {
      const keep = Object.fromEntries(Object.entries(prev).filter(([id]) => byId.has(id)));
      return Object.keys(keep).length === Object.keys(prev).length ? prev : keep;
    });
  }, [report, byId]);

  const target = (g: ProcessGroup) => ({ id: g.id, name: g.name, members: g.members });

  const noteResult = (r: ItemResult) => {
    if (r.status === "exited") {
      setNotices((n) => [r.message, ...n].slice(0, 4));
      setResults((prev) => {
        const next = { ...prev };
        delete next[r.id];
        return next;
      });
    } else {
      setResults((prev) => ({ ...prev, [r.id]: r }));
    }
  };

  const close = async (g: ProcessGroup) => {
    const token = `sp:${Math.random()}`;
    setClosing({ id: g.id, token });
    setError(null);
    try {
      const out = await invoke<CloseOutcome>("process_close", { items: [target(g)], token });
      out.results.forEach(noteResult);
    } catch (e) {
      setError(String(e));
    } finally {
      setClosing(null);
      poll();
    }
  };

  const forceQuit = async (g: ProcessGroup) => {
    setConfirmForce(null);
    setForcing(g.id);
    setError(null);
    try {
      const out = await invoke<CloseOutcome>("process_force_quit", { items: [target(g)] });
      out.results.forEach(noteResult);
    } catch (e) {
      setError(String(e));
    } finally {
      setForcing(null);
      poll();
    }
  };

  const toggleWhy = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const groups = report?.groups ?? [];
  const counts = {
    all: groups.length,
    heavy: groups.filter(isHeavy).length,
    window: groups.filter((g) => g.has_window === true).length,
    background: groups.filter((g) => g.has_window === false).length,
  };
  const busy = closing != null || forcing != null;
  const locale = i18n.resolvedLanguage || i18n.language || "en";
  const perSec = (n: number) => t("speed.per_sec", { size: formatBytes(n) });

  const runningLabel = (startUnix: number): string => {
    const s = Math.max(0, Date.now() / 1000 - startUnix);
    if (s < 90) return t("speed.running_just_started");
    if (s < 3600) return t("speed.running_minutes", { count: Math.round(s / 60) });
    if (s < 86400) {
      const hours = new Intl.NumberFormat(locale, {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      }).format(s / 3600);
      return t("speed.running_hours", { hours });
    }
    return t("speed.running_days", { count: Math.round(s / 86400) });
  };

  return (
    <div ref={root}>
      {confirmForce && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={() => setConfirmForce(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="modal-title">{t("speed.force_modal.title", { name: confirmForce.name })}</h3>
            <p className="modal-body">
              {confirmForce.process_count > 1
                ? t("speed.force_modal.body_multi", {
                    formatted: formatNumber(confirmForce.process_count),
                  })
                : t("speed.force_modal.body_single")}
            </p>
            {confirmForce.has_window === true && (
              <p className="modal-warn">{t("speed.force_modal.window_warn")}</p>
            )}
            <div className="modal-items">
              <code className="modal-item">{confirmForce.file}</code>
            </div>
            <div className="modal-actions">
              <button className="btn" onClick={() => setConfirmForce(null)}>
                {t("speed.force_modal.cancel")}
              </button>
              <button className="btn-danger" onClick={() => forceQuit(confirmForce)}>
                {t("speed.force_modal.confirm")}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="view-head">
        <div>
          <h2 className="view-title">{t("speed.title")}</h2>
          <p className="view-sub">{t("speed.sub")}</p>
        </div>
        <button className="btn" onClick={poll}>
          {t("speed.refresh_now")}
        </button>
      </div>

      <GadgetSettings />

      {error && (
        <div className="banner-error">
          <span>{error}</span>
          <button className="btn-ghost" onClick={() => setError(null)}>
            {t("speed.dismiss")}
          </button>
        </div>
      )}

      {notices.map((n, i) => (
        <div key={`${i}:${n}`} className="banner-info">
          {n}
          <button className="btn-ghost sm sp-dismiss" onClick={() => setNotices((all) => all.filter((_, j) => j !== i))}>
            {t("speed.dismiss")}
          </button>
        </div>
      ))}

      {!report && !error && (
        <div className="empty-state">
          <div className="spinner" />
          <p>{t("speed.reading_empty")}</p>
        </div>
      )}

      {report && !report.supported && (
        <div className="banner-info">{t("speed.unsupported")}</div>
      )}

      {report && report.supported && (
        <>
          <Summary totals={report.totals} />

          <div className="banner-info">
            {t("speed.intro")}
          </div>
          {report.notes.map((n) => (
            <div key={n} className="banner-info">{n}</div>
          ))}

          <div className="filter-row">
            <div className="filter-tabs" role="tablist" aria-label={t("speed.filters.aria_show")}>
              {(
                [
                  ["all", t("speed.filters.all", { formatted: formatNumber(counts.all) })],
                  ["heavy", t("speed.filters.heavy", { formatted: formatNumber(counts.heavy) })],
                  ["window", t("speed.filters.window", { formatted: formatNumber(counts.window) })],
                  ["background", t("speed.filters.background", { formatted: formatNumber(counts.background) })],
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
            <div className="filter-tabs" role="tablist" aria-label={t("speed.sort.aria_sort_by")}>
              {(
                [
                  ["cpu", t("speed.sort.cpu")],
                  ["memory", t("speed.sort.memory")],
                  ["disk", t("speed.sort.disk")],
                ] as [Sort, string][]
              ).map(([id, label]) => (
                <button
                  key={id}
                  className={`filter-tab ${sort === id ? "is-active" : ""}`}
                  onClick={() => setSort(id)}
                >
                  {id === sort ? `${label} ↓` : label}
                </button>
              ))}
            </div>
          </div>

          {shown.length === 0 && (
            <div className="empty-state">
              <p>{t("speed.empty_filter")}</p>
            </div>
          )}

          {shown.length > 0 && (
            <div
              className="findings sp-list"
              onMouseEnter={() => (hovering.current = true)}
              onMouseLeave={() => (hovering.current = false)}
              onFocus={() => (hovering.current = true)}
              onBlur={() => (hovering.current = false)}
            >
              {shown.map((g) => {
                const result = results[g.id];
                const attempted = result != null && result.status !== "skipped";
                const closingThis = closing?.id === g.id;
                const forcingThis = forcing === g.id;
                const risky = !g.offered;
                const why = open.has(g.id) || risky;
                const inline = g.reasons.find((r) => r.level !== "ok");
                return (
                  <div key={g.id} className={`model-row sp-row ${risky ? "is-protected" : ""}`}>
                    <div className="model-main">
                      <div className="finding-title">
                        <span className="finding-name">{g.name}</span>
                        <span className={`badge safety-${g.safety}`}>{g.summary}</span>
                        {g.process_count > 1 && (
                          <span className="badge">
                            {t("speed.processes_badge", {
                              count: g.process_count,
                              formatted: formatNumber(g.process_count),
                            })}
                          </span>
                        )}
                        {g.not_responding && (
                          <span className="badge safety-risky">{t("speed.not_responding")}</span>
                        )}
                        {g.has_window === true && (
                          <span className="badge cat-dev_cache">{t("speed.window_badge")}</span>
                        )}
                        {g.child_count > 0 && (
                          <span className="badge">
                            {t("speed.children_badge", { formatted: formatNumber(g.child_count) })}
                          </span>
                        )}
                      </div>
                      <span className="sp-sub">
                        {g.file}
                        {g.publisher && ` · ${g.publisher}`} · {runningLabel(g.started)}
                      </span>
                      <div className="sp-nums">
                        <span title={t("speed.cpu_title")}>
                          <b>{formatPct(g.cpu_percent, locale)}</b> {t("speed.cpu_unit")}
                        </span>
                        <span>
                          <b>{formatBytes(g.memory_bytes)}</b> {t("speed.memory_unit")}
                        </span>
                        <span title={t("speed.disk_title")}>
                          <b>{perSec(diskOf(g))}</b> {t("speed.disk_unit")}
                        </span>
                      </div>
                      {!why && inline && <p className="sp-inline">{inline.text}</p>}
                      {why && (
                        <ul className="safety-reasons">
                          {g.reasons.map((r) => (
                            <li key={r.text} className={`reason-${r.level}`}>
                              <span className="reason-mark" aria-hidden>
                                {r.level === "ok" ? "✓" : r.level === "warn" ? "!" : "✕"}
                              </span>
                              {translateBackendText(r.text)}
                            </li>
                          ))}
                        </ul>
                      )}
                      {result && <p className={`sp-result is-${result.status}`}>{result.message}</p>}
                      {!risky && (
                        <button className="sp-why" onClick={() => toggleWhy(g.id)}>
                          {open.has(g.id) ? t("speed.hide_reasons") : t("speed.why_rating")}
                        </button>
                      )}
                    </div>
                    <div className="sp-actions">
                      {risky ? (
                        <span className="sp-note">{t("speed.protected_note")}</span>
                      ) : (
                        <>
                          <button className="btn sm" disabled={busy} onClick={() => close(g)}>
                            {closingThis ? t("speed.waiting") : t("speed.close_btn")}
                          </button>
                          {closingThis && closing && (
                            <button
                              className="btn-ghost sm"
                              onClick={() => invoke("process_cancel", { token: closing.token }).catch(() => {})}
                            >
                              {t("speed.stop_waiting")}
                            </button>
                          )}
                          {attempted && !closingThis && (
                            <button className="btn-danger sm" disabled={busy} onClick={() => setConfirmForce(g)}>
                              {forcingThis ? t("speed.ending") : t("speed.force_quit_btn")}
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <p className="footnote">
            {t("speed.footnote", { context: PLATFORM_CONTEXT })}
          </p>
        </>
      )}
    </div>
  );
}
