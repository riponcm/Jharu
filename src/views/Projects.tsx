import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { formatBytes, formatNumber, isWindows } from "../format";
import { PLATFORM_CONTEXT, translateBackendText } from "../i18n";
import ConfirmClean from "../components/ConfirmClean";
import type {
  BuildFolder,
  BuildProgress,
  BuildProject,
  BuildRemoveOutcome,
  BuildReport,
} from "../types/projects";
import "../styles/projects.css";

type AgeFilter = 0 | 30 | 90 | 180;
type Sort = "size" | "age";

const ROOTS_KEY = "jharu.build-roots";

function withCode(text: string) {
  return text.split("`").map((part, n) => (n % 2 ? <code key={n}>{part}</code> : part));
}

function ageLabel(days: number | null, locale: string, t: TFunction): string {
  if (days == null) return t("projects.age.unknown");
  if (days < 1) return t("projects.age.today");
  if (days < 30) return t("projects.age.days_ago", { count: days });
  if (days < 365) return t("projects.age.months_ago", { count: Math.round(days / 30) });
  const years = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(days / 365);
  return t("projects.age.years_ago", { years });
}

function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

function folderName(f: BuildFolder): string {
  return f.paths.length > 1 ? `${f.paths.length} × ${baseName(f.id)}` : baseName(f.id);
}

