import {
  broadcastStoreEvent,
  createTauriLazyStore,
  subscribeStoreChange,
} from "@/lib/tauriStore";
import type { KeyBinding, ShortcutId } from "@/shared/shortcuts";
import { setI18nLocale } from "@/lib/i18n";
import type { Locale } from "@/lib/i18n/types";
import type { UnlistenFn } from "@/shared/ipc";

export type ThemePref = "system" | "light" | "dark";

export const DEFAULT_THEME_ID = "codev-default";

const LEGACY_BUILTIN_THEME_IDS = new Set([
  "claude",
  "kanagawa",
  "kanagawa-dragon",
  "tokyo-night",
  "rose-pine",
  "everforest",
  "nord",
  "gruvbox",
  "dracula",
  "solarized",
  "tide",
  "sage",
  "caffeine",
]);

/** 将已移除的内置主题迁移到新的 Codium Dark，保留自定义主题 id。 */
function migrateBuiltinThemeId(value: string | undefined): string {
  if (!value) return DEFAULT_THEME_ID;
  return LEGACY_BUILTIN_THEME_IDS.has(value) ? "codium-dark" : value;
}

export type BackgroundKind = "none" | "image";

export type GlassBackdropMode = "builtin" | "image" | "desktop";

export const DEFAULT_GLASS_PRESET_ID = "milky-way";
export const GLASS_IMAGE_HISTORY_MAX = 12;
export const GLASS_BLUR_MIN = 0;
export const GLASS_BLUR_MAX = 40;
export const GLASS_BLUR_DEFAULT = 0;
export const GLASS_DIM_MIN = 0;
export const GLASS_DIM_MAX = 70;
export const GLASS_DIM_DEFAULT = 30;

export type TerminalCursorStyle = "bar" | "block" | "underline";

export type MarkdownDefaultView = "rendered" | "raw";

export const EDITOR_THEMES = [
  "codium-dark",
  "codium-light",
  "catppuccin-mocha",
  "catppuccin-latte",
] as const;

export type EditorThemeId = (typeof EDITOR_THEMES)[number];

/** "auto" follows the active app theme's editorTheme pairing (resolved live). */
export const EDITOR_THEME_AUTO = "auto" as const;
export type EditorThemePref = typeof EDITOR_THEME_AUTO | EditorThemeId;

export function isEditorThemeId(v: unknown): v is EditorThemeId {
  return (
    typeof v === "string" && (EDITOR_THEMES as readonly string[]).includes(v)
  );
}

export const EDITOR_THEME_MODE: Record<EditorThemeId, "light" | "dark"> = {
  "codium-dark": "dark",
  "codium-light": "light",
  "catppuccin-mocha": "dark",
  "catppuccin-latte": "light",
};

export const EDITOR_THEME_LABELS: Record<EditorThemeId, string> = {
  "codium-dark": "Codium Dark",
  "codium-light": "Codium Light",
  "catppuccin-mocha": "Catppuccin Mocha",
  "catppuccin-latte": "Catppuccin Latte",
};

export type Preferences = {
  autoCheckUpdates: boolean;
  autoDownloadUpdates: boolean;
  updateCheckHours: number;
  locale: Locale;
  theme: ThemePref;
  themeId: string;
  backgroundKind: BackgroundKind;
  backgroundImageId: string | null;
  backgroundOpacity: number;
  backgroundBlur: number;
  glassBackdropMode: GlassBackdropMode;
  glassPresetId: string;
  glassImageId: string | null;
  glassImageHistory: string[];
  glassBlurPx: number;
  glassDimOpacity: number;
  editorTheme: EditorThemePref;
  editorFontSize: number;
  editorWordWrap: boolean;
  editorWordWrapColumn: number;
  markdownDefaultView: MarkdownDefaultView;
  showHidden: boolean;
  gitUiEnabled: boolean;
  gitTreeBadges: boolean;
  agentBranchPillEnabled: boolean;
  gitInboxEnabled: boolean;
  /** Multi-root workspace: imported folder roots (forward-slash paths). */
  workspaceRoots: string[];
  activeWorkspaceRoot: string | null;
  terminalCursorBlink: boolean;
  terminalCursorStyle: TerminalCursorStyle;
  terminalFontFamily: string;
  terminalFontWeight: string;
  terminalShell: string;
  terminalLetterSpacing: number;
  terminalFontSize: number;
  terminalScrollback: number;
  confirmCloseRunningTerminal: boolean;
  lastWslDistro: string | null;
  zoomLevel: number;
  defaultWorkspaceEnv: string;
  shortcuts: Record<ShortcutId, KeyBinding[]>;
  editorAutoSave: boolean;
  editorAutoSaveDelay: number;
};

