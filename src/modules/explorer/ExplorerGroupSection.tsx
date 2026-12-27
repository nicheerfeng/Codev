import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  COMPACT_CONTENT,
  COMPACT_ITEM,
  SettingInfoHint,
} from "@/shared/ui-primitives";
import {
  assignRootToGroup,
  createWorkspaceGroup,
  DEFAULT_WORKSPACE_GROUP_ID,
  dissolveWorkspaceGroup,
  renameWorkspaceGroup,
  setGroupCollapsed,
  type WorkspaceOrganization,
  type WorkspaceProjectGroup,
} from "@/shared/workspace-org";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import PlusSignIcon from "@hugeicons/core-free-icons/PlusSignIcon";
import { HugeiconsIcon } from "@hugeicons/react";
import type { HTMLAttributes, ReactNode } from "react";

export type GroupEditDraft = {
  id: string;
  name: string;
  initialAssignRoot?: string;
};

type GroupSectionProps = {
  group: WorkspaceProjectGroup;
  groupRoots: string[];
  groupOpen: boolean;
  isGroupDropHighlight: boolean;
  isGroupDragging: boolean;
  showTopGap: boolean;
  showTrailingRootGap: boolean;
  headerProps: HTMLAttributes<HTMLDivElement>;
  onRequestAddFolder: (defaultPath?: unknown, targetGroupId?: string) => void;
  onOpenCreateGroupDialog: (initialAssignRoot?: string) => void;
  onEditGroup: (group: WorkspaceProjectGroup) => void;
  onUpdateOrganization: (
    updater:
      | WorkspaceOrganization
      | ((prev: WorkspaceOrganization) => WorkspaceOrganization),
  ) => void;
  renderRoot: (
    root: string,
    groupId: string,
    index: number,
    groupRoots: string[],
  ) => ReactNode;
};

