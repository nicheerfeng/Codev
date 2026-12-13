import { createNativeFileDragGate } from "@/lib/nativeFileDrag";
import { fsStat } from "@/shared/ipc";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useEffect, useRef } from "react";

type Options = {
  onAddRoot: (paths: string[], targetGroupId?: string) => void;
};

// 把 Tauri 的物理拖放坐标转换为当前 WebView 的逻辑坐标。
function logicalPoint(x: number, y: number): { x: number; y: number } {
  if (x <= window.innerWidth && y <= window.innerHeight) return { x, y };
  const dpr = window.devicePixelRatio || 1;
  return { x: x / dpr, y: y / dpr };
}

// 解析拖放落点对应的工作区目标，若落在具体分类区域内则携带该分类 ID。
function resolveWorkspaceFolderDropTarget(
  x: number,
  y: number,
): { matched: boolean; groupId?: string } {
  const point = logicalPoint(x, y);
  const element = document.elementFromPoint(point.x, point.y);
  if (!element) return { matched: false };

  const groupSection = element.closest<HTMLElement>("[data-workspace-group-id]");
  const groupId = groupSection?.dataset.workspaceGroupId;
  const inGroupHeaderOrEmpty =
    element.closest("[data-workspace-group-header], [data-workspace-group-empty]") !=
    null;
  const inToolbarOrEmpty =
    element.closest("[data-workspace-folder-drop], [data-explorer-empty]") !=
    null;

  if (inGroupHeaderOrEmpty && groupId !== undefined) {
    return { matched: true, groupId };
  }
  if (inToolbarOrEmpty) {
    return { matched: true, groupId };
  }
  return { matched: false };
}

/** 接收外部文件夹并直接加入工作区，不与文件树内部复制逻辑混用。 */
export function useWorkspaceFolderDrop({ onAddRoot }: Options): void {
  const onAddRootRef = useRef(onAddRoot);
  onAddRootRef.current = onAddRoot;

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    const gate = createNativeFileDragGate();

    void getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        const phase = gate.phase(payload);
        if (phase !== "drop" || payload.type !== "drop") return;
        const target = resolveWorkspaceFolderDropTarget(
          payload.position.x,
          payload.position.y,
        );
        if (!target.matched) return;

        void Promise.all(
          payload.paths.map(async (rawPath) => {
            const path = rawPath.replace(/\\/g, "/");
            const stat = await fsStat({ path }).catch(() => null);
            return stat?.kind === "dir" ? path : null;
          }),
        ).then((paths) => {
          if (disposed) return;
          const folders = paths.filter((path): path is string => path != null);
          if (folders.length > 0) {
            onAddRootRef.current(folders, target.groupId);
          }
        });
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch((error) =>
        console.error("[Codev] workspace folder drop failed:", error),
      );

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
}