export type PrefKey = keyof Preferences;

const STORE_PATH = "codev-settings.json";
const TERMINAL_FONT_SIZE_DEFAULT = 14;
const TERMINAL_FONT_SIZE_MIN = 8;
const TERMINAL_FONT_SIZE_MAX = 32;

export const TERMINAL_FONT_SIZES = [
  10, 12, 13, 14, 15, 16, 18, 20, 22, 24,
] as const;

export const EDITOR_FONT_SIZE_DEFAULT = 13;
export const EDITOR_FONT_SIZE_MIN = 8;
export const EDITOR_FONT_SIZE_MAX = 32;
export const EDITOR_FONT_SIZES = [
  10, 11, 12, 13, 14, 15, 16, 18, 20, 22, 24,
] as const;

export const EDITOR_WORD_WRAP_COLUMN_DEFAULT = 80;
export const EDITOR_WORD_WRAP_COLUMN_MIN = 20;
export const EDITOR_WORD_WRAP_COLUMN_MAX = 500;

const TERMINAL_SCROLLBACK_DEFAULT = 2000;
const TERMINAL_SCROLLBACK_MIN = 200;
const TERMINAL_SCROLLBACK_MAX = 50_000;
export const TERMINAL_SCROLLBACK_PRESETS = [
  500, 1000, 2000, 5000, 10_000, 25_000,
] as const;

export const DEFAULT_PREFERENCES: Preferences = {
  autoCheckUpdates: true,
  autoDownloadUpdates: true,
  updateCheckHours: 4,
  locale: "zh",
  theme: "system",
  themeId: DEFAULT_THEME_ID,
  backgroundKind: "none",
  backgroundImageId: null,
  backgroundOpacity: 0.5,
  backgroundBlur: 0,
  glassBackdropMode: "builtin",
  glassPresetId: DEFAULT_GLASS_PRESET_ID,
  glassImageId: null,
  glassImageHistory: [],
  glassBlurPx: GLASS_BLUR_DEFAULT,
  glassDimOpacity: GLASS_DIM_DEFAULT,
  editorTheme: EDITOR_THEME_AUTO,
  editorFontSize: EDITOR_FONT_SIZE_DEFAULT,
  editorWordWrap: false,
  editorWordWrapColumn: EDITOR_WORD_WRAP_COLUMN_DEFAULT,
  markdownDefaultView: "rendered",
  showHidden: true,
  gitUiEnabled: true,
  gitTreeBadges: false,
  agentBranchPillEnabled: false,
  gitInboxEnabled: true,
  workspaceRoots: [],
  activeWorkspaceRoot: null,
  terminalCursorBlink: false,
  terminalCursorStyle: "bar",
  terminalFontFamily: "",
  terminalFontWeight: "normal",
  terminalShell: "",
  terminalLetterSpacing: 0,
  terminalFontSize: TERMINAL_FONT_SIZE_DEFAULT,
  terminalScrollback: TERMINAL_SCROLLBACK_DEFAULT,
  confirmCloseRunningTerminal: true,
  lastWslDistro: null,
  zoomLevel: 1.0,
  defaultWorkspaceEnv: "local",
  shortcuts: {} as Record<ShortcutId, KeyBinding[]>,
  editorAutoSave: true,
  editorAutoSaveDelay: 5000,
};

