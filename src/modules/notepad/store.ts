import { createNotepadSync } from "./sync";
import { mergeProjects } from "./merge";
import { create } from "zustand";
import {
  createItem,
  createProject,
  emptyNotePad,
  isActiveItem,
  isActiveProject,
  markdownToNotePad,
  moveItem,
  moveNote,
  moveNoteById,
  normalizeNotePad,
} from "./model";
import {
  TMP_PROJECT_ID,
  type NoteItem,
  type NoteListId,
  type NotePad,
} from "./types";

type NotePadState = NotePad & {
  ready: boolean;
  panelOpen: boolean;
  setPanelOpen: (open: boolean) => void;
  togglePanelOpen: () => void;
  readOnly: boolean;
  syncError: string;
  saving: boolean;
  addInbox: (text?: string) => string | null;
  addProject: (name: string) => string | null;
  addProjectItem: (
    projectId: string,
    text?: string,
    done?: boolean,
  ) => string | null;
  insertAfter: (itemId: string, text?: string) => string | null;
  insertManyAfter: (
    itemId: string,
    entries: Array<{ text: string; done: boolean }>,
  ) => string | null;
  addManyToProject: (
    projectId: string,
    entries: Array<{ text: string; done: boolean }>,
  ) => string | null;
  setItemText: (itemId: string, text: string) => void;
  toggleItem: (itemId: string) => void;
  removeItem: (itemId: string) => void;
  restoreItem: (itemId: string) => void;
  purgeItem: (itemId: string) => void;
  renameProject: (projectId: string, name: string) => void;
  removeProject: (projectId: string) => void;
  restoreProject: (projectId: string) => void;
  purgeProject: (projectId: string) => void;
  emptyTrash: () => void;
  toggleProjectCollapsed: (projectId: string) => void;
  toggleDoneCollapsed: (projectId: string) => void;
  setAllCollapsed: (collapsed: boolean) => void;
  replaceFromMarkdown: (markdown: string, base?: NotePad["projects"]) => void;
  importJsonPad: (raw: unknown) => {
    projectsAdded: number;
    itemsAdded: number;
  };
  moveNoteItem: (
    fromList: NoteListId,
    from: number,
    toList: NoteListId,
    to: number,
  ) => void;
  moveNoteItemById: (
    itemId: string,
    toProjectId: string,
    targetIndex: number,
  ) => void;
  reorderProject: (from: number, to: number) => void;
};

function snapshot(state: NotePadState): NotePad {
  return { projects: state.projects };
}

function patch(
  set: (partial: Partial<NotePadState>) => void,
  get: () => NotePadState,
  updater: (pad: NotePad) => NotePad,
) {
  const state = get();
  if (!state.ready || state.readOnly) return;
  const next = updater(snapshot(state));
  set(next);
  notepadSync.save();
}

function mapItems(
  pad: NotePad,
  itemId: string,
  update: (item: NoteItem) => NoteItem | null,
): NotePad {
  return {
    projects: pad.projects.map((project) => ({
      ...project,
      items: project.items.flatMap((item) => {
        if (item.id !== itemId) return [item];
        const next = update(item);
        return next ? [next] : [];
      }),
    })),
  };
}

