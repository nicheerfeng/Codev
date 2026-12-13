import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
} from "@/components/ui/context-menu";
import { useT } from "@/lib/i18n";
import { openInDefaultApp, shouldOpenExternally } from "@/modules/reader";
import { type FileVcsIndicator, useVcsStore } from "@/modules/vcs";
import { COMPACT_CONTENT, COMPACT_ITEM } from "@/shared/ui-primitives";
import { toast } from "sonner";
import { AgentProjectMenuItems } from "./AgentProjectMenuItems";
import {
  copyToClipboard,
  relativePath,
  revealInFinder,
} from "./lib/contextActions";
import { parentOfPath } from "./lib/rootTreeRows";

export type RootTreeMenuTarget = {
  path: string;
  name: string;
  isDir: boolean;
};

type Props = {
  menuNonce: number;
  rootPath: string;
  menuTarget: RootTreeMenuTarget | null;
  menuPaths: string[];
  menuTargetIndicator: FileVcsIndicator | null;
  vcsSnapshot: { worktreeRoot: string } | null;
  copyPathLabel: string;
  deleteConfirm: boolean;
  setDeleteConfirm: (next: boolean) => void;
  clipboardAvailable: boolean;
  hasPendingInput: boolean;
  onOpenFile: (path: string, pin?: boolean) => void;
  onOpenFileToSide?: (path: string) => void;
  onOpenGitDiff?: (input: {
    repoRoot: string;
    path: string;
    staged?: boolean;
  }) => void;
  onSearchInFolder?: (dirPath: string) => void;
  onRevealInTerminal?: (path: string) => void;
  onAddAsRoot?: (path: string) => void;
  onRequestAddRoot?: () => void;
  onCopyPaths?: (paths: string[]) => void;
  onCutPaths?: (paths: string[]) => void;
  onDeletePaths?: (paths: string[]) => void;
  onShowProperties?: (path: string) => void;
  onPasteTo?: (directory: string) => void;
  onBeginCreate: (dirPath: string, kind: "file" | "dir") => void;
  onBeginRename: (path: string) => void;
  onDeleteSingle: (path: string) => Promise<void>;
  onRefreshRoot: (rootPath: string) => void;
};

