import {
  agentClient,
  HostRequestError,
  isHostConnected,
  onHostEvent,
  type NotepadSnapshot,
} from "@/shared/host-rpc";
import { appDbNotepadLoad, appDbNotepadSave } from "@/shared/ipc";
import { getWebRemoteTransport, isRemoteSession } from "@/shared/transport";
import { normalizeNotePad } from "./model";
import { mergeProjects } from "./merge";
import type { NoteProject } from "./types";

type SyncState = Pick<NotepadSnapshot, "projects" | "readOnly"> & {
  ready: boolean;
  saving: boolean;
  syncError: string;
};

// Only one request in flight. Changes typed during a save become the next snapshot.
export function createNotepadSync(
  projects: () => NoteProject[],
  update: (state: Partial<SyncState>) => void,
) {
  let base: NotepadSnapshot | undefined;
  let refresh = false;
  let pendingRevision = 0;
  let busy = false;
  let generation = 0;
  const isRemote = () => isRemoteSession();
  const load = () =>
    isRemote()
      ? getWebRemoteTransport().loadHostNotepad()
      : appDbNotepadLoad<NotepadSnapshot>();

  async function run() {
    if (busy || (isRemote() && !isHostConnected())) return;
    busy = true;
    const session = generation;
    try {
      while (refresh || pendingRevision > (base?.revision ?? 0) || (base && base.projects !== projects())) {
        if (refresh || pendingRevision > (base?.revision ?? 0)) {
          refresh = false;
          pendingRevision = 0;
          const next = await load();
          if (generation !== session) return;
          next.projects = normalizeNotePad(next).projects;
          const dirty = base && projects() !== base.projects;
          const rows =
            dirty && base && !next.readOnly
              ? mergeProjects(base.projects, projects(), next.projects)
              : next.projects;
          base = next;
          update({
            projects: rows,
            ready: true,
            readOnly: next.readOnly,
            syncError: "",
          });
          continue;
        }
        if (!base || base.readOnly) break;
        const pad: NotepadSnapshot = { ...base, projects: projects() };
        try {
          const revision = await (isRemote()
            ? getWebRemoteTransport().saveHostNotepad(pad)
            : appDbNotepadSave(pad));
          if (generation !== session) return;
          base = { ...pad, revision };
          update({ syncError: "" });
        } catch (error) {
          if (generation !== session) return;
          if (
            error === "记事本版本冲突" ||
            (error instanceof HostRequestError && error.code === "CONFLICT")
          ) {
            refresh = true;
            continue;
          }
          if (error instanceof HostRequestError && error.code === "READ_ONLY") {
            refresh = true;
            continue;
          }
          throw error;
        }
      }
    } catch (error) {
      if (session === generation) update({ syncError: String(error) });
    } finally {
      if (session === generation) {
        busy = false;
        update({ saving: false });
      }
    }
  }

  const reload = () => {
    refresh = true;
    void run();
  };
  return {
    save() {
      update({ saving: true });
      void run();
    },
    reload,
    subscribe() {
      const off = onHostEvent("host.notepad.changed", ({ revision }) => {
        if (base && revision <= base.revision) return;
        pendingRevision = Math.max(pendingRevision, revision);
        void run();
      });
      const ready = agentClient.onReady(reload);
      reload();
      return () => {
        off();
        ready();
        if (isRemote()) {
          generation++;
          base = undefined;
          pendingRevision = 0;
          busy = false;
          update({
            projects: [],
            ready: false,
            readOnly: false,
            saving: false,
            syncError: "",
          });
        }
      };
    },
  };
}
