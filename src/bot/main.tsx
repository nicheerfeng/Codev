import { getCurrentWindow } from "@tauri-apps/api/window";
import ReactDOM from "react-dom/client";
import { isTauri } from "@/shared/ipc";
import { BotFloatApp } from "./BotFloatApp";
import { BotOverlayApp } from "./BotOverlayApp";

document.documentElement.dataset.chrome = "borderless";
document.documentElement.dataset.botFloat = "true";
document.documentElement.style.backgroundColor = "transparent";

// Replace default WebView2 browser context menu across the floating utility window.
window.addEventListener("contextmenu", (event) => {
  event.preventDefault();
});

const isOverlay = isTauri() && getCurrentWindow().label === "bot-overlay";

ReactDOM.createRoot(document.getElementById("bot-root") as HTMLElement).render(
  isOverlay ? <BotOverlayApp /> : <BotFloatApp />,
);