const KNOWN_PREF_KEYS = new Set<string>(Object.keys(DEFAULT_PREFERENCES));

const store = createTauriLazyStore(STORE_PATH, { autoSave: 200 });

// LazyStore.onChange only fires within the writing process. The settings
// page lives in a separate webview, so writes there never reach the main
// window's subscribers. Mirror every setter through a Tauri event so any
// window can listen.
const PREFS_CHANGED_EVENT = "codev://prefs-changed";

async function writePref<K extends PrefKey>(
  key: K,
  value: Preferences[K],
): Promise<void> {
  await store.set(key, value);
  await store.save();
  await broadcastStoreEvent(PREFS_CHANGED_EVENT, { key, value });
}

export async function loadPreferences(): Promise<Preferences> {
  // Single IPC roundtrip — fetching keys individually fans out to one
  // `plugin:store|get` per setting and is the dominant boot cost.
  const entries = await store.entries();
  const map = new Map<string, unknown>(entries);
  const get = <T>(k: PrefKey): T | undefined => map.get(k) as T | undefined;
  const storedWorkspaceRoots = get<string[]>("workspaceRoots");
  const workspaceRoots = normalizeWorkspaceRoots(storedWorkspaceRoots);
  if (
    Array.isArray(storedWorkspaceRoots) &&
    JSON.stringify(storedWorkspaceRoots) !== JSON.stringify(workspaceRoots)
  ) {
    void writePref("workspaceRoots", workspaceRoots);
  }
  const storedActiveRoot = normalizeWorkspaceRoot(
    get<string | null>("activeWorkspaceRoot"),
  );
  const activeWorkspaceRoot =
    storedActiveRoot && workspaceRoots.includes(storedActiveRoot)
      ? storedActiveRoot
      : (workspaceRoots[0] ?? DEFAULT_PREFERENCES.activeWorkspaceRoot);
  if (storedActiveRoot !== activeWorkspaceRoot) {
    void writePref("activeWorkspaceRoot", activeWorkspaceRoot);
  }
  const storedThemeId = get<string>("themeId");
  const themeId = migrateBuiltinThemeId(storedThemeId);
  if (storedThemeId !== themeId) {
    void writePref("themeId", themeId);
  }

  return {
    locale: coerceLocale(get<unknown>("locale")),
    autoCheckUpdates: get<boolean>("autoCheckUpdates") ?? true,
    autoDownloadUpdates: get<boolean>("autoDownloadUpdates") ?? true,
    updateCheckHours: get<number>("updateCheckHours") ?? 4,
    theme: get<ThemePref>("theme") ?? DEFAULT_PREFERENCES.theme,
    themeId,
    backgroundKind:
      get<BackgroundKind>("backgroundKind") ??
      DEFAULT_PREFERENCES.backgroundKind,
    backgroundImageId:
      get<string | null>("backgroundImageId") ??
      DEFAULT_PREFERENCES.backgroundImageId,
    backgroundOpacity: clampBgOpacity(
      get<number>("backgroundOpacity") ?? DEFAULT_PREFERENCES.backgroundOpacity,
    ),
    backgroundBlur: clampBlur(
      get<number>("backgroundBlur") ?? DEFAULT_PREFERENCES.backgroundBlur,
    ),
    glassBackdropMode: coerceGlassBackdropMode(get<unknown>("glassBackdropMode")),
    glassPresetId: coerceGlassPresetId(get<unknown>("glassPresetId")),
    glassImageId: coerceGlassImageId(get<unknown>("glassImageId")),
    glassImageHistory: coerceGlassImageHistory(get<unknown>("glassImageHistory")),
    glassBlurPx: clampGlassBlur(get<number>("glassBlurPx")),
    glassDimOpacity: clampGlassDim(get<number>("glassDimOpacity")),
    editorTheme: ((): EditorThemePref => {
      const stored = get<string>("editorTheme");
      if (stored === EDITOR_THEME_AUTO || isEditorThemeId(stored))
        return stored;
      return DEFAULT_PREFERENCES.editorTheme;
    })(),
    editorFontSize: clampEditorFontSize(
      get<number>("editorFontSize") ?? DEFAULT_PREFERENCES.editorFontSize,
    ),
    editorWordWrap:
      get<boolean>("editorWordWrap") ?? DEFAULT_PREFERENCES.editorWordWrap,
    editorWordWrapColumn: clampEditorWordWrapColumn(
      get<number>("editorWordWrapColumn") ??
        DEFAULT_PREFERENCES.editorWordWrapColumn,
    ),
    markdownDefaultView:
      get<MarkdownDefaultView>("markdownDefaultView") === "raw"
        ? "raw"
        : "rendered",
    showHidden: true,
    gitUiEnabled:
      get<boolean>("gitUiEnabled") ?? DEFAULT_PREFERENCES.gitUiEnabled,
    gitTreeBadges:
      get<boolean>("gitTreeBadges") ?? DEFAULT_PREFERENCES.gitTreeBadges,
    agentBranchPillEnabled:
      get<boolean>("agentBranchPillEnabled") ??
      DEFAULT_PREFERENCES.agentBranchPillEnabled,
    gitInboxEnabled:
      get<boolean>("gitInboxEnabled") ?? DEFAULT_PREFERENCES.gitInboxEnabled,
    workspaceRoots,
    activeWorkspaceRoot,
    terminalCursorBlink:
      get<boolean>("terminalCursorBlink") ??
      DEFAULT_PREFERENCES.terminalCursorBlink,
    terminalCursorStyle: coerceTerminalCursorStyle(
      get<unknown>("terminalCursorStyle"),
    ),
    terminalFontFamily:
      get<string>("terminalFontFamily") ??
      DEFAULT_PREFERENCES.terminalFontFamily,
    terminalFontWeight: coerceFontWeight(
      get<string>("terminalFontWeight") ??
        DEFAULT_PREFERENCES.terminalFontWeight,
    ),
    terminalShell:
      get<string>("terminalShell") ?? DEFAULT_PREFERENCES.terminalShell,
    terminalLetterSpacing:
      get<number>("terminalLetterSpacing") ??
      DEFAULT_PREFERENCES.terminalLetterSpacing,
    terminalFontSize:
      get<number>("terminalFontSize") ?? DEFAULT_PREFERENCES.terminalFontSize,
    terminalScrollback: clampScrollback(
      get<number>("terminalScrollback") ??
        DEFAULT_PREFERENCES.terminalScrollback,
    ),
    confirmCloseRunningTerminal:
      get<boolean>("confirmCloseRunningTerminal") ??
      DEFAULT_PREFERENCES.confirmCloseRunningTerminal,
    lastWslDistro:
      get<string | null>("lastWslDistro") ?? DEFAULT_PREFERENCES.lastWslDistro,
    zoomLevel: get<number>("zoomLevel") ?? DEFAULT_PREFERENCES.zoomLevel,
    defaultWorkspaceEnv:
      get<string>("defaultWorkspaceEnv") ??
      DEFAULT_PREFERENCES.defaultWorkspaceEnv,
    shortcuts:
      get<Record<ShortcutId, KeyBinding[]>>("shortcuts") ??
      DEFAULT_PREFERENCES.shortcuts,
    editorAutoSave:
      get<boolean>("editorAutoSave") ?? DEFAULT_PREFERENCES.editorAutoSave,
    editorAutoSaveDelay: clampAutoSaveDelay(
      get<number>("editorAutoSaveDelay") ??
        DEFAULT_PREFERENCES.editorAutoSaveDelay,
    ),
  };
}

