import { invokeIpc } from "./core";

export function appDbUiLoadAll(): Promise<Record<string, string>> {
  return invokeIpc<Record<string, string>>("app_db_ui_load_all");
}

export function appDbUiSet(key: string, value: string): Promise<void> {
  return invokeIpc<void>("app_db_ui_set", { key, value });
}

export interface DbColumnInfo {
  name: string;
  colType: string;
  notNull: boolean;
  primaryKey: boolean;
}

export interface DbTableSummary {
  name: string;
  category: string;
  internal: boolean;
  rowCount: number;
  columns: DbColumnInfo[];
}

export interface DbOverview {
  dbPath: string;
  fileSizeBytes: number;
  schemaVersion: number;
  tables: DbTableSummary[];
}

export interface DbRowsPage {
  table: string;
  columns: string[];
  rows: unknown[][];
  totalRows: number;
  limit: number;
  offset: number;
  maskedColumns: string[];
}

export interface DbSqlResult {
  columns: string[];
  rows: unknown[][];
  truncated: boolean;
  elapsedMs: number;
}

export function appDbInspectOverview(): Promise<DbOverview> {
  return invokeIpc<DbOverview>("app_db_inspect_overview");
}

export function appDbInspectTable(args: {
  table: string;
  search?: string;
  sortBy?: string;
  sortDesc?: boolean;
  limit?: number;
  offset?: number;
}): Promise<DbRowsPage> {
  return invokeIpc<DbRowsPage>("app_db_inspect_table", args);
}

export function appDbInspectSql(args: {
  sql: string;
  maxRows?: number;
}): Promise<DbSqlResult> {
  return invokeIpc<DbSqlResult>("app_db_inspect_sql", args);
}

export function appDbNotepadLoad<T>() {
  return invokeIpc<T>("app_db_notepad_load");
}

export function appDbNotepadSave(pad: unknown) {
  return invokeIpc<number>("app_db_notepad_save", { pad });
}

export function agentHostBootstrap<T>(): Promise<T> {
  return invokeIpc<T>("agent_host_bootstrap");
}

export function codevInstallStamp(): Promise<string | null> {
  return invokeIpc<string | null>("codev_install_stamp");
}

export function openSettingsWindow(): Promise<void> {
  return invokeIpc<void>("open_settings_window");
}

export function openAgentSettingsWindow(panel?: string): Promise<void> {
  return invokeIpc<void>("open_agent_settings_window", {
    panel: panel ?? null,
  });
}

export function openAgentUsageWindow(): Promise<void> {
  return invokeIpc<void>("open_agent_usage_window");
}

export function openBotWorkspaceWindow(): Promise<void> {
  return invokeIpc<void>("open_bot_workspace_window");
}

export interface BotAppearancePack {
  id: string;
  displayName: string;
  description?: string;
  kind: "image" | "sprite" | "widget";
  source: "managed" | "codex";
  assetPath: string;
  htmlContent?: string;
  spriteVersion?: number;
  cols?: number;
  rows?: number;
  fps?: number;
  pixelated?: boolean;
}

export function isBotFloatOpen(): Promise<boolean> {
  return invokeIpc<boolean>("is_bot_float_open");
}

export function openBotFloatWindow(options?: {
  orbPx?: number;
  alwaysOnTop?: boolean;
  x?: number;
  y?: number;
  focus?: boolean;
}): Promise<void> {
  return invokeIpc<void>("open_bot_float_window", {
    orbPx: options?.orbPx,
    alwaysOnTop: options?.alwaysOnTop,
    x: options?.x,
    y: options?.y,
    focus: options?.focus,
  });
}

export function openBotSettingsInMain(): Promise<void> {
  return invokeIpc<void>("open_bot_settings_in_main");
}

export function popupBotOrbMenu(
  expanded: boolean,
  alwaysOnTop?: boolean,
): Promise<void> {
  return invokeIpc<void>("popup_bot_orb_menu", { expanded, alwaysOnTop });
}

export function setBotFloatExpanded(
  expanded: boolean,
  orbPx?: number,
  size?: { width?: number; height?: number },
): Promise<void> {
  return invokeIpc<void>("set_bot_float_expanded", {
    expanded,
    orbPx,
    width: size?.width,
    height: size?.height,
  });
}

