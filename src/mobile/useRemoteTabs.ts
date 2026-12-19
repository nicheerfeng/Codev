import { useEffect, useReducer, useRef } from "react";
import { toast } from "sonner";
import { confirmDialog } from "@/lib/confirmDialog";
import {
  getWebRemoteTransport,
  OptimisticLockConflictError,
} from "@/shared/transport";
import {
  dirty,
  fileKey,
  fileName,
  isMarkdown,
  type Location,
  type Tab,
  updateTabs,
} from "./remoteTabs";

const PREVIEW_SIZE = 2 * 1024 * 1024;
const message = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

export function useRemoteTabs() {
  const transport = getWebRemoteTransport();
  const [{ tabs, active }, dispatch] = useReducer(updateTabs, {
    tabs: [],
    active: null,
  });
  const sequence = useRef(0);
  const busy = useRef(new Set<number>());
  const current = tabs.find((t) => t.id === active);
  const unsaved = tabs.some(dirty);
  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  function patch(id: number, patch: Partial<Tab>) {
    dispatch({ type: "patch", id, patch });
  }

  async function load(tab: Tab, full = false) {
    const { id, path } = tab;
    if (busy.current.has(id)) return;
    if (
      dirty(tab) &&
      !(await confirmDialog("重新加载会丢弃未保存的修改，继续吗？", {
        title: "重新加载文件",
        kind: "warning",
      }))
    )
      return;
    busy.current.add(id);
    patch(id, { kind: "loading", error: undefined });
    try {
      if (!full) {
        const { size } = await transport.stat(path);
        if (size > PREVIEW_SIZE) {
          patch(id, { kind: "large", size, preview: false });
          return;
        }
      }
      const doc = await transport.readText(path);
      patch(id, {
        doc,
        kind: doc.binary ? "binary" : "text",
        draft: doc.content,
        size: doc.size,
        conflict: undefined,
      });
    } catch (error) {
      // A failed refresh must not destroy the previous buffer.
      if (tab.doc || tab.kind === "large") {
        patch(id, { kind: tab.kind });
        toast.error(message(error));
      } else {
        patch(id, { kind: "error", error: message(error) });
      }
    } finally {
      busy.current.delete(id);
    }
  }

  function open(path: string, target?: Location) {
    const existing = tabs.find((t) => fileKey(t.path) === fileKey(path));
    if (existing) {
      dispatch({ type: "select", id: existing.id, target });
      return;
    }
    const tab: Tab = {
      id: ++sequence.current,
      path,
      target,
      draft: "",
      preview: !target && isMarkdown(path),
      kind: /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i.test(path)
        ? "image"
        : /\.pdf$/i.test(path)
          ? "pdf"
          : "loading",
    };
    dispatch({ type: "open", tab });
    if (tab.kind === "loading") void load(tab);
  }

  async function close(tab: Tab) {
    if (tab.saving || (tab.doc && busy.current.has(tab.id))) return;
    if (
      dirty(tab) &&
      !(await confirmDialog(`放弃 ${fileName(tab.path)} 未保存的修改？`, {
        title: "关闭文件",
        kind: "warning",
        okLabel: "放弃修改",
        cancelLabel: "取消",
      }))
    )
      return;
    dispatch({ type: "close", id: tab.id });
  }

  async function save(tab: Tab, force = false) {
    const { id, path, doc, draft } = tab;
    if (!doc || !dirty(tab) || busy.current.has(id)) return;
    if (
      force &&
      !(await confirmDialog("覆盖主机上的最新文件？", {
        title: "覆盖文件",
        kind: "warning",
        okLabel: "覆盖保存",
        cancelLabel: "取消",
      }))
    )
      return;
    busy.current.add(id);
    patch(id, { saving: true });
    try {
      const result = await transport.writeText(path, draft, {
        expectedEtag: force ? undefined : doc.etag,
        encoding: doc.encoding ?? undefined,
      });
      // Save only the submitted snapshot. Edits typed in flight remain dirty.
      patch(id, {
        doc: { ...doc, ...result, content: draft },
        conflict: undefined,
      });
      toast.success(`已保存 ${fileName(path)}`);
    } catch (error) {
      if (error instanceof OptimisticLockConflictError)
        patch(id, { conflict: error.conflict });
      else toast.error(message(error));
    } finally {
      busy.current.delete(id);
      patch(id, { saving: false });
    }
  }

  return { tabs, current, open, close, save, load, patch };
}