/** 校验持久化语言值，异常值回退到默认中文。 */
export function coerceLocale(value: unknown): Locale {
  return value === "zh" || value === "en" ? value : DEFAULT_PREFERENCES.locale;
}

/** 持久化界面语言并同步到其他窗口。 */
export async function setLocale(value: Locale): Promise<void> {
  const coerced = coerceLocale(value);
  setI18nLocale(coerced);
  await writePref("locale", coerced);
}

export async function setTheme(value: ThemePref): Promise<void> {
  await writePref("theme", value);
}

export async function setThemeId(value: string): Promise<void> {
  await writePref("themeId", value);
}

/** Slider stores 0..1. Actual rendered opacity is halved in SurfaceLayer
 *  so the image never exceeds 50% — keeps UI/terminal readable at any setting. */
export const BG_OPACITY_RENDER_FACTOR = 0.5;

function clampBgOpacity(v: number): number {
  if (!Number.isFinite(v)) return 0.7;
  return Math.min(1, Math.max(0, v));
}

function clampBlur(v: number): number {
  if (!Number.isFinite(v)) return 16;
  return Math.min(64, Math.max(0, Math.round(v)));
}

/** Normalizes one workspace root: backslashes to forward slashes, trims
 *  trailing slashes (except drive roots like `C:/` and the Unix root `/`),
 *  drops empties. Returns null for blank input. */
