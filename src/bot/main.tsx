import ReactDOM from "react-dom/client";
import { BotFloatApp } from "./BotFloatApp";
import { BotOverlayApp } from "./BotOverlayApp";

document.documentElement.dataset.chrome = "borderless";
document.documentElement.dataset.botFloat = "true";
document.documentElement.style.backgroundColor = "transparent";

// Replace default WebView2 browser context menu across the floating utility window.
window.addEventListener("contextmenu", (event) => {
  event.preventDefault();
});

const isOverlay = new URLSearchParams(window.location.search).get("mode") === "overlay";

ReactDOM.createRoot(document.getElementById("bot-root") as HTMLElement).render(
  isOverlay ? <BotOverlayApp /> : <BotFloatApp />,
);
