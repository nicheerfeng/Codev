import { Button } from "@/components/ui/button";
import {
  getWebRemoteTransport,
  type HostDirEntry,
  type HostTextDocument,
  type HostWriteConflict,
  OptimisticLockConflictError,
} from "@/shared/transport";
import Folder01Icon from "@hugeicons/core-free-icons/Folder01Icon";
import File01Icon from "@hugeicons/core-free-icons/File01Icon";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i;
const PDF_EXT_RE = /\.pdf$/i;

function joinPath(dir: string, name: string): string {
  return `${dir.replace(/[\\/]+$/, "")}/${name}`;
}

function parentPath(dir: string, root: string): string | null {
  const normDir = dir.replace(/\\/g, "/").replace(/\/+$/, "");
  const normRoot = root.replace(/\\/g, "/").replace(/\/+$/, "");
  if (normDir.toLowerCase() === normRoot.toLowerCase()) return null;
  const idx = normDir.lastIndexOf("/");
  if (idx < 0) return null;
  const parent = normDir.slice(0, idx);
  if (parent.length < normRoot.length) return normRoot;
  return parent;
}

/**
 * Remote file explorer + optimistic-lock code editor + HTTP streaming blob preview (Image/PDF) + file upload.
 */
export function RemoteFilesWorkspace({
  workspaceRoots,
  activeRoot,
  onSelectRoot,
  onOpenDirectoryPicker,
}: {
  workspaceRoots: string[];
  activeRoot: string | null;
  onSelectRoot: (root: string) => void;
  onOpenDirectoryPicker: () => void;
}) {
  const transport = useMemo(() => getWebRemoteTransport(), []);
  const [currentDir, setCurrentDir] = useState<string>(activeRoot ?? "");
  const [entries, setEntries] = useState<HostDirEntry[]>([]);
  const [showHidden, setShowHidden] = useState(false);
  const [loadingDir, setLoadingDir] = useState(false);

  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [doc, setDoc] = useState<HostTextDocument | null>(null);
  const [draft, setDraft] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState<HostWriteConflict | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (activeRoot) {
      setCurrentDir(activeRoot);
    }
  }, [activeRoot]);

  const loadDir = useCallback(
    async (dir: string) => {
      if (!dir) {
        setEntries([]);
        return;
      }
      setLoadingDir(true);
      try {
        const list = await transport.readDir(dir, showHidden);
        setEntries(list);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setLoadingDir(false);
      }
    },
    [transport, showHidden],
  );

  useEffect(() => {
    void loadDir(currentDir);
  }, [currentDir, loadDir]);

  const openFile = useCallback(
    async (path: string) => {
      setSelectedPath(path);
      setConflict(null);
      setDirty(false);
      if (IMAGE_EXT_RE.test(path) || PDF_EXT_RE.test(path)) {
        setDoc(null);
        return;
      }
      setLoadingFile(true);
      try {
        const loaded = await transport.readText(path, false);
        setDoc(loaded);
        setDraft(loaded.content);
      } catch (err) {
        setDoc(null);
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setLoadingFile(false);
      }
    },
    [transport],
  );

  const saveFile = useCallback(
    async (force = false) => {
      if (!doc || !selectedPath) return;
      setSaving(true);
      setConflict(null);
      try {
        const res = await transport.writeText(
          selectedPath,
          draft,
          force ? undefined : { expectedEtag: doc.etag },
        );
        setDoc({ ...doc, content: draft, etag: res.etag, mtime: res.mtime, size: res.size });
        setDirty(false);
        toast.success("已保存");
      } catch (err) {
        if (err instanceof OptimisticLockConflictError) {
          setConflict(err.conflict);
          toast.error("文件已被其他端修改，请选择重新加载或强制覆盖");
        } else {
          toast.error(err instanceof Error ? err.message : String(err));
        }
      } finally {
        setSaving(false);
      }
    },
    [doc, draft, selectedPath, transport],
  );

  const createEntry = async (kind: "file" | "dir") => {
    if (!currentDir) return;
    const name = window.prompt(kind === "file" ? "新建文件名：" : "新建文件夹名：")?.trim();
    if (!name) return;
    try {
      const target = joinPath(currentDir, name);
      if (kind === "file") {
        await transport.createFile(target);
        await loadDir(currentDir);
        await openFile(target);
      } else {
        await transport.createDir(target);
        await loadDir(currentDir);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleUpload = async (files: FileList | null) => {
    if (!files?.length || !currentDir) return;
    for (const file of Array.from(files)) {
      try {
        await transport.uploadFile(currentDir, file);
        toast.success(`已上传 ${file.name}`);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    }
    await loadDir(currentDir);
  };

  const isImage = selectedPath ? IMAGE_EXT_RE.test(selectedPath) : false;
  const isPdf = selectedPath ? PDF_EXT_RE.test(selectedPath) : false;
  const upDir = activeRoot && currentDir ? parentPath(currentDir, activeRoot) : null;

  return (
    <div className="flex h-full min-h-0 flex-col md:flex-row">
      {/* Left: Directory tree */}
      <aside className="flex h-[42%] w-full shrink-0 flex-col border-b border-border/60 bg-card/40 md:h-full md:w-72 md:border-r md:border-b-0">
        <div className="flex items-center gap-1.5 border-b border-border/60 px-2 py-1.5">
          <select
            aria-label="选择工作区根目录"
            value={activeRoot ?? ""}
            onChange={(e) => {
              const next = e.target.value;
              if (next) {
                onSelectRoot(next);
                setCurrentDir(next);
              }
            }}
            className="min-w-0 flex-1 truncate rounded border border-border/60 bg-background px-1.5 py-1 text-xs"
          >
            {workspaceRoots.map((r) => (
              <option key={r} value={r}>
                {r.replace(/\\/g, "/").split("/").pop() || r}
              </option>
            ))}
          </select>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={onOpenDirectoryPicker}
          >
            + 目录
          </Button>
        </div>

        <div className="flex items-center gap-1 border-b border-border/50 px-2 py-1 text-[11px]">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={!upDir}
            onClick={() => upDir && setCurrentDir(upDir)}
          >
            上级
          </Button>
          <Button type="button" size="xs" variant="ghost" onClick={() => void createEntry("file")}>
            + 文件
          </Button>
          <Button type="button" size="xs" variant="ghost" onClick={() => void createEntry("dir")}>
            + 文件夹
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => fileInputRef.current?.click()}
          >
            上传
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              void handleUpload(e.target.files);
              e.target.value = "";
            }}
          />
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            className="ml-auto"
            title="刷新目录"
            onClick={() => void loadDir(currentDir)}
          >
            <HugeiconsIcon icon={Refresh01Icon} size={12} />
          </Button>
          <button
            type="button"
            className={`rounded px-1.5 py-0.5 text-[10px] ${showHidden ? "bg-accent text-foreground" : "text-muted-foreground"}`}
            onClick={() => setShowHidden((v) => !v)}
          >
            隐藏
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-1 text-xs">
          {loadingDir ? (
            <p className="p-3 text-center text-muted-foreground">正在加载…</p>
          ) : !currentDir ? (
            <div className="p-4 text-center text-muted-foreground">
              <p className="mb-2">尚未添加工作区目录</p>
              <Button size="sm" variant="outline" onClick={onOpenDirectoryPicker}>
                浏览宿主机目录
              </Button>
            </div>
          ) : entries.length === 0 ? (
            <p className="p-3 text-center text-muted-foreground">空目录</p>
          ) : (
            entries.map((entry) => {
              const full = joinPath(currentDir, entry.name);
              const isSelected = selectedPath === full;
              return (
                <button
                  key={entry.name}
                  type="button"
                  onClick={() => {
                    if (entry.kind === "dir") setCurrentDir(full);
                    else void openFile(full);
                  }}
                  className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left ${isSelected ? "bg-accent text-foreground" : "hover:bg-accent/50"}`}
                >
                  <HugeiconsIcon
                    icon={entry.kind === "dir" ? Folder01Icon : File01Icon}
                    size={13}
                    className="shrink-0 text-muted-foreground"
                  />
                  <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Right: Editor / Media preview */}
      <main className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {!selectedPath ? (
          <div className="flex flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
            选择左侧文件以查看、编辑代码或预览图片/PDF
          </div>
        ) : (
          <>
            <header className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-card px-3 text-xs">
              <span className="truncate font-mono text-[11px]">
                {selectedPath}
                {dirty ? " ●" : ""}
              </span>
              {!isImage && !isPdf && doc && !doc.binary && (
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={loadingFile}
                    onClick={() => void openFile(selectedPath)}
                  >
                    重新加载
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    disabled={!dirty || saving}
                    onClick={() => void saveFile(false)}
                  >
                    {saving ? "保存中…" : "保存"}
                  </Button>
                </div>
              )}
            </header>

            {conflict && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
                <span>{conflict.message}</span>
                <div className="flex gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => void openFile(selectedPath)}
                  >
                    重新加载最新内容
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="destructive"
                    onClick={() => void saveFile(true)}
                  >
                    强制覆盖保存
                  </Button>
                </div>
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-auto">
              {isImage ? (
                <div className="flex h-full items-center justify-center p-4">
                  <img
                    src={transport.resolveBlobUrl(selectedPath)}
                    alt={selectedPath}
                    className="max-h-full max-w-full rounded border border-border/60 object-contain"
                  />
                </div>
              ) : isPdf ? (
                <iframe
                  title={selectedPath}
                  src={transport.resolveBlobUrl(selectedPath)}
                  className="h-full w-full border-0"
                />
              ) : loadingFile ? (
                <p className="p-6 text-center text-xs text-muted-foreground">
                  正在读取文件…
                </p>
              ) : doc?.binary ? (
                <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-xs text-muted-foreground">
                  <p>二进制文件（{doc.size.toLocaleString()} 字节）</p>
                  <a
                    href={transport.resolveBlobUrl(selectedPath)}
                    download
                    className="rounded border border-border px-3 py-1.5 text-foreground hover:bg-accent"
                  >
                    下载文件
                  </a>
                </div>
              ) : (
                <textarea
                  value={draft}
                  onChange={(e) => {
                    setDraft(e.target.value);
                    setDirty(true);
                  }}
                  onKeyDown={(e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                      e.preventDefault();
                      void saveFile(false);
                    }
                  }}
                  spellCheck={false}
                  className="h-full w-full resize-none bg-background p-3 font-mono text-[13px] leading-relaxed text-foreground outline-none"
                />
              )}
            </div>
          </>
        )}
      </main>
    </div>
  );
}