export function normalizeWorkspaceRoot(
  raw: string | null | undefined,
): string | null {
  if (!raw) return null;
  const norm = raw.replace(/\\/g, "/").trim();
  if (!norm) return null;
  if (norm === "/") return "/";
  const trimmed = norm.replace(/\/+$/, "");
  if (!trimmed.includes("/") && trimmed.endsWith(":")) return `${trimmed}/`;
  return trimmed || null;
}

/** 判定旧版本自动加入的裸盘符根，避免启动时重新展开整块磁盘。 */
function isBareDriveRoot(path: string): boolean {
  return /^[A-Za-z]:\/$/.test(path);
}

/** 规范化工作区根目录并清理旧版本的裸盘符根。 */
export function normalizeWorkspaceRoots(
  raw: string[] | null | undefined,
): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of raw) {
    const n = normalizeWorkspaceRoot(r);
    const key = n?.toLowerCase();
    if (n && !isBareDriveRoot(n) && key && !seen.has(key)) {
      seen.add(key);
      out.push(n);
    }
  }
  return out;
}

export async function setBackgroundKind(value: BackgroundKind): Promise<void> {
  await writePref("backgroundKind", value);
}

export async function setBackgroundImageId(
  value: string | null,
): Promise<void> {
  await writePref("backgroundImageId", value);
}

export async function setBackgroundOpacity(value: number): Promise<void> {
  await writePref("backgroundOpacity", clampBgOpacity(value));
}

export async function setBackgroundBlur(value: number): Promise<void> {
  await writePref("backgroundBlur", clampBlur(value));
}

export function coerceGlassBackdropMode(value: unknown): GlassBackdropMode {
  return value === "builtin" || value === "image" || value === "desktop"
    ? value
    : DEFAULT_PREFERENCES.glassBackdropMode;
}

export function coerceGlassPresetId(value: unknown): string {
  return typeof value === "string" && value.trim()
    ? value.trim()
    : DEFAULT_GLASS_PRESET_ID;
}

function coerceGlassImageId(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function coerceGlassImageHistory(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= GLASS_IMAGE_HISTORY_MAX) break;
  }
  return out;
}

export function clampGlassBlur(value: unknown): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return GLASS_BLUR_DEFAULT;
  return Math.min(GLASS_BLUR_MAX, Math.max(GLASS_BLUR_MIN, Math.round(num)));
}

export function clampGlassDim(value: unknown): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return GLASS_DIM_DEFAULT;
  return Math.min(GLASS_DIM_MAX, Math.max(GLASS_DIM_MIN, Math.round(num)));
}

export async function setGlassBackdropMode(
  value: GlassBackdropMode,
): Promise<void> {
  await writePref("glassBackdropMode", coerceGlassBackdropMode(value));
}

export async function setGlassPresetId(value: string): Promise<void> {
  await writePref("glassPresetId", coerceGlassPresetId(value));
}

