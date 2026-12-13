import { type Channel, invokeIpc, type IpcWorkspaceEnv } from "./core";

export function fsStat<
  T = { kind: "file" | "dir" | "symlink"; isDir?: boolean; is_dir?: boolean },
>(args: { path: string; workspace?: IpcWorkspaceEnv }): Promise<T> {
  return invokeIpc<T>("fs_stat", args);
}

export function fsReadDir<T = unknown[]>(args: {
  path: string;
  showHidden?: boolean;
  workspace?: IpcWorkspaceEnv;
}): Promise<T> {
  return invokeIpc<T>("fs_read_dir", args);
}

export function fsReadFile<
  T = { kind: string; content?: string },
>(args: {
  path: string;
  workspace?: IpcWorkspaceEnv;
  force?: boolean;
}): Promise<T> {
  return invokeIpc<T>("fs_read_file", args);
}

export function fsWriteFile(args: {
  path: string;
  content: string;
  workspace?: IpcWorkspaceEnv;
  expectedMtime?: number;
  source?: string;
}): Promise<number> {
  return invokeIpc<number>("fs_write_file", args);
}

export function fsCreateFile(args: {
  path: string;
  workspace?: IpcWorkspaceEnv;
}): Promise<void> {
  return invokeIpc<void>("fs_create_file", args);
}

export function fsCreateDir(args: {
  path: string;
  workspace?: IpcWorkspaceEnv;
}): Promise<void> {
  return invokeIpc<void>("fs_create_dir", args);
}

export function fsRename(args: {
  from: string;
  to: string;
  workspace?: IpcWorkspaceEnv;
}): Promise<void> {
  return invokeIpc<void>("fs_rename", args);
}

export function fsDelete(args: {
  path: string;
  workspace?: IpcWorkspaceEnv;
}): Promise<void> {
  return invokeIpc<void>("fs_delete", args);
}

export function fsAllowAsset(args: {
  path: string;
  recursiveDirectory?: boolean;
}): Promise<void> {
  return invokeIpc<void>("fs_allow_asset", args);
}

export function fsReadAssetBytes(args: {
  path: string;
  workspace?: IpcWorkspaceEnv | Record<string, unknown>;
}): Promise<number[]> {
  return invokeIpc<number[]>("fs_read_asset_bytes", args);
}

export function fsReadTextLinePreviews<T>(args: {
  path: string;
  startLine: number;
  startOffset: number;
  maxLines: number;
  previewChars: number;
  workspace?: IpcWorkspaceEnv;
}): Promise<T> {
  return invokeIpc<T>("fs_read_text_line_previews", args);
}

export function fsReadFullTextLines(args: {
  path: string;
  offsets: number[];
  workspace?: IpcWorkspaceEnv;
}): Promise<string> {
  return invokeIpc<string>("fs_read_full_text_lines", args);
}

export function fsFindText<T>(args: {
  path: string;
  query: string;
  caseSensitive: boolean;
  maxMatches: number;
  workspace?: IpcWorkspaceEnv;
}): Promise<T> {
  return invokeIpc<T>("fs_find_text", args);
}

export function fsReplaceText(args: {
  path: string;
  query: string;
  replacement: string;
  caseSensitive: boolean;
  matchOffset: number | null;
  replaceAll: boolean;
  workspace?: IpcWorkspaceEnv;
}): Promise<number> {
  return invokeIpc<number>("fs_replace_text", args);
}

export function fsReadParquetWindow<T>(args: {
  path: string;
  startRow: number;
  maxRows: number;
  previewChars: number;
  workspace?: IpcWorkspaceEnv;
}): Promise<T> {
  return invokeIpc<T>("fs_read_parquet_window", args);
}

export function fsReadParquetMetadata<T>(args: {
  path: string;
  workspace?: IpcWorkspaceEnv;
}): Promise<T> {
  return invokeIpc<T>("fs_read_parquet_metadata", args);
}

export function fsFindParquet<T>(args: {
  path: string;
  query: string;
  caseSensitive: boolean;
  maxMatches: number;
  workspace?: IpcWorkspaceEnv;
}): Promise<T> {
  return invokeIpc<T>("fs_find_parquet", args);
}

export function fsReadParquetRowDetail<T>(args: {
  path: string;
  rowIndex: number;
  workspace?: IpcWorkspaceEnv;
}): Promise<T> {
  return invokeIpc<T>("fs_read_parquet_row_detail", args);
}

export function fsReadParquetFullRows(args: {
  path: string;
  rowIndices: number[];
  workspace?: IpcWorkspaceEnv;
}): Promise<string> {
  return invokeIpc<string>("fs_read_parquet_full_rows", args);
}

export function fsGrepInteractive<T>(args: {
  pattern: string;
  roots: string[];
  maxResults: number;
  workspace?: IpcWorkspaceEnv;
}): Promise<T> {
  return invokeIpc<T>("fs_grep_interactive", args);
}

export function fsSearchQuery<T, H = unknown>(args: {
  requestId: string;
  root: string;
  query: string;
  onBatch: Channel<H[]>;
  workspace?: IpcWorkspaceEnv;
}): Promise<T> {
  return invokeIpc<T>("fs_search_query", args);
}

export function fsSearchCancel(requestId: string): Promise<void> {
  return invokeIpc<void>("fs_search_cancel", { requestId });
}

export function fsGetFileClipboard<T>(): Promise<T> {
  return invokeIpc<T>("fs_get_file_clipboard");
}

export function fsPropertiesInspect<T>(args: {
  path: string;
  workspace?: IpcWorkspaceEnv;
}): Promise<T> {
  return invokeIpc<T>("fs_properties_inspect", args);
}

export function fsPropertiesScanStart(args: {
  requestId: string;
  path: string;
  workspace?: IpcWorkspaceEnv;
}): Promise<void> {
  return invokeIpc<void>("fs_properties_scan_start", args);
}

export function fsPropertiesScanCancel(requestId: string): Promise<void> {
  return invokeIpc<void>("fs_properties_scan_cancel", { requestId });
}

export function fsTransferExecute<T>(args: {
  id: string;
  sources: string[];
  destDir: string;
  mode: string;
  workspace?: IpcWorkspaceEnv;
}): Promise<T> {
  return invokeIpc<T>("fs_transfer_execute", args);
}

export function fsTransferCancel(id: string): Promise<void> {
  return invokeIpc<void>("fs_transfer_cancel", { id });
}

export function fsTransferUndo<T>(args: {
  id: string;
  sourceId: string;
}): Promise<T> {
  return invokeIpc<T>("fs_transfer_undo", args);
}

export function fsWatchAdd(args: {
  paths: string[];
  workspace?: IpcWorkspaceEnv;
}): Promise<void> {
  return invokeIpc<void>("fs_watch_add", args);
}

export function fsWatchRemove(args: {
  paths: string[];
  workspace?: IpcWorkspaceEnv;
}): Promise<void> {
  return invokeIpc<void>("fs_watch_remove", args);
}
