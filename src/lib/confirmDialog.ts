import { isTauriRuntime } from "./tauriStore";

export interface ConfirmDialogOptions {
  title?: string;
  kind?: "info" | "warning" | "error";
  okLabel?: string;
  cancelLabel?: string;
}

/**
 * 统一异步确认弹窗。
 * 桌面端使用 `@tauri-apps/plugin-dialog` 的 `confirm`（底层调用 `plugin:dialog|message`），
 * 避免 `window.confirm` 被插件脚本劫持到受 ACL 拦截且未注册的 `plugin:dialog|confirm`；
 * 浏览器/远端环境回退到原生 `window.confirm`。
 */
export async function confirmDialog(
  message: string,
  options?: ConfirmDialogOptions,
): Promise<boolean> {
  if (!isTauriRuntime()) {
    return typeof window !== "undefined" ? window.confirm(message) : false;
  }
  const { confirm } = await import("@tauri-apps/plugin-dialog");
  return confirm(message, {
    title: options?.title ?? "Codev",
    kind: options?.kind,
    okLabel: options?.okLabel ?? "确定",
    cancelLabel: options?.cancelLabel ?? "取消",
  });
}
