import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { formatBytes, formatNumber } from "../format";
import { PLATFORM_CONTEXT } from "../i18n";
import ConfirmClean from "../components/ConfirmClean";
import type { CleanOutcome, DesktopReport, MoveOutcome } from "../types";

type AgeFilter = "all" | "30" | "90";
type TypeFilter = "all" | "screenshots" | "other";

const ARCHIVE_TOKEN = "\u0000";

export default function Desktop({ onRecovered }: { onRecovered: (bytes: number) => void }) {
  const { t } = useTranslation();
  const [report, setReport] = useState<DesktopReport | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [age, setAge] = useState<AgeFilter>("all");
  const [type, setType] = useState<TypeFilter>("screenshots");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmTrash, setConfirmTrash] = useState(false);
  const [working, setWorking] = useState(false);

  const scan = async () => {
    setScanning(true);
    setError(null);
    setSelected(new Set());
    try {
      setReport(await invoke<DesktopReport>("desktop_scan"));
    } catch (e) {
      setError(String(e));
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    scan();
  }, []);

  const shots = (report?.items ?? []).filter((i) => {
    if (type === "screenshots" && !i.is_screenshot) return false;
    if (type === "other" && i.is_screenshot) return false;
    if (age === "all") return true;
    return (i.age_days ?? 0) >= Number(age);
  });

  const otherCount = (report?.items ?? []).filter((i) => !i.is_screenshot).length;

  const toggle = (path: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const selectedItems = (report?.items ?? []).filter((i) => selected.has(i.path));
  const selectedBytes = selectedItems.reduce((a, i) => a + i.size_bytes, 0);

  const archive = async () => {
    if (!report) return;
    setWorking(true);
    try {
      const outcome = await invoke<MoveOutcome>("move_to_folder", {
        paths: [...selected],
        destination: report.suggested_archive,
      });
      if (outcome.errors.length) setError(outcome.errors.join("; "));
      setNotice(
        t("desktop.moved_notice", {
          count: outcome.moved,
          size: formatBytes(outcome.moved_bytes),
          destination: report.suggested_archive,
        }),
      );
      await scan();
    } catch (e) {
      setError(String(e));
    } finally {
      setWorking(false);
    }
  };

  const trash = async () => {
    setWorking(true);
    setConfirmTrash(false);
    try {
      const outcome = await invoke<CleanOutcome>("clean_paths", { paths: [...selected], source: "Desktop" });
      if (outcome.errors.length) setError(outcome.errors.join("; "));
      onRecovered(outcome.freed_bytes);
      await scan();
    } catch (e) {
      setError(String(e));
    } finally {
      setWorking(false);
    }
  };

  const [bannerBefore, bannerAfter] = report
    ? t("desktop.info_banner", {
        context: PLATFORM_CONTEXT,
        archive: ARCHIVE_TOKEN,
      }).split(ARCHIVE_TOKEN)
    : ["", ""];

  return (
    <>
      {confirmTrash && (
        <ConfirmClean
          request={{
            kind: "userfile",
            title: t("desktop.confirm_title", {
              context: PLATFORM_CONTEXT,
              count: selectedItems.length,
            }),
            items: selectedItems.map((i) => i.name),
            bytes: selectedBytes,
            risky: selectedItems.some((i) => !i.is_screenshot),
          }}
          busy={working}
          onConfirm={trash}
          onCancel={() => setConfirmTrash(false)}
        />
      )}

      <div className="view-head">
        <div>
          <h2 className="view-title">{t("desktop.title")}</h2>
          <p className="view-sub">{t("desktop.sub")}</p>
        </div>
        <button className="btn" onClick={scan} disabled={scanning}>
          {scanning ? t("desktop.scanning") : t("desktop.rescan")}
        </button>
      </div>

      {error && (
        <div className="banner-error">
          <span>{error}</span>
          <button className="btn-ghost" onClick={() => setError(null)}>{t("desktop.dismiss")}</button>
        </div>
      )}
      {notice && (
        <div className="banner-info">
          <span>{notice}</span>{" "}
          <button className="btn-ghost" onClick={() => setNotice(null)}>{t("desktop.dismiss")}</button>
        </div>
      )}

      {scanning && !report && (
        <div className="empty-state">
          <div className="spinner" />
          <p>{t("desktop.scanning_empty")}</p>
        </div>
      )}

      {report && (
        <>
          <section className="metrics">
            <div className="metric accent">
              <span className="metric-label">{t("desktop.metrics.screenshots")}</span>
              <span className="metric-value">{formatBytes(report.screenshot_bytes)}</span>
            </div>
            <div className="metric">
              <span className="metric-label">{t("desktop.metrics.screenshot_files")}</span>
              <span className="metric-value">{formatNumber(report.screenshot_count)}</span>
            </div>
            <div className="metric">
              <span className="metric-label">{t("desktop.metrics.total")}</span>
              <span className="metric-value">{formatBytes(report.total_bytes)}</span>
            </div>
            <div className="metric">
              <span className="metric-label">{t("desktop.metrics.items")}</span>
              <span className="metric-value">{formatNumber(report.file_count)}</span>
            </div>
          </section>

          <div className="banner-info">
            {bannerBefore}
            <code className="inline-path">{report.suggested_archive}</code>
            {bannerAfter}
          </div>

          <div className="filter-row">
            <div className="filter-tabs">
              <button
                className={`filter-tab ${type === "screenshots" ? "is-active" : ""}`}
                onClick={() => setType("screenshots")}
              >
                {t("desktop.filters.screenshots", { count: report.screenshot_count })}
              </button>
              <button
                className={`filter-tab ${type === "other" ? "is-active" : ""}`}
                onClick={() => setType("other")}
              >
                {t("desktop.filters.misc", { count: otherCount })}
              </button>
              <button
                className={`filter-tab ${type === "all" ? "is-active" : ""}`}
                onClick={() => setType("all")}
              >
                {t("desktop.filters.all", { count: report.file_count })}
              </button>
            </div>
            <div className="filter-tabs">
              {(["all", "30", "90"] as AgeFilter[]).map((a) => (
                <button
                  key={a}
                  className={`filter-tab ${age === a ? "is-active" : ""}`}
                  onClick={() => setAge(a)}
                >
                  {a === "all"
                    ? t("desktop.age_filter.any")
                    : t("desktop.age_filter.older_than", { days: a })}
                </button>
              ))}
            </div>
            <div className="confirm">
              <button
                className="btn-ghost"
                onClick={() => setSelected(new Set(shots.map((i) => i.path)))}
              >
                {t("desktop.select_all_shown")}
              </button>
              {selected.size > 0 && (
                <>
                  <button className="btn" onClick={archive} disabled={working}>
                    {working
                      ? t("desktop.working")
                      : t("desktop.archive_btn", { count: selected.size, size: formatBytes(selectedBytes) })}
                  </button>
                  <button className="btn-clean" onClick={() => setConfirmTrash(true)}>
                    {t("desktop.trash_btn", { context: PLATFORM_CONTEXT })}
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="findings">
            {shots.length === 0 && (
              <div className="empty-state"><p>{t("desktop.empty_view")}</p></div>
            )}
            {shots.map((i) => (
              <label key={i.path} className="model-row">
                <input
                  type="checkbox"
                  checked={selected.has(i.path)}
                  onChange={() => toggle(i.path)}
                />
                <div className="model-main">
                  <span className="finding-name">{i.name}</span>
                  <span className="model-meta">
                    {i.age_days != null
                      ? i.age_days < 1
                        ? t("desktop.age.today")
                        : t("desktop.age.days_old", { count: i.age_days })
                      : t("desktop.age.unknown")}
                  </span>
                </div>
                <div className="finding-size">
                  <span className="size">{formatBytes(i.size_bytes)}</span>
                </div>
                <button
                  className="btn-ghost sm"
                  onClick={(e) => {
                    e.preventDefault();
                    invoke("reveal_path", { path: i.path }).catch(() => {});
                  }}
                >
                  {t("desktop.show")}
                </button>
              </label>
            ))}
          </div>
        </>
      )}
    </>
  );
}