export async function setGlassImageId(value: string | null): Promise<void> {
  await writePref("glassImageId", coerceGlassImageId(value));
}

export async function setGlassImageHistory(value: string[]): Promise<void> {
  await writePref("glassImageHistory", coerceGlassImageHistory(value));
}

export async function setGlassBlurPx(value: number): Promise<void> {
  await writePref("glassBlurPx", clampGlassBlur(value));
}

export async function setGlassDimOpacity(value: number): Promise<void> {
  await writePref("glassDimOpacity", clampGlassDim(value));
}

export async function setEditorTheme(value: EditorThemePref): Promise<void> {
  await writePref("editorTheme", value);
}

export async function setWorkspaceRoots(value: string[]): Promise<void> {
  await writePref("workspaceRoots", normalizeWorkspaceRoots(value));
}

export async function setActiveWorkspaceRoot(
  value: string | null,
): Promise<void> {
  await writePref("activeWorkspaceRoot", normalizeWorkspaceRoot(value));
}

export function clampEditorFontSize(value: number): number {
  if (!Number.isFinite(value)) return EDITOR_FONT_SIZE_DEFAULT;
  return Math.min(
    EDITOR_FONT_SIZE_MAX,
    Math.max(EDITOR_FONT_SIZE_MIN, Math.round(value)),
  );
}

export async function setEditorFontSize(value: number): Promise<void> {
  await writePref("editorFontSize", clampEditorFontSize(value));
}

export async function setEditorWordWrap(value: boolean): Promise<void> {
  await writePref("editorWordWrap", value);
}

export function clampEditorWordWrapColumn(value: number): number {
  if (!Number.isFinite(value)) return EDITOR_WORD_WRAP_COLUMN_DEFAULT;
  return Math.min(
    EDITOR_WORD_WRAP_COLUMN_MAX,
    Math.max(EDITOR_WORD_WRAP_COLUMN_MIN, Math.round(value)),
  );
}

export async function setEditorWordWrapColumn(value: number): Promise<void> {
  await writePref("editorWordWrapColumn", clampEditorWordWrapColumn(value));
}

/** 持久化新打开 Markdown 文件的默认阅读模式。 */
export async function setMarkdownDefaultView(
  value: MarkdownDefaultView,
): Promise<void> {
  await writePref("markdownDefaultView", value);
}

export async function setShowHidden(value: boolean): Promise<void> {
  await writePref("showHidden", value);
}

export async function setGitUiEnabled(value: boolean): Promise<void> {
  await writePref("gitUiEnabled", value);
}

export async function setGitTreeBadges(value: boolean): Promise<void> {
  await writePref("gitTreeBadges", value);
}

export async function setAgentBranchPillEnabled(value: boolean): Promise<void> {
  await writePref("agentBranchPillEnabled", value);
}

export async function setGitInboxEnabled(value: boolean): Promise<void> {
  await writePref("gitInboxEnabled", value);
}

export async function setTerminalCursorBlink(value: boolean): Promise<void> {
  await writePref("terminalCursorBlink", value);
}

export function coerceTerminalCursorStyle(value: unknown): TerminalCursorStyle {
  return value === "bar" || value === "block" || value === "underline"
    ? value
    : DEFAULT_PREFERENCES.terminalCursorStyle;
}

export async function setTerminalCursorStyle(value: unknown): Promise<void> {
  await writePref("terminalCursorStyle", coerceTerminalCursorStyle(value));
}

export async function setTerminalFontFamily(value: string): Promise<void> {
  await writePref("terminalFontFamily", value.trim());
}

const TERMINAL_FONT_WEIGHT_VALUES = new Set(["normal", "500", "600", "bold"]);

export function coerceFontWeight(value: string): string {
  const v = value.trim();
  return TERMINAL_FONT_WEIGHT_VALUES.has(v) ? v : "normal";
}

export async function setTerminalFontWeight(value: string): Promise<void> {
  await writePref("terminalFontWeight", coerceFontWeight(value));
}

