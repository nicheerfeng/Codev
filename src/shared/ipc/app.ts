import { invokeIpc } from "./core";

export function appDbUiLoadAll(): Promise<Record<string, string>> {
  return invokeIpc<Record<string, string>>("app_db_ui_load_all");
}

export function appDbUiSet(key: string, value: string): Promise<void> {
  return invokeIpc<void>("app_db_ui_set", { key, value });
}

export function appDbNotepadLoad<T>(): Promise<T> {
  return invokeIpc<T>("app_db_notepad_load");
}

export function appDbNotepadSave(pad: unknown): Promise<void> {
  return invokeIpc<void>("app_db_notepad_save", { pad });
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
