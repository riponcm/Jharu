import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useTranslation } from "react-i18next";
import { formatBytes, formatNumber } from "../format";
import { PLATFORM_CONTEXT, translateBackendText } from "../i18n";
import type { Reason, Safety } from "../types";
import "../styles/dupes.css";

type Kind = "files" | "model" | "package";
type Filter = "all" | "tools" | "files";

interface RootInfo {
  path: string;
  label: string;
}

interface DupeCopy {
  path: string;
  link_paths: string[];
  size_bytes: number;
  modified_days: number | null;
  place: string;
  safety: Safety;
  reasons: Reason[];
  removable: boolean;
  reclaim_bytes: number;
  preselect: boolean;
  keep: boolean;
  keep_note: string | null;
}

interface DupeGroup {
  hash: string;
  name: string;
  kind: Kind;
  size_bytes: number;
  copies: DupeCopy[];
  wasted_bytes: number;
}

interface HardLinkSet {
  name: string;
  size_bytes: number;
  paths: string[];
  shared_bytes: number;
  /** APFS clones (macOS) rather than hard links. */
  clones: boolean;
}

interface DupeReport {
  groups: DupeGroup[];
  hard_links: HardLinkSet[];
  hard_link_bytes: number;
  wasted_bytes: number;
  safe_bytes: number;
  files_seen: number;
  online_only_skipped: number;
  unreadable_count: number;
  unreadable: string[];
  min_bytes: number;
  roots: string[];
  caches: string[];
  cancelled: boolean;
  seconds: number;
}

interface RemoveOutcome {
  freed_bytes: number;
  removed: string[];
  skipped: string[];
  errors: string[];
  cancelled: boolean;
}

interface Progress {
  phase: string;
  done: number;
  total: number;
  current: string;
}

const PAGE = 60;

const MIN_SIZES: { label: string; bytes: number }[] = [
  { label: "64 KB", bytes: 64 << 10 },
  { label: "256 KB", bytes: 256 << 10 },
  { label: "1 MB", bytes: 1 << 20 },
  { label: "10 MB", bytes: 10 << 20 },
  { label: "100 MB", bytes: 100 << 20 },
];

function progressFraction(p: Progress): number | null {
  if (p.phase === "listing" || p.total === 0) return null;
  return Math.min(1, p.done / p.total);
}

