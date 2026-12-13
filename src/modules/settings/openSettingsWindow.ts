import { openSettingsWindow as ipcOpenSettingsWindow } from "@/shared/ipc";

/** 打开单页面设置窗口。 */
export async function openSettingsWindow(): Promise<void> {
  await ipcOpenSettingsWindow();
}
