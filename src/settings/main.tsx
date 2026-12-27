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

ReactDOM.createRoot(
  document.getElementById("settings-root") as HTMLElement,
).render(
  <ThemeProvider>
    {isAgentSettings ? (
      <Suspense fallback={null}>
        <LazyAgentSettingsWindow initialPanel={initialAgentPanel} />
      </Suspense>
    ) : (
      <SettingsApp />
    )}
  </ThemeProvider>,
);

const showWindow = () => {
  getCurrentWindow()
    .show()
    .catch((e) => console.error("settings show failed:", e));
};
setTimeout(showWindow, 50);
setTimeout(showWindow, 500);
