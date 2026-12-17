import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { Trans, useTranslation } from "react-i18next";
import { formatBytes, formatNumber } from "../format";
import { PLATFORM_CONTEXT, translateBackendText } from "../i18n";
import type { Reason, Safety } from "../types";
import "../styles/ai-tools.css";

type Class =
  | "cache"
  | "logs"
  | "download"
  | "history"
  | "state"
  | "extensions"
  | "scratch"
  | "workspace"
  | "link";

interface AgeBucket {
  days: number;
  bytes: number;
  files: number;
}

interface AiItem {
  id: string;
  tool: string;
  label: string;
  class: Class;
  path: string;
  paths: string[];
  size_bytes: number;
  file_count: number;
  modified_days: number | null;
  safety: Safety;
  reasons: Reason[];
  explanation: string;
  removable: boolean;
  preselect: boolean;
  tool_running: boolean;
  ages: AgeBucket[];
  link: string | null;
}

interface AiTool {
  id: string;
  name: string;
  running: string[];
  total_bytes: number;
  safe_bytes: number;
  items: AiItem[];
  worktrees_link: boolean;
}

interface AiReport {
  total_bytes: number;
  safe_bytes: number;
  history_bytes: number;
  tools: AiTool[];
}

interface AiRemoveOutcome {
  freed_bytes: number;
  moved: number;
  removed: string[];
  already_gone: string[];
  skipped: string[];
  errors: string[];
  cancelled: boolean;
}

interface Progress {
  done: number;
  total: number;
  current: string;
  step_done: number;
  step_total: number;
}

type Filter = "all" | "clearable" | "history";

const COLLAPSED_ROWS = 8;