export const useNotePad = create<NotePadState>((set, get) => ({
  ...emptyNotePad(),
  ready: false,
  panelOpen: false,
  setPanelOpen: (panelOpen) => set({ panelOpen }),
  togglePanelOpen: () => set((state) => ({ panelOpen: !state.panelOpen })),
  readOnly: false,
  saving: false,
  syncError: "",

  addInbox: (text = "") => {
    const item = createItem(text);
    patch(set, get, (pad) => ({
      projects: pad.projects.map((project) =>
        project.id === TMP_PROJECT_ID
          ? {
              ...project,
              collapsed: false,
              items: [...project.items, item],
              updatedAt: Date.now(),
            }
          : project,
      ),
    }));
    return item.id;
  },

  addProject: (name) => {
    const title = name.trim();
    if (!title) return null;
    const project = createProject(title);
    patch(set, get, (pad) => ({
      projects: [...pad.projects, project],
    }));
    return project.id;
  },

  addProjectItem: (projectId, text = "", done = false) => {
    const item = createItem(text, done);
    let placed = false;
    patch(set, get, (pad) => ({
      projects: pad.projects.map((project) => {
        if (project.id !== projectId) return project;
        placed = true;
        return {
          ...project,
          collapsed: false,
          items: [...project.items, item],
          updatedAt: Date.now(),
        };
      }),
    }));
    return placed ? item.id : null;
  },

  insertAfter: (itemId, text = "") => {
    const item = createItem(text);
    let placed = false;
    patch(set, get, (pad) => ({
      projects: pad.projects.map((project) => {
        const index = project.items.findIndex((row) => row.id === itemId);
        if (index < 0) return project;
        placed = true;
        const items = [...project.items];
        items.splice(index + 1, 0, item);
        return { ...project, items, updatedAt: Date.now() };
      }),
    }));
    return placed ? item.id : null;
  },

  insertManyAfter: (itemId, entries) => {
    if (entries.length === 0) return null;
    const created = entries.map((entry) => createItem(entry.text, entry.done));
    let placed = false;
    patch(set, get, (pad) => ({
      projects: pad.projects.map((project) => {
        const index = project.items.findIndex((row) => row.id === itemId);
        if (index < 0) return project;
        placed = true;
        const items = [...project.items];
        items.splice(index + 1, 0, ...created);
        return { ...project, items, updatedAt: Date.now() };
      }),
    }));
    return placed ? created[created.length - 1].id : null;
  },

  addManyToProject: (projectId, entries) => {
    if (entries.length === 0) return null;
    const created = entries.map((entry) => createItem(entry.text, entry.done));
    let placed = false;
    patch(set, get, (pad) => ({
      projects: pad.projects.map((project) => {
        if (project.id !== projectId) return project;
        placed = true;
        return {
          ...project,
          collapsed: false,
          items: [...project.items, ...created],
          updatedAt: Date.now(),
        };
      }),
    }));
    return placed ? created[created.length - 1].id : null;
  },

  setItemText: (itemId, text) =>
    patch(set, get, (pad) =>
      mapItems(pad, itemId, (item) => ({
        ...item,
        text,
        updatedAt: Date.now(),
      })),
    ),

  toggleItem: (itemId) =>
    patch(set, get, (pad) =>
      mapItems(pad, itemId, (item) => {
        const nextDone = !item.done;
        const now = Date.now();
        return {
          ...item,
          done: nextDone,
          doneAt: nextDone ? now : null,
          updatedAt: now,
        };
      }),
    ),

  /** 软删除待办（写入 deletedAt，可在回收站中恢复）。 */
  removeItem: (itemId) =>
    patch(set, get, (pad) =>
      mapItems(pad, itemId, (item) => {
        const now = Date.now();
        return { ...item, deletedAt: now, updatedAt: now };
      }),
    ),

  restoreItem: (itemId) =>
    patch(set, get, (pad) => ({
      projects: pad.projects.map((project) => {
        const hasItem = project.items.some((item) => item.id === itemId);
        if (!hasItem) return project;
        const now = Date.now();
        return {
          ...project,
          deletedAt: null,
          collapsed: false,
          updatedAt: now,
          items: project.items.map((item) =>
            item.id === itemId
              ? { ...item, deletedAt: null, updatedAt: now }
              : item,
          ),
        };
      }),
    })),

  purgeItem: (itemId) =>
    patch(set, get, (pad) => mapItems(pad, itemId, () => null)),

  renameProject: (projectId, name) => {
    const title = name.trim();
    if (!title || projectId === TMP_PROJECT_ID) return;
    patch(set, get, (pad) => ({
      projects: pad.projects.map((project) =>
        project.id === projectId
          ? { ...project, name: title, updatedAt: Date.now() }
          : project,
      ),
    }));
  },

  /** 软删除项目（写入 deletedAt，可在回收站中整组恢复）。 */
  removeProject: (projectId) =>
    patch(set, get, (pad) => {
      const target = pad.projects.find((project) => project.id === projectId);
      if (!target || target.locked) return pad;
      const now = Date.now();
      return {
        projects: pad.projects.map((project) =>
          project.id === projectId
            ? { ...project, deletedAt: now, updatedAt: now }
            : project,
        ),
      };
    }),

  restoreProject: (projectId) =>
    patch(set, get, (pad) => {
      const now = Date.now();
      return {
        projects: pad.projects.map((project) =>
          project.id === projectId
            ? {
                ...project,
                deletedAt: null,
                collapsed: false,
                updatedAt: now,
              }
            : project,
        ),
      };
    }),

  purgeProject: (projectId) =>
    patch(set, get, (pad) => ({
      projects: pad.projects.filter((project) => project.id !== projectId),
    })),

  emptyTrash: () =>
    patch(set, get, (pad) => ({
      projects: pad.projects.filter(isActiveProject).map((project) => ({
        ...project,
        items: project.items.filter(isActiveItem),
      })),
    })),

  toggleProjectCollapsed: (projectId) =>
    patch(set, get, (pad) => ({
      projects: pad.projects.map((project) =>
        project.id === projectId
          ? {
              ...project,
              collapsed: !project.collapsed,
              updatedAt: Date.now(),
            }
          : project,
      ),
    })),

  toggleDoneCollapsed: (projectId) =>
    patch(set, get, (pad) => ({
      projects: pad.projects.map((project) =>
        project.id === projectId
          ? {
              ...project,
              doneCollapsed: !(project.doneCollapsed !== false),
              updatedAt: Date.now(),
            }
          : project,
      ),
    })),

  setAllCollapsed: (collapsed) =>
    patch(set, get, (pad) => ({
      projects: pad.projects.map((project) =>
        isActiveProject(project)
          ? { ...project, collapsed, updatedAt: Date.now() }
          : project,
      ),
    })),

  replaceFromMarkdown: (markdown, base) =>
    patch(set, get, (pad) => {
      if (!base || base === pad.projects) return markdownToNotePad(markdown, pad);
      const draft = markdownToNotePad(markdown, { projects: base });
      return { projects: mergeProjects(base, draft.projects, pad.projects) };
    }),

  importJsonPad: (raw) => {
    const candidate =
      raw && typeof raw === "object" && "notepad" in raw
        ? (raw as { notepad: unknown }).notepad
        : raw;
    const incoming = normalizeNotePad(candidate);
    let projectsAdded = 0;
    let itemsAdded = 0;

    patch(set, get, (pad) => {
      const nextProjects = [...pad.projects];
      for (const inProj of incoming.projects) {
        const existingIdx = nextProjects.findIndex(
          (p) =>
            isActiveProject(p) &&
            (p.id === inProj.id ||
              p.name.trim().toLowerCase() === inProj.name.trim().toLowerCase()),
        );
        if (existingIdx >= 0) {
          const target = nextProjects[existingIdx];
          const existingKeys = new Set(
            target.items
              .filter(isActiveItem)
              .map((i) => i.text.trim().toLowerCase()),
          );
          const toAdd: NoteItem[] = [];
          for (const item of inProj.items) {
            if (!isActiveItem(item)) continue;
            const key = item.text.trim().toLowerCase();
            if (!key || existingKeys.has(key)) continue;
            existingKeys.add(key);
            toAdd.push(createItem(item.text, item.done));
            itemsAdded += 1;
          }
          if (toAdd.length > 0) {
            nextProjects[existingIdx] = {
              ...target,
              items: [...target.items, ...toAdd],
              updatedAt: Date.now(),
            };
          }
        } else {
          const freshItems = inProj.items
            .filter(isActiveItem)
            .map((i) => createItem(i.text, i.done));
          itemsAdded += freshItems.length;
          projectsAdded += 1;
          nextProjects.push({
            ...createProject(inProj.name),
            items: freshItems,
          });
        }
      }
      return { projects: nextProjects };
    });

    return { projectsAdded, itemsAdded };
  },

  moveNoteItem: (fromList, from, toList, to) =>
    patch(set, get, (pad) => moveNote(pad, fromList, from, toList, to)),

  moveNoteItemById: (itemId, toProjectId, targetIndex) =>
    patch(set, get, (pad) =>
      moveNoteById(pad, itemId, toProjectId, targetIndex),
    ),

  reorderProject: (from, to) =>
    patch(set, get, (pad) => {
      const active = pad.projects.filter(isActiveProject);
      const deleted = pad.projects.filter(
        (project) => !isActiveProject(project),
      );
      return {
        projects: [...moveItem(active, from, to), ...deleted],
      };
    }),
}));

export const notepadSync = createNotepadSync(
  () => useNotePad.getState().projects,
  useNotePad.setState,
);
