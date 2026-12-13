import { historyList as ipcHistoryList } from "@/shared/ipc";

// 查询后端保存的终端命令历史，供命令面板复用。
export function historyList(query: string, limit = 200): Promise<string[]> {
  return ipcHistoryList(query, limit).catch(() => []);
}
