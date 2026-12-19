import type { NoteProjectRecord } from "@/shared/host-rpc";
export type {
  NoteItemRecord as NoteItem,
  NoteProjectRecord as NoteProject,
} from "@/shared/host-rpc";

export type NotePad = { projects: NoteProjectRecord[] };
export type NoteListId = string;
export const TMP_PROJECT_ID = "tmp";
