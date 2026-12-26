import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useTranslation } from "react-i18next";
import { formatBytes, formatNumber } from "../format";
import { PLATFORM_CONTEXT } from "../i18n";
import ConfirmClean from "../components/ConfirmClean";
import type { WorktreeItem, WorktreeRemoveOutcome, WorktreeReport } from "../types";

type Filter = "all" | "removable" | "keep";

/// Explanations quote git commands in `backticks`; show those as code.
function withCode(text: string) {
  return text.split("`").map((part, n) => (n % 2 ? <code key={n}>{part}</code> : part));
}

function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

interface Progress {
  done: number;
  total: number;
  current: string;
}

export default function Worktrees({ onRecovered }: { onRecovered: (bytes: number) => void }) {
  const { t, i18n } = useTranslation();
  const [report, setReport] = useState<WorktreeReport | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [outcome, setOutcome] = useState<WorktreeRemoveOutcome | null>(null);
  const activeToken = useRef<string | null>(null);

  const ageLabel = (days: number | null): string => {
    if (days == null) return t("worktrees.age.unknown");
    if (days < 1) return t("worktrees.age.today");
    if (days < 30) return t("worktrees.age.days_ago", { count: days });
    if (days < 365) return t("worktrees.age.months_ago", { count: Math.round(days / 30) });
    const years = new Intl.NumberFormat(i18n.resolvedLanguage || i18n.language || "en", {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    }).format(days / 365);
    return t("worktrees.age.years_ago", { years });
  };

  const items = useMemo(() => report?.repos.flatMap((r) => r.items) ?? [], [report]);

  const scan = async () => {
    setScanning(true);
    setError(null);
    try {
      const r = await invoke<WorktreeReport>("worktree_scan");
      setReport(r);
      setSelected(
        new Set(r.repos.flatMap((repo) => repo.items).filter((i) => i.preselect).map((i) => i.path))
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    scan();
    let unlisten: UnlistenFn | undefined;
    listen<Progress & { token: string }>("worktree-progress", (event) => {
      if (event.payload.token !== activeToken.current) return;
      setProgress(event.payload);
    }).then((u) => (unlisten = u));
    return () => unlisten?.();
  }, []);

  const toggle = (item: WorktreeItem) => {
    if (item.verdict === "keep") return;
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(item.path)) next.delete(item.path);
      else next.add(item.path);
      return next;
    });
  };

  const selectedItems = items.filter((i) => selected.has(i.path) && i.verdict !== "keep");
  const selectedBytes = selectedItems.reduce((a, i) => a + i.size_bytes, 0);
  const selectedFolders = selectedItems.filter((i) => i.verdict !== "record");
  const selectedRecords = selectedItems.length - selectedFolders.length;

  const removeSelected = async () => {
    setConfirming(false);
    setOutcome(null);
    const token = `wt:${Math.random()}`;
    activeToken.current = token;
    setProgress({ done: 0, total: selectedItems.length, current: "" });
    try {
      const result = await invoke<WorktreeRemoveOutcome>("remove_worktrees", {
        items: selectedItems.map((i) => ({
          path: i.path,
          common_dir: i.common_dir,
          expected: i.verdict,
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
    }
  };

  const visible = (list: WorktreeItem[]) =>
    filter === "all"
      ? list
      : filter === "keep"
        ? list.filter((i) => i.verdict === "keep")
        : list.filter((i) => i.verdict !== "keep");

  const removableCount = items.filter((i) => i.verdict !== "keep").length;
  const keepCount = items.length - removableCount;
  const folderCount = items.filter((i) => i.verdict !== "record").length;

  const title =
    selectedFolders.length > 0
      ? t("worktrees.confirm_remove_title", { count: selectedFolders.length })
      : t("worktrees.confirm_clear_records_title", { count: selectedRecords });

  return (
    <>
      {confirming && (
        <ConfirmClean
          request={{
            kind: "worktree",
            title,
            items: selectedItems.map((i) =>
              i.verdict === "record"
                ? t("worktrees.item_record_only", { path: i.path })
                : i.path
            ),
            bytes: selectedBytes,
            risky: selectedItems.some((i) => i.verdict === "probably_merged" || i.owner != null),
          }}
          busy={progress != null}
          onConfirm={removeSelected}
          onCancel={() => setConfirming(false)}
        />
      )}

      <div className="view-head">
        <div>
          <h2 className="view-title">{t("worktrees.title")}</h2>
          <p className="view-sub">{withCode(t("worktrees.sub"))}</p>
        </div>
        <button className="btn" onClick={scan} disabled={scanning || progress != null}>
          {scanning ? t("worktrees.scanning") : t("worktrees.rescan")}
        </button>
      </div>

      {error && (
        <div className="banner-error">
          <span>{error}</span>
          <button className="btn-ghost" onClick={() => setError(null)}>
            {t("worktrees.dismiss")}
          </button>
        </div>
      )}

      {progress && (
        <div className="banner-info wt-progress">
          <div className="meter-head">
            <span>
              {t("worktrees.moving_to_bin", { context: PLATFORM_CONTEXT })}
              {progress.current && ` · ${progress.current}`}
            </span>
            <span className="meter-value">
              {t("worktrees.progress_of", {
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
          <p className="model-meta">
            {t("worktrees.progress_hint", { context: PLATFORM_CONTEXT })}
          </p>
        </div>
      )}

      {outcome && !progress && (
        <div className="banner-info">
          {outcome.removed.length > 0 && (
            <>
              {t("worktrees.outcome_moved", {
                count: outcome.removed.length,
                size: formatBytes(outcome.freed_bytes),
                context: PLATFORM_CONTEXT,
              })}{" "}
            </>
          )}
          {outcome.already_gone.length > 0 && (
            <>
              {t("worktrees.outcome_already_gone", { count: outcome.already_gone.length })}{" "}
            </>
          )}
          {outcome.skipped.length > 0 && (
            <>
              {t("worktrees.outcome_skipped", { count: outcome.skipped.length })}
              <ul className="wt-reasons">
                {outcome.skipped.map((s) => (
                  <li key={s}>{withCode(s)}</li>
                ))}
              </ul>
            </>
          )}
          {outcome.removed.length === 0 &&
            outcome.already_gone.length === 0 &&
            outcome.skipped.length === 0 &&
            t("worktrees.outcome_records_cleared")}
        </div>
      )}

      {scanning && !report && (
        <div className="empty-state">
          <div className="spinner" />
          <p>{t("worktrees.scanning_empty")}</p>
        </div>
      )}

      {report && !report.git_available && (
        <div className="banner-info">
          {t("worktrees.git_missing", { context: PLATFORM_CONTEXT })}
        </div>
      )}

      {report && (
        <>
          <section className="metrics">
            <div className="metric">
              <span className="metric-label">{t("worktrees.metrics.all")}</span>
              <span className="metric-value">{formatBytes(report.total_bytes)}</span>
            </div>
            <div className="metric accent">
              <span className="metric-label">{t("worktrees.metrics.merged_clean")}</span>
              <span className="metric-value">{formatBytes(report.safe_bytes)}</span>
            </div>
            <div className="metric">
              <span className="metric-label">{t("worktrees.metrics.folders")}</span>
              <span className="metric-value">{formatNumber(folderCount)}</span>
            </div>
          </section>

          <div className="banner-info">
            {withCode(t("worktrees.info_banner", { context: PLATFORM_CONTEXT }))}
          </div>

          <div className="filter-row">
            <div className="filter-tabs">
              <button
                className={`filter-tab ${filter === "all" ? "is-active" : ""}`}
                onClick={() => setFilter("all")}
              >
                {t("worktrees.filter_all", { count: items.length })}
              </button>
              <button
                className={`filter-tab ${filter === "removable" ? "is-active" : ""}`}
                onClick={() => setFilter("removable")}
              >
                {t("worktrees.filter_removable", { count: removableCount })}
              </button>
              <button
                className={`filter-tab ${filter === "keep" ? "is-active" : ""}`}
                onClick={() => setFilter("keep")}
              >
                {t("worktrees.filter_keep", { count: keepCount })}
              </button>
            </div>
            <div className="confirm">
              {selectedItems.length > 0 && (
                <button
                  className="btn-clean"
                  disabled={progress != null}
                  onClick={() => setConfirming(true)}
                >
                  {selectedFolders.length > 0
                    ? t("worktrees.remove_selected", {
                        count: selectedFolders.length,
                        size: formatBytes(selectedBytes),
                      })
                    : t("worktrees.clear_stale_records", { count: selectedRecords })}
                </button>
              )}
            </div>
          </div>

          {report.repos.length === 0 && (
            <div className="empty-state">
              <p>{t("worktrees.empty")}</p>
            </div>
          )}

          {report.repos.map((repo) => {
            const shown = visible(repo.items);
            if (shown.length === 0) return null;
            return (
              <section key={repo.common_dir || repo.repo}>
                <h2 className="section-title">
                  {repo.common_dir ? baseName(repo.repo) : repo.repo}{" "}
                  <span className="count">{formatNumber(repo.items.length)}</span>
                </h2>
                {repo.common_dir && (
                  <p className="view-sub wt-repo-sub">
                    <code>{repo.repo}</code>
                    {repo.base && <> · {t("worktrees.compared_with", { base: repo.base })}</>} ·{" "}
                    {formatBytes(repo.total_bytes)}
                  </p>
                )}
                <div className="findings">
                  {shown.map((i) => (
                    <label
                      key={i.path}
                      className={`model-row wt-row ${i.verdict === "keep" ? "is-locked" : ""}`}
                    >
                      <input
                        type="checkbox"
                        checked={selected.has(i.path)}
                        disabled={i.verdict === "keep" || progress != null}
                        onChange={() => toggle(i)}
                        title={i.verdict === "keep" ? t("worktrees.keep_tooltip") : undefined}
                      />
                      <div className="model-main">
                        <div className="finding-title">
                          <span className="finding-name">{i.name}</span>
                          <span className={`badge safety-${i.safety}`}>{i.summary}</span>
                          {i.owner && <span className="badge cat-dev_cache">{i.owner}</span>}
                        </div>
                        <span className="model-meta">
                          {i.verdict === "record"
                            ? t("worktrees.meta_folder_deleted")
                            : i.branch
                              ? t("worktrees.meta_branch", { branch: i.branch })
                              : i.head
                                ? t("worktrees.meta_detached_head", { head: i.head })
                                : t("worktrees.meta_no_commit")}
                          {i.last_commit_days != null &&
                            ` · ${t("worktrees.meta_last_commit", {
                              age: ageLabel(i.last_commit_days),
                            })}`}
                          {i.last_commit_subject && `: ${i.last_commit_subject}`}
                          {i.modified_days != null &&
                            ` · ${t("worktrees.meta_files_changed", {
                              age: ageLabel(i.modified_days),
                            })}`}
                        </span>
                        <code className="finding-path">{i.path}</code>
                        <p className="wt-explain">{withCode(i.explanation)}</p>
                        {i.reasons.length > 0 && (
                          <ul className="wt-reasons">
                            {i.reasons.map((r) => (
                              <li key={r}>{withCode(r)}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                      <div className="finding-size">
                        <span className="size">
                          {i.verdict === "record" ? "—" : formatBytes(i.size_bytes)}
                        </span>
                      </div>
                      {i.verdict !== "record" && (
                        <button
                          className="btn-ghost sm"
                          onClick={(e) => {
                            e.preventDefault();
                            invoke("reveal_path", { path: i.path }).catch((err) =>
                              setError(String(err))
                            );
                          }}
                        >
                          {t("worktrees.show")}
                        </button>
                      )}
                    </label>
                  ))}
                </div>
              </section>
            );
          })}

          <p className="footnote">{t("worktrees.footnote")}</p>
        </>
      )}
    </>
  );
}
