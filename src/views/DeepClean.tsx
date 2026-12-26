import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useTranslation } from "react-i18next";
import { formatBytes, formatNumber } from "../format";
import { PLATFORM_CONTEXT, translateBackendText } from "../i18n";
import ConfirmClean from "../components/ConfirmClean";
import Treemap from "../components/Treemap";
import { verdictLabel } from "../components/deepVerdict";
import type { CleanOutcome, DeepEntry } from "../types";

const ROOT = "__root__";

const kindKey = (kind: DeepEntry["kind"]) => (kind === "other" ? "misc" : kind);

export default function DeepClean({ onRecovered }: { onRecovered: (bytes: number) => void }) {
  const { t } = useTranslation();
  const [crumbs, setCrumbs] = useState<string[]>([]);
  const [entries, setEntries] = useState<DeepEntry[]>([]);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<DeepEntry | null>(null);
  const [mode, setMode] = useState<"map" | "list">("map");
  const cache = useRef(new Map<string, DeepEntry[]>());
  const activeToken = useRef("");

  const currentPath = crumbs.length ? crumbs[crumbs.length - 1] : null;

  const scan = async (path: string | null, force = false) => {
    const key = path ?? ROOT;
    if (!force && cache.current.has(key)) {
      // Leaving a level that is still being measured: stop listening to it,
      // or its rows would land in this list and "Measuring…" would stay up.
      activeToken.current = "";
      setScanning(false);
      setEntries(cache.current.get(key)!);
      return;
    }
    const token = `${key}:${Math.random()}`;
    activeToken.current = token;
    setEntries([]);
    setScanning(true);
    setError(null);
    try {
      const result = await invoke<DeepEntry[]>("deep_scan", { path, token });
      if (activeToken.current === token) {
        cache.current.set(key, result);
        setEntries(result);
      }
    } catch (e) {
      if (activeToken.current === token) setError(String(e));
    } finally {
      if (activeToken.current === token) setScanning(false);
    }
  };

  useEffect(() => {
    let unlisten: UnlistenFn | undefined;
    listen<{ token: string; entry: DeepEntry }>("deep-entry", (event) => {
      if (event.payload.token !== activeToken.current) return;
      setEntries((prev) =>
        [...prev.filter((p) => p.path !== event.payload.entry.path), event.payload.entry].sort(
          (a, b) => b.size_bytes - a.size_bytes
        )
      );
    }).then((u) => (unlisten = u));
    scan(null);
    return () => unlisten?.();
  }, []);

  const navigate = (entry: DeepEntry) => {
    if (!entry.is_dir) return;
    const next = [...crumbs, entry.path];
    setCrumbs(next);
    scan(entry.path);
  };

  const jumpTo = (index: number) => {
    const next = crumbs.slice(0, index + 1);
    setCrumbs(next);
    scan(next.length ? next[next.length - 1] : null);
  };

  const clean = async (entry: DeepEntry) => {
    setConfirming(null);
    try {
      const outcome = await invoke<CleanOutcome>("clean_paths", { paths: [entry.path], source: "Deep clean" });
      if (outcome.errors.length) setError(outcome.errors.join("; "));
      onRecovered(outcome.freed_bytes);
      const key = currentPath ?? ROOT;
      const updated = entries.filter((e) => e.path !== entry.path);
      cache.current.set(key, updated);
      setEntries(updated);
    } catch (e) {
      setError(String(e));
    }
  };

  const reveal = (path: string) =>
    invoke("reveal_path", { path }).catch((e) => setError(String(e)));

  // A folder Jharu could not read measures less than it holds, maybe 0 B, so
  // the map draws it small or not at all: name it rather than let it vanish.
  const unreadable = entries.filter((e) => e.unreadable > 0);
  const maxSize = entries.length ? Math.max(...entries.map((e) => e.size_bytes)) : 1;
  const totalSize = entries.reduce((a, e) => a + e.size_bytes, 0);
  const nonVirtualCount = entries.filter((e) => !e.is_virtual).length;

  return (
    <>
      {confirming && (
        <ConfirmClean
          request={{
            kind: confirming.kind === "user_data" ? "userfile" : "cache",
            title: t("deep_clean.confirm_title", {
              context: PLATFORM_CONTEXT,
              name: confirming.name,
            }),
            items: [confirming.path],
            bytes: confirming.size_bytes,
            risky: confirming.verdict ? confirming.verdict.safety !== "safe" : true,
          }}
          onConfirm={() => clean(confirming)}
          onCancel={() => setConfirming(null)}
        />
      )}

      <div className="view-head">
        <div>
          <h2 className="view-title">{t("deep_clean.title")}</h2>
          <p className="view-sub">{t("deep_clean.sub")}</p>
        </div>
        <button className="btn" onClick={() => scan(currentPath, true)} disabled={scanning}>
          {scanning ? t("deep_clean.scanning") : t("deep_clean.rescan")}
        </button>
      </div>

      {error && (
        <div className="banner-error">
          <span>{error}</span>
          <button className="btn-ghost" onClick={() => setError(null)}>
            {t("deep_clean.dismiss")}
          </button>
        </div>
      )}

      <div className="crumbs">
        <button className="crumb" onClick={() => jumpTo(-1)}>
          {t("deep_clean.this_computer")}
        </button>
        {crumbs.map((c, i) => (
          <span key={c}>
            <span className="crumb-sep">/</span>
            <button className="crumb" onClick={() => jumpTo(i)}>
              {c.split("/").filter(Boolean).pop() ?? c}
            </button>
          </span>
        ))}
        <span className="crumb-total">
          {scanning
            ? t("deep_clean.measuring")
            : t("deep_clean.total_in_items", {
                count: nonVirtualCount,
                formatted: formatNumber(nonVirtualCount),
                size: formatBytes(totalSize),
              })}
        </span>
      </div>

      <div className="filter-row">
        <div className="filter-tabs">
          <button
            className={`filter-tab ${mode === "map" ? "is-active" : ""}`}
            aria-pressed={mode === "map"}
            onClick={() => setMode("map")}
          >
            {t("deep_clean.mode_map")}
          </button>
          <button
            className={`filter-tab ${mode === "list" ? "is-active" : ""}`}
            aria-pressed={mode === "list"}
            onClick={() => setMode("list")}
          >
            {t("deep_clean.mode_list")}
          </button>
        </div>
        {mode === "list" && (
          <div className="legend" style={{ margin: 0 }}>
            {(
              [
                ["kindfill-user_data", "user_data"],
                ["kindfill-applications", "applications"],
                ["kindfill-app_data", "app_data"],
                ["kindfill-dev", "dev"],
                ["kindfill-system", "system"],
              ] as const
            ).map(([cls, k]) => (
              <span key={cls} className="legend-item">
                <i className={`dot ${cls}`} />
                {t(`deep_clean.kinds.${k}`)}
              </span>
            ))}
          </div>
        )}
      </div>

      {mode === "map" && entries.length > 0 && (
        <>
          {unreadable.length > 0 && !scanning && (
            <div className="banner-info">
              {t("deep_clean.unreadable_intro", { count: unreadable.length })}{" "}
              <strong>{unreadable.map((e) => e.name).join(", ")}</strong>.{" "}
              {t("deep_clean.unreadable_fix", { context: PLATFORM_CONTEXT })}
            </div>
          )}
          {scanning && (
            <div className="map-scanning">
              <div className="spinner sm" />
              <span className="view-sub">{t("deep_clean.map_measuring")}</span>
            </div>
          )}
          <Treemap entries={entries} onOpen={navigate} />
          <p className="footnote">{t("deep_clean.map_footnote")}</p>
        </>
      )}

      {mode === "list" && (
      <div className="deep-list">
        {entries.map((e) => (
          <div key={e.path} className="deep-item">
          <div className={`deep-row ${e.protected ? "is-protected" : ""}`}>
            <button
              className="deep-name"
              onClick={() => navigate(e)}
              disabled={!e.is_dir}
              title={translateBackendText(e.hint)}
            >
              <span className="deep-icon">{e.is_dir ? "▸" : "·"}</span>
              {e.name}
            </button>
            {e.verdict ? (
              <span
                className={`badge safety-${e.verdict.basis === "unknown" ? "caution" : e.verdict.safety}`}
                title={`${t(`deep_clean.basis.${e.verdict.basis}`)} ${e.verdict.reasons.map((r) => translateBackendText(r.text)).join(" ")}`}
              >
                {verdictLabel(e.verdict.basis === "unknown" ? "unknown" : e.verdict.safety, t)}
              </span>
            ) : (
              <span className={`badge kind-${e.kind}`}>
                {t(`deep_clean.kinds.${kindKey(e.kind)}`)}
              </span>
            )}
            {e.protected && !e.is_virtual && (
              <span className="badge safety-risky">{verdictLabel("protected", t)}</span>
            )}
            {e.is_virtual && (
              <span className="badge stale" title={translateBackendText(e.hint)}>
                {t("deep_clean.needs_admin")}
              </span>
            )}
            {e.unreadable > 0 && (
              <span
                className="badge stale"
                title={t("deep_clean.unreadable_tip", {
                  count: e.unreadable,
                  formatted: formatNumber(e.unreadable),
                })}
              >
                {t("deep_clean.partly_unreadable")}
              </span>
            )}
            {e.online_only_bytes >= 1e8 && (
              <span
                className="badge cat-dev_cache"
                title={t("deep_clean.online_only_tip")}
              >
                {t("deep_clean.online_only_badge", { size: formatBytes(e.online_only_bytes) })}
              </span>
            )}
            {e.shared_bytes >= 1e8 && (
              <span
                className="badge stale"
                title={t("deep_clean.shared_tip")}
              >
                {t("deep_clean.shared_badge", { size: formatBytes(e.shared_bytes) })}
              </span>
            )}
            <div className="deep-bar">
              <div
                className={`deep-fill kindfill-${e.kind}`}
                style={{ width: `${Math.max(1, (e.size_bytes / maxSize) * 100)}%` }}
              />
            </div>
            <span className="deep-size">{formatBytes(e.size_bytes)}</span>
            <span className="deep-files">
              {e.is_virtual
                ? ""
                : t("deep_clean.files", {
                    count: e.file_count,
                    formatted: formatNumber(e.file_count),
                  })}
            </span>
            <div className="finding-actions">
              {!e.is_virtual && (
                <button className="btn-ghost sm" onClick={() => reveal(e.path)}>
                  {t("deep_clean.show")}
                </button>
              )}
              {!e.protected && (e.verdict?.clean_here ?? true) && (
                <button className="btn-clean sm" onClick={() => setConfirming(e)}>
                  {t("deep_clean.clean")}
                </button>
              )}
            </div>
          </div>
          {e.verdict && (
            <ul className="safety-reasons deep-why">
              {e.verdict.what && <li className="deep-what">{translateBackendText(e.verdict.what)}</li>}
              {e.verdict.reasons.map((r) => (
                <li key={r.text} className={`reason-${r.level}`}>
                  <span className="reason-mark" aria-hidden>
                    {r.level === "ok" ? "✓" : r.level === "warn" ? "!" : "✕"}
                  </span>
                  {translateBackendText(r.text)}
                </li>
              ))}
            </ul>
          )}
          </div>
        ))}
        {scanning && (
          <div className="deep-row scanning-row">
            <div className="spinner sm" />
            <span className="view-sub">{t("deep_clean.list_measuring")}</span>
          </div>
        )}
      </div>
      )}

      <p className="footnote">{t("deep_clean.footnote", { context: PLATFORM_CONTEXT })}</p>
    </>
  );
}
