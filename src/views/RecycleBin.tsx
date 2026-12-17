import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useTranslation } from "react-i18next";
import { formatBytes, formatNumber } from "../format";
import { PLATFORM_CONTEXT, translateBackendText } from "../i18n";
import type { Reason, Safety } from "../types";
import "../styles/bin.css";

/// Rows drawn at once; a bin can hold tens of thousands of items.
const PAGE = 150;

interface BinItem {
  id: string;
  name: string;
  original_path: string | null;
  original_folder: string | null;
  deleted_at: number | null;
  age_days: number | null;
  size_bytes: number;
  is_dir: boolean;
  by_jharu: boolean;
  source: string | null;
  safety: Safety;
  summary: string;
  reasons: Reason[];
}

interface BinReport {
  supported: boolean;
  bin_name: string;
  total_items: number;
  total_bytes: number;
  jharu_items: number;
  jharu_bytes: number;
  other_items: number;
  other_bytes: number;
  items: BinItem[];
  note: string | null;
}

interface LogEntry {
  path: string;
  name: string;
  size_bytes: number;
  time: number;
  source: string;
  in_bin: boolean;
  bin_id: string | null;
  destination_taken: boolean;
}

interface LogReport {
  supported: boolean;
  bin_name: string;
  total_logged: number;
  in_bin: number;
  entries: LogEntry[];
}

interface PurgeOutcome {
  purged: number;
  freed_bytes: number;
  already_gone: number;
  skipped: string[];
  errors: string[];
  cancelled: boolean;
}

interface RestoreOutcome {
  restored: string[];
  skipped: string[];
  errors: string[];
}

type Scope = "all" | "older" | "jharu_older";
type Tab = "bin" | "log";
type Filter = "all" | "jharu" | "other";

interface Plan {
  scope: Scope;
  days: number;
  items: BinItem[];
}

interface Progress {
  phase: "purge" | "restore";
  done: number;
  total: number;
  current: string;
}

/// The same rule the backend applies again right before it purges.
function inScope(i: BinItem, scope: Scope, days: number): boolean {
  const old = i.age_days != null && i.age_days >= days;
  if (scope === "all") return true;
  if (scope === "older") return old;
  return i.by_jharu && old;
}