export function setBotFloatOrbSize(orbPx: number): Promise<void> {
  return invokeIpc<void>("set_bot_float_orb_size", { orbPx });
}

export function setBotFloatAlwaysOnTop(alwaysOnTop: boolean): Promise<void> {
  return invokeIpc<void>("set_bot_float_always_on_top", { alwaysOnTop });
}

export interface BotOrbStatusPayload {
  mood: "idle" | "working" | "alert";
  needsYouCount: number;
  unreadCount?: number;
  chiefName?: string | null;
  previewId?: string | null;
  previewTitle?: string | null;
  previewText?: string | null;
}

export interface BotOverlayPayload {
  kind: "hover" | "toast";
  title: string;
  text: string;
  mood: "idle" | "working" | "alert";
  statusText?: string | null;
  placedBelow: boolean;
}

export function syncBotOrbStatus(
  mood: "idle" | "working" | "alert",
  needsYouCount: number,
  preview?: {
    unreadCount?: number;
    chiefName?: string | null;
    previewId?: string | null;
    previewTitle?: string | null;
    previewText?: string | null;
  },
): Promise<void> {
  return invokeIpc<void>("sync_bot_orb_status", {
    mood,
    needsYouCount,
    unreadCount: preview?.unreadCount,
    chiefName: preview?.chiefName,
    previewId: preview?.previewId,
    previewTitle: preview?.previewTitle,
    previewText: preview?.previewText,
  });
}

export function showBotOverlay(payload: {
  kind: "hover" | "toast";
  title: string;
  text: string;
  mood: "idle" | "working" | "alert";
  statusText?: string | null;
}): Promise<void> {
  return invokeIpc<void>("show_bot_overlay", {
    kind: payload.kind,
    title: payload.title,
    text: payload.text,
    mood: payload.mood,
    statusText: payload.statusText ?? null,
  });
}

export function hideBotOverlay(): Promise<void> {
  return invokeIpc<void>("hide_bot_overlay");
}

export function getBotOverlayData(): Promise<BotOverlayPayload | null> {
  return invokeIpc<BotOverlayPayload | null>("get_bot_overlay_data");
}

export function openBotFromOverlay(): Promise<void> {
  return invokeIpc<void>("open_bot_from_overlay");
}

export function getBotOrbStatus(): Promise<BotOrbStatusPayload> {
  return invokeIpc<BotOrbStatusPayload>("get_bot_orb_status");
}

export function resetBotFloatPosition(): Promise<void> {
  return invokeIpc<void>("reset_bot_float_position");
}

export function openFileInMainFromBot(path: string): Promise<void> {
  return invokeIpc<void>("open_file_in_main_from_bot", { path });
}

export function focusSessionInMainFromBot(sessionId: string): Promise<void> {
  return invokeIpc<void>("focus_session_in_main_from_bot", { sessionId });
}

export function botAppearancesDir(): Promise<string> {
  return invokeIpc<string>("bot_appearances_dir");
}

export function botAppearancesList(includeCodexPets = true): Promise<BotAppearancePack[]> {
  return invokeIpc<BotAppearancePack[]>("bot_appearances_list", { includeCodexPets });
}

export function botAppearanceImportImage(sourcePath: string): Promise<BotAppearancePack> {
  return invokeIpc<BotAppearancePack>("bot_appearance_import_image", { sourcePath });
}

export function botAppearanceImportPetDir(sourceDir: string): Promise<BotAppearancePack> {
  return invokeIpc<BotAppearancePack>("bot_appearance_import_pet_dir", { sourceDir });
}

export function botAppearanceDelete(packId: string): Promise<void> {
  return invokeIpc<void>("bot_appearance_delete", { packId });
}

export function hideBotFloatWindow(): Promise<void> {
  return invokeIpc<void>("hide_bot_float_window");
}

export function closeBotFloatWindow(): Promise<void> {
  return invokeIpc<void>("close_bot_float_window");
}

export function focusMainWindowFromBot(): Promise<void> {
  return invokeIpc<void>("focus_main_window_from_bot");
}

export function setWindowMaterial(args: {
  glass: boolean;
  dark: boolean;
  followSystem: boolean;
}): Promise<boolean> {
  return invokeIpc<boolean>("set_window_material", args);
}

export function githubLatestRelease<T>(channel: "codev" | "pi"): Promise<T> {
  return invokeIpc<T>("github_latest_release", { channel });
}
