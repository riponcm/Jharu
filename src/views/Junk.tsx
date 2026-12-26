import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useTranslation } from "react-i18next";
import { formatBytes, formatNumber } from "../format";
import { PLATFORM_CONTEXT, translateBackendText } from "../i18n";
import ConfirmClean from "../components/ConfirmClean";
import type { CleanOutcome, JunkGroup, JunkItem, LocationOutcome } from "../types";

export default function Junk({ onRecovered }: { onRecovered: (bytes: number) => void }) {
  const { t } = useTranslation();
  const [groups, setGroups] = useState<JunkGroup[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [cleaning, setCleaning] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // The card the last clean started from: progress and the summary show
  // there, next to the button that was pressed, not at the top of the page.
  const [activeGroup, setActiveGroup] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ label: string; done: number; total: number } | null>(null);
  const activeToken = useRef<string | null>(null);

  const scan = async () => {
    setScanning(true);
    setError(null);
    try {
      setGroups(await invoke<JunkGroup[]>("junk_scan"));
    } catch (e) {
      setError(String(e));
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    scan();
    let unlisten: UnlistenFn | undefined;
    listen<{ token: string; label: string; done: number; total: number }>("clean-progress", (event) => {
      if (event.payload.token !== activeToken.current) return;
      setProgress(event.payload);
    }).then((u) => (unlisten = u));
    return () => unlisten?.();
  }, []);

  const clean = async (key: string, items: JunkItem[]) => {
    setCleaning(key);
    setActiveGroup(groups?.find((g) => g.id === key || g.items.some((i) => i.path === key))?.id ?? null);
    setConfirming(null);
    setNotice(null);
    // Folders the system keeps using are emptied, never moved whole; plain
    // files and folders move as one piece.
    const locations = items.filter((i) => i.location);
    const paths = items.filter((i) => !i.location).map((i) => i.path);
    try {
      const errors: string[] = [];
      let freed = 0;
      if (paths.length) {
        const outcome = await invoke<CleanOutcome>("clean_paths", { paths, source: "Junk files" });
        errors.push(...outcome.errors);
        freed += outcome.freed_bytes;
      }
      if (locations.length) {
        const token = `clean:${Math.random()}`;
        activeToken.current = token;
        setProgress({ label: locations[0].location!, done: 0, total: 0 });
        const outcome = await invoke<LocationOutcome>("clean_locations", {
          ids: locations.map((i) => i.location),
          token,
        });
        errors.push(...outcome.errors);
        freed += outcome.freed_bytes;
        setNotice(describe(outcome, locations.filter((i) => i.needs_admin).map((i) => i.label)));
      }
      if (errors.length) setError(errors.join("; "));
      onRecovered(freed);
      await scan();
    } catch (e) {
      setError(String(e));
    } finally {
      activeToken.current = null;
      setProgress(null);
      setCleaning(null);
    }
  };

  /// Plain-language summary of a contents clean, or null when there is nothing
  /// worth saying beyond the error banner.
  const describe = (o: LocationOutcome, adminLabels: string[]): string | null => {
    const parts: string[] = [];
    if (o.moved > 0) {
      parts.push(
        t("junk.outcome.moved", {
          context: PLATFORM_CONTEXT,
          count: o.moved,
          formatted: formatNumber(o.moved),
          size: formatBytes(o.freed_bytes),
        }),
      );
    }
    if (o.left > 0) {
      const names = o.left_names.length
        ? ` (${o.left_names.join(", ")}${o.left > o.left_names.length ? ", …" : ""})`
        : "";
      parts.push(
        t("junk.outcome.left_open", {
          count: o.left,
          formatted: formatNumber(o.left),
          names,
        }),
      );
    }
    if (o.recent > 0) {
      parts.push(
        t("junk.outcome.recent", {
          count: o.recent,
          formatted: formatNumber(o.recent),
        }),
      );
    }
    if (o.admin_declined) {
      parts.push(
        adminLabels.length > 0
          ? t("junk.outcome.admin_declined_targets", {
              count: adminLabels.length,
              targets: adminLabels.join(", "),
            })
          : t("junk.outcome.admin_declined_generic"),
      );
    }
    return parts.length ? parts.join(" ") : null;
  };

  const progressLabel = (label: string) =>
    label === "admin"
      ? t("junk.waiting_admin")
      : groups?.flatMap((g) => g.items).find((i) => i.location === label)?.label ?? label;

  const total = groups?.filter((g) => g.cleanable).reduce((a, g) => a + g.total_bytes, 0) ?? 0;

  // A pending confirm is either a whole group's safe items, or one item.
  const pendingGroup = groups?.find((g) => g.id === confirming);
  const pendingItem: JunkItem | undefined = groups
    ?.flatMap((g) => g.items)
    .find((i) => i.path === confirming);
  const pendingSafe = pendingGroup?.items.filter((i) => i.safe) ?? [];
  const pendingItems = pendingGroup ? pendingSafe : pendingItem ? [pendingItem] : [];
  const pendingKind = pendingItems.length && pendingItems.every((i) => i.location) ? "system" : "userfile";
  const pendingAdmin = pendingItems.filter((i) => i.needs_admin).map((i) => i.label);

  const status = (
    <>
      {progress && (
        <div className="banner-info wt-progress">
          <div className="meter-head">
            <span>{progressLabel(progress.label)}</span>
            {progress.total > 0 && (
              <span className="meter-value">
                {t("junk.progress_items", {
                  done: formatNumber(progress.done),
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
          <p className="model-meta">
            {t("junk.progress_hint", { context: PLATFORM_CONTEXT })}
          </p>
        </div>
      )}

      {notice && (
        <div className="banner-info">
          {notice}{" "}
          <button className="btn-ghost sm" onClick={() => setNotice(null)}>{t("junk.dismiss")}</button>
        </div>
      )}
    </>
  );

  return (
    <>
      {(pendingGroup || pendingItem) && (
        <ConfirmClean
          request={
            pendingGroup
              ? {
                  kind: pendingKind,
                  title: t("junk.confirm_group", { title: translateBackendText(pendingGroup.title) }),
                  items: pendingSafe.map((i) => translateBackendText(i.label)),
                  bytes: pendingSafe.reduce((a, i) => a + i.size_bytes, 0),
                  risky: false,
                  admin: pendingAdmin,
                }
              : {
                  kind: pendingKind,
                  title: pendingItem!.location
                    ? t("junk.confirm_location", { label: translateBackendText(pendingItem!.label) })
                    : t("junk.confirm_move", { context: PLATFORM_CONTEXT, label: translateBackendText(pendingItem!.label) }),
                  items: [pendingItem!.path],
                  bytes: pendingItem!.size_bytes,
                  risky: !pendingItem!.safe,
                  admin: pendingAdmin,
                }
          }
          busy={cleaning === confirming}
          onConfirm={() =>
            pendingGroup
              ? clean(pendingGroup.id, pendingSafe)
              : clean(pendingItem!.path, [pendingItem!])
          }
          onCancel={() => setConfirming(null)}
        />
      )}

      <div className="view-head">
        <div>
          <h2 className="view-title">{t("junk.title")}</h2>
          <p className="view-sub">{t("junk.sub")}</p>
        </div>
        <button className="btn" onClick={scan} disabled={scanning}>
          {scanning ? t("junk.scanning") : t("junk.rescan")}
        </button>
      </div>

      {error && (
        <div className="banner-error">
          <span>{error}</span>
          <button className="btn-ghost" onClick={() => setError(null)}>{t("junk.dismiss")}</button>
        </div>
      )}

      {scanning && !groups && (
        <div className="empty-state">
          <div className="spinner" />
          <p>{t("junk.scanning_empty")}</p>
        </div>
      )}

      {groups && (
        <section className="metrics" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))" }}>
          <div className="metric accent">
            <span className="metric-label">{t("junk.metrics.found")}</span>
            <span className="metric-value">{formatBytes(total)}</span>
          </div>
        </section>
      )}

      {groups?.length === 0 && (
        <div className="empty-state"><p>{t("junk.empty")}</p></div>
      )}

      {groups?.map((g) => {
        const safeItems = g.items.filter((i) => i.safe);
        const safeTotal = safeItems.reduce((a, i) => a + i.size_bytes, 0);
        return (
          <div key={g.id} className="browser-card">
            <div className="browser-head">
              <div>
                <span className="finding-name">{translateBackendText(g.title)}</span>
                <span className="view-sub" style={{ marginLeft: 10 }}>{formatBytes(g.total_bytes)}</span>
                <p className="view-sub" style={{ marginTop: 2 }}>{translateBackendText(g.note)}</p>
              </div>
              {g.cleanable && safeItems.length > 0 && (
                <button
                  className="btn-clean"
                  disabled={cleaning != null}
                  onClick={() => setConfirming(g.id)}
                >
                  {cleaning === g.id
                    ? t("junk.cleaning")
                    : t("junk.clean_safe_items", { size: formatBytes(safeTotal) })}
                </button>
              )}
            </div>
            {g.id === activeGroup && <div className="junk-status">{status}</div>}
            <div className="browser-items">
              {g.items.map((i) => (
                <div key={i.path} className="junk-item">
                  <span className="child-name" title={i.path}>{translateBackendText(i.label)}</span>
                  <span className="junk-badges">
                    <span className={`badge ${i.safe ? "safety-safe" : "safety-caution"}`}>
                      {i.safe ? t("junk.safe") : t("junk.review")}
                    </span>
                    {i.stale_days != null && i.stale_days > 30 && (
                      <span className="badge stale">
                        {t("junk.months_old", { count: Math.round(i.stale_days / 30) })}
                      </span>
                    )}
                    {i.needs_admin && (
                      <span className="badge stale" title={t("junk.admin_title")}>
                        {t("junk.admin_badge")}
                      </span>
                    )}
                    {i.read_error && (
                      <span className="badge safety-risky" title={i.read_error}>
                        {t("junk.partly_unreadable")}
                      </span>
                    )}
                  </span>
                  <span className="child-size">{formatBytes(i.size_bytes)}</span>
                  <button
                    className="btn-ghost sm"
                    onClick={() => invoke("reveal_path", { path: i.path }).catch((e) => setError(String(e)))}
                  >
                    {t("junk.show")}
                  </button>
                  {g.cleanable && (
                    <button
                      className="btn-clean sm"
                      disabled={cleaning != null}
                      onClick={() => setConfirming(i.path)}
                    >
                      {cleaning === i.path ? t("junk.cleaning") : t("junk.clean")}
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </>
  );
}
