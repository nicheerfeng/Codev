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

const OPAQUE_WINDOW =
  IS_WINDOWS || import.meta.env.VITE_CODEV_OPAQUE_WINDOW === "1";

if (USE_CUSTOM_WINDOW_CONTROLS) {
  document.documentElement.dataset.chrome = "borderless";
  if (OPAQUE_WINDOW) document.documentElement.dataset.windowOpacity = "opaque";
}

const params = new URLSearchParams(window.location.search);
const isAgentSettings = params.get("view") === "agent";
const initialAgentPanel = params.get("panel");
if (isAgentSettings) {
  document.title = "Codev — Agent Settings";
}

let shown = false;
const revealWindow = () => {
  if (shown) return;
  shown = true;
  // Wait one paint frame after material + CSS apply so the first visible frame is already crisp glass.
  requestAnimationFrame(() => {
    getCurrentWindow()
      .show()
      .catch((e) => console.error("settings show failed:", e));
  });
};

// Safety fallback so the window never remains hidden even if material IPC is slow/unavailable.
setTimeout(revealWindow, 350);

ReactDOM.createRoot(
  document.getElementById("settings-root") as HTMLElement,
).render(
  <ThemeProvider onMaterialReady={revealWindow}>
    {isAgentSettings ? (
      <Suspense fallback={null}>
        <LazyAgentSettingsWindow initialPanel={initialAgentPanel} />
      </Suspense>
    ) : (
      <SettingsApp />
    )}
  </ThemeProvider>,
);
