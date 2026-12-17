import type { GrepMatch } from "@/shared/host-rpc";
import type { HostTextDocument, HostWriteConflict } from "@/shared/transport";

export type Location = Pick<GrepMatch, "lineNumber" | "byteOffset">;
export type Tab = {
  id: number;
  path: string;
  kind: "loading" | "image" | "pdf" | "binary" | "large" | "text" | "error";
  doc?: HostTextDocument;
  draft: string;
  size?: number;
  error?: string;
  saving?: boolean;
  conflict?: HostWriteConflict;
  preview?: boolean;
  target?: Location;
};

export function fileKey(path: string) {
  return /^(?:[a-z]:|\\\\|\/\/)/i.test(path)
    ? path.replace(/\\/g, "/").toLowerCase()
    : path;
}

export function fileName(path: string) {
  return path.split(/[\\/]/).pop() || path;
}

export function tabLabel(path: string, tabs: Tab[]) {
  const segments = path.split(/[\\/]/);
  let name = segments.pop() || path;
  while (
    segments.length &&
    tabs.some(
      (t) =>
        t.path !== path &&
        `/${t.path.replace(/\\/g, "/")}`.endsWith(`/${name}`),
    )
  )
    name = `${segments.pop()}/${name}`;
  return name;
}

export function dirty(tab: Tab) {
  return tab.kind === "text" && tab.doc?.content !== tab.draft;
}

export function isMarkdown(path: string) {
  return /\.(?:md|mdown|markdown)$/i.test(path);
}

type State = { tabs: Tab[]; active: number | null };
type Action =
  | { type: "open"; tab: Tab }
  | { type: "select"; id: number; target?: Location }
  | { type: "close"; id: number }
  | { type: "patch"; id: number; patch: Partial<Tab> };

export function updateTabs(state: State, action: Action): State {
  const { tabs, active } = state;
  if (action.type === "open") {
    const index = tabs.findIndex(
      (t) => fileKey(t.path) === fileKey(action.tab.path),
    );
    if (index >= 0)
      return updateTabs(state, {
        type: "select",
        id: tabs[index].id,
        target: action.tab.target,
      });
    return { tabs: [...tabs, action.tab], active: action.tab.id };
  }
  const index = tabs.findIndex((t) => t.id === action.id);
  if (index < 0) return state; // An async reply for a closed tab.
  if (action.type === "close") {
    const rest = tabs.filter((t) => t.id !== action.id);
    return {
      tabs: rest,
      active:
        active === action.id
          ? ((rest[index] ?? rest[index - 1])?.id ?? null)
          : active,
    };
  }
  const next = tabs.slice();
  if (action.type === "select") {
    if (action.target)
      next[index] = {
        ...tabs[index],
        target: { ...action.target },
        preview: false,
      };
    return { tabs: next, active: action.id };
  }
  next[index] = { ...tabs[index], ...action.patch };
  return { tabs: next, active };
}