export function ExplorerGroupSection({
  group,
  groupRoots,
  groupOpen,
  isGroupDropHighlight,
  isGroupDragging,
  showTopGap,
  showTrailingRootGap,
  headerProps,
  onRequestAddFolder,
  onOpenCreateGroupDialog,
  onEditGroup,
  onUpdateOrganization,
  renderRoot,
}: GroupSectionProps) {
  const isCustomGroup = group.id !== DEFAULT_WORKSPACE_GROUP_ID;

  return (
    <section
      key={group.id || "__default__"}
      data-workspace-group-id={group.id}
      className={`relative min-w-0 ${isGroupDragging ? "opacity-50" : ""}`}
    >
      {showTopGap && (
        <span className="pointer-events-none absolute inset-x-0 top-0 z-20 h-0.5 bg-[#7894b0]" />
      )}
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            {...headerProps}
            data-workspace-group-header={group.id}
            data-workspace-group-expanded={groupOpen ? "true" : "false"}
            className={`group/wsgroup flex h-7 items-center gap-1 border-b border-border/50 px-1.5 text-[11px] font-medium select-none transition-colors ${
              isGroupDropHighlight
                ? "bg-primary/15 text-foreground ring-1 ring-inset ring-primary"
                : "bg-muted/25 text-muted-foreground hover:bg-muted/45 hover:text-foreground"
            }`}
          >
            <button
              type="button"
              aria-expanded={groupOpen}
              className="flex min-w-0 flex-1 items-center gap-1 text-left"
              onClick={() =>
                onUpdateOrganization((prev) =>
                  setGroupCollapsed(prev, group.id, groupOpen),
                )
              }
              onDoubleClick={(event) => {
                if (!isCustomGroup) return;
                event.stopPropagation();
                onEditGroup(group);
              }}
              title={
                isCustomGroup
                  ? `${group.name}（双击可重命名，支持拖入工作区根目录）`
                  : `${group.name}（未归类及新增目录默认位置，支持拖入工作区根目录）`
              }
            >
              <span className="flex size-4 shrink-0 items-center justify-center">
                <HugeiconsIcon
                  icon={groupOpen ? ArrowDown01Icon : ArrowRight01Icon}
                  size={12}
                />
              </span>
              <span className="min-w-0 flex-1 truncate">{group.name}</span>
              <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground/70">
                {groupRoots.length}
              </span>
            </button>
            <button
              type="button"
              data-workspace-group-add=""
              className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground group-hover/wsgroup:opacity-100 focus-visible:opacity-100"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                onRequestAddFolder(undefined, group.id);
              }}
              title={`向“${group.name}”添加文件夹`}
              aria-label={`向“${group.name}”添加文件夹`}
            >
              <HugeiconsIcon icon={PlusSignIcon} size={11} strokeWidth={2} />
            </button>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent className={COMPACT_CONTENT}>
          <ContextMenuItem
            className={COMPACT_ITEM}
            onSelect={() => onRequestAddFolder(undefined, group.id)}
          >
            添加文件夹到此分类…
          </ContextMenuItem>
          <ContextMenuItem
            className={COMPACT_ITEM}
            onSelect={() => onOpenCreateGroupDialog()}
          >
            新建项目分类…
          </ContextMenuItem>
          {isCustomGroup ? (
            <>
              <ContextMenuSeparator className="my-0.5" />
              <ContextMenuItem
                className={COMPACT_ITEM}
                onSelect={() => onEditGroup(group)}
              >
                重命名分类
              </ContextMenuItem>
              <ContextMenuItem
                className={COMPACT_ITEM}
                onSelect={() =>
                  onUpdateOrganization((prev) =>
                    dissolveWorkspaceGroup(prev, group.id),
                  )
                }
              >
                解散分类（保留文件夹）
              </ContextMenuItem>
            </>
          ) : null}
        </ContextMenuContent>
      </ContextMenu>
      {groupOpen ? (
        <div className="min-w-0">
          {groupRoots.length === 0 ? (
            <div
              data-workspace-group-empty={group.id}
              className={`border-b border-border/40 px-3 py-2 text-[11px] transition-colors ${
                isGroupDropHighlight
                  ? "bg-primary/10 text-primary"
                  : "text-muted-foreground/70"
              }`}
            >
              暂无目录，可将根目录卡片拖入此分类
            </div>
          ) : (
            <>
              {groupRoots.map((root, index) =>
                renderRoot(root, group.id, index, groupRoots),
              )}
              {showTrailingRootGap && (
                <div className="relative h-0">
                  <span className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 bg-[#7894b0]" />
                </div>
              )}
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}

export function ExplorerGroupEditDialog({
  groupEdit,
  organization,
  onChangeGroupEdit,
  onUpdateOrganization,
}: {
  groupEdit: GroupEditDraft | null;
  organization: WorkspaceOrganization;
  onChangeGroupEdit: (next: GroupEditDraft | null) => void;
  onUpdateOrganization: (
    updater:
      | WorkspaceOrganization
      | ((prev: WorkspaceOrganization) => WorkspaceOrganization),
  ) => void;
}) {
  return (
    <Dialog
      open={!!groupEdit}
      onOpenChange={(open) => {
        if (!open) onChangeGroupEdit(null);
      }}
    >
      <DialogContent className="gap-3 p-4 sm:max-w-[340px]" showCloseButton={false}>
        <div data-dialog-drag-handle="" className="flex items-center gap-1.5">
          <DialogTitle className="text-sm">
            {organization.groups.some((group) => group.id === groupEdit?.id)
              ? "重命名项目分类"
              : "新建项目分类"}
          </DialogTitle>
          <SettingInfoHint content="支持跨分类拖拽与排序" />
        </div>
        <DialogDescription className="sr-only">
          新建或重命名工作区项目分类
        </DialogDescription>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!groupEdit?.name.trim()) return;
            const trimmedName = groupEdit.name.trim();
            const exists = organization.groups.some(
              (group) => group.id === groupEdit.id,
            );
            onUpdateOrganization((prev) => {
              if (exists) {
                return renameWorkspaceGroup(prev, groupEdit.id, trimmedName);
              }
              const created = createWorkspaceGroup(
                prev,
                trimmedName,
                groupEdit.id,
              );
              let next = created.organization;
              if (groupEdit.initialAssignRoot && created.group) {
                next = assignRootToGroup(
                  next,
                  groupEdit.initialAssignRoot,
                  created.group.id,
                  true,
                );
              }
              return next;
            });
            onChangeGroupEdit(null);
          }}
        >
          <Input
            autoFocus
            aria-label="分类名称"
            placeholder="分类名称"
            className="h-8 text-xs!"
            value={groupEdit?.name ?? ""}
            onChange={(event) =>
              onChangeGroupEdit(
                groupEdit ? { ...groupEdit, name: event.target.value } : null,
              )
            }
          />
          <div className="mt-3 flex justify-end gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onChangeGroupEdit(null)}
            >
              取消
            </Button>
            <Button type="submit" size="sm" disabled={!groupEdit?.name.trim()}>
              保存
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
