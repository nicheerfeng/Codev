import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ImageViewport } from "@/modules/reader";
import { useTheme } from "@/modules/theme";
import { resolveLanguage } from "@/shared/language";
import {
  getWebRemoteTransport,
  type HostTextDocument,
  type HostWriteConflict,
  OptimisticLockConflictError,
} from "@/shared/transport";
import type { Extension } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import MoreVerticalIcon from "@hugeicons/core-free-icons/MoreVerticalIcon";
import SidebarLeftIcon from "@hugeicons/core-free-icons/SidebarLeftIcon";
import { HugeiconsIcon } from "@hugeicons/react";
import CodeMirror from "@uiw/react-codemirror";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { RemoteFileTree } from "./RemoteFileTree";

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i;
const PDF_EXT_RE = /\.pdf$/i;

function joinPath(dir: string, name: string): string {
  return `${dir.replace(/[\\/]+$/, "")}/${name}`;
}

/**
 * Remote file explorer + optimistic-lock code editor + HTTP streaming blob preview (Image/PDF) + file upload.
 */
export function RemoteFilesWorkspace({
  workspaceRoots,
  activeRoot,
  onSelectRoot,
  onOpenDirectoryPicker,
  wideViewport,
}: {
  workspaceRoots: string[];
  activeRoot: string | null;
  onSelectRoot: (root: string) => void;
  onOpenDirectoryPicker: () => void;
  wideViewport: boolean;
}) {
  const { resolvedMode } = useTheme();
  const transport = useMemo(() => getWebRemoteTransport(), []);
  const [selectedDirectory, setSelectedDirectory] = useState<string | null>(
    activeRoot,
  );
  useEffect(() => {
    if (!selectedDirectory && activeRoot) {
      setSelectedDirectory(activeRoot);
    }
  }, [activeRoot, selectedDirectory]);
  const [showHidden, setShowHidden] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [treeOpen, setTreeOpen] = useState(true);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [doc, setDoc] = useState<HostTextDocument | null>(null);
  const [draft, setDraft] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState<HostWriteConflict | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const [languageExt, setLanguageExt] = useState<Extension[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadDirectoryRef = useRef<string | null>(null);
  const readDir = useCallback(
    async (path: string, hidden: boolean) => {
      try {
        return await transport.readDir(path, hidden);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
        return [];
      }
    },
    [transport],
  );
  const reloadTree = () => setRefreshTick((tick) => tick + 1);

  useEffect(() => {
    if (
      !selectedPath ||
      IMAGE_EXT_RE.test(selectedPath) ||
      PDF_EXT_RE.test(selectedPath)
    ) {
      setLanguageExt([]);
      return;
    }
    let alive = true;
    void resolveLanguage(selectedPath).then((result) => {
      if (alive) setLanguageExt(result ? [result.ext] : []);
    });
    return () => {
      alive = false;
    };
  }, [selectedPath]);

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
          { expectedEtag: force ? undefined : doc.etag, encoding: doc.encoding ?? undefined },
        );
        setDoc({
          ...doc,
          content: draft,
          etag: res.etag,
          mtime: res.mtime,
          size: res.size,
        });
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

  const createEntry = async (
    kind: "file" | "dir",
    directory = selectedDirectory,
  ) => {
    if (!directory) return;
    const name = window
      .prompt(kind === "file" ? "新建文件名：" : "新建文件夹名：")
      ?.trim();
    if (!name) return;
    try {
      const target = joinPath(directory, name);
      if (kind === "file") {
        await transport.createFile(target);
        reloadTree();
        await openFile(target);
      } else {
        await transport.createDir(target);
        reloadTree();
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleUpload = async (files: FileList | null) => {
    const directory = uploadDirectoryRef.current ?? selectedDirectory;
    if (!files?.length || !directory) return;
    for (const file of Array.from(files)) {
      try {
        await transport.uploadFile(directory, file);
        toast.success(`已上传 ${file.name}`);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    }
    reloadTree();
  };

  const isImage = selectedPath ? IMAGE_EXT_RE.test(selectedPath) : false;
  const isPdf = selectedPath ? PDF_EXT_RE.test(selectedPath) : false;

  return (
    <div className="relative flex h-full min-h-0 flex-row overflow-hidden">
      {!wideViewport && treeOpen && (
        <button
          type="button"
          aria-label="收起文件侧边栏"
          className="fixed inset-0 z-20 bg-black/30 sm:hidden"
          onClick={() => setTreeOpen(false)}
        />
      )}
      <aside
        className={`${
          wideViewport
            ? "flex h-full w-64 shrink-0 border-r"
            : treeOpen
              ? "absolute inset-y-0 left-0 z-30 flex h-full w-[min(78vw,280px)] border-r bg-card shadow-xl sm:static sm:z-auto sm:w-60 sm:shrink-0 sm:bg-card/40 sm:shadow-none"
              : "hidden"
        } min-h-0 flex-col border-border/60 bg-card/40`}
      >
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border/60 px-3">
          <span className="min-w-0 flex-1 truncate text-sm font-medium">
            文件
          </span>
          <span className="hidden min-w-0 max-w-[40%] truncate text-[10px] text-muted-foreground sm:block">
            {selectedDirectory}
          </span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={onOpenDirectoryPicker}
            aria-label="添加工作区"
          >
            添加
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label="文件操作"
              >
                <HugeiconsIcon icon={MoreVerticalIcon} size={16} />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-48">
              <DropdownMenuItem
                disabled={!selectedDirectory}
                onSelect={() => void createEntry("file")}
              >
                新建文件
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!selectedDirectory}
                onSelect={() => void createEntry("dir")}
              >
                新建文件夹
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!selectedDirectory}
                onSelect={() => {
                  uploadDirectoryRef.current = selectedDirectory;
                  fileInputRef.current?.click();
                }}
              >
                上传到所选目录
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => setShowHidden((value) => !value)}
              >
                {showHidden ? "隐藏隐藏文件" : "显示隐藏文件"}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={reloadTree}>
                刷新已展开目录
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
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
        </div>
        <RemoteFileTree
          roots={workspaceRoots}
          activeRoot={activeRoot}
          selectedDirectory={selectedDirectory}
          selectedPath={selectedPath}
          showHidden={showHidden}
          refreshKey={refreshTick}
          compact
          onReadDir={readDir}
          onDirectorySelect={setSelectedDirectory}
          onRootSelect={onSelectRoot}
          actions={{
            create: (directory, kind) => {
              setSelectedDirectory(directory);
              void createEntry(kind, directory);
            },
            upload: (directory) => {
              setSelectedDirectory(directory);
              uploadDirectoryRef.current = directory;
              fileInputRef.current?.click();
            },
            refresh: reloadTree,
            open: (path) => {
              void openFile(path);
              if (
                !wideViewport &&
                typeof window !== "undefined" &&
                window.innerWidth < 640
              ) {
                setTreeOpen(false);
              }
            },
            download: (path) => {
              const link = document.createElement("a");
              link.href = transport.resolveBlobUrl(path);
              link.download = path.split(/[\\/]/).pop() ?? path;
              link.click();
            },
          }}
        />
      </aside>
      <main className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border/60 bg-card px-2 sm:px-3">
          {!wideViewport && (
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              title={treeOpen ? "收起文件侧边栏" : "展开文件侧边栏"}
              aria-label={treeOpen ? "收起文件侧边栏" : "展开文件侧边栏"}
              aria-pressed={treeOpen}
              onClick={() => setTreeOpen((open) => !open)}
            >
              <HugeiconsIcon icon={SidebarLeftIcon} size={16} />
            </Button>
          )}
          <span
            title={selectedPath ?? undefined}
            className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground"
          >
            {selectedPath ? (
              <span className="text-foreground">
                {selectedPath}
                {dirty ? " ●" : ""}
              </span>
            ) : (
              "未选择文件"
            )}
          </span>
          {selectedPath && !isImage && !isPdf && doc && !doc.binary && (
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                title="重新加载"
                aria-label="重新加载"
                disabled={loadingFile}
                onClick={() => void openFile(selectedPath)}
              >
                <span aria-hidden>↻</span>
                <span className="hidden sm:inline">重新加载</span>
              </Button>
              <Button
                type="button"
                size="xs"
                title="保存文件"
                disabled={!dirty || saving}
                onClick={() => void saveFile(false)}
              >
                {saving ? "保存中…" : "保存"}
              </Button>
            </div>
          )}
        </header>
        {!selectedPath ? (
          <div className="flex flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
            选择左侧文件以查看、编辑代码或预览图片/PDF
          </div>
        ) : (
          <>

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
                <ImageViewport
                  src={transport.resolveBlobUrl(selectedPath)}
                  alt={selectedPath}
                  className="h-full w-full"
                />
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
                <CodeMirror
                  value={draft}
                  height="100%"
                  extensions={[
                    ...languageExt,
                    keymap.of([
                      {
                        key: "Mod-s",
                        run: () => {
                          void saveFile(false);
                          return true;
                        },
                      },
                    ]),
                  ]}
                  theme={resolvedMode}
                  basicSetup={{
                    lineNumbers: true,
                    foldGutter: true,
                    autocompletion: true,
                  }}
                  onChange={(value) => {
                    setDraft(value);
                    setDirty(true);
                  }}
                />
              )}
            </div>
          </>
        )}
      </main>
    </div>
  );
}
