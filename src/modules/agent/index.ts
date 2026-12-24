export { WebAgentControl } from "./BrowserControls";
export { AgentPane } from "./AgentPaneLazy";
export { composeExplorerPathDropTargets, createAgentComposerPathDropTarget, useNativeAgentDrop } from "./drop";
export { useAgentReminderPreferences } from "./reminders/preferences";
export { useTaskbarUnreadBadge } from "./reminders/useTaskbarUnreadBadge";
export { setAgentPanelVisible, subscribeDesktopWindowFocus } from "./reminders/visibility";
export { disconnectDesktop, flushPendingDraftSave, useAgentStore } from "./store";
export { BotOrb } from "./bot/BotOrb";
export { BotWorkspaceView } from "./bot/BotWorkspaceView";
export {
  computeBotMood,
  countNeedsYou,
  subscribeBotStorageSync,
  useBotPrototypeStore,
} from "./bot/store";
export { useDesktopBotFloatLifecycle } from "./bot/useDesktopBotFloatLifecycle";
