import type { DbColumnInfo, DbTableSummary } from "@/shared/ipc";

export const CATEGORY_ORDER = [
  { id: "workbench", label: "工作台与记事本" },
  { id: "agent", label: "Agent 与协作" },
  { id: "system", label: "系统与设备" },
  { id: "other", label: "其他" },
] as const;

export const TABLE_LABELS: Record<string, string> = {
  agent_actors: "Agent 角色",
  agent_messages: "Agent 邮箱",
  bot_blackboard: "共享白板",
  bot_doc_snapshots: "文档快照",
  bot_harvest_packets: "管家汇总包",
  freedom_inbox: "决策收件箱",
  host_sessions: "Agent 会话",
  host_workspaces: "Agent 工作区",
  schedules: "定时任务",
  host_preferences: "宿主偏好",
  agent_usage_records: "用量流水（近60天）",
  agent_usage_cursors: "用量扫描游标",
  notepad_projects: "记事本分组",
  notepad_items: "记事本条目",
  ui_state_kv: "界面状态",
  app_cache_meta: "迁移缓存标记",
  host_devices: "配对设备",
};

export const SQL_PRESETS = [
  {
    label: "最近 50 条邮箱消息",
    sql: "SELECT id, from_session_id, to_session_id, kind, status, created_at FROM agent_messages ORDER BY created_at DESC LIMIT 50",
  },
  {
    label: "各模型 Token 汇总",
    sql: "SELECT model, COUNT(*) AS calls, SUM(input) AS input_tokens, SUM(output) AS output_tokens FROM agent_usage_records GROUP BY model ORDER BY input_tokens DESC",
  },
  {
    label: "最大 UI KV 项",
    sql: "SELECT key, category, value_len, updated_at FROM ui_state_kv ORDER BY value_len DESC LIMIT 50",
  },
] as const;

const DEFAULT_SORT_CANDIDATES = [
  "timestamp",
  "updated_at",
  "created_at",
  "last_used_at",
  "paired_at",
] as const;

export function getTableLabel(name: string): string {
  return TABLE_LABELS[name] ?? name;
}

export function pickDefaultSortColumn(
  table: DbTableSummary | undefined,
): string | null {
  if (!table) return null;
  for (const candidate of DEFAULT_SORT_CANDIDATES) {
    if (table.columns.some((col) => col.name === candidate)) {
      return candidate;
    }
  }
  return null;
}

export function reorderBodyLast(
  columns: string[],
  columnMeta: DbColumnInfo[] | undefined,
  rows: unknown[][],
): {
  columns: string[];
  columnMeta: DbColumnInfo[] | undefined;
  rows: unknown[][];
} {
  const bodyIndices: number[] = [];
  const otherIndices: number[] = [];
  columns.forEach((col, idx) => {
    if (col === "body") bodyIndices.push(idx);
    else otherIndices.push(idx);
  });
  if (bodyIndices.length === 0) {
    return { columns, columnMeta, rows };
  }
  const order = [...otherIndices, ...bodyIndices];
  const nextColumns = order.map((idx) => columns[idx]);
  const metaByName = columnMeta
    ? new Map(columnMeta.map((meta) => [meta.name, meta]))
    : null;
  const nextMeta = metaByName
    ? nextColumns
        .map((name) => metaByName.get(name))
        .filter((item): item is DbColumnInfo => item !== undefined)
    : undefined;
  const nextRows = rows.map((row) => order.map((idx) => row[idx]));
  return { columns: nextColumns, columnMeta: nextMeta, rows: nextRows };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
