import type { DbColumnInfo, DbTableSummary } from "@/shared/ipc";

export const CATEGORY_ORDER = [
  { id: "workbench", labelKey: "Workbench & Notepad" },
  { id: "agent", labelKey: "Agent & Collaboration" },
  { id: "system", labelKey: "System & Devices" },
  { id: "other", labelKey: "Other" },
] as const;

export const TABLE_LABELS: Record<string, string> = {
  agent_actors: "Agent Actors",
  agent_messages: "Agent Mailbox",
  bot_blackboard: "Shared Blackboard",
  bot_doc_snapshots: "Document Snapshots",
  bot_harvest_packets: "Harvest Packets",
  freedom_inbox: "Decision Inbox",
  host_sessions: "Agent Sessions",
  host_workspaces: "Agent Workspaces",
  schedules: "Scheduled Tasks",
  host_preferences: "Host Preferences",
  agent_usage_records: "Usage Records (60d)",
  agent_usage_cursors: "Usage Cursors",
  notepad_projects: "Notepad Groups",
  notepad_items: "Notepad Items",
  ui_state_kv: "UI State",
  app_cache_meta: "Migration Cache Meta",
  host_devices: "Paired Devices",
};

export const SQL_PRESETS = [
  {
    labelKey: "Latest 50 mailbox messages",
    sql: "SELECT id, from_session_id, to_session_id, kind, status, created_at FROM agent_messages ORDER BY created_at DESC LIMIT 50",
  },
  {
    labelKey: "Token summary by model",
    sql: "SELECT model, COUNT(*) AS calls, SUM(input) AS input_tokens, SUM(output) AS output_tokens FROM agent_usage_records GROUP BY model ORDER BY input_tokens DESC",
  },
  {
    labelKey: "Largest UI KV entries",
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

export function getTableLabel(
  name: string,
  t?: (text: string) => string,
): string {
  const key = TABLE_LABELS[name];
  if (!key) return name;
  return t ? t(key) : key;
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
