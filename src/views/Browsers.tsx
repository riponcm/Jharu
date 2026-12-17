import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { formatBytes } from "../format";
import { translateBackendText } from "../i18n";
import ConfirmClean from "../components/ConfirmClean";
import type { BrowserReport, CleanOutcome } from "../types";

export default function Browsers({ onRecovered }: { onRecovered: (bytes: number) => void }) {
  const { t } = useTranslation();
  const [reports, setReports] = useState<BrowserReport[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [cleaning, setCleaning] = useState<string | null>(null);

  const scan = async () => {
    setScanning(true);
    setError(null);
    try {
      setReports(await invoke<BrowserReport[]>("browser_scan"));
    } catch (e) {
      setError(String(e));
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    scan();
  }, []);

  const cleanPaths = async (key: string, paths: string[]) => {
    setCleaning(key);
    setConfirming(null);
    try {
      const outcome = await invoke<CleanOutcome>("clean_paths", { paths, source: "Browsers" });
      if (outcome.errors.length) setError(outcome.errors.join("; "));
      onRecovered(outcome.freed_bytes);
      await scan();
    } catch (e) {
      setError(String(e));
    } finally {
      setCleaning(null);
    }
  };

  const pending = reports?.find((b) => b.name === confirming);
  const pendingSafe = pending?.items.filter((i) => i.safe) ?? [];

  return (
    <>
      {pending && (
        <ConfirmClean
          request={{
            kind: "cache",
            title: t("browsers.confirm_title", { name: pending.name }),
            items: pendingSafe.map((i) => i.label),
            bytes: pendingSafe.reduce((a, i) => a + i.size_bytes, 0),
          }}
          busy={cleaning === pending.name}
          onConfirm={() => cleanPaths(pending.name, pendingSafe.map((i) => i.path))}
          onCancel={() => setConfirming(null)}
        />
      )}

      <div className="view-head">
        <div>
          <h2 className="view-title">{t("browsers.title")}</h2>
          <p className="view-sub">{t("browsers.sub")}</p>
        </div>
        <button className="btn" onClick={scan} disabled={scanning}>
          {scanning ? t("browsers.scanning") : t("browsers.rescan")}
        </button>
      </div>

      <div className="banner-info">{t("browsers.info_banner")}</div>

      {error && (
        <div className="banner-error">
          <span>{error}</span>
          <button className="btn-ghost" onClick={() => setError(null)}>{t("browsers.dismiss")}</button>
        </div>
      )}

      {scanning && !reports && (
        <div className="empty-state">
          <div className="spinner" />
          <p>{t("browsers.scanning_empty")}</p>
        </div>
      )}

      {reports && reports.length === 0 && (
        <div className="empty-state"><p>{t("browsers.empty")}</p></div>
      )}

      {reports?.map((b) => {
        const safeItems = b.items.filter((i) => i.safe);
        const safeTotal = safeItems.reduce((a, i) => a + i.size_bytes, 0);
        return (
          <div key={b.name} className="browser-card">
            <div className="browser-head">
              <div>
                <span className="finding-name">{b.name}</span>
                <span className="view-sub" style={{ marginLeft: 10 }}>
                  {t("browsers.cache_amount", { size: formatBytes(b.total_bytes) })}
                </span>
              </div>
              {safeItems.length > 0 && (
                <button
                  className="btn-clean"
                  disabled={cleaning === b.name}
                  onClick={() => setConfirming(b.name)}
                >
                  {cleaning === b.name
                    ? t("browsers.cleaning")
                    : t("browsers.clean_all_safe", { size: formatBytes(safeTotal) })}
                </button>
              )}
            </div>
            <div className="browser-items">
              {b.items.map((i) => (
                <div key={i.path} className="browser-item">
                  <span className="child-name" title={i.path}>{translateBackendText(i.label)}</span>
                  <span className={`badge ${i.safe ? "safety-safe" : "safety-caution"}`}>
                    {i.safe ? t("browsers.safe") : t("browsers.review")}
                  </span>
                  <div className="child-bar">
                    <div
                      className="child-fill"
                      style={{ width: `${Math.max(1, (i.size_bytes / b.total_bytes) * 100)}%` }}
                    />
                  </div>
                  <span className="child-size">{formatBytes(i.size_bytes)}</span>
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </>
  );
}
