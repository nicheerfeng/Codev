import "../styles/globals.css";

import { TooltipProvider } from "@/components/ui/tooltip";
import { ThemeProvider } from "@/modules/theme";
import { getCurrentWindow } from "@tauri-apps/api/window";
import ReactDOM from "react-dom/client";
import { BotFloatApp } from "./BotFloatApp";

document.documentElement.dataset.chrome = "borderless";
document.documentElement.dataset.botFloat = "true";
document.documentElement.style.backgroundColor = "transparent";

// Replace default WebView2 browser context menu across the floating utility window.
window.addEventListener("contextmenu", (event) => {
  event.preventDefault();
});

ReactDOM.createRoot(document.getElementById("bot-root") as HTMLElement).render(
  <ThemeProvider manageWindowMaterial={false}>
    <TooltipProvider>
      <BotFloatApp />
    </TooltipProvider>
  </ThemeProvider>,
);

const showWindow = () => {
  getCurrentWindow()
    .show()
    .catch((e) => console.error("bot-float show failed:", e));
};
setTimeout(showWindow, 50);
setTimeout(showWindow, 400);
