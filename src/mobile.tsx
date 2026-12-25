import { Toaster } from "./components/ui/sonner";
import { ThemeProvider } from "./modules/theme";
import "./styles/globals.css";
import "./mobile/pairing.css";
import ReactDOM from "react-dom/client";
import { MobileApp } from "./mobile/MobileApp";
import { TooltipProvider } from "./components/ui/tooltip";

if (matchMedia("(prefers-color-scheme: dark)").matches) document.documentElement.classList.add("dark");
if (
  typeof window !== "undefined" &&
  window.isSecureContext &&
  "serviceWorker" in navigator
) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}
const root = document.getElementById("root");
if (!root) throw new Error("Mobile root is missing");
ReactDOM.createRoot(root).render(
  <ThemeProvider>
    <TooltipProvider>
      <MobileApp />
      <Toaster position="bottom-right" />
    </TooltipProvider>
  </ThemeProvider>,
);
