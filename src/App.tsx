import { type ReactNode, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import Overview from "./views/Overview";
import DevClean from "./views/DevClean";
import DeepClean from "./views/DeepClean";
import Browsers from "./views/Browsers";
import Uninstaller from "./views/Uninstaller";
import DriveHealth from "./views/DriveHealth";
import Junk from "./views/Junk";
import Models from "./views/Models";
import Python from "./views/Python";
import Desktop from "./views/Desktop";
import Worktrees from "./views/Worktrees";
import RecycleBin from "./views/RecycleBin";
import Projects from "./views/Projects";
import SystemSpace from "./views/SystemSpace";
import Duplicates from "./views/Duplicates";
import History from "./views/History";
import Sandboxes from "./views/Sandboxes";
import AiTools from "./views/AiTools";
import Speed from "./views/Speed";
import Startup from "./views/Startup";
import About from "./views/About";
import TitleBar from "./components/TitleBar";
import { formatBytes, isMac } from "./format";
import { PLATFORM_CONTEXT } from "./i18n";
import type { AccessStatus } from "./types";
import logo from "./assets/jharu-mark.svg";
import "./App.css";

type View =
  | "overview"
  | "dev"
  | "models"
  | "python"
  | "projects"
  | "worktrees"
  | "ai"
  | "deep"
  | "dupes"
  | "sandboxes"
  | "system"
  | "junk"
  | "desktop"
  | "browsers"
  | "bin"
  | "uninstall"
  | "speed"
  | "startup"
  | "health"
  | "history"
  | "about";

type NavGroupId = "developer" | "disk" | "manage" | "insight";
type NavEntry = { id: View; icon: string };

// Grouped so nineteen tabs stay findable: what to clean, where the space
// went, what to manage, and how the drive is doing.
const NAV: { group?: NavGroupId; items: NavEntry[] }[] = [
  {
    items: [{ id: "overview", icon: "◎" }],
  },
  {
    group: "developer",
    items: [
      { id: "dev", icon: "⌘" },
      { id: "models", icon: "◈" },
      { id: "python", icon: "◐" },
      { id: "projects", icon: "▥" },
      { id: "worktrees", icon: "⑂" },
      { id: "ai", icon: "✦" },
    ],
  },
  {
    group: "disk",
    items: [
      { id: "deep", icon: "◉" },
      { id: "dupes", icon: "⧉" },
      { id: "sandboxes", icon: "▣" },
      { id: "system", icon: "▦" },
      { id: "junk", icon: "▤" },
      { id: "desktop", icon: "▢" },
      { id: "browsers", icon: "◍" },
    ],
  },
  {
    group: "manage",
    items: [
      { id: "bin", icon: "♻" },
      { id: "uninstall", icon: "✕" },
      { id: "speed", icon: "↯" },
      { id: "startup", icon: "⏻" },
    ],
  },
  {
    group: "insight",
    items: [
      { id: "health", icon: "♥" },
      { id: "history", icon: "◔" },
      { id: "about", icon: "◈" },
    ],
  },
];

// Views whose scans or removals can run for minutes. They stay mounted once
// opened, so their progress survives switching tabs.
const KEPT: View[] = ["worktrees", "projects", "system", "dupes", "sandboxes", "ai", "speed"];

function App() {
  const { t } = useTranslation();
  const [view, setView] = useState<View>("overview");
  const [recovered, setRecovered] = useState(0);
  const [access, setAccess] = useState<AccessStatus | null>(null);
  const [accessDismissed, setAccessDismissed] = useState(false);
  const [opened, setOpened] = useState<Set<View>>(() => new Set());

  useEffect(() => {
    if (KEPT.includes(view)) setOpened((o) => (o.has(view) ? o : new Set(o).add(view)));
  }, [view]);

  // Renders a long-running view once it has been opened, hidden while
  // another tab is showing.
  const kept = (id: View, el: ReactNode) =>
    (opened.has(id) || view === id) && (
      <div style={{ display: view === id ? undefined : "none" }}>{el}</div>
    );

  const addRecovered = (bytes: number) => setRecovered((r) => r + bytes);

  const checkAccess = () => {
    invoke<AccessStatus>("check_access").then(setAccess).catch(() => {});
  };

  useEffect(() => {
    checkAccess();
  }, []);

  const navLabel = (id: View) => t(`app.nav.${id}`, { context: PLATFORM_CONTEXT });
  const navSub = (id: View) => t(`app.nav.${id}_sub`, { context: PLATFORM_CONTEXT });

  return (
    <div className="shell">
      <aside className="sidebar">
        {/* macOS draws its traffic lights over this band (tauri.macos.conf.json),
            level with the title bar beside it; it also drags the window. */}
        {isMac && <div className="mac-lights" data-tauri-drag-region />}
        <div className="brand" data-tauri-drag-region>
          <img src={logo} alt="" className="brand-logo" />
          <div>
            <h1>Jharu</h1>
            <p className="subtitle">{t("app.subtitle")}</p>
          </div>
        </div>
        <nav className="nav">
          {NAV.map((g) => (
            <div key={g.group ?? "top"} className="nav-group">
              {g.group && <span className="nav-group-title">{t(`app.groups.${g.group}`)}</span>}
              {g.items.map((n) => (
                <button
                  key={n.id}
                  className={`nav-item ${view === n.id ? "is-active" : ""}`}
                  onClick={() => setView(n.id)}
                >
                  <span className="nav-icon">{n.icon}</span>
                  <span className="nav-text">
                    <span className="nav-label">{navLabel(n.id)}</span>
                    <span className="nav-sub">{navSub(n.id)}</span>
                  </span>
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          {recovered > 0 && (
            <div className="recovered-tile">
              <span className="metric-label">{t("app.recovered_session")}</span>
              <span className="recovered-value">{formatBytes(recovered)}</span>
            </div>
          )}
          <p className="footnote left">
            {t("app.trash_footnote", { context: PLATFORM_CONTEXT })}
          </p>
          <p className="footnote left brandline">{t("app.brandline")}</p>
        </div>
      </aside>

      <div className="main-col">
        <TitleBar
          title={navLabel(view)}
          onSettings={() => setView("about")}
        />
        <div className="content-scroll">
          <main className="content">
            {access?.needs_prompt && !accessDismissed && (
              <div className="banner-access">
                <div>
                  <strong>{t("app.access.title")}</strong>
                  <p className="view-sub">{t("app.access.body")}</p>
                </div>
                <div className="confirm">
                  <button
                    className="btn"
                    onClick={() => invoke("open_access_settings").catch(() => {})}
                  >
                    {t("app.access.open_settings")}
                  </button>
                  <button className="btn-ghost" onClick={checkAccess}>
                    {t("app.access.recheck")}
                  </button>
                  <button className="btn-ghost" onClick={() => setAccessDismissed(true)}>
                    {t("app.access.later")}
                  </button>
                </div>
              </div>
            )}

            {view === "overview" && <Overview onNavigate={(v) => setView(v as View)} />}
            {view === "dev" && <DevClean onRecovered={addRecovered} />}
            {view === "models" && <Models onRecovered={addRecovered} />}
            {view === "python" && <Python onRecovered={addRecovered} />}
            {kept("projects", <Projects onRecovered={addRecovered} />)}
            {kept("worktrees", <Worktrees onRecovered={addRecovered} />)}
            {kept("ai", <AiTools onRecovered={addRecovered} onOpen={(v) => setView(v as View)} />)}
            {view === "deep" && <DeepClean onRecovered={addRecovered} />}
            {kept("dupes", <Duplicates onRecovered={addRecovered} />)}
            {kept("sandboxes", <Sandboxes onRecovered={addRecovered} />)}
            {kept("system", <SystemSpace onRecovered={addRecovered} />)}
            {view === "junk" && <Junk onRecovered={addRecovered} />}
            {view === "desktop" && <Desktop onRecovered={addRecovered} />}
            {view === "browsers" && <Browsers onRecovered={addRecovered} />}
            {view === "bin" && <RecycleBin onRecovered={addRecovered} />}
            {view === "uninstall" && <Uninstaller onRecovered={addRecovered} />}
            {kept("speed", <Speed />)}
            {view === "startup" && <Startup />}
            {view === "health" && <DriveHealth />}
            {view === "history" && <History onRecovered={addRecovered} />}
            {view === "about" && <About />}
          </main>
        </div>
      </div>
    </div>
  );
}

export default App;