export default function RecycleBin({ onRecovered }: { onRecovered: (bytes: number) => void }) {
  const { t, i18n } = useTranslation();
  const [tab, setTab] = useState<Tab>("bin");
  const [report, setReport] = useState<BinReport | null>(null);
  const [log, setLog] = useState<LogReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [days, setDays] = useState(30);
  const [shown, setShown] = useState(PAGE);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [purged, setPurged] = useState<PurgeOutcome | null>(null);
  const [restored, setRestored] = useState<RestoreOutcome | null>(null);
  const activeToken = useRef<string | null>(null);

  const busy = progress != null;

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [r, l] = await Promise.all([
        invoke<BinReport>("bin_list"),
        invoke<LogReport>("bin_log"),
      ]);
      setReport(r);
      setLog(l);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    let unlisten: UnlistenFn | undefined;
    listen<Progress & { token: string }>("bin-progress", (event) => {
      if (event.payload.token !== activeToken.current) return;
      setProgress(event.payload);
    }).then((u) => (unlisten = u));
    return () => unlisten?.();
  }, [refresh]);

  const days0 = Number.isFinite(days) && days >= 0 ? Math.floor(days) : 0;

  const counts = useMemo(() => {
    const items = report?.items ?? [];
    const pick = (scope: Scope) => {
      const list = items.filter((i) => inScope(i, scope, days0));
      return { n: list.length, bytes: list.reduce((a, i) => a + i.size_bytes, 0) };
    };
    return { all: pick("all"), older: pick("older"), jharuOlder: pick("jharu_older") };
  }, [report, days0]);

  const visible = useMemo(() => {
    const items = report?.items ?? [];
    return filter === "all"
      ? items
      : items.filter((i) => (filter === "jharu" ? i.by_jharu : !i.by_jharu));
  }, [report, filter]);

  const choose = (scope: Scope) => {
    if (!report) return;
    setPlan({ scope, days: days0, items: report.items.filter((i) => inScope(i, scope, days0)) });
  };

  const purge = async () => {
    if (!plan) return;
    const { scope, days: planDays, items } = plan;
    setPlan(null);
    setPurged(null);
    setRestored(null);
    const token = `bin:${Math.random()}`;
    activeToken.current = token;
    setProgress({ phase: "purge", done: 0, total: items.length, current: "" });
    try {
      const result = await invoke<PurgeOutcome>("bin_purge", {
        items: items.map((i) => ({ id: i.id, deleted: i.deleted_at })),
        scope,
        days: planDays,
        token,
      });
      setPurged(result);
      if (result.errors.length) setError(result.errors.join("; "));
      onRecovered(result.freed_bytes);
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      activeToken.current = null;
      setProgress(null);
    }
  };

  const cancel = () => {
    if (activeToken.current) invoke("bin_cancel", { token: activeToken.current }).catch(() => {});
  };

  const restore = async (ids: string[]) => {
    if (ids.length === 0) return;
    setPurged(null);
    setRestored(null);
    const token = `bin:${Math.random()}`;
    activeToken.current = token;
    setProgress({ phase: "restore", done: 0, total: ids.length, current: "" });
    try {
      const result = await invoke<RestoreOutcome>("bin_restore", { ids, token });
      setRestored(result);
      if (result.errors.length) setError(result.errors.join("; "));
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      activeToken.current = null;
      setProgress(null);
    }
  };

  const reveal = (path: string) =>
    invoke("reveal_path", { path }).catch((e) => setError(String(e)));

  const locale = i18n.resolvedLanguage || i18n.language || "en";

  const deletedAgoLabel = (ageDays: number | null): string => {
    if (ageDays == null) return t("recycle_bin.deleted_unknown");
    if (ageDays < 1) return t("recycle_bin.deleted_today");
    if (ageDays === 1) return t("recycle_bin.deleted_yesterday");
    if (ageDays < 30) return t("recycle_bin.deleted_days_ago", { count: ageDays });
    if (ageDays < 365) return t("recycle_bin.deleted_months_ago", { count: Math.round(ageDays / 30) });
    const years = new Intl.NumberFormat(locale, {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    }).format(ageDays / 365);
    return t("recycle_bin.deleted_years_ago", { years });
  };

  const whenLabel = (unixSeconds: number): string =>
    new Date(unixSeconds * 1000).toLocaleString(locale, {
      dateStyle: "medium",
      timeStyle: "short",
    });

  const itemsLabel = (n: number): string =>
    t("recycle_bin.items", { count: n, formatted: formatNumber(n) });

  const planTitle = (p: Plan) =>
    p.scope === "all"
      ? t("recycle_bin.confirm_title_all", { context: PLATFORM_CONTEXT })
      : p.scope === "older"
        ? t("recycle_bin.confirm_title_older", { count: p.days })
        : t("recycle_bin.confirm_title_jharu_older", { count: p.days });

  const restorable = (log?.entries ?? []).filter((e) => e.in_bin && !e.destination_taken && e.bin_id);

  return (
    <>
      {plan && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={() => setPlan(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="modal-title">{planTitle(plan)}</h3>
            <p className="modal-warn">
              {t("recycle_bin.confirm_warn", { context: PLATFORM_CONTEXT })}
            </p>
            <p className="modal-body">
              {plan.scope === "jharu_older"
                ? t("recycle_bin.confirm_scope_jharu")
                : plan.items.some((i) => !i.by_jharu)
                  ? t("recycle_bin.confirm_scope_mixed")
                  : t("recycle_bin.confirm_scope_all_jharu")}{" "}
              {t("recycle_bin.confirm_recheck")}
            </p>
            <div className="modal-items">
              {plan.items.slice(0, 4).map((i) => (
                <code key={i.id} className="modal-item">{i.original_path ?? i.name}</code>
              ))}
              {plan.items.length > 4 && (
                <span className="modal-more">
                  {t("recycle_bin.more", {
                    count: plan.items.length - 4,
                    formatted: formatNumber(plan.items.length - 4),
                  })}
                </span>
              )}
            </div>
            <div className="modal-total">
              <span>
                {t("recycle_bin.modal_total", {
                  count: plan.items.length,
                  formatted: formatNumber(plan.items.length),
                })}
              </span>
              <strong>{formatBytes(plan.items.reduce((a, i) => a + i.size_bytes, 0))}</strong>
            </div>
            <div className="modal-actions">
              <button className="btn" onClick={() => setPlan(null)}>
                {t("recycle_bin.keep_btn")}
              </button>
              <button className="btn-danger" onClick={purge} disabled={plan.items.length === 0}>
                {t("recycle_bin.delete_permanently_btn")}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="view-head">
        <div>
          <h2 className="view-title">{t("recycle_bin.title", { context: PLATFORM_CONTEXT })}</h2>
          <p className="view-sub">
            {t("recycle_bin.sub", { context: PLATFORM_CONTEXT })}
          </p>
        </div>
        <button className="btn" onClick={refresh} disabled={loading || busy}>
          {loading ? t("recycle_bin.reading") : t("recycle_bin.rescan")}
        </button>
      </div>

      {error && (
        <div className="banner-error">
          <span>{error}</span>
          <button className="btn-ghost" onClick={() => setError(null)}>
            {t("recycle_bin.dismiss")}
          </button>
        </div>
      )}

      {progress && (
        <div className="banner-info bin-progress">
          <div className="meter-head">
            <span>
              {progress.phase === "purge"
                ? t("recycle_bin.progress_purge", { context: PLATFORM_CONTEXT })
                : t("recycle_bin.progress_restore")}
              {progress.current && ` · ${progress.current}`}
            </span>
            <span className="meter-value">
              {t("recycle_bin.progress_count", {
                done: formatNumber(Math.min(progress.done, progress.total)),
                total: formatNumber(progress.total),
              })}
            </span>
          </div>
          <div className="meter-track">
            <div
              className="meter-fill"
              style={{
                width: `${Math.max(3, (progress.done / (progress.total || 1)) * 100)}%`,
                background: progress.phase === "purge" ? "var(--danger)" : "var(--accent)",
              }}
            />
          </div>
          {progress.phase === "purge" && (
            <button className="btn-ghost sm" onClick={cancel}>
              {t("recycle_bin.stop_after_batch")}
            </button>
          )}
        </div>
      )}

      {purged && !progress && (
        <div className="banner-info">
          {purged.cancelled && `${t("recycle_bin.stopped")} `}
          {t("recycle_bin.purged_summary", {
            count: purged.purged,
            formatted: formatNumber(purged.purged),
            size: formatBytes(purged.freed_bytes),
          })}{" "}
          {purged.already_gone > 0 &&
            `${t("recycle_bin.already_gone", {
              count: purged.already_gone,
              formatted: formatNumber(purged.already_gone),
            })} `}
          {purged.skipped.length > 0 && (
            <>
              {t("recycle_bin.skipped_heading", { formatted: formatNumber(purged.skipped.length) })}
              <ul className="bin-list-plain">
                {purged.skipped.slice(0, 8).map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      {restored && !progress && (
        <div className="banner-info">
          {restored.restored.length > 0 && (
            <>
              {t("recycle_bin.restored_summary", {
                count: restored.restored.length,
                formatted: formatNumber(restored.restored.length),
              })}{" "}
            </>
          )}
          {restored.skipped.length > 0 && (
            <>
              {t("recycle_bin.skipped_heading", { formatted: formatNumber(restored.skipped.length) })}
              <ul className="bin-list-plain">
                {restored.skipped.slice(0, 8).map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ul>
            </>
          )}
          {restored.restored.length === 0 &&
            restored.skipped.length === 0 &&
            t("recycle_bin.nothing_to_restore")}
        </div>
      )}

      {loading && !report && (
        <div className="empty-state">
          <div className="spinner" />
          <p>{t("recycle_bin.reading_empty", { context: PLATFORM_CONTEXT })}</p>
        </div>
      )}

      {report && !report.supported && (
        <div className="banner-info">
          {t("recycle_bin.unsupported", { context: PLATFORM_CONTEXT })}
        </div>
      )}

      {report && report.supported && (
        <>
          <section className="metrics">
            <div className="metric accent">
              <span className="metric-label">
                {t("recycle_bin.metrics.in_bin", { context: PLATFORM_CONTEXT })}
              </span>
              <span className="metric-value">{formatBytes(report.total_bytes)}</span>
              <span className="metric-sub">{itemsLabel(report.total_items)}</span>
            </div>
            <div className="metric">
              <span className="metric-label">{t("recycle_bin.metrics.moved_by_jharu")}</span>
              <span className="metric-value">{formatBytes(report.jharu_bytes)}</span>
              <span className="metric-sub">{itemsLabel(report.jharu_items)}</span>
            </div>
            <div className="metric">
              <span className="metric-label">{t("recycle_bin.metrics.your_own")}</span>
              <span className="metric-value">{formatBytes(report.other_bytes)}</span>
              <span className="metric-sub">{itemsLabel(report.other_items)}</span>
            </div>
          </section>

          <div className="filter-row">
            <div className="filter-tabs">
              <button
                className={`filter-tab ${tab === "bin" ? "is-active" : ""}`}
                onClick={() => setTab("bin")}
              >
                {t("recycle_bin.tabs.in_bin", {
                  context: PLATFORM_CONTEXT,
                  formatted: formatNumber(report.total_items),
                })}
              </button>
              <button
                className={`filter-tab ${tab === "log" ? "is-active" : ""}`}
                onClick={() => setTab("log")}
              >
                {t("recycle_bin.tabs.restore_log", {
                  formatted: formatNumber(log?.total_logged ?? 0),
                })}
              </button>
            </div>
          </div>

          {tab === "bin" && (
            <>
              {report.note && <div className="banner-info">{report.note}</div>}

              <section className="bin-empty-panel">
                <div className="bin-empty-head">
                  <h2 className="section-title">
                    {t("recycle_bin.empty_panel.title", { context: PLATFORM_CONTEXT })}
                  </h2>
                  <label className="bin-days">
                    {t("recycle_bin.empty_panel.older_than")}
                    <input
                      type="number"
                      min={0}
                      max={3650}
                      value={Number.isFinite(days) ? days : 0}
                      onChange={(e) => setDays(parseInt(e.target.value, 10))}
                      disabled={busy}
                    />
                    {t("recycle_bin.empty_panel.days")}
                  </label>
                </div>
                <div className="bin-empty-actions">
                  <button
                    className="btn-clean"
                    disabled={busy || counts.jharuOlder.n === 0}
                    onClick={() => choose("jharu_older")}
                  >
                    {t("recycle_bin.empty_panel.jharu_older", {
                      count: days0,
                      items: formatNumber(counts.jharuOlder.n),
                      size: formatBytes(counts.jharuOlder.bytes),
                    })}
                  </button>
                  <button
                    className="btn-clean"
                    disabled={busy || counts.older.n === 0}
                    onClick={() => choose("older")}
                  >
                    {t("recycle_bin.empty_panel.all_older", {
                      count: days0,
                      items: formatNumber(counts.older.n),
                      size: formatBytes(counts.older.bytes),
                    })}
                  </button>
                  <button
                    className="btn-clean"
                    disabled={busy || counts.all.n === 0}
                    onClick={() => choose("all")}
                  >
                    {t("recycle_bin.empty_panel.all", {
                      items: formatNumber(counts.all.n),
                      size: formatBytes(counts.all.bytes),
                    })}
                  </button>
                </div>
                <p className="model-meta">
                  {t("recycle_bin.empty_panel.note")}
                </p>
              </section>

              <div className="filter-row">
                <div className="filter-tabs">
                  {(
                    [
                      ["all", t("recycle_bin.filters.all", { formatted: formatNumber(report.total_items) })],
                      ["jharu", t("recycle_bin.filters.jharu", { formatted: formatNumber(report.jharu_items) })],
                      ["other", t("recycle_bin.filters.own", { formatted: formatNumber(report.other_items) })],
                    ] as [Filter, string][]
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      className={`filter-tab ${filter === id ? "is-active" : ""}`}
                      onClick={() => {
                        setFilter(id);
                        setShown(PAGE);
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {visible.length === 0 && (
                <div className="empty-state">
                  <p>
                    {report.total_items === 0
                      ? t("recycle_bin.empty_bin", { context: PLATFORM_CONTEXT })
                      : t("recycle_bin.empty_group")}
                  </p>
                </div>
              )}

              {visible.length > 0 && (
                <div className="findings">
                  {visible.slice(0, shown).map((i) => (
                    <div key={i.id} className="model-row bin-row">
                      <div className="model-main">
                        <div className="finding-title">
                          <span className="finding-name">{i.name}</span>
                          <span className={`badge safety-${i.safety}`}>{i.summary}</span>
                          {i.source && <span className="badge cat-dev_cache">{i.source}</span>}
                        </div>
                        <span className="model-meta">
                          {i.is_dir ? t("recycle_bin.kind_folder") : t("recycle_bin.kind_file")} ·{" "}
                          {deletedAgoLabel(i.age_days)}
                          {i.deleted_at != null && ` (${whenLabel(i.deleted_at)})`}
                        </span>
                        {i.original_folder && <code className="finding-path">{i.original_folder}</code>}
                        <ul className="safety-reasons">
                          {i.reasons.map((r) => (
                            <li key={r.text} className={`reason-${r.level}`}>
                              <span className="reason-mark" aria-hidden>
                                {r.level === "ok" ? "✓" : r.level === "warn" ? "!" : "✕"}
                              </span>
                              {translateBackendText(r.text)}
                            </li>
                          ))}
                        </ul>
                      </div>
                      <div className="finding-size">
                        <span className="size">{formatBytes(i.size_bytes)}</span>
                      </div>
                      <button
                        className="btn sm"
                        disabled={busy || !i.original_path}
                        title={
                          i.original_path
                            ? t("recycle_bin.put_back_at", { path: i.original_path })
                            : t("recycle_bin.put_back_unknown_origin")
                        }
                        onClick={() => restore([i.id])}
                      >
                        {t("recycle_bin.put_back")}
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {visible.length > shown && (
                <div className="bin-more">
                  <button className="btn" onClick={() => setShown((s) => s + PAGE)}>
                    {t("recycle_bin.show_more_count", {
                      more: formatNumber(Math.min(PAGE, visible.length - shown)),
                      remaining: formatNumber(visible.length - shown),
                    })}
                  </button>
                </div>
              )}
            </>
          )}

          {tab === "log" && log && (
            <>
              <div className="banner-info">
                {t("recycle_bin.log.intro", { context: PLATFORM_CONTEXT })}
              </div>
              <div className="filter-row">
                <span className="model-meta">
                  {t("recycle_bin.log.status", {
                    context: PLATFORM_CONTEXT,
                    inBin: formatNumber(log.in_bin),
                    total: formatNumber(log.total_logged),
                  })}
                  {log.total_logged > log.entries.length &&
                    t("recycle_bin.log.showing_newest", {
                      formatted: formatNumber(log.entries.length),
                    })}
                </span>
                {restorable.length > 0 && (
                  <button
                    className="btn"
                    disabled={busy}
                    onClick={() => restore(restorable.map((e) => e.bin_id as string))}
                  >
                    {t("recycle_bin.log.restore_all", {
                      formatted: formatNumber(restorable.length),
                    })}
                  </button>
                )}
              </div>
              {log.entries.length === 0 ? (
                <div className="empty-state">
                  <p>{t("recycle_bin.log.empty", { context: PLATFORM_CONTEXT })}</p>
                </div>
              ) : (
                <div className="findings">
                  {log.entries.slice(0, shown).map((e, n) => (
                    <div key={`${e.time}:${e.path}:${n}`} className="model-row bin-row">
                      <div className="model-main">
                        <div className="finding-title">
                          <span className="finding-name">{e.name}</span>
                          <span className="badge cat-dev_cache">{e.source}</span>
                          {!e.in_bin && (
                            <span className="badge stale">
                              {t("recycle_bin.log.left_bin", { context: PLATFORM_CONTEXT })}
                            </span>
                          )}
                        </div>
                        <span className="model-meta">
                          {t("recycle_bin.log.moved_meta", {
                            when: whenLabel(e.time),
                            size: formatBytes(e.size_bytes),
                          })}
                          {!e.in_bin && t("recycle_bin.log.restored_or_emptied")}
                          {e.in_bin && e.destination_taken && t("recycle_bin.log.destination_taken")}
                        </span>
                        <code className="finding-path">{e.path}</code>
                      </div>
                      {e.in_bin && e.bin_id ? (
                        <button
                          className="btn sm"
                          disabled={busy || e.destination_taken}
                          title={
                            e.destination_taken
                              ? t("recycle_bin.log.destination_taken_hint")
                              : t("recycle_bin.put_back_at", { path: e.path })
                          }
                          onClick={() => restore([e.bin_id as string])}
                        >
                          {t("recycle_bin.put_back")}
                        </button>
                      ) : (
                        <button className="btn-ghost sm" onClick={() => reveal(e.path)}>
                          {t("recycle_bin.show")}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {log.entries.length > shown && (
                <div className="bin-more">
                  <button className="btn" onClick={() => setShown((s) => s + PAGE)}>
                    {t("recycle_bin.log.show_more")}
                  </button>
                </div>
              )}
            </>
          )}

          <p className="footnote">
            {t("recycle_bin.footnote")}
          </p>
        </>
      )}
    </>
  );
}
