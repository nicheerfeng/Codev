import { isTauri } from "@/shared/ipc";

function execCommandCopy(text: string): boolean {
  if (typeof document === "undefined" || !document.body) return false;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.top = "0";
  textarea.style.left = "-9999px";
  textarea.style.opacity = "0";
  textarea.style.pointerEvents = "none";
  const prevActive = document.activeElement as HTMLElement | null;
  document.body.appendChild(textarea);
  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    textarea.remove();
    try {
      prevActive?.focus({ preventScroll: true });
    } catch {
      // Ignore focus restoration errors on detached/inert nodes.
    }
  }
}

export async function writeClipboardText(text: string): Promise<void> {
  if (isTauri()) {
    try {
      const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
      await writeText(text);
      return;
    } catch {
      // Fall through to web clipboard APIs.
    }
  }
  if (
    typeof navigator !== "undefined" &&
    typeof navigator.clipboard?.writeText === "function"
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Fall through to execCommand fallback.
    }
  }
  if (execCommandCopy(text)) return;
  throw new Error("当前浏览器不支持剪贴板写入");
}

export async function copyToClipboard(text: string): Promise<void> {
  try {
    await writeClipboardText(text);
  } catch {
    // Best-effort; ignore in environments without clipboard permission.
  }
}
