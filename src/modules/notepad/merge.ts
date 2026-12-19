import { toast } from "sonner";
import { createId } from "./model";
import type { NoteProject } from "./types";

// Reapply local additions, removals and order by id, retaining remote additions.
function mergeList<T extends { id: string }>(
  before: T[],
  local: T[],
  remote: T[],
  combine: (old: T, mine: T, theirs: T) => T[],
): T[] {
  const base = new Map(before.map((row) => [row.id, row]));
  const left = new Map(local.map((row) => [row.id, row]));
  const right = new Map(remote.map((row) => [row.id, row]));
  const reordered = local.some((row, i) => row.id !== before[i]?.id);
  const ids = new Set(
    reordered
      ? [...left.keys(), ...right.keys()]
      : [...right.keys(), ...left.keys()],
  );
  return [...ids].flatMap((id) => {
    const old = base.get(id),
      mine = left.get(id),
      theirs = right.get(id);
    if (!old) return [mine ?? theirs!];
    if (!mine || !theirs) return [];
    return combine(old, mine, theirs);
  });
}

export function mergeProjects(
  before: NoteProject[],
  local: NoteProject[],
  remote: NoteProject[],
) {
  return mergeList(before, local, remote, (old, mine, theirs) => {
    const items = mergeList(
      old.items,
      mine.items,
      theirs.items,
      (prev, a, b) => {
        if (a.text !== prev.text && b.text !== prev.text && a.text !== b.text) {
          toast.warning("同一条待办在两端修改，已保留两个版本");
          return [{ ...a, id: createId() }, b];
        }
        return [
          {
            ...b,
            text: a.text !== prev.text ? a.text : b.text,
            done: a.done !== prev.done ? a.done : b.done,
            doneAt: a.done !== prev.done ? a.doneAt : b.doneAt,
            deletedAt:
              a.deletedAt !== prev.deletedAt ? a.deletedAt : b.deletedAt,
            updatedAt: Math.max(a.updatedAt, b.updatedAt),
          },
        ];
      },
    );
    return [
      {
        ...theirs,
        items,
        name: mine.name !== old.name ? mine.name : theirs.name,
        collapsed:
          mine.collapsed !== old.collapsed ? mine.collapsed : theirs.collapsed,
        doneCollapsed:
          mine.doneCollapsed !== old.doneCollapsed
            ? mine.doneCollapsed
            : theirs.doneCollapsed,
        deletedAt:
          mine.deletedAt !== old.deletedAt ? mine.deletedAt : theirs.deletedAt,
        updatedAt: Math.max(mine.updatedAt, theirs.updatedAt),
      },
    ];
  });
}