export default function Duplicates({ onRecovered }: { onRecovered: (bytes: number) => void }) {
  const { t, i18n } = useTranslation();
  const [roots, setRoots] = useState<RootInfo[]>([]);
  const [adding, setAdding] = useState("");
  const [minBytes, setMinBytes] = useState(1 << 20);
  const [includeCaches, setIncludeCaches] = useState(true);

  const [report, setReport] = useState<DupeReport | null>(null);
  const [scanning, setScanning] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<RemoveOutcome | null>(null);

  const [filter, setFilter] = useState<Filter>("all");
  const [shown, setShown] = useState(PAGE);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [keepOverride, setKeepOverride] = useState<Record<string, string>>({});
  const [confirming, setConfirming] = useState(false);
  const activeToken = useRef<string | null>(null);

  const busy = scanning || removing;

  useEffect(() => {
    invoke<RootInfo[]>("dupes_default_roots").then(setRoots).catch((e) => setError(String(e)));
    let unlisten: UnlistenFn | undefined;
    listen<Progress & { token: string }>("dupes-progress", (event) => {
      if (event.payload.token !== activeToken.current) return;
      setProgress(event.payload);
    }).then((u) => (unlisten = u));
    return () => unlisten?.();
  }, []);

  const addFolder = async () => {
    const text = adding.trim();
    if (!text) return;
    try {
      const info = await invoke<RootInfo>("dupes_check_folder", { path: text });
      setRoots((prev) =>
        prev.some((r) => r.path.toLowerCase() === info.path.toLowerCase()) ? prev : [...prev, info]
      );
      setAdding("");
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  };

  const keeperOf = (g: DupeGroup): DupeCopy =>
    g.copies.find((c) => c.path === keepOverride[g.hash]) ?? g.copies.find((c) => c.keep) ?? g.copies[0];

  const scan = async () => {
    const token = `dupes:${Math.random()}`;
    activeToken.current = token;
    setScanning(true);
    setError(null);
    setOutcome(null);
    setProgress({ phase: "listing", done: 0, total: 0, current: "" });
    try {
      const r = await invoke<DupeReport>("dupes_scan", {
        request: { roots: roots.map((x) => x.path), min_bytes: minBytes, include_caches: includeCaches },
        token,
      });
      setReport(r);
      setShown(PAGE);
      setKeepOverride({});
      setSelected(new Set(r.groups.flatMap((g) => g.copies.filter((c) => c.preselect).map((c) => c.path))));
    } catch (e) {
      setError(String(e));
    } finally {
      activeToken.current = null;
      setScanning(false);
      setProgress(null);
    }
  };

  const cancel = () => {
    if (activeToken.current) invoke("dupes_cancel", { token: activeToken.current }).catch(() => {});
  };

  const toggle = (c: DupeCopy) => {
    if (!c.removable) return;
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(c.path)) next.delete(c.path);
      else next.add(c.path);
      return next;
    });
  };

  const chooseKeeper = (g: DupeGroup, c: DupeCopy) => {
    setKeepOverride((prev) => ({ ...prev, [g.hash]: c.path }));
    // The copy that is kept can never also be removed.
    setSelected((prev) => {
      if (!prev.has(c.path)) return prev;
      const next = new Set(prev);
      next.delete(c.path);
      return next;
    });
  };

  const selectGroup = (g: DupeGroup) => {
    const keeper = keeperOf(g);
    setSelected((prev) => {
      const next = new Set(prev);
      g.copies.filter((c) => c.path !== keeper.path && c.removable).forEach((c) => next.add(c.path));
      return next;
    });
  };

  const groups = report?.groups ?? [];
  const visible = useMemo(
    () =>
      groups.filter((g) =>
        filter === "all" ? true : filter === "tools" ? g.kind !== "files" : g.kind === "files"
      ),
    [groups, filter]
  );

  // What a removal would do: per group, the ticked copies other than the one kept.
  const plan = useMemo(() => {
    return groups
      .map((g) => {
        const keeper = g.copies.find((c) => c.path === keepOverride[g.hash]) ?? g.copies.find((c) => c.keep) ?? g.copies[0];
        const remove = g.copies.filter((c) => c.path !== keeper.path && c.removable && selected.has(c.path));
        return { g, keeper, remove };
      })
      .filter((x) => x.remove.length > 0);
  }, [groups, keepOverride, selected]);

  const planCopies = plan.flatMap((x) => x.remove);
  const planBytes = planCopies.reduce((a, c) => a + c.reclaim_bytes, 0);
  const planRisky = planCopies.filter((c) => c.safety === "risky").length;
  const planCaution = planCopies.filter((c) => c.safety === "caution").length;

  const selectAllSafe = () =>
    setSelected(
      new Set(
        groups.flatMap((g) => {
          const keeper = keeperOf(g);
          return g.copies
            .filter((c) => c.path !== keeper.path && c.removable && c.safety === "safe")
            .map((c) => c.path);
        })
      )
    );

  const removeSelected = async () => {
    setConfirming(false);
    setOutcome(null);
    const token = `dupes-rm:${Math.random()}`;
    activeToken.current = token;
    setRemoving(true);
    setProgress({ phase: "removing", done: 0, total: planCopies.length, current: "" });
    try {
      const result = await invoke<RemoveOutcome>("dupes_remove", {
        groups: plan.map(({ g, keeper, remove }) => ({
          hash: g.hash,
          size_bytes: g.size_bytes,
          keep: [keeper.path, ...keeper.link_paths],
          remove: remove.map((c) => ({ paths: [c.path, ...c.link_paths], expected: c.safety })),
        })),
        token,
      });
      setOutcome(result);
      if (result.errors.length) setError(result.errors.join("; "));
      onRecovered(result.freed_bytes);
      // Take what was moved out of the report instead of rescanning for minutes.
      const gone = new Set(result.removed);
      setReport((prev) => {
        if (!prev) return prev;
        const next = prev.groups
          .map((g) => ({ ...g, copies: g.copies.filter((c) => !gone.has(c.path)) }))
          .filter((g) => g.copies.length >= 2)
          .map((g) => {
            const kept = g.copies.find((c) => c.keep) ?? g.copies[0];
            return { ...g, wasted_bytes: g.copies.filter((c) => c !== kept && c.removable).reduce((a, c) => a + c.reclaim_bytes, 0) };
          });
        const safe = next.reduce(
          (a, g) => a + g.copies.filter((c) => !c.keep && c.removable && c.safety === "safe").reduce((b, c) => b + c.reclaim_bytes, 0),
          0
        );
        return { ...prev, groups: next, wasted_bytes: next.reduce((a, g) => a + g.wasted_bytes, 0), safe_bytes: safe };
      });
      setSelected(new Set());
    } catch (e) {
      setError(String(e));
    } finally {
      activeToken.current = null;
      setRemoving(false);
      setProgress(null);
    }
  };

  const fraction = progress ? progressFraction(progress) : null;
  const toolGroups = groups.filter((g) => g.kind !== "files").length;

  const fmtOneDecimal = (value: number) =>
    new Intl.NumberFormat(i18n.resolvedLanguage || i18n.language || "en", {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    }).format(value);

  const ageLabel = (days: number | null): string => {
    if (days == null) return t("duplicates.age.unknown");
    if (days < 1) return t("duplicates.age.today");
    if (days < 30) return t("duplicates.age.days", { count: days });
    if (days < 365) return t("duplicates.age.months", { count: Math.round(days / 30) });
    return t("duplicates.age.years", { years: fmtOneDecimal(days / 365) });
  };

  const phaseText = (p: Progress): string => {
    switch (p.phase) {
      case "listing":
        return t("duplicates.phase.listing", { done: formatNumber(p.done) });
      case "checking":
        return t("duplicates.phase.checking", { done: formatNumber(p.done), total: formatNumber(p.total) });
      case "comparing":
        return t("duplicates.phase.comparing", { total: formatNumber(p.total), done: formatNumber(p.done) });
      case "hashing":
        return t("duplicates.phase.hashing", { done: formatBytes(p.done), total: formatBytes(p.total) });
      case "removing":
        return t("duplicates.phase.removing", {
          context: PLATFORM_CONTEXT,
          done: formatNumber(Math.min(p.done, p.total)),
          total: formatNumber(p.total),
        });
      default:
        return t("duplicates.phase.working");
    }
  };

  return (
    <>
      {confirming && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={() => setConfirming(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="modal-title">
              {t("duplicates.modal.title", { context: PLATFORM_CONTEXT, count: planCopies.length })}
            </h3>
            <p className="modal-body">{t("duplicates.modal.body")}</p>
            {(planCaution > 0 || planRisky > 0) && (
              <p className="modal-warn">
                {planCaution > 0 && t("duplicates.modal.warn_caution", { count: planCaution })}
                {planCaution > 0 && planRisky > 0 ? " " : ""}
                {planRisky > 0 && t("duplicates.modal.warn_risky", { count: planRisky })}
              </p>
            )}
            <div className="modal-items">
              {planCopies.slice(0, 4).map((c) => (
                <code key={c.path} className="modal-item">{c.path}</code>
              ))}
              {planCopies.length > 4 && (
                <span className="modal-more">
                  {t("duplicates.modal.more", { count: planCopies.length - 4 })}
                </span>
              )}
            </div>
            <div className="modal-total">
              <span>{t("duplicates.modal.space_reclaimed")}</span>
              <strong>{formatBytes(planBytes)}</strong>
            </div>
            <p className="modal-foot">
              {t("duplicates.modal.foot", { context: PLATFORM_CONTEXT })}
            </p>
            <div className="modal-actions">
              <button className="btn" onClick={() => setConfirming(false)}>
                {t("duplicates.modal.cancel")}
              </button>
              <button className="btn-danger" onClick={removeSelected}>
                {t("duplicates.modal.confirm", { context: PLATFORM_CONTEXT })}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="view-head">
        <div>
          <h2 className="view-title">{t("duplicates.title")}</h2>
          <p className="view-sub">{t("duplicates.sub")}</p>
        </div>
        <button className="btn" onClick={scan} disabled={busy || roots.length + (includeCaches ? 1 : 0) === 0}>
          {scanning
            ? t("duplicates.scanning")
            : report
              ? t("duplicates.scan_again")
              : t("duplicates.find_duplicates")}
        </button>
      </div>

      {error && (
        <div className="banner-error">
          <span>{error}</span>
          <button className="btn-ghost" onClick={() => setError(null)}>{t("duplicates.dismiss")}</button>
        </div>
      )}

      <section className="dupes-setup">
        <div>
          <h3>{t("duplicates.folders_heading")}</h3>
          <div className="dupes-roots" style={{ marginTop: 8 }}>
            {roots.length === 0 && <span className="model-meta">{t("duplicates.no_folders")}</span>}
            {roots.map((r) => (
              <span key={r.path} className="dupes-chip" title={r.path}>
                {r.label}
                <code>{r.path}</code>
                <button
                  aria-label={t("duplicates.remove_folder_aria", { label: r.label })}
                  disabled={busy}
                  onClick={() => setRoots((prev) => prev.filter((x) => x.path !== r.path))}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        </div>
        <div className="dupes-add">
          <input
            type="text"
            value={adding}
            placeholder={t("duplicates.add_placeholder", { context: PLATFORM_CONTEXT })}
            onChange={(e) => setAdding(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && addFolder()}
            disabled={busy}
          />
          <button className="btn" onClick={addFolder} disabled={busy || !adding.trim()}>
            {t("duplicates.add_folder")}
          </button>
        </div>
        <div className="dupes-options">
          <label>
            {t("duplicates.ignore_smaller")}
            <select value={minBytes} onChange={(e) => setMinBytes(Number(e.target.value))} disabled={busy}>
              {MIN_SIZES.map((m) => (
                <option key={m.bytes} value={m.bytes}>{m.label}</option>
              ))}
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={includeCaches}
              onChange={(e) => setIncludeCaches(e.target.checked)}
              disabled={busy}
            />
            {t("duplicates.include_caches")}
          </label>
        </div>
      </section>

      {progress && (
        <div className="banner-info dupes-progress">
          <div className="meter-head">
            <span>{phaseText(progress)}</span>
          </div>
          <div className="meter-track">
            <div
              className="meter-fill"
              style={{
                width: `${fraction == null ? 8 : Math.max(3, fraction * 100)}%`,
                background: "var(--accent)",
              }}
            />
          </div>
          <div className="dupes-progress-actions">
            <span className="model-meta">
              {progress.current ? progress.current : t("duplicates.progress_readonly")}
            </span>
            <button className="btn" onClick={cancel}>{t("duplicates.cancel")}</button>
          </div>
        </div>
      )}

      {outcome && !progress && (
        <div className="banner-info">
          {outcome.cancelled && <>{t("duplicates.outcome.stopped")} </>}
          {outcome.removed.length > 0 ? (
            <>
              {t("duplicates.outcome.moved", {
                context: PLATFORM_CONTEXT,
                count: outcome.removed.length,
                size: formatBytes(outcome.freed_bytes),
              })}{" "}
            </>
          ) : (
            !outcome.cancelled && <>{t("duplicates.outcome.nothing_moved")} </>
          )}
          {outcome.skipped.length > 0 && (
            <>
              {t("duplicates.outcome.left_alone", { count: outcome.skipped.length })}
              <ul className="wt-reasons">
                {outcome.skipped.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      {scanning && !report && (
        <div className="empty-state">
          <div className="spinner" />
          <p>{t("duplicates.scanning_empty")}</p>
        </div>
      )}

      {report && (
        <>
          {report.cancelled && (
            <div className="banner-info">{t("duplicates.scan_cancelled")}</div>
          )}

          <section className="metrics">
            <div className="metric accent">
              <span className="metric-label">{t("duplicates.metrics.wasted")}</span>
              <span className="metric-value">{formatBytes(report.wasted_bytes)}</span>
            </div>
            <div className="metric">
              <span className="metric-label">{t("duplicates.metrics.safe")}</span>
              <span className="metric-value">{formatBytes(report.safe_bytes)}</span>
            </div>
            <div className="metric">
              <span className="metric-label">{t("duplicates.metrics.sets")}</span>
              <span className="metric-value">{formatNumber(groups.length)}</span>
            </div>
            <div className="metric">
              <span className="metric-label">{t("duplicates.metrics.shared")}</span>
              <span className="metric-value">{formatBytes(report.hard_link_bytes)}</span>
            </div>
          </section>

          {!report.cancelled && (
            <p className="footnote left">
              {t("duplicates.summary.looked_at", {
                files: formatNumber(report.files_seen),
                minSize: MIN_SIZES.find((m) => m.bytes === report.min_bytes)?.label ?? formatBytes(report.min_bytes),
                seconds: fmtOneDecimal(report.seconds),
              })}
              {report.caches.length > 0 && (
                <> {t("duplicates.summary.caches", { caches: report.caches.join(", ") })}</>
              )}
              {report.online_only_skipped > 0 && (
                <> {t("duplicates.summary.online_only", { count: report.online_only_skipped })}</>
              )}
              {report.unreadable_count > 0 && (
                <span title={report.unreadable.join("\n")}>
                  {" "}{t("duplicates.summary.unreadable", { count: report.unreadable_count })}
                </span>
              )}
            </p>
          )}

          <div className="banner-info">
            {t("duplicates.info_banner", { context: PLATFORM_CONTEXT })}
          </div>

          {report.hard_links.length > 0 && (
            <details className="dupes-shared">
              <summary>
                {t(
                  report.hard_links.some((h) => h.clones)
                    ? "duplicates.shared.summary_clones"
                    : "duplicates.shared.summary_hardlinks",
                  {
                    count: report.hard_links.length,
                    size: formatBytes(report.hard_link_bytes),
                  },
                )}
              </summary>
              {report.hard_links.slice(0, 50).map((h) => (
                <div key={h.paths[0]} className="dupes-shared-set">
                  <strong>
                    {t(
                      h.clones ? "duplicates.shared.item_clones" : "duplicates.shared.item_names",
                      {
                        name: h.name,
                        size: formatBytes(h.size_bytes),
                        count: h.paths.length,
                      },
                    )}
                  </strong>
                  {h.paths.map((p) => (
                    <code key={p}>{p}</code>
                  ))}
                </div>
              ))}
            </details>
          )}

          <div className="filter-row">
            <div className="filter-tabs">
              <button
                className={`filter-tab ${filter === "all" ? "is-active" : ""}`}
                onClick={() => { setFilter("all"); setShown(PAGE); }}
              >
                {t("duplicates.filters.all", { count: groups.length })}
              </button>
              <button
                className={`filter-tab ${filter === "tools" ? "is-active" : ""}`}
                onClick={() => { setFilter("tools"); setShown(PAGE); }}
              >
                {t("duplicates.filters.tools", { count: toolGroups })}
              </button>
              <button
                className={`filter-tab ${filter === "files" ? "is-active" : ""}`}
                onClick={() => { setFilter("files"); setShown(PAGE); }}
              >
                {t("duplicates.filters.files", { count: groups.length - toolGroups })}
              </button>
            </div>
            <div className="confirm">
              <button className="btn-ghost sm" onClick={selectAllSafe} disabled={busy}>
                {t("duplicates.select_all_safe")}
              </button>
              <button className="btn-ghost sm" onClick={() => setSelected(new Set())} disabled={busy || selected.size === 0}>
                {t("duplicates.clear_selection")}
              </button>
              {planCopies.length > 0 && (
                <button className="btn-clean" disabled={busy} onClick={() => setConfirming(true)}>
                  {t("duplicates.move_btn", {
                    context: PLATFORM_CONTEXT,
                    count: planCopies.length,
                    size: formatBytes(planBytes),
                  })}
                </button>
              )}
            </div>
          </div>

          {groups.length === 0 && !report.cancelled && (
            <div className="empty-state">
              <p>{t("duplicates.empty")}</p>
            </div>
          )}

          {visible.slice(0, shown).map((g) => {
            const keeper = keeperOf(g);
            return (
              <section key={g.hash} className="dupes-group">
                <div className="dupes-group-head">
                  <div className="dupes-group-title">
                    <div className="finding-title">
                      <span className="finding-name" title={g.name}>{g.name}</span>
                      <span className={`badge cat-${g.kind === "files" ? "app_data" : "ml_models"}`}>
                        {t(`duplicates.kind.${g.kind}`)}
                      </span>
                    </div>
                    <span className="model-meta">
                      {t("duplicates.copies_each", { count: g.copies.length, size: formatBytes(g.size_bytes) })}
                    </span>
                  </div>
                  <div className="dupes-group-side">
                    <span className="size">{formatBytes(g.wasted_bytes)}</span>
                    <button className="btn-ghost sm" disabled={busy} onClick={() => selectGroup(g)}>
                      {t("duplicates.select_duplicates")}
                    </button>
                  </div>
                </div>
                {g.copies.map((c) => {
                  const isKeeper = c.path === keeper.path;
                  return (
                    <div key={c.path} className={`dupes-copy ${isKeeper ? "is-kept" : ""}`}>
                      <div className="dupes-pick">
                        <label>
                          <input
                            type="radio"
                            name={`keep-${g.hash}`}
                            checked={isKeeper}
                            disabled={busy}
                            onChange={() => chooseKeeper(g, c)}
                          />
                          {t("duplicates.keep")}
                        </label>
                        <label className={isKeeper || !c.removable ? "is-off" : ""}>
                          <input
                            type="checkbox"
                            checked={!isKeeper && c.removable && selected.has(c.path)}
                            disabled={busy || isKeeper || !c.removable}
                            onChange={() => toggle(c)}
                            title={c.removable ? undefined : t("duplicates.not_removable_title")}
                          />
                          {t("duplicates.remove")}
                        </label>
                      </div>
                      <div className="dupes-copy-main">
                        <div className="finding-title">
                          <span className="finding-name">{c.place}</span>
                          <span className={`badge safety-${c.safety}`}>{t(`duplicates.safety.${c.safety}`)}</span>
                          {isKeeper && <span className="badge cat-dev_cache">{t("duplicates.kept_badge")}</span>}
                        </div>
                        <code className="finding-path">{c.path}</code>
                        <span className="model-meta">{ageLabel(c.modified_days)}</span>
                        {c.link_paths.length > 0 && (
                          <span className="dupes-links">
                            {t("duplicates.also_at", { paths: c.link_paths.join(" · ") })}
                          </span>
                        )}
                        {isKeeper && c.keep_note && c.keep && !keepOverride[g.hash] && (
                          <p className="dupes-keep-note">{c.keep_note}</p>
                        )}
                        <ul className="safety-reasons">
                          {c.reasons.map((r) => (
                            <li key={r.text} className={`reason-${r.level}`}>
                              <span className="reason-mark" aria-hidden>
                                {r.level === "ok" ? "✓" : r.level === "warn" ? "!" : "✕"}
                              </span>
                              {translateBackendText(r.text)}
                            </li>
                          ))}
                        </ul>
                      </div>
                      <button
                        className="btn-ghost sm"
                        onClick={() => invoke("reveal_path", { path: c.path }).catch((err) => setError(String(err)))}
                      >
                        {t("duplicates.show")}
                      </button>
                    </div>
                  );
                })}
              </section>
            );
          })}

          {visible.length > shown && (
            <div className="dupes-more">
              <button className="btn" onClick={() => setShown((n) => n + PAGE)}>
                {t("duplicates.show_more", { count: visible.length - shown })}
              </button>
            </div>
          )}

          <p className="footnote">{t("duplicates.footnote")}</p>
        </>
      )}
    </>
  );
}