export async function setTerminalShell(value: string): Promise<void> {
  await writePref("terminalShell", value.trim());
}

export async function setTerminalLetterSpacing(value: number): Promise<void> {
  const clamped = Number.isFinite(value)
    ? Math.max(-10, Math.min(10, Math.round(value)))
    : 0;
  await writePref("terminalLetterSpacing", clamped);
}

export async function setTerminalFontSize(value: number): Promise<void> {
  const clamped = Number.isFinite(value)
    ? Math.min(
        TERMINAL_FONT_SIZE_MAX,
        Math.max(TERMINAL_FONT_SIZE_MIN, Math.round(value)),
      )
    : TERMINAL_FONT_SIZE_DEFAULT;
  await writePref("terminalFontSize", clamped);
}

function clampScrollback(value: number): number {
  if (!Number.isFinite(value)) return TERMINAL_SCROLLBACK_DEFAULT;
  return Math.min(
    TERMINAL_SCROLLBACK_MAX,
    Math.max(TERMINAL_SCROLLBACK_MIN, Math.round(value)),
  );
}

export async function setTerminalScrollback(value: number): Promise<void> {
  await writePref("terminalScrollback", clampScrollback(value));
}

export async function setConfirmCloseRunningTerminal(
  value: boolean,
): Promise<void> {
  await writePref("confirmCloseRunningTerminal", value);
}

export async function setLastWslDistro(value: string | null): Promise<void> {
  await writePref("lastWslDistro", value);
}

export async function setZoomLevel(value: number): Promise<void> {
  await writePref("zoomLevel", value);
}

export const AUTO_SAVE_DELAY_MIN = 100;
export const AUTO_SAVE_DELAY_MAX = 60000;

export function clampAutoSaveDelay(v: number): number {
  if (!Number.isFinite(v)) return 1000;
  return Math.min(
    AUTO_SAVE_DELAY_MAX,
    Math.max(AUTO_SAVE_DELAY_MIN, Math.round(v)),
  );
}

export async function setEditorAutoSave(value: boolean): Promise<void> {
  await writePref("editorAutoSave", value);
}

export async function setEditorAutoSaveDelay(value: number): Promise<void> {
  await writePref("editorAutoSaveDelay", clampAutoSaveDelay(value));
}

export async function setDefaultWorkspaceEnv(value: string): Promise<void> {
  await writePref("defaultWorkspaceEnv", value);
}

export async function setShortcuts(
  value: Record<ShortcutId, KeyBinding[]> | {},
): Promise<void> {
  await writePref("shortcuts", value as Record<ShortcutId, KeyBinding[]>);
}

/** Subscribe to changes from any window (settings → main). */
export async function onPreferencesChange(
  cb: (key: PrefKey, value: unknown) => void,
): Promise<UnlistenFn> {
  // Same-process writes still fire onChange immediately; cross-window writes
  // arrive via the Tauri event emitted by writePref().
  return subscribeStoreChange<{ key: string; value: unknown }>(
    store,
    PREFS_CHANGED_EVENT,
    {
      onLocal: (key, value) => {
        if (KNOWN_PREF_KEYS.has(key)) cb(key as PrefKey, value);
      },
      onRemote: (payload) => {
        if (KNOWN_PREF_KEYS.has(payload.key)) {
          cb(payload.key as PrefKey, payload.value);
        }
      },
    },
  );
}

/** 保存自动更新检测开关并同步主窗口。 */
export async function setAutoCheckUpdates(value: boolean): Promise<void> {
  await writePref("autoCheckUpdates", value);
}

/** 保存发现新版本时自动后台预下载开关并同步主窗口。 */
export async function setAutoDownloadUpdates(value: boolean): Promise<void> {
  await writePref("autoDownloadUpdates", value);
}

/** 保存以小时为单位的检查间隔。 */
export async function setUpdateCheckHours(value: number): Promise<void> {
  if (Number.isFinite(value) && value >= 1 && value <= 168)
    await writePref("updateCheckHours", value);
}
