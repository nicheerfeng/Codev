export { WebPane, type WebProbeResult } from "./WebPane";
export { WebStack } from "./WebStackLazy";
export {
  closeChildWebview,
  isTauriWebRuntime,
  pruneChildWebviews,
} from "./childWebview";
export {
  loadRecentWebUrls,
  normalizeWebUrl,
  rememberRecentWebUrl,
  webHostLabel,
  webTabTitle,
} from "@/shared/web-url";
