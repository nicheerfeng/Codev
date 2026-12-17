import type {
  SessionReference,
  SessionSummary,
  Workspace,
} from "@/shared/host-rpc";

export function referenceTrigger(before: string) {
  // Keep email addresses, package names and pasted links untouched.
  const match = before.match(
    /(?:^|[\s\p{Script=Han}，。！？、（(：:])@([^@\s/\\]{0,80})$/u,
  );
  if (!match) return null;
  return {
    prefix: "@" as const,
    start: before.length - match[1].length - 1,
    end: before.length,
    query: match[1],
  };
}

export function referenceChoices(
  current: Pick<SessionSummary, "id" | "workspaceId">,
  sessions: Record<string, SessionSummary>,
  workspaces: Workspace[],
  selected: SessionReference[],
  query: string,
  all: boolean,
) {
  const names = new Map(workspaces.map((w) => [w.id, w.title || w.cwd]));
  const needle = query.toLowerCase();
  return Object.values(sessions)
    .filter(
      (s) =>
        s.id !== current.id &&
        !s.temporary &&
        !s.archived &&
        names.has(s.workspaceId) &&
        (all || s.workspaceId === current.workspaceId) &&
        !selected.some((r) => r.id === s.id) &&
        [s.title, s.harnessId, names.get(s.workspaceId), s.id].some((value) =>
          value?.toLowerCase().includes(needle),
        ),
    )
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 40)
    .map((s) => ({
      token: s.id,
      label: s.title || "未命名线程",
      source: s.harnessId.replace(/^acp:/, ""),
      description: [names.get(s.workspaceId), s.id.slice(-6)].join(" · "),
      group: "线程" as const,
    }));
}

export function mergeReferences(...groups: (SessionReference[] | undefined)[]) {
  const refs = new Map<string, SessionReference>();
  for (const group of groups)
    for (const ref of group ?? []) refs.set(ref.id, ref);
  return [...refs.values()];
}

// Only parse the complete host-formatted trailer. Pasted addresses don't grant access.
export function splitReferences(raw: string) {
  raw = raw.replace(/\r?\n\r?\n<codev-browser>\r?\nFor this turn use the shared Codev browser only\.[^\r\n]*\r?\n<\/codev-browser>\s*$/, "");
  const marker = "\n\n<codev-references>\n";
  const end = raw.trimEnd().replace(/\r\n/g, "\n");
  const at = end.lastIndexOf(marker);
  const refs: SessionReference[] = [];
  if (at < 0 || !end.endsWith("\n</codev-references>"))
    return { text: raw, refs };
  const lines = end.slice(at + marker.length).split("\n");
  if (!lines[lines.length - 2]?.startsWith("Read-only history. Use "))
    return { text: raw, refs };
  for (const line of lines.slice(0, -2)) {
    const match = line.match(/^\[([^\]]*)\]\(codev:\/\/session\/([\w:.-]+)\)$/);
    if (!match) return { text: raw, refs: [] };
    refs.push({ title: match[1], id: match[2] });
  }
  return { text: end.slice(0, at), refs };
}
