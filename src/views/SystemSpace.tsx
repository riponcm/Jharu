import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useTranslation } from "react-i18next";
import { formatBytes } from "../format";
import { PLATFORM_CONTEXT, translateBackendText } from "../i18n";
import type { Reason, Safety } from "../types";
import "../styles/system-space.css";

interface Fact {
  label: string;
  text: string;
}

interface Inspect {
  label: string;
  command: string;
  admin: boolean;
  slow: boolean;
  done: boolean;
}

interface SpaceAction {
  id: string;
  label: string;
  commands: string[];
  cost: string;
  safety: Safety;
  reasons: Reason[];
  admin: boolean;
  permanent: boolean;
  undo: string | null;
  slow: boolean;
  cancellable: boolean;
  est_bytes: number | null;
  est_note: string | null;
  enabled: boolean;
  disabled_reason: string | null;
}

interface SpaceItem {
  id: string;
  title: string;
  summary: string;
  size_bytes: number | null;
  size_note: string | null;
  facts: Fact[];
  notice: string | null;
  how_to: string | null;
  info_only: boolean;
  inspect: Inspect | null;
  actions: SpaceAction[];
}

interface SpaceReport {
  platform: "windows" | "macos" | "other";
  is_admin: boolean;
  items: SpaceItem[];
}

interface InspectOutcome {
  admin_declined: boolean;
  error: string | null;
  output: string;
}

interface RunOutcome {
  action_id: string;
  ok: boolean;
  skipped: string | null;
  freed_bytes: number | null;
  message: string;
  output: string;
  admin_declined: boolean;
  cancelled: boolean;
  errors: string[];
}

interface Busy {
  token: string;
  /// What is running, for the progress line.
  label: string;
  cancellable: boolean;
  stage: string;
}

/// Explanations quote commands in `backticks`; show those as code.
function withCode(text: string) {
  return text.split("`").map((part, n) => (n % 2 ? <code key={n}>{part}</code> : part));
}

