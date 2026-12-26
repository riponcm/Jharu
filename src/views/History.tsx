import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { formatBytes } from "../format";
import { PLATFORM_CONTEXT, translateBackendText } from "../i18n";
import ConfirmClean from "../components/ConfirmClean";
import type { SpaceForecast } from "../components/ForecastNote";
import { verdictLabel } from "../components/deepVerdict";
import type { Verdict } from "../types";
import "../styles/history.css";

function withNodes(text: string, nodes: Record<string, ReactNode>): ReactNode[] {
  return text
    .split(/\0([a-zA-Z0-9_]+)\0/)
    .map((part, i) => (i % 2 === 1 ? <Fragment key={i}>{nodes[part]}</Fragment> : part));
}

interface SeriesPoint {
  ts: number;
  used: number;
}

interface DriveSeries {
  mount: string;
  total: number;
  used: number;
  free: number;
  removable: boolean;
  points: SeriesPoint[];
  forecast: SpaceForecast;
}

interface SnapshotInfo {
  ts: number;
  source: string;
  folders: number;
}

interface RootInfo {
  root: string;
  snapshots: SnapshotInfo[];
}

interface CleanedItem {
  name: string;
  path: string;
  bytes: number;
}

interface CleanRun {
  ts: number;
  trigger: "scheduled" | "manual" | "preview";
  freed_bytes: number;
  removed: CleanedItem[];
  skipped: string[];
  errors: string[];
}

interface Settings {
  check_hours: number;
  alerts_enabled: boolean;
  low_space_gb: number;
  clean_enabled: boolean;
  clean_every_days: number;
  clean_idle_days: number;
}

interface Overview {
  now: number;
  drives: DriveSeries[];
  roots: RootInfo[];
  runs: CleanRun[];
  settings: Settings;
  state: { last_check: number; last_clean: number };
  busy: boolean;
  retention_days: number;
}

interface FolderChange {
  path: string;
  label: string;
  old_bytes: number;
  new_bytes: number;
  delta: number;
  is_new: boolean;
  is_gone: boolean;
  covered: boolean;
}

interface DriveDelta {
  mount: string;
  total: number;
  used_from: number;
  used_to: number;
  free_from: number;
  free_to: number;
  free_delta: number;
}

interface Comparison {
  available: boolean;
  note: string | null;
  root: string | null;
  from_ts: number;
  to_ts: number;
  drives: DriveDelta[];
  grown: FolderChange[];
  shrunk: FolderChange[];
}

interface PathVerdict {
  exists: boolean;
  protected: boolean;
  hint: string;
  verdict: Verdict | null;
}

interface Progress {
  stage: string;
  done: number;
  total: number;
  current: string;
}

const GB = 1024 ** 3;
const GROWN_SHOWN = 12;
const SHRUNK_SHOWN = 8;
/// Ratings are fetched for this many of the biggest changes without asking.
const AUTO_VERDICTS = 5;

const fmtDate = (ts: number, locale: string) =>
  new Date(ts * 1000).toLocaleDateString(locale, { month: "short", day: "numeric" });