function loadRoots(): string[] {
  try {
    const raw = localStorage.getItem(ROOTS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((r) => typeof r === "string") : [];
  } catch {
    return [];
  }
}

function saveRoots(roots: string[]) {
  try {
    localStorage.setItem(ROOTS_KEY, JSON.stringify(roots));
  } catch {
    // Remembering the roots is a convenience; the scan works without it.
  }
}

function phaseText(p: BuildProgress, t: TFunction): string {
  switch (p.phase) {
    case "find":
      return t("projects.phase.find");
    case "size":
      return t("projects.phase.size");
    case "source":
      return t("projects.phase.source");
    case "remove":
      return t("projects.phase.remove", { context: PLATFORM_CONTEXT });
  }
}

export default function Projects({ onRecovered }: { onRecovered: (bytes: number) => void }) {
  const { t } = useTranslation();
  const [report, setReport] = useState<BuildReport | null>(null);
  const [scanning, setScanning] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [roots, setRoots] = useState<string[]>(loadRoots);
  const [rootInput, setRootInput] = useState("");
  const [age, setAge] = useState<AgeFilter>(0);
  const [sort, setSort] = useState<Sort>("size");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [progress, setProgress] = useState<BuildProgress | null>(null);
  const [outcome, setOutcome] = useState<BuildRemoveOutcome | null>(null);
  const activeToken = useRef<string | null>(null);

  const busy = scanning || removing;

  const scan = async () => {
    const token = `bf:${Math.random()}`;
    activeToken.current = token;
    setScanning(true);
    setCancelling(false);
    setError(null);
    setProgress({ token, phase: "find", done: 0, total: 0, current: "" });
    try {
      const r = await invoke<BuildReport>("build_scan", { extraRoots: roots, token });
      setReport(r);
      setSelected(
        new Set(r.projects.flatMap((p) => p.folders).filter((f) => f.preselect).map((f) => f.id))
      );
    } catch (e) {
      const text = String(e);
      if (!text.includes("cancelled")) setError(text);
      else setError(t("projects.scan_cancelled"));
    } finally {
      activeToken.current = null;
      setScanning(false);
      setProgress(null);
    }
  };

  useEffect(() => {
    scan();
    let unlisten: UnlistenFn | undefined;
    listen<BuildProgress>("build-folders-progress", (event) => {
      if (event.payload.token !== activeToken.current) return;
      setProgress(event.payload);
    }).then((u) => (unlisten = u));
    return () => unlisten?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cancel = () => {
    if (!activeToken.current) return;
    setCancelling(true);
    invoke("cancel_build_work", { token: activeToken.current }).catch(() => {});
  };

  const addRoot = () => {
    const value = rootInput.trim();
    if (!value || roots.includes(value)) return;
    const next = [...roots, value];
    setRoots(next);
    saveRoots(next);
    setRootInput("");
  };

  const dropRoot = (root: string) => {
    const next = roots.filter((r) => r !== root);
    setRoots(next);
    saveRoots(next);
  };

  const projects = useMemo(() => {
    const list = (report?.projects ?? []).filter(
      (p) => age === 0 || (p.source_modified_days != null && p.source_modified_days >= age)
    );
    return [...list].sort((a, b) =>
      sort === "size"
        ? b.total_bytes - a.total_bytes
        : (b.source_modified_days ?? -1) - (a.source_modified_days ?? -1)
    );
  }, [report, age, sort]);

  const visibleFolders = projects.flatMap((p) => p.folders);
  const selectedFolders = visibleFolders.filter((f) => selected.has(f.id) && !f.in_use);
  const selectedBytes = selectedFolders.reduce((a, f) => a + f.size_bytes, 0);
  const allProjects = report?.projects ?? [];
  const safeVisible = visibleFolders.filter((f) => f.safety === "safe" && !f.in_use);

  const toggle = (f: BuildFolder) => {
    if (f.in_use) return;
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(f.id)) next.delete(f.id);
      else next.add(f.id);
      return next;
    });
  };

  const removeSelected = async () => {
    setConfirming(false);
    setOutcome(null);
    setError(null);
    const token = `bf:${Math.random()}`;
    activeToken.current = token;
    setCancelling(false);
    setRemoving(true);
    setProgress({ token, phase: "remove", done: 0, total: selectedFolders.length, current: "" });
    try {
      const result = await invoke<BuildRemoveOutcome>("remove_build_folders", {
        items: selectedFolders.map((f) => ({
          project: f.project,
          kind: f.kind,
          paths: f.paths,
          expected: f.safety,
        })),
        token,
      });
      setOutcome(result);
      if (result.errors.length) setError(result.errors.join("; "));
      onRecovered(result.freed_bytes);
      // Drop what left the list instead of walking the whole disk again.
      const gone = new Set([...result.removed, ...result.already_gone]);
      setReport((prev) => (prev ? withoutFolders(prev, gone) : prev));
      setSelected((prev) => new Set([...prev].filter((id) => !gone.has(id))));
    } catch (e) {
      setError(String(e));
    } finally {
      activeToken.current = null;
      setRemoving(false);
      setProgress(null);
    }
  };

  const folderCount = allProjects.reduce((a, p) => a + p.folders.length, 0);
  const title = t("projects.confirm_title", {
    count: selectedFolders.length,
    context: PLATFORM_CONTEXT,
  });

  return (
    <>
      {confirming && (
        <ConfirmClean
          request={{
            kind: "build",
            title,
            items: selectedFolders.map((f) =>
              f.paths.length > 1
                ? t("projects.item_with_more", { id: f.id, count: f.paths.length - 1 })
                : f.id
            ),
            bytes: selectedBytes,
            risky: selectedFolders.some((f) => f.safety === "risky"),
          }}
          busy={removing}
          onConfirm={removeSelected}
          onCancel={() => setConfirming(false)}
        />
      )}

      <div className="view-head">
        <div>
          <h2 className="view-title">{t("projects.title")}</h2>
          <p className="view-sub">{withCode(t("projects.sub"))}</p>
        </div>
        <button className="btn" onClick={scan} disabled={busy}>
          {scanning ? t("projects.scanning") : t("projects.rescan")}
        </button>
      </div>

      <div className="bf-roots">
        <span>
          {t(roots.length > 0 ? "projects.searching_home_and" : "projects.searching_home")}
        </span>
        {roots.map((r) => (
          <span key={r} className="bf-root-chip">
            <code>{r}</code>
            <button
              onClick={() => dropRoot(r)}
              disabled={busy}
              title={t("projects.stop_searching_here")}
              aria-label={t("projects.remove_root", { root: r })}
            >
              ×
            </button>
          </span>
        ))}
        <input
          className="bf-root-input"
          value={rootInput}
          placeholder={t("projects.add_root_placeholder", { context: PLATFORM_CONTEXT })}
          onChange={(e) => setRootInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && addRoot()}
        />
        <button className="btn-ghost sm" onClick={addRoot} disabled={!rootInput.trim()}>
          {t("projects.add_root")}
        </button>
      </div>

      {error && (
        <div className="banner-error">
          <span>{error}</span>
          <button className="btn-ghost" onClick={() => setError(null)}>
            {t("projects.dismiss")}
          </button>
        </div>
      )}

      {progress && (
        <div className="banner-info bf-progress">
          <div className="meter-head">
            <span>
              {phaseText(progress, t)}
              {progress.current && ` · ${progress.current}`}
            </span>
            {progress.total > 0 && (
              <span className="meter-value">
                {t("projects.progress_of", {
                  done: formatNumber(Math.min(progress.done, progress.total)),
                  total: formatNumber(progress.total),
                })}
              </span>
            )}
          </div>
          {progress.total > 0 && (
            <div className="meter-track">
              <div
                className="meter-fill"
                style={{
                  width: `${Math.max(3, (progress.done / progress.total) * 100)}%`,
                  background: "var(--accent)",
                }}
              />
            </div>
          )}
          <div className="bf-progress-actions">
            <p className="model-meta">
              {progress.phase === "remove"
                ? t("projects.progress_remove_hint", { context: PLATFORM_CONTEXT })
                : t("projects.progress_scan_hint")}
            </p>
            <button className="btn" onClick={cancel} disabled={cancelling}>
              {cancelling ? t("projects.cancelling") : t("projects.cancel")}
            </button>
          </div>
        </div>
      )}

      {outcome && !removing && (
        <div className="banner-info">
          {outcome.removed.length > 0 && (
            <>
              {t("projects.outcome_moved", {
                count: outcome.removed.length,
                size: formatBytes(outcome.freed_bytes),
                context: PLATFORM_CONTEXT,
              })}{" "}
            </>
          )}
          {outcome.already_gone.length > 0 && (
            <>
              {t("projects.outcome_already_gone", { count: outcome.already_gone.length })}{" "}
            </>
          )}
          {outcome.cancelled && (
            <>
              {t("projects.outcome_cancelled", { count: outcome.not_started })}{" "}
            </>
          )}
          {outcome.skipped.length > 0 && (
            <>
              {t("projects.outcome_skipped", { count: outcome.skipped.length })}
              <ul className="wt-reasons">
                {outcome.skipped.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ul>
            </>
          )}
          {outcome.removed.length === 0 &&
            outcome.already_gone.length === 0 &&
            outcome.skipped.length === 0 &&
            !outcome.cancelled &&
            t("projects.outcome_nothing")}
        </div>
      )}

      {report && report.skipped_roots.length > 0 && (
        <div className="banner-info">
          {t("projects.not_searched")}
          <ul className="wt-reasons">
            {report.skipped_roots.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </div>
      )}

      {scanning && !report && (
        <div className="empty-state">
          <div className="spinner" />
          <p>{t("projects.scanning_empty")}</p>
        </div>
      )}

      {report && (
        <>
          <section className="metrics">
            <div className="metric">
              <span className="metric-label">{t("projects.metrics.all")}</span>
              <span className="metric-value">{formatBytes(report.total_bytes)}</span>
            </div>
            <div className="metric accent">
              <span className="metric-label">{t("projects.metrics.safe")}</span>
              <span className="metric-value">{formatBytes(report.safe_bytes)}</span>
            </div>
            <div className="metric">
              <span className="metric-label">{t("projects.metrics.projects")}</span>
              <span className="metric-value">
                {t("projects.metrics.projects_value", {
                  count: folderCount,
                  projects: formatNumber(allProjects.length),
                  folders: formatNumber(folderCount),
                })}
              </span>
            </div>
          </section>

          <div className="banner-info">
            {withCode(t("projects.info_banner", { context: PLATFORM_CONTEXT }))}
          </div>

          <div className="filter-row">
            <div className="filter-tabs" role="group" aria-label={t("projects.project_age_aria")}>
              {([0, 30, 90, 180] as AgeFilter[]).map((d) => (
                <button
                  key={d}
                  className={`filter-tab ${age === d ? "is-active" : ""}`}
                  onClick={() => setAge(d)}
                >
                  {d === 0
                    ? t("projects.filter_all")
                    : t("projects.filter_untouched_days", { days: d })}
                </button>
              ))}
            </div>
            <div className="bf-toolbar">
              <label className="model-meta">
                {t("projects.sort_by")}{" "}
                <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
                  <option value="size">{t("projects.sort_size")}</option>
                  <option value="age">{t("projects.sort_age")}</option>
                </select>
              </label>
              <button
                className="btn-ghost sm"
                disabled={busy || safeVisible.length === 0}
                onClick={() => setSelected(new Set(safeVisible.map((f) => f.id)))}
              >
                {t("projects.select_all_safe")}
              </button>
              <button
                className="btn-ghost sm"
                disabled={busy || selected.size === 0}
                onClick={() => setSelected(new Set())}
              >
                {t("projects.clear_selection")}
              </button>
              {selectedFolders.length > 0 && (
                <button className="btn-clean" disabled={busy} onClick={() => setConfirming(true)}>
                  {t("projects.remove_selected", {
                    count: selectedFolders.length,
                    size: formatBytes(selectedBytes),
                  })}
                </button>
              )}
            </div>
          </div>

          {projects.length === 0 && (
            <div className="empty-state">
              <p>
                {allProjects.length === 0 ? t("projects.empty_none") : t("projects.empty_filter")}
              </p>
            </div>
          )}

          {projects.map((p) => (
            <ProjectCard
              key={p.path}
              project={p}
              selected={selected}
              busy={busy}
              onToggle={toggle}
              onError={setError}
            />
          ))}

          <p className="footnote">{t("projects.footnote")}</p>
          {isWindows && <p className="footnote">{t("projects.windows_limit_note")}</p>}
        </>
      )}
    </>
  );
}

function withoutFolders(report: BuildReport, gone: Set<string>): BuildReport {
  const projects = report.projects
    .map((p) => {
      const folders = p.folders.filter((f) => !gone.has(f.id));
      return { ...p, folders, total_bytes: folders.reduce((a, f) => a + f.size_bytes, 0) };
    })
    .filter((p) => p.folders.length > 0);
  const all = projects.flatMap((p) => p.folders);
  return {
    ...report,
    projects,
    total_bytes: all.reduce((a, f) => a + f.size_bytes, 0),
    safe_bytes: all.filter((f) => f.safety === "safe" && !f.in_use).reduce((a, f) => a + f.size_bytes, 0),
  };
}

function ProjectCard({
  project,
  selected,
  busy,
  onToggle,
  onError,
}: {
  project: BuildProject;
  selected: Set<string>;
  busy: boolean;
  onToggle: (f: BuildFolder) => void;
  onError: (message: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage || i18n.language || "en";

  return (
    <section className="bf-project">
      <div className="bf-project-head">
        <h3 className="bf-project-name">
          {project.name} <span className="count">{formatNumber(project.folders.length)}</span>
        </h3>
        <span className="size">{formatBytes(project.total_bytes)}</span>
      </div>
      <p className="bf-project-meta">
        {project.project_type} ·{" "}
        {t("projects.source_changed", {
          age: ageLabel(project.source_modified_days, locale, t),
        })}{" "}
        · <code>{project.path}</code>
      </p>
      <div className="findings">
        {project.folders.map((f) => (
          <label key={f.id} className={`model-row bf-row ${f.in_use ? "is-locked" : ""}`}>
            <input
              type="checkbox"
              checked={selected.has(f.id) && !f.in_use}
              disabled={f.in_use || busy}
              onChange={() => onToggle(f)}
              title={f.in_use ? t("projects.in_use_tooltip") : undefined}
            />
            <div className="model-main">
              <div className="finding-title">
                <span className="finding-name">{folderName(f)}</span>
                <span className="badge cat-dev_cache">{f.label}</span>
                <span className={`badge safety-${f.safety}`}>
                  {t(`projects.safety.${f.safety}`)}
                </span>
                {f.in_use && (
                  <span className="badge safety-caution">{t("projects.in_use_badge")}</span>
                )}
              </div>
              <code className="finding-path">{f.id}</code>
              <p className="bf-rebuild">
                {t("projects.comes_back_with")} <code>{f.rebuild}</code>
              </p>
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
            </div>
            <div className="finding-size">
              <span className="size">{formatBytes(f.size_bytes)}</span>
            </div>
            <button
              className="btn-ghost sm"
              onClick={(e) => {
                e.preventDefault();
                invoke("reveal_path", { path: f.id }).catch((err) => onError(String(err)));
              }}
            >
              {t("projects.show")}
            </button>
          </label>
        ))}
      </div>
    </section>
  );
}