export default function AiTools({
  onRecovered,
  onOpen,
}: {
  onRecovered: (bytes: number) => void;
  onOpen?: (view: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const [report, setReport] = useState<AiReport | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  // Items ticked one by one; history that is picked by age lives in `cutoffs`.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [cutoffs, setCutoffs] = useState<Record<string, number>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [outcome, setOutcome] = useState<AiRemoveOutcome | null>(null);
  const activeToken = useRef<string | null>(null);

  const ageLabel = (days: number | null): string => {
    if (days == null) return t("ai_tools.age.unknown");
    if (days < 1) return t("ai_tools.age.today");
    if (days < 30) return t("ai_tools.age.days_ago", { count: days });
    if (days < 365) return t("ai_tools.age.months_ago", { count: Math.round(days / 30) });
    const years = new Intl.NumberFormat(i18n.resolvedLanguage || i18n.language || "en", {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    }).format(days / 365);
    return t("ai_tools.age.years_ago", { years });
  };

  const items = useMemo(() => report?.tools.flatMap((t) => t.items) ?? [], [report]);

  const scan = async () => {
    setScanning(true);
    setError(null);
    try {
      const r = await invoke<AiReport>("ai_tools_scan");
      setReport(r);
      setSelected(
        new Set(r.tools.flatMap((t) => t.items).filter((i) => i.preselect).map((i) => i.id))
      );
      setCutoffs({});
    } catch (e) {
      setError(String(e));
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    scan();
    let unlisten: UnlistenFn | undefined;
    listen<Progress & { token: string }>("ai-tools-progress", (event) => {
      if (event.payload.token !== activeToken.current) return;
      setProgress(event.payload);
    }).then((u) => (unlisten = u));
    return () => unlisten?.();
  }, []);

  const aged = (i: AiItem) => i.ages.length > 0;
  const bucket = (i: AiItem) => i.ages.find((b) => b.days === cutoffs[i.id]);
  const isSelected = (i: AiItem) => (aged(i) ? bucket(i) != null : selected.has(i.id));
  // Whole folders are held back while their tool runs; old sessions are not.
  const blocked = (i: AiItem) => !i.removable || (i.tool_running && !aged(i));

  const toggle = (i: AiItem) => {
    if (blocked(i)) return;
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(i.id)) next.delete(i.id);
      else next.add(i.id);
      return next;
    });
  };

  const pickAge = (i: AiItem, days: string) => {
    setCutoffs((prev) => {
      const next = { ...prev };
      if (days === "") delete next[i.id];
      else next[i.id] = Number(days);
      return next;
    });
  };

  const chosen = items.filter((i) => i.removable && isSelected(i));
  const bytesOf = (i: AiItem) => (aged(i) ? (bucket(i)?.bytes ?? 0) : i.size_bytes);
  const chosenBytes = chosen.reduce((a, i) => a + bytesOf(i), 0);
  const chosenHistory = chosen.filter((i) => i.safety === "risky");

  const selectSafe = () =>
    setSelected(
      new Set(items.filter((i) => i.removable && i.safety === "safe" && !blocked(i)).map((i) => i.id))
    );
  const clearSelection = () => {
    setSelected(new Set());
    setCutoffs({});
  };

  const removeSelected = async () => {
    setConfirming(false);
    setOutcome(null);
    setError(null);
    const token = `ai:${Math.random()}`;
    activeToken.current = token;
    setCancelling(false);
    setProgress({ done: 0, total: chosen.length, current: "", step_done: 0, step_total: 0 });
    try {
      const result = await invoke<AiRemoveOutcome>("remove_ai_leftovers", {
        items: chosen.map((i) => ({
          path: i.id,
          older_than_days: aged(i) ? cutoffs[i.id] : null,
          expected: i.safety,
        })),
        token,
      });
      setOutcome(result);
      if (result.errors.length) setError(result.errors.join("; "));
      onRecovered(result.freed_bytes);
      await scan();
    } catch (e) {
      setError(String(e));
    } finally {
      activeToken.current = null;
      setProgress(null);
      setCancelling(false);
    }
  };

  const cancel = () => {
    if (!activeToken.current) return;
    setCancelling(true);
    invoke("cancel_ai_removal", { token: activeToken.current }).catch(() => {});
  };

  const visible = (list: AiItem[]) =>
    filter === "all"
      ? list
      : filter === "history"
        ? list.filter((i) => i.safety === "risky")
        : list.filter((i) => i.safety !== "risky" && i.class !== "link");

  const clearableCount = items.filter((i) => i.safety !== "risky" && i.class !== "link").length;
  const historyCount = items.filter((i) => i.safety === "risky").length;
  const busy = progress != null;

  return (
    <>
      {confirming && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={() => setConfirming(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="modal-title">
              {t("ai_tools.modal.title", { count: chosen.length, context: PLATFORM_CONTEXT })}
            </h3>
            <p className="modal-body">{t("ai_tools.modal.body")}</p>
            {chosenHistory.length > 0 && (
              <>
                <p className="modal-warn">
                  {t("ai_tools.modal.history_warn", {
                    count: chosenHistory.length,
                    context: PLATFORM_CONTEXT,
                  })}
                </p>
                <label className="ai-ack">
                  <input
                    type="checkbox"
                    checked={understood}
                    onChange={(e) => setUnderstood(e.target.checked)}
                  />
                  <span>{t("ai_tools.modal.ack")}</span>
                </label>
              </>
            )}
            <ul className="ai-confirm-list">
              {chosen.slice(0, 8).map((i) => (
                <li key={i.id}>
                  <span>
                    {i.label}
                    {aged(i) && cutoffs[i.id]
                      ? t("ai_tools.modal.older_than_suffix", { days: cutoffs[i.id] })
                      : ""}
                  </span>
                  <span>{formatBytes(bytesOf(i))}</span>
                </li>
              ))}
              {chosen.length > 8 && (
                <li>{t("ai_tools.modal.more", { count: chosen.length - 8 })}</li>
              )}
            </ul>
            <div className="modal-total">
              <span>{t("ai_tools.modal.space_reclaimed")}</span>
              <strong>{formatBytes(chosenBytes)}</strong>
            </div>
            <p className="modal-foot">
              {t("ai_tools.modal.foot", { context: PLATFORM_CONTEXT })}
            </p>
            <div className="modal-actions">
              <button className="btn" onClick={() => setConfirming(false)}>
                {t("ai_tools.modal.cancel")}
              </button>
              <button
                className="btn-danger"
                onClick={removeSelected}
                disabled={chosenHistory.length > 0 && !understood}
              >
                {t("ai_tools.modal.confirm_btn", { context: PLATFORM_CONTEXT })}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="view-head">
        <div>
          <h2 className="view-title">{t("ai_tools.title")}</h2>
          <p className="view-sub">{t("ai_tools.sub")}</p>
        </div>
        <button className="btn" onClick={scan} disabled={scanning || busy}>
          {scanning ? t("ai_tools.scanning") : t("ai_tools.rescan")}
        </button>
      </div>

      {error && (
        <div className="banner-error">
          <span>{error}</span>
          <button className="btn-ghost" onClick={() => setError(null)}>
            {t("ai_tools.dismiss")}
          </button>
        </div>
      )}

      {progress && (
        <div className="banner-info ai-progress">
          <div className="meter-head">
            <span>
              {t("ai_tools.moving_to_bin", { context: PLATFORM_CONTEXT })}
              {progress.current && ` · ${progress.current}`}
              {progress.step_total > 0 &&
                ` (${t("ai_tools.progress_entries", {
                  count: progress.step_total,
                  done: formatNumber(progress.step_done),
                  total: formatNumber(progress.step_total),
                })})`}
            </span>
            <span className="meter-value">
              {t("ai_tools.progress_of", {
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
                background: "var(--accent)",
              }}
            />
          </div>
          <div className="ai-progress-actions">
            <p className="model-meta">
              {t("ai_tools.progress_hint", { context: PLATFORM_CONTEXT })}
            </p>
            <button className="btn" onClick={cancel} disabled={cancelling}>
              {cancelling ? t("ai_tools.stopping") : t("ai_tools.cancel")}
            </button>
          </div>
        </div>
      )}

      {outcome && !progress && (
        <div className="banner-info">
          {outcome.moved > 0 && (
            <>
              {t("ai_tools.outcome_moved", {
                count: outcome.moved,
                size: formatBytes(outcome.freed_bytes),
                context: PLATFORM_CONTEXT,
              })}{" "}
            </>
          )}
          {outcome.cancelled && <>{t("ai_tools.outcome_cancelled")} </>}
          {outcome.already_gone.length > 0 && (
            <>
              {t("ai_tools.outcome_already_empty", { count: outcome.already_gone.length })}{" "}
            </>
          )}
          {outcome.skipped.length > 0 && (
            <>
              {t("ai_tools.outcome_left_in_place", { count: outcome.skipped.length })}
              <ul className="ai-skipped">
                {outcome.skipped.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ul>
            </>
          )}
          {outcome.moved === 0 &&
            outcome.skipped.length === 0 &&
            !outcome.cancelled &&
            t("ai_tools.outcome_nothing")}
        </div>
      )}

      {scanning && !report && (
        <div className="empty-state">
          <div className="spinner" />
          <p>{t("ai_tools.scanning_empty")}</p>
        </div>
      )}

      {report && (
        <>
          <section className="metrics">
            <div className="metric">
              <span className="metric-label">{t("ai_tools.metrics.found")}</span>
              <span className="metric-value">{formatBytes(report.total_bytes)}</span>
            </div>
            <div className="metric accent">
              <span className="metric-label">{t("ai_tools.metrics.safe_now")}</span>
              <span className="metric-value">{formatBytes(report.safe_bytes)}</span>
            </div>
            <div className="metric">
              <span className="metric-label">{t("ai_tools.metrics.history_settings")}</span>
              <span className="metric-value">{formatBytes(report.history_bytes)}</span>
            </div>
          </section>

          <div className="banner-info">
            <Trans i18nKey="ai_tools.info_banner" components={{ strong: <strong /> }} />
          </div>

          <div className="filter-row">
            <div className="filter-tabs">
              <button
                className={`filter-tab ${filter === "all" ? "is-active" : ""}`}
                onClick={() => setFilter("all")}
              >
                {t("ai_tools.filter_all", { count: items.length })}
              </button>
              <button
                className={`filter-tab ${filter === "clearable" ? "is-active" : ""}`}
                onClick={() => setFilter("clearable")}
              >
                {t("ai_tools.filter_clearable", { count: clearableCount })}
              </button>
              <button
                className={`filter-tab ${filter === "history" ? "is-active" : ""}`}
                onClick={() => setFilter("history")}
              >
                {t("ai_tools.filter_history", { count: historyCount })}
              </button>
            </div>
            <div className="confirm">
              <button className="btn-ghost" onClick={selectSafe} disabled={busy}>
                {t("ai_tools.select_all_safe")}
              </button>
              <button className="btn-ghost" onClick={clearSelection} disabled={busy || chosen.length === 0}>
                {t("ai_tools.clear_selection")}
              </button>
              {chosen.length > 0 && (
                <button
                  className="btn-clean"
                  disabled={busy}
                  onClick={() => {
                    setUnderstood(false);
                    setConfirming(true);
                  }}
                >
                  {t("ai_tools.remove_selected", {
                    count: chosen.length,
                    size: formatBytes(chosenBytes),
                  })}
                </button>
              )}
            </div>
          </div>

          {report.tools.length === 0 && (
            <div className="empty-state">
              <p>{t("ai_tools.empty")}</p>
            </div>
          )}

          {report.tools.map((tool) => {
            const shown = visible(tool.items);
            if (shown.length === 0) return null;
            const open = expanded.has(tool.id);
            const rows = open ? shown : shown.slice(0, COLLAPSED_ROWS);
            return (
              <section key={tool.id}>
                <div className="ai-tool-head">
                  <h2 className="section-title">
                    {tool.name} <span className="count">{formatNumber(tool.items.length)}</span>
                  </h2>
                  <span className="ai-tool-size">{formatBytes(tool.total_bytes)}</span>
                  {tool.running.length > 0 && (
                    <span className="ai-running" title={t("ai_tools.running_tooltip")}>
                      {t("ai_tools.running_now")}
                    </span>
                  )}
                </div>
                {tool.worktrees_link && onOpen && (
                  <p className="view-sub ai-tool-note">
                    {t("ai_tools.worktrees_note")}
                    <button className="btn-ghost sm" onClick={() => onOpen("worktrees")}>
                      {t("ai_tools.open_worktrees")}
                    </button>
                  </p>
                )}
                <div className="findings">
                  {rows.map((i) => (
                    <label key={i.id} className={`model-row ai-row ${blocked(i) && !aged(i) ? "is-locked" : ""}`}>
                      {aged(i) && i.removable ? (
                        <div className="ai-pick">
                          <select
                            value={cutoffs[i.id] ?? ""}
                            disabled={busy}
                            onChange={(e) => pickAge(i, e.target.value)}
                            aria-label={t("ai_tools.move_older_aria", { label: i.label })}
                          >
                            <option value="">{t("ai_tools.keep_all")}</option>
                            {i.ages.map((b) => (
                              <option key={b.days} value={b.days} disabled={b.files === 0}>
                                {t("ai_tools.older_than_option", {
                                  days: b.days,
                                  size: formatBytes(b.bytes),
                                })}
                              </option>
                            ))}
                          </select>
                          <span>
                            {cutoffs[i.id]
                              ? t("ai_tools.files_selected", {
                                  count: bucket(i)?.files ?? 0,
                                  formatted: formatNumber(bucket(i)?.files ?? 0),
                                })
                              : t("ai_tools.choose_age")}
                          </span>
                        </div>
                      ) : (
                        <input
                          type="checkbox"
                          checked={isSelected(i)}
                          disabled={blocked(i) || busy}
                          onChange={() => toggle(i)}
                          title={
                            !i.removable
                              ? t("ai_tools.listed_only_tooltip")
                              : i.tool_running
                                ? t("ai_tools.tool_running_tooltip")
                                : undefined
                          }
                        />
                      )}
                      <div className="model-main">
                        <div className="finding-title">
                          <span className="finding-name">{i.label}</span>
                          <span className={`badge safety-${i.safety}`}>
                            {t(`ai_tools.safety.${i.safety}`)}
                          </span>
                          <span className="badge cat-dev_cache">
                            {t(`ai_tools.classes.${i.class}`)}
                          </span>
                          {!i.removable && i.class !== "link" && (
                            <span className="badge safety-caution">
                              {t("ai_tools.listed_only_badge")}
                            </span>
                          )}
                        </div>
                        <span className="model-meta">
                          {t("ai_tools.files", {
                            count: i.file_count,
                            formatted: formatNumber(i.file_count),
                          })}
                          {i.modified_days != null &&
                            ` · ${t("ai_tools.last_changed", { age: ageLabel(i.modified_days) })}`}
                          {i.paths.length > 1 &&
                            ` · ${t("ai_tools.folders_count", { count: i.paths.length })}`}
                        </span>
                        <code className="finding-path">{i.path}</code>
                        <p className="ai-explain">{i.explanation}</p>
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
                        {i.link && onOpen && (
                          <div>
                            <button
                              className="btn-ghost sm"
                              onClick={(e) => {
                                e.preventDefault();
                                onOpen(i.link as string);
                              }}
                            >
                              {t("ai_tools.open_worktrees")}
                            </button>
                          </div>
                        )}
                      </div>
                      <div className="finding-size">
                        <span className="size">{formatBytes(i.size_bytes)}</span>
                      </div>
                      <button
                        className="btn-ghost sm"
                        onClick={(e) => {
                          e.preventDefault();
                          invoke("reveal_path", { path: i.path }).catch((err) => setError(String(err)));
                        }}
                      >
                        {t("ai_tools.show")}
                      </button>
                    </label>
                  ))}
                  {shown.length > COLLAPSED_ROWS && (
                    <button
                      className="ai-more"
                      onClick={() =>
                        setExpanded((prev) => {
                          const next = new Set(prev);
                          if (next.has(tool.id)) next.delete(tool.id);
                          else next.add(tool.id);
                          return next;
                        })
                      }
                    >
                      {open
                        ? t("ai_tools.show_fewer")
                        : t("ai_tools.show_more", { count: shown.length - COLLAPSED_ROWS })}
                    </button>
                  )}
                </div>
              </section>
            );
          })}

          <p className="footnote">{t("ai_tools.footnote")}</p>
        </>
      )}
    </>
  );
}
