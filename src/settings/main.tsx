import "../styles/globals.css";

import { IS_WINDOWS, USE_CUSTOM_WINDOW_CONTROLS } from "@/lib/platform";
import { ThemeProvider } from "@/modules/theme";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { lazy, Suspense } from "react";
import ReactDOM from "react-dom/client";
import { SettingsApp } from "./SettingsApp";

const LazyAgentSettingsWindow = lazy(() =>
  import("@/modules/agent").then((m) => ({ default: m.AgentSettingsWindow })),
);
const LazyAgentUsageWindow = lazy(() =>
  import("@/modules/agent").then((m) => ({ default: m.AgentUsageWindow })),
);
const LazyBotWorkspaceWindow = lazy(() =>
  import("@/modules/agent").then((m) => ({ default: m.BotWorkspaceWindow })),
);

const OPAQUE_WINDOW =
  IS_WINDOWS || import.meta.env.VITE_CODEV_OPAQUE_WINDOW === "1";

if (USE_CUSTOM_WINDOW_CONTROLS) {
  document.documentElement.dataset.chrome = "borderless";
  if (OPAQUE_WINDOW) document.documentElement.dataset.windowOpacity = "opaque";
}

const params = new URLSearchParams(window.location.search);
const view = params.get("view");
const initialAgentPanel = params.get("panel");

const VIEW_TITLES: Record<string, string> = {
  agent: "Codev — Agent Settings",
  usage: "Codev — Usage Statistics",
  bot: "Codev — Bot Workspace",
};
if (view && VIEW_TITLES[view]) {
  document.title = VIEW_TITLES[view];
}

let shown = false;
const revealWindow = () => {
  if (shown) return;
  shown = true;
  // Wait one paint frame after material + CSS apply so the first visible frame is already crisp glass.
  requestAnimationFrame(() => {
    getCurrentWindow()
      .show()
      .catch((e) => console.error("auxiliary window show failed:", e));
  });
};

// Safety fallback so the window never remains hidden even if material IPC is slow/unavailable.
setTimeout(revealWindow, 350);

function renderAuxiliaryView() {
  switch (view) {
    case "agent":
      return (
        <Suspense fallback={null}>
          <LazyAgentSettingsWindow initialPanel={initialAgentPanel} />
        </Suspense>
      );
    case "usage":
      return (
        <Suspense fallback={null}>
          <LazyAgentUsageWindow />
        </Suspense>
      );
    case "bot":
      return (
        <Suspense fallback={null}>
          <LazyBotWorkspaceWindow />
        </Suspense>
      );
    default:
      return <SettingsApp />;
  }
}

ReactDOM.createRoot(
  document.getElementById("settings-root") as HTMLElement,
).render(
  <ThemeProvider onMaterialReady={revealWindow}>
    {renderAuxiliaryView()}
  </ThemeProvider>,
);