function Reasons({ reasons }: { reasons: Reason[] }) {
  return (
    <ul className="safety-reasons">
      {reasons.map((r) => (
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

export default function SystemSpace({ onRecovered }: { onRecovered: (bytes: number) => void }) {
  const { t } = useTranslation();
  const [report, setReport] = useState<SpaceReport | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [confirming, setConfirming] = useState<{ item: SpaceItem; action: SpaceAction } | null>(null);
  const [understood, setUnderstood] = useState(false);
  const [notice, setNotice] = useState<{ tone: "info" | "error"; lines: string[]; output?: string } | null>(null);
  const activeToken = useRef<string | null>(null);

  const scan = async () => {
    setScanning(true);
    try {
      setReport(await invoke<SpaceReport>("system_space_scan"));
    } catch (e) {
      setError(String(e));
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    scan();
    let unlisten: UnlistenFn | undefined;
    listen<{ token: string; stage: string }>("system-space-progress", (event) => {
      if (event.payload.token !== activeToken.current) return;
      setBusy((b) => (b ? { ...b, stage: event.payload.stage } : b));
    }).then((u) => (unlisten = u));
    return () => unlisten?.();
  }, []);

  const begin = (label: string, cancellable: boolean) => {
    const token = `ss:${Math.random()}`;
    activeToken.current = token;
    setBusy({ token, label, cancellable, stage: t("system_space.starting") });
    setNotice(null);
    setError(null);
    return token;
  };

  const finish = () => {
    activeToken.current = null;
    setBusy(null);
  };

  const inspect = async (item: SpaceItem) => {
    if (!item.inspect) return;
    const token = begin(item.inspect.label, false);
    try {
      const r = await invoke<InspectOutcome>("system_space_inspect", { itemId: item.id, token });
      if (r.admin_declined) {
        setNotice({
          tone: "info",
          lines: [t("system_space.admin_declined_inspect")],
        });
      } else if (r.error) {
        setNotice({ tone: "error", lines: [r.error], output: r.output });
      }
      await scan();
    } catch (e) {
      setError(String(e));
    } finally {
      finish();
    }
  };

  const run = async (item: SpaceItem, action: SpaceAction) => {
    setConfirming(null);
    setUnderstood(false);
    const token = begin(action.label, action.cancellable);
    try {
      const r = await invoke<RunOutcome>("system_space_run", { actionId: action.id, token });
      const lines: string[] = [];
      if (r.admin_declined) lines.push(r.message);
      else if (r.skipped) lines.push(t("system_space.skipped_msg", { reason: r.skipped }));
      else if (r.cancelled) lines.push(r.message);
      else if (r.ok) lines.push(r.message || t("system_space.done"));
      lines.push(...r.errors);
      setNotice({ tone: r.ok || r.admin_declined || r.skipped || r.cancelled ? "info" : "error", lines, output: r.output });
      // Docker frees space inside its own disk image, not on the drive.
      if (r.ok && r.freed_bytes && item.id !== "docker") onRecovered(r.freed_bytes);
      await scan();
    } catch (e) {
      setError(String(e));
    } finally {
      finish();
    }
  };

  const cancel = () => {
    if (busy) invoke("system_space_cancel", { token: busy.token }).catch(() => {});
  };

  const working = busy != null;

  return (
    <>
      {confirming && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={() => setConfirming(null)}>
          <div className="modal ss-modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="modal-title">{t("system_space.modal.title", { label: confirming.action.label })}</h3>
            <p className="modal-body">{confirming.action.cost}</p>
            {confirming.action.permanent ? (
              <p className="modal-warn">
                {t("system_space.modal.permanent", { context: PLATFORM_CONTEXT })}
              </p>
            ) : (
              confirming.action.undo && (
                <p className="modal-body">
                  {withCode(confirming.action.undo)}
                </p>
              )
            )}
            {confirming.action.admin && (
              <p className="modal-body">
                {t("system_space.modal.admin", { context: PLATFORM_CONTEXT })}
              </p>
            )}
            {confirming.action.slow && (
              <p className="modal-body">
                {t("system_space.modal.slow")}
              </p>
            )}
            <div className="modal-items">
              {confirming.action.commands.map((c) => (
                <code key={c} className="modal-item">{c}</code>
              ))}
            </div>
            {confirming.action.est_bytes != null && (
              <div className="modal-total">
                <span>
                  {confirming.action.est_note
                    ? t("system_space.modal.expected_estimate")
                    : t("system_space.modal.space_freed")}
                </span>
                <strong>{formatBytes(confirming.action.est_bytes)}</strong>
              </div>
            )}
            {confirming.action.safety === "risky" && (
              <label className="ss-understand">
                <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
                {t("system_space.modal.understand_risky")}
              </label>
            )}
            <div className="modal-actions">
              <button className="btn" onClick={() => setConfirming(null)}>
                {t("system_space.modal.cancel")}
              </button>
              <button
                className="btn-danger"
                disabled={confirming.action.safety === "risky" && !understood}
                onClick={() => run(confirming.item, confirming.action)}
              >
                {t("system_space.modal.confirm")}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="view-head">
        <div>
          <h2 className="view-title">{t("system_space.title")}</h2>
          <p className="view-sub">{t("system_space.sub", { context: PLATFORM_CONTEXT })}</p>
        </div>
        <button className="btn" onClick={scan} disabled={scanning || working}>
          {scanning ? t("system_space.scanning") : t("system_space.rescan")}
        </button>
      </div>

      {error && (
        <div className="banner-error">
          <span>{error}</span>
          <button className="btn-ghost" onClick={() => setError(null)}>{t("system_space.dismiss")}</button>
        </div>
      )}

      {busy && (
        <div className="banner-info">
          <div className="meter-head">
            <span>
              {busy.label} · {busy.stage}
            </span>
            {busy.cancellable && (
              <button className="btn-ghost sm" onClick={cancel}>
                {t("system_space.cancel")}
              </button>
            )}
          </div>
          <div className="meter-track">
            <div className="meter-fill ss-indeterminate" />
          </div>
          <p className="model-meta">
            {busy.cancellable
              ? t("system_space.busy_cancellable")
              : t("system_space.busy_non_cancellable")}
          </p>
        </div>
      )}

      {notice && !busy && (
        <div className={notice.tone === "error" ? "banner-error ss-notice" : "banner-info ss-notice"}>
          <div>
            {notice.lines.map((l) => (
              <p key={l}>{l}</p>
            ))}
            {notice.output && (
              <details>
                <summary>{t("system_space.command_output")}</summary>
                <pre className="ss-output">{notice.output}</pre>
              </details>
            )}
          </div>
          <button className="btn-ghost" onClick={() => setNotice(null)}>{t("system_space.dismiss")}</button>
        </div>
      )}

      {scanning && !report && (
        <div className="empty-state">
          <div className="spinner" />
          <p>{t("system_space.scanning_empty")}</p>
        </div>
      )}

      {report && (
        <>
          <div className="banner-info">
            {t("system_space.info_banner", { context: PLATFORM_CONTEXT })}
            {report.is_admin && ` ${t("system_space.running_as_admin")}`}
          </div>

          {report.items.length === 0 && (
            <div className="empty-state">
              <p>{t("system_space.empty")}</p>
            </div>
          )}

          {report.items.map((item) => (
            <section key={item.id} className="ss-card">
              <div className="ss-head">
                <div className="ss-head-main">
                  <h3 className="ss-title">
                    {item.title}
                    {item.info_only && <span className="badge stale">{t("system_space.info_only")}</span>}
                  </h3>
                  <p className="ss-summary">{item.summary}</p>
                </div>
                <div className="ss-size">
                  <span className="size">{item.size_bytes != null ? formatBytes(item.size_bytes) : "—"}</span>
                  {item.size_note && <span className="model-meta">{item.size_note}</span>}
                </div>
              </div>

              {item.notice && <div className="banner-info ss-inline">{item.notice}</div>}

              {item.facts.length > 0 && (
                <dl className="ss-facts">
                  {item.facts.map((f) => (
                    <div key={f.label + f.text} className="ss-fact">
                      <dt>{f.label}</dt>
                      <dd>{f.text}</dd>
                    </div>
                  ))}
                </dl>
              )}

              {item.how_to && <p className="ss-howto">{item.how_to}</p>}

              {item.inspect && (
                <div className="ss-inspect">
                  <div>
                    <code className="ss-command">{item.inspect.command}</code>
                    <p className="model-meta">
                      {t("system_space.read_only")}
                      {item.inspect.admin && ` ${t("system_space.asks_admin", { context: PLATFORM_CONTEXT })}`}
                      {item.inspect.slow && ` ${t("system_space.takes_a_minute")}`}
                    </p>
                  </div>
                  <button className="btn" disabled={working} onClick={() => inspect(item)}>
                    {item.inspect.done ? t("system_space.check_again") : item.inspect.label}
                  </button>
                </div>
              )}

              {item.actions.map((a) => (
                <div key={a.id} className={`ss-action ${a.enabled ? "" : "is-off"}`}>
                  <div className="ss-action-head">
                    <div className="finding-title">
                      <span className="finding-name">{a.label}</span>
                      <span className={`badge safety-${a.safety}`}>{t(`system_space.safety.${a.safety}`)}</span>
                      {a.admin && <span className="badge stale">{t("system_space.needs_admin")}</span>}
                      <span className="badge stale">
                        {a.permanent ? t("system_space.cannot_undo") : t("system_space.reversible")}
                      </span>
                    </div>
                    <div className="ss-action-run">
                      {a.est_bytes != null && (
                        <span className="ss-est">
                          {a.est_note ? "≈ " : ""}
                          {formatBytes(a.est_bytes)}
                        </span>
                      )}
                      <button
                        className="btn-clean"
                        disabled={working || !a.enabled}
                        title={a.disabled_reason ?? undefined}
                        onClick={() => {
                          setUnderstood(false);
                          setConfirming({ item, action: a });
                        }}
                      >
                        {t("system_space.run_btn")}
                      </button>
                    </div>
                  </div>
                  <p className="ss-cost">
                    <strong>{t("system_space.costs_label")}</strong> {a.cost}
                  </p>
                  {!a.enabled && a.disabled_reason && <p className="model-meta">{a.disabled_reason}</p>}
                  <Reasons reasons={a.reasons} />
                  <div className="ss-commands">
                    {a.commands.map((c) => (
                      <code key={c} className="ss-command">{c}</code>
                    ))}
                  </div>
                  {a.undo && <p className="model-meta">{t("system_space.undo_label")} {withCode(a.undo)}</p>}
                  {a.est_note && <p className="model-meta">{a.est_note}</p>}
                </div>
              ))}
            </section>
          ))}

          <p className="footnote">
            {t("system_space.footnote", { context: PLATFORM_CONTEXT })}
          </p>
        </>
      )}
    </>
  );
}
