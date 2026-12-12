export type TextSearchOptions = {
  caseSensitive: boolean;
};

export type TextSearchStatus = {
  count: number;
  index: number;
  truncated?: boolean;
  busy?: boolean;
};

export type TextSearchHandle = {
  setQuery: (query: string, options?: TextSearchOptions) => void;
  findNext: () => void;
  findPrevious: () => void;
  clearQuery: () => void;
  getSearchStatus: () => TextSearchStatus;
  subscribeSearchStatus: (
    listener: (status: TextSearchStatus) => void,
  ) => () => void;
  replaceCurrent: (replacement: string) => Promise<number>;
  replaceAll: (replacement: string) => Promise<number>;
};

export type EditorPaneHandle = TextSearchHandle & {
  focus: () => void;
  getSelection: () => string | null;
  getPath: () => string;
  /** 立即保存当前编辑缓冲区，返回是否写入成功。 */
  save: () => Promise<boolean>;
  /** Re-read the file from disk. Skips silently if the buffer is dirty. */
  reload: () => boolean;
  /** Move the cursor to a 1-based line and center it, once content is ready. */
  gotoLine: (line: number, options?: { focus?: boolean }) => void;
  /** Apply CodeMirror's undo/redo commands. */
  undo: () => void;
  redo: () => void;
};
