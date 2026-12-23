import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { getWebRemoteTransport } from "@/shared/transport";
import {
  assignRootToGroup,
  createWorkspaceGroup,
  renameWorkspaceGroup,
  useWorkspaceOrganization,
  type WorkspaceProjectGroup,
  writeWorkspaceOrganization,
} from "@/shared/workspace-org";
import { RemoteFileSearch } from "./RemoteFileSearch";
import { RemoteFileTabs } from "./RemoteFileTabs";
import { RemoteGroupDialog } from "./RemoteGroupDialog";
import type { useRemoteTabs } from "./useRemoteTabs";
import type { Location } from "./remoteTabs";
import MoreVerticalIcon from "@hugeicons/core-free-icons/MoreVerticalIcon";
import SidebarLeftIcon from "@hugeicons/core-free-icons/SidebarLeftIcon";
import { HugeiconsIcon } from "@hugeicons/react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { RemoteFileTree } from "./RemoteFileTree";

const RemoteFileContent = lazy(() =>
  import("./RemoteFileContent").then((m) => ({
    default: m.RemoteFileContent,
  })),
);

function joinPath(dir: string, name: string): string {
  return `${dir.replace(/[\\/]+$/, "")}/${name}`;
}

/**
 * Remote file explorer + optimistic-lock code editor + HTTP streaming blob preview (Image/PDF) + file upload.
 */
export function RemoteFilesWorkspace({
  files,
  treeOpen,
  setTreeOpen,
  layout,
  workspaceRoots,
  activeRoot,
  onSelectRoot,
  onOpenDirectoryPicker,
  wideViewport,
}: {
  files: ReturnType<typeof useRemoteTabs>;
  treeOpen: boolean;
  setTreeOpen: React.Dispatch<React.SetStateAction<boolean>>;
  layout: (tree: React.ReactNode, reader: React.ReactNode) => React.ReactNode;
  workspaceRoots: string[];
  activeRoot: string | null;
  onSelectRoot: (root: string) => void;
  onOpenDirectoryPicker: () => void;
  wideViewport: boolean;
}) {
  const { current } = files;
  const transport = useMemo(() => getWebRemoteTransport(), []);
  const [selectedDirectory, setSelectedDirectory] = useState<string | null>(
    activeRoot,
  );
  useEffect(() => {
    setSelectedDirectory(activeRoot);
  }, [activeRoot]);
  const [showHidden, setShowHidden] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [reveal, setReveal] = useState<{ path: string }>();
  const organization = useWorkspaceOrganization();
  const [groupDialog, setGroupDialog] = useState<
    | { mode: "create"; initialRoot?: string }
    | { mode: "rename"; group: WorkspaceProjectGroup }
    | null
  >(null);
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

  function openFile(path: string, location?: Location) {
    files.open(path, location);
    if (!wideViewport && window.innerWidth < 640) setTreeOpen(false);
  }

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
        openFile(target);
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

  return layout(
    <aside
      className={`${
        wideViewport
          ? "flex h-full w-full"
          : treeOpen
            ? "absolute inset-y-0 left-0 z-30 flex h-full w-[min(78vw,280px)] border-r shadow-xl sm:static sm:z-auto sm:w-60 sm:shrink-0 sm:shadow-none"
            : "hidden"
      } min-h-0 flex-col border-border/60 bg-card`}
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
            <DropdownMenuItem onSelect={() => setShowHidden((value) => !value)}>
              {showHidden ? "隐藏隐藏文件" : "显示隐藏文件"}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={reloadTree}>
              刷新已展开目录
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => setGroupDialog({ mode: "create" })}
            >
              新建项目分类…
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
      <RemoteFileSearch
        root={activeRoot}
        roots={workspaceRoots}
        onRoot={onSelectRoot}
        open={openFile}
        onDirectory={(path) => {
          if (path.split(/[\\/]/).some((part) => part.startsWith(".")))
            setShowHidden(true);
          setSelectedDirectory(path);
          setReveal({ path });
        }}
      >
        <RemoteFileTree
          reveal={reveal}
          roots={workspaceRoots}
          activeRoot={activeRoot}
          selectedDirectory={selectedDirectory}
          selectedPath={current?.path ?? null}
          showHidden={showHidden}
          refreshKey={refreshTick}
          compact={wideViewport}
          onReadDir={readDir}
          onDirectorySelect={setSelectedDirectory}
          onRootSelect={onSelectRoot}
          organization={organization}
          onUpdateOrganization={writeWorkspaceOrganization}
          onOpenCreateGroup={(initialRoot) =>
            setGroupDialog({ mode: "create", initialRoot })
          }
          onOpenRenameGroup={(group) =>
            setGroupDialog({ mode: "rename", group })
          }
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
            open: openFile,
            download: (path) => {
              const link = document.createElement("a");
              link.href = transport.resolveBlobUrl(path);
              link.download = path.split(/[\\/]/).pop() ?? path;
              link.click();
            },
            moveToGroup: (root, groupId) => {
              writeWorkspaceOrganization(
                assignRootToGroup(organization, root, groupId),
              );
            },
            createGroupForRoot: (root) => {
              setGroupDialog({ mode: "create", initialRoot: root });
            },
          }}
        />
      </RemoteFileSearch>
      <RemoteGroupDialog
        open={groupDialog !== null}
        mode={groupDialog?.mode ?? "create"}
        initialName={
          groupDialog?.mode === "rename" ? groupDialog.group.name : ""
        }
        onOpenChange={(open) => {
          if (!open) setGroupDialog(null);
        }}
        onSubmit={(name) => {
          if (groupDialog?.mode === "rename") {
            writeWorkspaceOrganization(
              renameWorkspaceGroup(organization, groupDialog.group.id, name),
            );
            return;
          }
          const created = createWorkspaceGroup(organization, name);
          if (!created.group) return;
          const next = groupDialog?.initialRoot
            ? assignRootToGroup(
                created.organization,
                groupDialog.initialRoot,
                created.group.id,
              )
            : created.organization;
          writeWorkspaceOrganization(next);
        }}
      />
    </aside>,
    <main className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background">
      <header className="flex h-11 shrink-0 items-center gap-1 border-b border-border/60 bg-card px-1 sm:px-2">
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
        <RemoteFileTabs files={files} />
      </header>
      {current?.conflict && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">
          <span>{current.conflict.message}</span>
          <div className="flex gap-1.5">
            <Button
              size="xs"
              variant="outline"
              disabled={current.saving}
              onClick={() => void files.load(current, true)}
            >
              重新加载
            </Button>
            <Button
              size="xs"
              variant="destructive"
              disabled={current.saving}
              onClick={() => void files.save(current, true)}
            >
              强制覆盖
            </Button>
          </div>
        </div>
      )}
      <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
        {current ? (
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
                正在加载文件视图…
              </div>
            }
          >
            <RemoteFileContent key={current.id} tab={current} files={files} />
          </Suspense>
        ) : (
          <p className="flex h-full items-center justify-center p-6 text-center text-xs text-muted-foreground">
            从文件树或搜索结果打开文件
          </p>
        )}
      </div>
    </main>,
  );
}