const fmtDateTime = (ts: number, locale: string) =>
  new Date(ts * 1000).toLocaleString(locale, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

const driveName = (mount: string) => mount.replace(/[\\/]+$/, "") || mount;
const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const signed = (n: number) => `${n < 0 ? "-" : "+"}${formatBytes(Math.abs(n))}`;

function historyVerdictLabel(v: Verdict, t: TFunction): string {
  if (v.basis === "unknown") return t("history.verdict_unknown");
  return verdictLabel(v.safety, t);
}

function stageLabel(stage: string, t: TFunction): string {
  switch (stage) {
    case "Measuring folders":
      return t("history.stages.measuring");
    case "Looking at your caches":
      return t("history.stages.looking");
    case "Cleaning safe caches":
      return t("history.stages.cleaning");
    default:
      return stage;
  }
}

/// "C: lost 18 GB of free space since Oct 22: +12 GB Screen recordings, +6 GB editor\target"
function headlines(c: Comparison, t: TFunction, locale: string): string[] {
  const top = c.grown.filter((g) => !g.covered).slice(0, 3);
  const root = c.root ? norm(c.root) : "";
  const out: string[] = [];
  const since = fmtDate(c.from_ts, locale);
  for (const d of c.drives) {
    if (Math.abs(d.free_delta) < GB) continue;
    const lost = d.free_delta < 0;
    const drive = driveName(d.mount);
    const size = formatBytes(Math.abs(d.free_delta));
    // The folders explain the drive that holds the scanned root.
    const holdsRoot = root.startsWith(norm(d.mount));
    if (lost && holdsRoot && top.length > 0) {
      out.push(
        t("history.headline_lost_detail", {
          drive,
          size,
          since,
          details: top.map((g) => `${signed(g.delta)} ${g.label}`).join(", "),
        })
      );
    } else if (lost) {
      out.push(t("history.headline_lost", { drive, size, since }));
    } else {
      out.push(t("history.headline_gained", { drive, size, since }));
    }
  }
  return out;
}

function Spark({ points, total }: { points: SeriesPoint[]; total: number }) {
  const { t } = useTranslation();
  const W = 320;
  const H = 56;
  if (points.length < 2) {
    return <p className="hs-note">{t("history.spark_one_reading")}</p>;
  }
  const t0 = points[0].ts;
  const span = Math.max(1, points[points.length - 1].ts - t0);
  const values = points.map((p) => p.used);
  const lo = Math.min(...values);
  const hi = Math.max(...values, lo + 1);
  const pad = (hi - lo) * 0.15 || total * 0.01;
  const y = (v: number) => H - 4 - ((v - (lo - pad)) / (hi + pad - (lo - pad))) * (H - 8);
  const line = points.map((p) => `${(((p.ts - t0) / span) * (W - 8) + 4).toFixed(1)},${y(p.used).toFixed(1)}`).join(" ");
  return (
    <svg
      className="hs-spark"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={t("history.spark_aria", {
        count: points.length,
        from: formatBytes(values[0]),
        to: formatBytes(values[values.length - 1]),
      })}
    >
      <polyline points={line} fill="none" stroke="var(--c-user)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

function Reasons({ v }: { v: Verdict }) {
  return (
    <ul className="safety-reasons deep-why">
      {v.what && <li className="deep-what">{translateBackendText(v.what)}</li>}
      {v.reasons.map((r) => (
        <li key={r.text} className={`reason-${r.level}`}>
          <span className="reason-mark" aria-hidden>
            {r.level === "ok" ? "✓" : r.level === "warn" ? "!" : "✕"}
          </span>
          {translateBackendText(r.text)}
        </li>
      ))}
    </ul>
  );
}

export default function History({ onRecovered }: { onRecovered: (bytes: number) => void }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage || i18n.language || "en";
  const [overview, setOverview] = useState<Overview | null>(null);
  const [compare, setCompare] = useState<Comparison | null>(null);
  const [root, setRoot] = useState<string | null>(null);
  const [from, setFrom] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [taking, setTaking] = useState(false);
  const [showShrunk, setShowShrunk] = useState(false);
  const [showCovered, setShowCovered] = useState(false);
  const [verdicts, setVerdicts] = useState<Record<string, PathVerdict | "loading" | "error">>({});
  const [draft, setDraft] = useState<Settings | null>(null);
  const [savedNote, setSavedNote] = useState<"on" | "off" | null>(null);
  const [preview, setPreview] = useState<CleanRun | null>(null);
  const [working, setWorking] = useState<"preview" | "run" | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [lastRun, setLastRun] = useState<CleanRun | null>(null);
  const rootRef = useRef<string | null>(null);
  const fromRef = useRef<number | null>(null);
  rootRef.current = root;
  fromRef.current = from;

  const loadCompare = useCallback(async (r: string | null, f: number | null) => {
    try {
      setCompare(await invoke<Comparison>("history_compare", { root: r, fromTs: f }));
    } catch (e) {
      setError(String(e));
    }
  }, []);

  const refresh = useCallback(async () => {
    try {
      const o = await invoke<Overview>("history_overview");
      setOverview(o);
      setDraft((d) => d ?? o.settings);
      await loadCompare(rootRef.current, fromRef.current);
    } catch (e) {
      setError(String(e));
    }
  }, [loadCompare]);

  useEffect(() => {
    refresh();
    const unlistens: Promise<UnlistenFn>[] = [
      listen<Progress>("history-progress", (e) => {
        const p = e.payload;
        // The last event of a job has everything done: nothing left to show.
        setProgress(!p.stage || (p.total > 0 && p.done >= p.total) ? null : p);
      }),
      listen("history-snapshot", () => {
        setProgress(null);
        refresh();
      }),
    ];
    return () => {
      unlistens.forEach((u) => u.then((f) => f()));
    };
  }, [refresh]);

  // The roots with snapshots, and which one and which baseline are shown.
  const roots = overview?.roots ?? [];
  const activeRoot = root ?? compare?.root ?? roots[0]?.root ?? null;
  const rootInfo = roots.find((r) => activeRoot && norm(r.root) === norm(activeRoot));
  const baselines = (rootInfo?.snapshots ?? []).slice(1);

  const chooseRoot = (r: string) => {
    setRoot(r);
    setFrom(null);
    loadCompare(r, null);
  };
  const chooseFrom = (value: string) => {
    const f = value === "auto" ? null : Number(value);
    setFrom(f);
    loadCompare(activeRoot, f);
  };

  // Ratings for the biggest changes, one after another, so that "what grew"
  // arrives with "is it safe to remove".
  const askVerdict = useCallback(async (path: string) => {
    setVerdicts((v) => (v[path] ? v : { ...v, [path]: "loading" }));
    try {
      const r = await invoke<PathVerdict>("history_verdict", { path });
      setVerdicts((v) => ({ ...v, [path]: r }));
    } catch {
      setVerdicts((v) => ({ ...v, [path]: "error" }));
    }
  }, []);

  useEffect(() => {
    if (!compare?.available) return;
    let live = true;
    (async () => {
      for (const g of compare.grown.filter((x) => !x.covered && !x.is_gone).slice(0, AUTO_VERDICTS)) {
        if (!live) return;
        await askVerdict(g.path);
      }
    })();
    return () => {
      live = false;
    };
  }, [compare, askVerdict]);

  const takeSnapshot = async () => {
    setTaking(true);
    setError(null);
    setProgress({ stage: "Measuring folders", done: 0, total: 0, current: "" });
    try {
      await invoke<number>("history_snapshot_now", { root: null });
      await refresh();
    } catch (e) {
      const msg = String(e);
      if (msg !== "Cancelled.") setError(msg);
    } finally {
      setTaking(false);
      setProgress(null);
    }
  };

  const grown = useMemo(() => {
    const all = compare?.grown ?? [];
    return (showCovered ? all : all.filter((g) => !g.covered)).slice(0, GROWN_SHOWN);
  }, [compare, showCovered]);
  const shrunk = useMemo(() => {
    const all = compare?.shrunk ?? [];
    return (showCovered ? all : all.filter((g) => !g.covered)).slice(0, SHRUNK_SHOWN);
  }, [compare, showCovered]);
  const coveredCount = (compare?.grown ?? []).filter((g) => g.covered).length + (compare?.shrunk ?? []).filter((g) => g.covered).length;
  const maxDelta = Math.max(1, ...grown.map((g) => g.delta));

  // ---- settings and scheduled cleaning

  const dirty = overview && draft && JSON.stringify(overview.settings) !== JSON.stringify(draft);
  const patch = (p: Partial<Settings>) => {
    setSavedNote(null);
    setDraft((d) => (d ? { ...d, ...p } : d));
  };
  const save = async () => {
    if (!draft) return;
    try {
      const s = await invoke<Settings>("autocare_set", { settings: draft });
      setDraft(s);
      setSavedNote(s.clean_enabled ? "on" : "off");
      await refresh();
    } catch (e) {
      setError(String(e));
    }
  };

  const runPreview = async () => {
    setWorking("preview");
    setPreview(null);
    setLastRun(null);
    setError(null);
    setProgress({ stage: "Looking at your caches", done: 0, total: 0, current: "" });
    try {
      // The settings on screen are used as they are, without saving them.
      setPreview(await invoke<CleanRun>("autocare_preview", { settings: draft }));
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setWorking(null);
      setProgress(null);
    }
  };

  const runNow = async () => {
    setConfirming(false);
    setWorking("run");
    setError(null);
    setProgress({ stage: "Cleaning safe caches", done: 0, total: 0, current: "" });
    try {
      // Only what the confirmation listed.
      const r = await invoke<CleanRun>("autocare_run_now", { paths: preview?.removed.map((i) => i.path) ?? [], settings: draft });
      setLastRun(r);
      setPreview(null);
      onRecovered(r.freed_bytes);
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setWorking(null);
      setProgress(null);
    }
  };

  const cancel = () => invoke("history_cancel").catch(() => {});
  const reveal = (path: string) => invoke("reveal_path", { path }).catch((e) => setError(String(e)));

  const busyWork = taking || working != null;
  const total = overview?.roots.reduce((n, r) => n + r.snapshots.length, 0) ?? 0;
  const compareHeadlines = compare?.available ? headlines(compare, t, locale) : [];

  return (
    <>
      {confirming && preview && (
        <ConfirmClean
          request={{
            kind: "cache",
            title: t("history.confirm_clean_title", { count: preview.removed.length }),
            items: preview.removed.map((i) => i.path),
            bytes: preview.freed_bytes,
          }}
          busy={working === "run"}
          onConfirm={runNow}
          onCancel={() => setConfirming(false)}
        />
      )}

      <div className="view-head">
        <div>
          <h2 className="view-title">{t("history.title")}</h2>
          <p className="view-sub">{t("history.sub")}</p>
        </div>
        {taking ? (
          <button className="btn" onClick={cancel}>{t("history.cancel")}</button>
        ) : (
          <button className="btn" onClick={takeSnapshot} disabled={busyWork}>
            {t("history.take_snapshot")}
          </button>
        )}
      </div>

      {error && (
        <div className="banner-error">
          <span>{error}</span>
          <button className="btn-ghost" onClick={() => setError(null)}>
            {t("history.dismiss")}
          </button>
        </div>
      )}

      {progress && (
        <div className="banner-info hs-progress">
          <div className="meter-head">
            <span>
              {stageLabel(progress.stage, t)}
              {progress.current && ` · ${progress.current}`}
            </span>
            {progress.total > 0 && (
              <span className="meter-value">
                {t("history.progress_of", {
                  done: Math.min(progress.done, progress.total),
                  total: progress.total,
                })}
              </span>
            )}
          </div>
          <div className="meter-track">
            <div
              className="meter-fill"
              style={{
                width: `${progress.total > 0 ? Math.max(3, (progress.done / progress.total) * 100) : 12}%`,
                background: "var(--accent)",
              }}
            />
          </div>
          <div className="hs-progress-actions">
            <button className="btn-ghost sm" onClick={cancel}>{t("history.cancel")}</button>
          </div>
        </div>
      )}

      {!overview && !error && (
        <div className="empty-state">
          <div className="spinner" />
          <p>{t("history.reading_empty")}</p>
        </div>
      )}

      {overview && (
        <>
          <h2 className="section-title">{t("history.forecast_title")}</h2>
          {overview.drives.length === 0 && (
            <div className="empty-state">
              <p>{t("history.no_drive_readings")}</p>
            </div>
          )}
          <div className="hs-drives">
            {overview.drives.map((d) => (
              <div key={d.mount} className="hs-drive">
                <div className="hs-drive-head">
                  <span className="finding-name">{driveName(d.mount)}</span>
                  <span className="model-meta">
                    {t("history.drive_free_of", {
                      free: formatBytes(d.free),
                      total: formatBytes(d.total),
                    })}
                    {d.removable && t("history.removable_suffix")}
                  </span>
                </div>
                <Spark points={d.points} total={d.total} />
                <p className={`hs-forecast hs-trend-${d.forecast.trend}`}>{translateBackendText(d.forecast.summary)}</p>
              </div>
            ))}
          </div>
          <p className="footnote left">
            {t("history.forecast_footnote", { days: overview.retention_days })}
          </p>

          <h2 className="section-title">{t("history.what_grew_title")}</h2>
          {compare && !compare.available && (
            <div className="banner-info">
              {compare.note}
              {total === 0 && (
                <>
                  {" "}
                  <button className="btn-ghost sm" onClick={takeSnapshot} disabled={busyWork}>
                    {t("history.take_home_snapshot")}
                  </button>
                </>
              )}
            </div>
          )}

          {compare?.available && (
            <>
              <div className="hs-controls">
                {roots.length > 1 && (
                  <label>
                    {t("history.folder_label")}{" "}
                    <select value={activeRoot ?? ""} onChange={(e) => chooseRoot(e.target.value)}>
                      {roots.map((r) => (
                        <option key={r.root} value={r.root}>{r.root}</option>
                      ))}
                    </select>
                  </label>
                )}
                <label>
                  {t("history.compare_with", { date: fmtDateTime(compare.to_ts, locale) })}{" "}
                  <select value={from == null ? "auto" : String(from)} onChange={(e) => chooseFrom(e.target.value)}>
                    <option value="auto">
                      {t("history.about_week_earlier", { date: fmtDate(compare.from_ts, locale) })}
                    </option>
                    {baselines.map((s) => (
                      <option key={s.ts} value={s.ts}>{fmtDateTime(s.ts, locale)}</option>
                    ))}
                  </select>
                </label>
              </div>

              {compareHeadlines.map((h) => (
                <p key={h} className="hs-headline">{h}</p>
              ))}
              {compareHeadlines.length === 0 && (
                <p className="hs-headline">
                  {t("history.no_drive_change", {
                    from: fmtDate(compare.from_ts, locale),
                    to: fmtDate(compare.to_ts, locale),
                  })}
                </p>
              )}

              {grown.length === 0 ? (
                <div className="banner-info">{t("history.no_folder_grew")}</div>
              ) : (
                <div className="findings">
                  {grown.map((g) => {
                    const v = verdicts[g.path];
                    return (
                      <div key={g.path} className="hs-row">
                        <div className="hs-row-main">
                          <div className="finding-title">
                            <span className="finding-name">{g.label}</span>
                            {g.is_new && (
                              <span className="badge stale" title={t("history.badge_new_tip")}>
                                {t("history.badge_new")}
                              </span>
                            )}
                            {g.covered && (
                              <span className="badge stale" title={t("history.badge_covered_tip")}>
                                {t("history.badge_covered")}
                              </span>
                            )}
                            {typeof v === "object" && v.verdict && (
                              <span
                                className={`badge safety-${v.verdict.basis === "unknown" ? "caution" : v.verdict.safety}`}
                                title={t("history.verdict_tip")}
                              >
                                {historyVerdictLabel(v.verdict, t)}
                              </span>
                            )}
                            {typeof v === "object" && v.protected && (
                              <span className="badge stale">{t("history.system_location")}</span>
                            )}
                          </div>
                          <code className="finding-path">{g.path}</code>
                          <div className="hs-bar" aria-hidden>
                            <div className="hs-bar-fill" style={{ width: `${Math.max(2, (g.delta / maxDelta) * 100)}%` }} />
                          </div>
                          <span className="model-meta">
                            {g.is_new
                              ? t("history.size_new", { now: formatBytes(g.new_bytes) })
                              : t("history.size_then_now", {
                                  then: formatBytes(g.old_bytes),
                                  now: formatBytes(g.new_bytes),
                                })}
                          </span>
                          {v === "loading" && <span className="model-meta">{t("history.checking_safety")}</span>}
                          {v === "error" && <span className="model-meta">{t("history.check_error")}</span>}
                          {typeof v === "object" && !v.exists && <span className="model-meta">{translateBackendText(v.hint)}</span>}
                          {typeof v === "object" && v.protected && <span className="model-meta">{translateBackendText(v.hint)}</span>}
                          {typeof v === "object" && v.verdict && <Reasons v={v.verdict} />}
                        </div>
                        <div className="finding-size">
                          <span className="size hs-grew">{signed(g.delta)}</span>
                        </div>
                        <div className="hs-actions">
                          {v === undefined && !g.is_gone && (
                            <button className="btn-ghost sm" onClick={() => askVerdict(g.path)}>
                              {t("history.is_it_safe")}
                            </button>
                          )}
                          <button className="btn-ghost sm" onClick={() => reveal(g.path)}>
                            {t("history.show")}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="hs-toggles">
                {coveredCount > 0 && (
                  <button className="btn-ghost sm" onClick={() => setShowCovered((s) => !s)}>
                    {showCovered
                      ? t("history.hide_covered")
                      : t("history.show_covered", { count: coveredCount })}
                  </button>
                )}
                {(compare.shrunk.length > 0) && (
                  <button className="btn-ghost sm" onClick={() => setShowShrunk((s) => !s)}>
                    {showShrunk ? t("history.hide_shrunk") : t("history.show_shrunk")}
                  </button>
                )}
              </div>

              {showShrunk && (
                <div className="findings">
                  {shrunk.map((g) => (
                    <div key={g.path} className="hs-row">
                      <div className="hs-row-main">
                        <div className="finding-title">
                          <span className="finding-name">{g.label}</span>
                          {g.is_gone && (
                            <span className="badge stale" title={t("history.badge_gone_tip")}>
                              {t("history.badge_gone")}
                            </span>
                          )}
                        </div>
                        <code className="finding-path">{g.path}</code>
                        <span className="model-meta">
                          {t("history.size_then_now", {
                            then: formatBytes(g.old_bytes),
                            now: formatBytes(g.new_bytes),
                          })}
                        </span>
                      </div>
                      <div className="finding-size">
                        <span className="size">{signed(g.delta)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <p className="footnote left">{t("history.what_grew_footnote")}</p>
            </>
          )}

          <h2 className="section-title">{t("history.alerts_title")}</h2>
          {draft && (
            <div className="hs-settings">
              <div className="hs-setting">
                <label className="hs-check">
                  <input type="checkbox" checked={draft.alerts_enabled} onChange={(e) => patch({ alerts_enabled: e.target.checked })} />
                  <span>{t("history.notify_low_space")}</span>
                </label>
                <div className="hs-fields">
                  <label>
                    {withNodes(t("history.below_gb_free", { input: "\0input\0" }), {
                      input: (
                        <input
                          type="number"
                          min={1}
                          max={2000}
                          value={draft.low_space_gb}
                          onChange={(e) => patch({ low_space_gb: Number(e.target.value) || 1 })}
                          disabled={!draft.alerts_enabled}
                        />
                      ),
                    })}
                  </label>
                  <label>
                    {withNodes(t("history.check_every", { select: "\0select\0" }), {
                      select: (
                        <select value={draft.check_hours} onChange={(e) => patch({ check_hours: Number(e.target.value) })}>
                          {[1, 3, 6, 12, 24].map((h) => (
                            <option key={h} value={h}>
                              {t("history.hours", { count: h })}
                            </option>
                          ))}
                        </select>
                      ),
                    })}
                  </label>
                  <button className="btn-ghost sm" onClick={() => invoke("autocare_test_alert").catch((e) => setError(String(e)))}>
                    {t("history.send_test_alert")}
                  </button>
                </div>
                <p className="model-meta">
                  {t("history.alerts_note")}
                  {overview.state.last_check > 0 &&
                    ` ${t("history.last_check", { date: fmtDateTime(overview.state.last_check, locale) })}`}
                </p>
              </div>

              <div className="hs-setting">
                <label className="hs-check">
                  <input type="checkbox" checked={draft.clean_enabled} onChange={(e) => patch({ clean_enabled: e.target.checked })} />
                  <span>
                    <strong>{t("history.schedule_clean_strong")}</strong> {t("history.off_by_default")}
                  </span>
                </label>
                <div className="hs-fields">
                  <label>
                    {withNodes(t("history.every_days", { input: "\0input\0" }), {
                      input: (
                        <input
                          type="number"
                          min={1}
                          max={90}
                          value={draft.clean_every_days}
                          onChange={(e) => patch({ clean_every_days: Number(e.target.value) || 1 })}
                          disabled={!draft.clean_enabled}
                        />
                      ),
                    })}
                  </label>
                  <label>
                    {withNodes(t("history.idle_for_days", { input: "\0input\0" }), {
                      input: (
                        <input
                          type="number"
                          min={1}
                          max={365}
                          value={draft.clean_idle_days}
                          onChange={(e) => patch({ clean_idle_days: Number(e.target.value) || 1 })}
                        />
                      ),
                    })}
                  </label>
                </div>
                <ul className="hs-rules">
                  <li>
                    {withNodes(t("history.rule_1", { safe: "\0safe\0" }), {
                      safe: <strong>{t("history.rule_safe_word")}</strong>,
                    })}
                  </li>
                  <li>{t("history.rule_2")}</li>
                  <li>{t("history.rule_3", { context: PLATFORM_CONTEXT })}</li>
                  <li>{t("history.rule_4")}</li>
                </ul>
                <p className="model-meta">
                  {overview.state.last_clean > 0
                    ? t("history.last_run", { date: fmtDateTime(overview.state.last_clean, locale) })
                    : t("history.never_run")}
                </p>
              </div>

              <div className="hs-save">
                <button className="btn" onClick={save} disabled={!dirty}>{t("history.save_settings")}</button>
                <button className="btn" onClick={runPreview} disabled={busyWork || overview.busy}>
                  {working === "preview" ? t("history.looking") : t("history.preview_btn")}
                </button>
                {savedNote && !dirty && (
                  <span className="model-meta">
                    {savedNote === "on" ? t("history.saved_clean_on") : t("history.saved")}
                  </span>
                )}
              </div>
            </div>
          )}

          {preview && (
            <div className="hs-preview">
              <h3 className="section-title">
                {preview.removed.length === 0
                  ? t("history.preview_empty")
                  : t("history.preview_would_clean", {
                      count: preview.removed.length,
                      size: formatBytes(preview.freed_bytes),
                    })}
              </h3>
              {preview.removed.length > 0 && (
                <>
                  <ul className="hs-list">
                    {preview.removed.map((i) => (
                      <li key={i.path}>
                        <strong>{i.name}</strong> <code>{i.path}</code> <span className="hs-size">{formatBytes(i.bytes)}</span>
                      </li>
                    ))}
                  </ul>
                  <button className="btn-clean" onClick={() => setConfirming(true)} disabled={busyWork}>
                    {t("history.clean_these_now", { size: formatBytes(preview.freed_bytes) })}
                  </button>
                </>
              )}
              {preview.skipped.length > 0 && (
                <details>
                  <summary>{t("history.left_alone_count", { count: preview.skipped.length })}</summary>
                  <ul className="hs-list">
                    {preview.skipped.map((s) => (
                      <li key={s}>{s}</li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}

          {lastRun && (
            <div className="banner-info">
              {t("history.moved_to_bin", {
                context: PLATFORM_CONTEXT,
                count: lastRun.removed.length,
                size: formatBytes(lastRun.freed_bytes),
              })}
              {lastRun.skipped.length > 0 &&
                ` ${t("history.left_alone_note", { count: lastRun.skipped.length })}`}
            </div>
          )}

          <h2 className="section-title">
            {t("history.cleaned_log_title")} <span className="count">{overview.runs.length}</span>
          </h2>
          {overview.runs.length === 0 ? (
            <p className="view-sub">{t("history.cleaned_log_empty")}</p>
          ) : (
            <div className="findings">
              {overview.runs.map((r) => (
                <details key={r.ts} className="hs-run">
                  <summary>
                    <span className="finding-name">{fmtDateTime(r.ts, locale)}</span>
                    <span className="badge stale">
                      {r.trigger === "scheduled"
                        ? t("history.trigger_scheduled")
                        : t("history.trigger_manual")}
                    </span>
                    <span className="hs-run-sum">
                      {r.removed.length === 0
                        ? t("history.nothing_moved")
                        : t("history.run_summary", {
                            count: r.removed.length,
                            size: formatBytes(r.freed_bytes),
                          })}
                    </span>
                  </summary>
                  <ul className="hs-list">
                    {r.removed.map((i) => (
                      <li key={i.path}>
                        {withNodes(
                          t("history.moved_item", { name: "\0name\0", path: "\0path\0" }),
                          {
                            name: <strong>{i.name}</strong>,
                            path: <code>{i.path}</code>,
                          }
                        )}{" "}
                        <span className="hs-size">{formatBytes(i.bytes)}</span>
                      </li>
                    ))}
                    {r.skipped.map((s) => (
                      <li key={s} className="hs-skipped">
                        {t("history.left_alone_item", { item: s })}
                      </li>
                    ))}
                    {r.errors.map((s) => (
                      <li key={s} className="reason-bad">{s}</li>
                    ))}
                  </ul>
                </details>
              ))}
            </div>
          )}
        </>
      )}
    </>
  );
}
