import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { formatBytes, formatNumber } from "../format";
import { PLATFORM_CONTEXT, translateBackendText } from "../i18n";
import { squarify } from "../components/squarify";
import "../styles/overview.css";

const REPO_URL = "https://github.com/riponcm/Jharu";
/// From this much saved, the GitHub card leads with the number.
const STAR_AFTER = 1024 ** 3;

interface DriveCard {
  mount: string;
  total: number;
  used: number;
  free: number;
  removable: boolean;
  system: boolean;
  days_until_full: number | null;
  forecast: string;
  trend: number[];
}

interface Batch {
  label: string;
  source: string;
  bytes: number;
  items: number;
  time: number;
}

interface Folder {
  name: string;
  path: string;
  bytes: number;
}

interface Quick {
  drives: DriveCard[];
  saved_total: number;
  saved_items: number;
  saved_since: number | null;
  saved_weeks: number[];
  recent: Batch[];
  system_map: { root: string; ts: number; folders: Folder[]; other: number } | null;
  prefs: { star_done: boolean };
}

interface Source {
  id: string;
  label: string;
  tab: string;
  safe: number;
  caution: number;
  risky: number;
  items: number;
}

interface Live {
  cpu: number;
  memory_used: number;
  memory_total: number;
}

const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

function when(days: number | null, t: TFunction): string {
  if (days === null) return t("overview.when.no_forecast");
  if (days < 1) return t("overview.when.full_today");
  if (days < 14) return t("overview.when.full_days", { count: days });
  if (days < 60) return t("overview.when.full_weeks", { count: Math.round(days / 7) });
  return t("overview.when.full_months", { count: Math.round(days / 30) });
}

function ago(ts: number, t: TFunction): string {
  const s = Date.now() / 1000 - ts;
  if (s < 3600) return t("overview.ago.min", { count: Math.max(1, Math.round(s / 60)) });
  if (s < 86400) return t("overview.ago.hours", { count: Math.round(s / 3600) });
  return t("overview.ago.days", { count: Math.round(s / 86400) });
}

