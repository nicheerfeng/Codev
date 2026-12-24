import "../styles/globals.css";

import { TooltipProvider } from "@/components/ui/tooltip";
import { ThemeProvider } from "@/modules/theme";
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
