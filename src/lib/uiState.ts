import { isTauriRuntime } from "@/lib/tauriStore";
import { appDbUiLoadAll, appDbUiSet } from "@/shared/ipc";

const values = new Map<string, string>();
const legacyKeys = [
  "codev.sidebar.width",
  "codev.sidebar.collapsed",
  "codev.terminal.width",
  "codev.terminal.collapsed",
  "codev.pi.sidebar.collapsed",
  "codev.file-tree.roots",
  "codev.file-tree.expanded",
  "codev.welcome.completed",
  "codev.welcome.stamp",
  "codev.layout.initialized",
];
let writes = Promise.resolve();

/**
 * 首次绘制前读取统一 SQLite 状态库（非 Tauri 测试环境使用纯内存 Map）。
 * 旧 `codev-ui-state.json` 一次性迁移已收口到 Rust `app_db.rs`，前端绝不静默回落旧 JSON。
 */
export async function initUiState(
  legacy: Pick<Storage, "getItem"> = localStorage,
): Promise<void> {
  if (isTauriRuntime()) {
    try {
      const fromDb = await appDbUiLoadAll();
      for (const [key, value] of Object.entries(fromDb)) {
        if (typeof value === "string") values.set(key, value);
      }
      for (const key of legacyKeys) {
        if (values.has(key)) continue;
        const value = legacy.getItem(key);
        if (value === null) continue;
        values.set(key, value);
        await appDbUiSet(key, value);
      }
    } catch (error) {
      console.error("SQLite 界面状态读取失败", error);
    }
    return;
  }
  for (const key of legacyKeys) {
    if (values.has(key)) continue;
    const value = legacy.getItem(key);
    if (value === null) continue;
    values.set(key, value);
  }
}

export const uiState = {
  /** 同步读取启动时已加载的布局值，避免首帧恢复闪动。 */
  getItem(key: string): string | null {
    return values.get(key) ?? null;
  },
  /** 内存立即更新，SQLite 写入串行执行，避免快速拖拽覆盖新值。 */
  setItem(key: string, value: string): void {
    if (values.get(key) === value) return;
    values.set(key, value);
    if (!isTauriRuntime()) return;
    writes = writes
      .then(async () => {
        await appDbUiSet(key, value);
      })
      .catch((error) => console.error("保存界面状态失败", error));
  },
};

/** 等待界面记忆落盘，供退出和回归核验使用。 */
export function flushUiState(): Promise<void> {
  return writes;
}
