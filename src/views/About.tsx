import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { useTranslation } from "react-i18next";
import logo from "../assets/jharu-mark.svg";
import GadgetSettings from "../components/GadgetSettings";
import LanguageSettings from "../components/LanguageSettings";

const REPO_URL = "https://github.com/riponcm/Jharu";
const MATILY_URL = "https://matily.org";

type UpdateState =
  | { phase: "idle" }
  | { phase: "checking" }
  | { phase: "uptodate" }
  | { phase: "available"; update: Update }
  | { phase: "downloading"; percent: number; update: Update }
  | { phase: "ready" }
  | { phase: "error"; message?: string; unreachable?: boolean };

export default function About() {
  const { t } = useTranslation();
  const [version, setVersion] = useState("");
  const [state, setState] = useState<UpdateState>({ phase: "idle" });

  useEffect(() => {
    getVersion().then(setVersion).catch(() => {});
  }, []);

  const open = (url: string) => invoke("open_url", { url }).catch(() => {});

  const checkForUpdates = async () => {
    setState({ phase: "checking" });
    try {
      const update = await check();
      setState(update ? { phase: "available", update } : { phase: "uptodate" });
    } catch {
      setState({ phase: "error", unreachable: true });
    }
  };

  const install = async (update: Update) => {
    setState({ phase: "downloading", percent: 0, update });
    try {
      let total = 0;
      let received = 0;
      await update.downloadAndInstall((event) => {
        if (event.event === "Started") {
          total = event.data.contentLength ?? 0;
        } else if (event.event === "Progress") {
          received += event.data.chunkLength;
          const percent = total ? Math.round((received / total) * 100) : 0;
          setState({ phase: "downloading", percent, update });
        }
      });
      setState({ phase: "ready" });
    } catch (e) {
      setState({ phase: "error", message: String(e) });
    }
  };

  return (
    <>
      <div className="view-head">
        <div>
          <h2 className="view-title">{t("about.title")}</h2>
          <p className="view-sub">{t("about.sub")}</p>
        </div>
      </div>

      <LanguageSettings />
      <GadgetSettings />

      <div className="about-card">
        <img src={logo} alt={t("about.logo_alt")} className="about-logo" />
        <h2 className="about-name">Jharu</h2>
        <p className="about-version">{t("about.version", { version: version || "0.1.0" })}</p>
        <p className="about-tagline">{t("about.tagline")}</p>

        <div className="about-update">
          {state.phase === "idle" && (
            <button className="btn" onClick={checkForUpdates}>{t("about.update.check")}</button>
          )}
          {state.phase === "checking" && (
            <span className="about-status">
              <span className="spinner sm inline" /> {t("about.update.checking")}
            </span>
          )}
          {state.phase === "uptodate" && (
            <span className="about-status ok">{t("about.update.uptodate")}</span>
          )}
          {state.phase === "available" && (
            <span className="confirm">
              <span className="about-status">
                {t("about.update.available", { version: state.update.version })}
              </span>
              <button className="btn" onClick={() => install(state.update)}>
                {t("about.update.install")}
              </button>
            </span>
          )}
          {state.phase === "downloading" && (
            <div className="about-progress">
              <div className="child-bar wide">
                <div className="child-fill" style={{ width: `${state.percent}%` }} />
              </div>
              <span className="about-status">
                {t("about.update.downloading", { percent: state.percent })}
              </span>
            </div>
          )}
          {state.phase === "ready" && (
            <span className="confirm">
              <span className="about-status ok">{t("about.update.ready")}</span>
              <button className="btn" onClick={() => relaunch()}>{t("about.update.restart")}</button>
            </span>
          )}
          {state.phase === "error" && (
            <span className="confirm">
              <span className="about-status err">
                {state.unreachable ? t("about.update.unreachable") : state.message}
              </span>
              <button className="btn-ghost" onClick={checkForUpdates}>{t("about.update.try_again")}</button>
            </span>
          )}
        </div>

        <div className="about-links">
          <button className="btn" onClick={() => open(REPO_URL)}>
            {t("about.star_github")}
          </button>
          <button className="btn-ghost" onClick={() => open(`${REPO_URL}/issues`)}>
            {t("about.report_issue")}
          </button>
        </div>

        <div className="about-foot">
          <p>
            {t("about.product_of")}{" "}
            <button className="linklike" onClick={() => open(MATILY_URL)}>Matily.org</button>
          </p>
          <p className="about-fineprint">{t("about.fineprint")}</p>
        </div>
      </div>
    </>
  );
}