export function RootTreeContextMenu({
  menuNonce,
  rootPath,
  menuTarget,
  menuPaths,
  menuTargetIndicator,
  vcsSnapshot,
  copyPathLabel,
  deleteConfirm,
  setDeleteConfirm,
  clipboardAvailable,
  hasPendingInput,
  onOpenFile,
  onOpenFileToSide,
  onOpenGitDiff,
  onSearchInFolder,
  onRevealInTerminal,
  onAddAsRoot,
  onRequestAddRoot,
  onCopyPaths,
  onCutPaths,
  onDeletePaths,
  onShowProperties,
  onPasteTo,
  onBeginCreate,
  onBeginRename,
  onDeleteSingle,
  onRefreshRoot,
}: Props) {
  const t = useT();

  return (
    <ContextMenuContent
      key={menuNonce}
      className={COMPACT_CONTENT}
      onCloseAutoFocus={(e) => {
        if (hasPendingInput) e.preventDefault();
      }}
    >
      {menuTarget ? (
        <>
          {!menuTarget.isDir && (
            <ContextMenuItem
              className={COMPACT_ITEM}
              onSelect={() => {
                if (shouldOpenExternally(menuTarget.path)) {
                  void openInDefaultApp(menuTarget.path);
                } else {
                  onOpenFile(menuTarget.path, true);
                }
              }}
            >
              {shouldOpenExternally(menuTarget.path)
                ? t("Open with Default App")
                : t("Open")}
            </ContextMenuItem>
          )}
          {!menuTarget.isDir && onOpenFileToSide && (
            <ContextMenuItem
              className={COMPACT_ITEM}
              onSelect={() => onOpenFileToSide(menuTarget.path)}
            >
              {t("Open in Side")}
            </ContextMenuItem>
          )}
          {vcsSnapshot && menuTargetIndicator?.entry && (
            <>
              <ContextMenuSeparator className="my-0.5" />
              {onOpenGitDiff && (
                <ContextMenuItem
                  className={COMPACT_ITEM}
                  onSelect={() =>
                    onOpenGitDiff({
                      repoRoot: vcsSnapshot.worktreeRoot,
                      path: menuTargetIndicator.entry!.path,
                      staged:
                        menuTargetIndicator.entry!.staged &&
                        !menuTargetIndicator.entry!.unstaged,
                    })
                  }
                >
                  查看 Git Diff
                </ContextMenuItem>
              )}
              {(!menuTargetIndicator.entry.staged ||
                menuTargetIndicator.entry.unstaged ||
                menuTargetIndicator.entry.untracked) && (
                <ContextMenuItem
                  className={COMPACT_ITEM}
                  onSelect={() =>
                    void useVcsStore
                      .getState()
                      .stage(
                        vcsSnapshot.worktreeRoot,
                        [menuTargetIndicator.entry!.path],
                        true,
                      )
                      .catch((e) => toast.error(String(e)))
                  }
                >
                  暂存 Git 更改
                </ContextMenuItem>
              )}
              {menuTargetIndicator.entry.staged && (
                <ContextMenuItem
                  className={COMPACT_ITEM}
                  onSelect={() =>
                    void useVcsStore
                      .getState()
                      .stage(
                        vcsSnapshot.worktreeRoot,
                        [menuTargetIndicator.entry!.path],
                        false,
                      )
                      .catch((e) => toast.error(String(e)))
                  }
                >
                  取消暂存
                </ContextMenuItem>
              )}
            </>
          )}
          {onSearchInFolder && menuTarget.isDir && (
            <ContextMenuItem
              className={COMPACT_ITEM}
              onSelect={() => onSearchInFolder(menuTarget.path)}
            >
              在此文件夹中搜索
            </ContextMenuItem>
          )}
          {onRevealInTerminal && (
            <ContextMenuItem
              className={COMPACT_ITEM}
              onSelect={() =>
                onRevealInTerminal(
                  menuTarget.isDir
                    ? menuTarget.path
                    : parentOfPath(menuTarget.path, rootPath),
                )
              }
            >
              {t("Open in Terminal")}
            </ContextMenuItem>
          )}
          <AgentProjectMenuItems
            cwd={
              menuTarget.isDir
                ? menuTarget.path
                : parentOfPath(menuTarget.path, rootPath)
            }
            isFile={!menuTarget.isDir}
          />
          {onAddAsRoot && (
            <ContextMenuItem
              className={COMPACT_ITEM}
              onSelect={() =>
                onAddAsRoot(
                  menuTarget.isDir
                    ? menuTarget.path
                    : parentOfPath(menuTarget.path, rootPath),
                )
              }
            >
              {t("Add folder to workspace")}
            </ContextMenuItem>
          )}
          <ContextMenuItem
            className={COMPACT_ITEM}
            onSelect={() => void revealInFinder(menuTarget.path)}
          >
            {t("Reveal in Finder")}
          </ContextMenuItem>
          <ContextMenuSeparator className="my-0.5" />
          <ContextMenuItem
            className={COMPACT_ITEM}
            onSelect={() =>
              onBeginCreate(
                menuTarget.isDir
                  ? menuTarget.path
                  : parentOfPath(menuTarget.path, rootPath),
                "file",
              )
            }
          >
            {t("New file")}
          </ContextMenuItem>
          <ContextMenuItem
            className={COMPACT_ITEM}
            onSelect={() =>
              onBeginCreate(
                menuTarget.isDir
                  ? menuTarget.path
                  : parentOfPath(menuTarget.path, rootPath),
                "dir",
              )
            }
          >
            {t("New folder")}
          </ContextMenuItem>
          {onCopyPaths && (
            <ContextMenuItem
              className={COMPACT_ITEM}
              onSelect={() => onCopyPaths(menuPaths)}
            >
              <span>{t("Copy")}</span>
              <ContextMenuShortcut>Ctrl+C</ContextMenuShortcut>
            </ContextMenuItem>
          )}
          {onCutPaths && (
            <ContextMenuItem
              className={COMPACT_ITEM}
              onSelect={() => onCutPaths(menuPaths)}
            >
              <span>{t("Cut")}</span>
              <ContextMenuShortcut>Ctrl+X</ContextMenuShortcut>
            </ContextMenuItem>
          )}
          {clipboardAvailable && onPasteTo ? (
            <ContextMenuItem
              className={COMPACT_ITEM}
              onSelect={() =>
                onPasteTo(
                  menuTarget.isDir
                    ? menuTarget.path
                    : parentOfPath(menuTarget.path, rootPath),
                )
              }
            >
              <span>{t("Paste")}</span>
              <ContextMenuShortcut>Ctrl+V</ContextMenuShortcut>
            </ContextMenuItem>
          ) : null}
          <ContextMenuItem
            className={COMPACT_ITEM}
            disabled={menuPaths.length > 1}
            onSelect={() => onBeginRename(menuTarget.path)}
          >
            <span>{t("Rename")}</span>
            <ContextMenuShortcut>双击 / F2</ContextMenuShortcut>
          </ContextMenuItem>
          <ContextMenuSeparator className="my-0.5" />
          <ContextMenuItem
            className={COMPACT_ITEM}
            onSelect={() => void copyToClipboard(menuPaths.join("\n"))}
          >
            {t(copyPathLabel)}
          </ContextMenuItem>
          <ContextMenuItem
            className={COMPACT_ITEM}
            onSelect={() =>
              void copyToClipboard(
                menuPaths
                  .map((path) => relativePath(rootPath, path))
                  .join("\n"),
              )
            }
          >
            {t("Copy Relative Path")}
          </ContextMenuItem>
          {onShowProperties ? (
            <ContextMenuItem
              className={COMPACT_ITEM}
              disabled={menuPaths.length > 1}
              onSelect={() => onShowProperties(menuTarget.path)}
            >
              属性
            </ContextMenuItem>
          ) : null}
          <ContextMenuSeparator className="my-0.5" />
          <ContextMenuItem
            className={COMPACT_ITEM}
            variant="destructive"
            onSelect={(e) => {
              if (deleteConfirm) {
                if (onDeletePaths) onDeletePaths(menuPaths);
                else void onDeleteSingle(menuTarget.path);
              } else {
                // Keep the menu open on the first click so the user
                // can confirm; let it close normally on the second.
                e.preventDefault();
                setDeleteConfirm(true);
              }
            }}
          >
            {deleteConfirm ? t("Click again to confirm") : t("Delete")}
          </ContextMenuItem>
        </>
      ) : (
        <>
          {clipboardAvailable && onPasteTo ? (
            <ContextMenuItem
              className={COMPACT_ITEM}
              onSelect={() => onPasteTo(rootPath)}
            >
              <span>{t("Paste")}</span>
              <ContextMenuShortcut>Ctrl+V</ContextMenuShortcut>
            </ContextMenuItem>
          ) : null}
          {onRequestAddRoot && (
            <ContextMenuItem
              className={COMPACT_ITEM}
              onSelect={onRequestAddRoot}
            >
              {t("Add folder to workspace")}
            </ContextMenuItem>
          )}
          {onRevealInTerminal && (
            <ContextMenuItem
              className={COMPACT_ITEM}
              onSelect={() => onRevealInTerminal(rootPath)}
            >
              {t("Open in Terminal")}
            </ContextMenuItem>
          )}
          <ContextMenuItem
            className={COMPACT_ITEM}
            onSelect={() => void revealInFinder(rootPath)}
          >
            {t("Reveal in Finder")}
          </ContextMenuItem>
          <ContextMenuSeparator className="my-0.5" />
          <ContextMenuItem
            className={COMPACT_ITEM}
            onSelect={() => onBeginCreate(rootPath, "file")}
          >
            {t("New file")}
          </ContextMenuItem>
          <ContextMenuItem
            className={COMPACT_ITEM}
            onSelect={() => onBeginCreate(rootPath, "dir")}
          >
            {t("New folder")}
          </ContextMenuItem>
          <ContextMenuSeparator className="my-0.5" />
          {menuPaths.length > 0 ? (
            <ContextMenuItem
              className={COMPACT_ITEM}
              onSelect={() => void copyToClipboard(menuPaths.join("\n"))}
            >
              {t(copyPathLabel)}
            </ContextMenuItem>
          ) : (
            <ContextMenuItem
              className={COMPACT_ITEM}
              onSelect={() => void copyToClipboard(rootPath)}
            >
              {t("Copy Path")}
            </ContextMenuItem>
          )}
          <ContextMenuItem
            className={COMPACT_ITEM}
            onSelect={() => onRefreshRoot(rootPath)}
          >
            {t("Refresh")}
          </ContextMenuItem>
        </>
      )}
    </ContextMenuContent>
  );
}