function Spark({ values, tone }: { values: number[]; tone: string }) {
  if (values.length < 2) return null;
  const min = Math.min(...values);
  const span = Math.max(...values) - min || 1;
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * 100).toFixed(1)},${(20 - ((v - min) / span) * 17).toFixed(1)}`);
  return (
    <svg className={`ov-spark t-${tone}`} viewBox="0 0 100 22" preserveAspectRatio="none" aria-hidden>
      <polyline points={pts.join(" ")} />
    </svg>
  );
}

function WeekBars({ values }: { values: number[] }) {
  const max = Math.max(...values, 1);
  return (
    <svg className="ov-spark t-safe" viewBox="0 0 100 22" preserveAspectRatio="none" aria-hidden>
      {values.map((v, i) => {
        const h = v > 0 ? Math.max(2, (v / max) * 20) : 1;
        return <rect key={i} x={i * 17 + 1} y={22 - h} width={13} height={h} className={v > 0 ? "" : "is-empty"} />;
      })}
    </svg>
  );
}

function Ring({ value, tone, label }: { value: number; tone: string; label: string }) {
  const r = 32;
  const c = 2 * Math.PI * r;
  return (
    <svg width="80" height="80" viewBox="0 0 80 80" className={`ov-ring t-${tone}`} aria-hidden>
      <circle cx="40" cy="40" r={r} className="ov-ring-track" />
      <circle
        cx="40"
        cy="40"
        r={r}
        className="ov-ring-fill"
        strokeDasharray={c}
        style={{ ["--ring-c" as string]: `${c}`, strokeDashoffset: c * (1 - Math.min(100, value) / 100) }}
        transform="rotate(-90 40 40)"
      />
      <text x="40" y="40" dominantBaseline="central" textAnchor="middle" className="ov-ring-text">
        {label}
      </text>
    </svg>
  );
}

function driveTone(d: DriveCard): string {
  const used = pct(d.used, d.total);
  if (used >= 90 || (d.days_until_full !== null && d.days_until_full < 14)) return "risky";
  if (used >= 75) return "caution";
  return "safe";
}

/// Counts up to `to` once, for the GitHub card's headline.
function useCountUp(to: number, ms = 1200): number {
  const [v, setV] = useState(0);
  useEffect(() => {
    let raf = 0;
    const start = performance.now();
    const step = (t: number) => {
      const k = Math.min(1, (t - start) / ms);
      setV(to * (1 - (1 - k) ** 3));
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [to, ms]);
  return v;
}

function StarCard({ saved, onDone }: { saved: number; onDone: () => void }) {
  const { t } = useTranslation();
  const shown = useCountUp(saved);
  const [copied, setCopied] = useState(false);
  const star = () => {
    invoke("open_url", { url: REPO_URL }).catch(() => {});
    onDone();
  };
  const proud = saved >= STAR_AFTER;
  const share = () => {
    const text = proud
      ? t("overview.star.share_proud", { saved: formatBytes(saved), url: REPO_URL })
      : t("overview.star.share_default", { url: REPO_URL });
    navigator.clipboard
      .writeText(text)
      .then(() => setCopied(true))
      .catch(() => invoke("open_url", { url: REPO_URL }).catch(() => {}));
  };
  const headlineParts = t("overview.star.saved_headline", { amount: "\0" }).split("\0");
  return (
    <div className="ov-star">
      <svg className="ov-star-icon" width="34" height="34" viewBox="0 0 24 24" aria-hidden>
        <path d="M12 2.8l2.8 5.7 6.3.9-4.6 4.4 1.1 6.2L12 17l-5.6 3 1.1-6.2L2.9 9.4l6.3-.9z" />
      </svg>
      <div className="ov-star-text">
        <strong>
          {proud ? (
            <>
              {headlineParts[0]}
              <span className="ov-mono">{formatBytes(shown)}</span>
              {headlineParts[1]}
            </>
          ) : (
            t("overview.star.enjoying")
          )}
        </strong>
        <span>
          {copied
            ? t("overview.star.copied")
            : proud
              ? t("overview.star.body_proud")
              : t("overview.star.body_default")}
        </span>
      </div>
      <button className="ov-star-btn" onClick={star} title={t("overview.star.open_github")}>
        <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden className="is-filled">
          <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z" />
        </svg>
        {t("overview.star.star_btn")}
      </button>
      <button className="ov-star-btn" onClick={share} title={t("overview.star.copy_note_title")}>
        <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden>
          <circle cx="4" cy="8" r="2" />
          <circle cx="12" cy="3.5" r="2" />
          <circle cx="12" cy="12.5" r="2" />
          <path d="M5.8 7l4.4-2.5M5.8 9l4.4 2.5" />
        </svg>
        {t("overview.star.share_btn")}
      </button>
      <button className="ov-x" onClick={onDone} aria-label={t("overview.star.hide")} title={t("overview.star.hide")}>
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
          <path d="M3.5 3.5l7 7M10.5 3.5l-7 7" />
        </svg>
      </button>
    </div>
  );
}

function SystemMapCard({ map, onNavigate }: { map: Quick["system_map"]; onNavigate: (v: string) => void }) {
  const { t } = useTranslation();
  const boxes = useMemo(() => {
    if (!map) return [];
    const items = [
      ...map.folders.map((f) => ({ value: f.bytes, item: f })),
      { value: map.other, item: { name: t("overview.system_map.everything_else"), path: "", bytes: map.other } },
    ];
    return squarify(items, { x: 0, y: 0, w: 100, h: 100 });
  }, [map, t]);
  return (
    <div className="ov-card">
      <div className="ov-card-head">
        <span className="ov-k">
          {map
            ? t("overview.system_map.where_root", { root: map.root })
            : t("overview.system_map.where_default")}
        </span>
        {map && <span className="ov-k">{t("overview.system_map.from_deep", { ago: ago(map.ts, t) })}</span>}
      </div>
      {map ? (
        <div
          className="ov-map"
          onClick={() => onNavigate("deep")}
          role="button"
          tabIndex={0}
          title={t("overview.system_map.open_deep")}
        >
          {boxes.map((b, i) => (
            <div
              key={b.item.name}
              className={`ov-map-box c${b.item.path ? i % 6 : "x"}`}
              style={{ left: `${b.x}%`, top: `${b.y}%`, width: `${b.w}%`, height: `${b.h}%` }}
              title={`${b.item.name}: ${formatBytes(b.value)}`}
            >
              {b.w > 14 && b.h > 18 && (
                <span>
                  {b.item.name}
                  <br />
                  <b>{formatBytes(b.value)}</b>
                </span>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="ov-empty">
          <span>{t("overview.system_map.empty", { context: PLATFORM_CONTEXT })}</span>
          <button onClick={() => onNavigate("deep")}>{t("overview.system_map.open_deep")}</button>
        </div>
      )}
    </div>
  );
}

export default function Overview({ onNavigate }: { onNavigate: (view: string) => void }) {
  const { t } = useTranslation();
  const [quick, setQuick] = useState<Quick | null>(null);
  const [sources, setSources] = useState<Source[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState<Live[]>([]);
  const [starHidden, setStarHidden] = useState(false);

  useEffect(() => {
    invoke<Quick>("overview_quick").then(setQuick).catch((e) => setError(String(e)));
    invoke<Source[]>("overview_cleanable").then(setSources).catch(() => setSources([]));
  }, []);

  useEffect(() => {
    let alive = true;
    const tick = () => {
      if (document.hidden) return;
      invoke<Live>("gadget_snapshot")
        .then((s) => alive && setLive((l) => [...l.slice(-29), s]))
        .catch(() => {});
    };
    tick();
    const id = window.setInterval(tick, 2000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);

  const hideStar = () => {
    setStarHidden(true);
    invoke("overview_star_done").catch(() => {});
  };

  const sourceLabel = (s: Source) => {
    switch (s.id) {
      case "dev":
      case "models":
      case "appdata":
      case "hibernation":
        return t(`overview.sources.${s.id}`);
      case "bin":
        return t("overview.sources.bin", { context: PLATFORM_CONTEXT });
      default:
        return s.label;
    }
  };

  const sys = quick?.drives.find((d) => d.system) ?? quick?.drives[0] ?? null;
  const fixed = quick?.drives.filter((d) => !d.removable) ?? [];
  const firstFull = [...fixed].filter((d) => d.days_until_full !== null).sort((a, b) => a.days_until_full! - b.days_until_full!)[0];
  const fullest = firstFull ?? [...fixed].sort((a, b) => pct(b.used, b.total) - pct(a.used, a.total))[0];
  const safeNow = (sources ?? []).filter((s) => ["dev", "models", "appdata"].includes(s.id)).reduce((n, s) => n + s.safe, 0);
  const safeItems = (sources ?? []).filter((s) => ["dev", "models", "appdata"].includes(s.id) && s.safe > 0).length;
  const now = live[live.length - 1];
  const maxSource = Math.max(1, ...(sources ?? []).map((s) => s.safe + s.caution + s.risky));

  return (
    <>
      <div className="view-head">
        <div>
          <h2 className="view-title">{t("overview.title")}</h2>
          <p className="view-sub">{t("overview.sub")}</p>
        </div>
      </div>

      {error && <div className="banner-error">{error}</div>}

      {quick && !quick.prefs.star_done && !starHidden && (
        <StarCard saved={quick.saved_total} onDone={hideStar} />
      )}

      <div className="ov-tiles">
        <div className="ov-card ov-rise">
          <span className="ov-k">
            {sys
              ? t("overview.tiles.free_on_mount", { mount: sys.mount })
              : t("overview.tiles.free_on_system")}
          </span>
          <span className="ov-big ov-mono">{sys ? formatBytes(sys.free) : "…"}</span>
          {sys && sys.trend.length >= 2 ? (
            <Spark values={sys.trend} tone="caution" />
          ) : (
            <span className="ov-k">
              {sys ? t("overview.tiles.pct_used", { pct: pct(sys.used, sys.total) }) : ""}
            </span>
          )}
        </div>
        <div className="ov-card ov-rise">
          <span className="ov-k">{t("overview.tiles.saved_by_jharu")}</span>
          <span className="ov-big ov-mono">{quick ? formatBytes(quick.saved_total) : "…"}</span>
          {quick &&
            (quick.saved_total > 0 ? (
              <WeekBars values={quick.saved_weeks} />
            ) : (
              <span className="ov-k">
                {t("overview.tiles.counts_trash", { context: PLATFORM_CONTEXT })}
              </span>
            ))}
        </div>
        <div className="ov-card ov-rise">
          <span className="ov-k">{t("overview.tiles.safe_now")}</span>
          <span className="ov-big ov-mono t-safe-text">{sources ? formatBytes(safeNow) : "…"}</span>
          <span className="ov-k">
            {sources
              ? safeNow > 0
                ? t("overview.tiles.safe_places", { count: safeItems })
                : t("overview.tiles.nothing_now")
              : t("overview.tiles.checking_caches")}
          </span>
        </div>
        <div className="ov-card ov-rise">
          <span className="ov-k">{t("overview.tiles.live_load")}</span>
          <span className="ov-live ov-mono">
            <span>
              <span className="ov-k">{t("overview.tiles.cpu")} </span>
              {now ? Math.round(now.cpu) : "…"}%
            </span>
            <span>
              <span className="ov-k">{t("overview.tiles.ram")} </span>
              {now ? pct(now.memory_used, now.memory_total) : "…"}%
            </span>
          </span>
          <Spark values={live.map((l) => l.cpu)} tone="mem" />
        </div>
      </div>

      <div className="ov-row">
        <div className="ov-card">
          <div className="ov-card-head">
            <span className="ov-k">{t("overview.drives.title")}</span>
            {fullest && (
              <span className="ov-k">{t("overview.drives.fills_first", { mount: fullest.mount })}</span>
            )}
          </div>
          <div className="ov-drives">
            {fixed.map((d) => (
              <div key={d.mount} className="ov-drive" title={translateBackendText(d.forecast)}>
                <Ring value={pct(d.used, d.total)} tone={driveTone(d)} label={`${pct(d.used, d.total)}%`} />
                <strong>{d.mount}</strong>
                <span className="ov-k">{t("overview.drives.free_amount", { free: formatBytes(d.free) })}</span>
                <span className="ov-k">{when(d.days_until_full, t)}</span>
              </div>
            ))}
            {!quick && <span className="ov-k">{t("overview.drives.reading")}</span>}
          </div>
        </div>

        <div className="ov-card">
          <div className="ov-card-head">
            <span className="ov-k">{t("overview.cleanable.title")}</span>
          </div>
          {!sources && (
            <span className="ov-k">
              <span className="spinner sm inline" />{" "}
              {t("overview.cleanable.checking", { context: PLATFORM_CONTEXT })}
            </span>
          )}
          {sources && sources.length === 0 && (
            <span className="ov-k">{t("overview.cleanable.empty")}</span>
          )}
          <div className="ov-sources">
            {(sources ?? []).map((s) => {
              const total = s.safe + s.caution + s.risky;
              const label = sourceLabel(s);
              return (
                <button
                  key={s.id}
                  className="ov-source"
                  onClick={() => onNavigate(s.tab)}
                  title={t("overview.cleanable.open_source", { label })}
                >
                  <span className="ov-source-name">{label}</span>
                  <span className="ov-stack" style={{ width: `${Math.max(6, (total / maxSource) * 100)}%` }}>
                    <i className="s-safe" style={{ flex: s.safe }} />
                    <i className="s-caution" style={{ flex: s.caution }} />
                    <i className="s-risky" style={{ flex: s.risky }} />
                  </span>
                  <span className="ov-mono ov-source-size">{formatBytes(total)}</span>
                </button>
              );
            })}
          </div>
          {sources && sources.length > 0 && (
            <div className="ov-legend">
              <span><i className="s-safe" /> {t("overview.cleanable.legend_safe")}</span>
              <span><i className="s-caution" /> {t("overview.cleanable.legend_caution")}</span>
              <span><i className="s-risky" /> {t("overview.cleanable.legend_risky")}</span>
            </div>
          )}
        </div>
      </div>

      <div className="ov-row">
        <SystemMapCard map={quick?.system_map ?? null} onNavigate={onNavigate} />
        <div className="ov-card">
          <div className="ov-card-head">
            <span className="ov-k">{t("overview.recent.title")}</span>
            <button className="btn-ghost sm" onClick={() => onNavigate("bin")}>
              {t("overview.recent.restore", { context: PLATFORM_CONTEXT })}
            </button>
          </div>
          {quick && quick.recent.length === 0 && (
            <span className="ov-k">{t("overview.recent.empty", { context: PLATFORM_CONTEXT })}</span>
          )}
          <ul className="ov-recent">
            {(quick?.recent ?? []).map((b) => {
              const batchLabel =
                b.items > 1 && b.label === `${b.items} items`
                  ? t("overview.recent.items", {
                      count: b.items,
                      formatted: formatNumber(b.items),
                    })
                  : b.label;
              return (
                <li key={`${b.time}:${b.label}`}>
                  <span className="ov-recent-name">
                    {batchLabel}
                    <span className="ov-k"> · {b.source} · {ago(b.time, t)}</span>
                  </span>
                  <span className="ov-mono">{formatBytes(b.bytes)}</span>
                </li>
              );
            })}
          </ul>
        </div>
      </div>

      <div className="ov-actions">
        <button className="ov-primary" onClick={() => onNavigate("dev")}>
          {safeNow > 0
            ? t("overview.actions.clean_safely", { size: formatBytes(safeNow) })
            : t("overview.actions.open_dev")}
        </button>
        <button onClick={() => onNavigate("history")}>{t("overview.actions.see_what_grew")}</button>
        <button onClick={() => onNavigate("bin")}>
          {t("overview.actions.bin", { context: PLATFORM_CONTEXT })}
        </button>
        <button onClick={() => onNavigate("deep")}>{t("overview.actions.deep_clean")}</button>
      </div>
    </>
  );
}
