import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { upsertAgentGroup } from "./projectGroups";
import type { Organization } from "./AgentSidebarStorage";

export type GroupEditTarget = { id: string; name: string };
export type RemoveWorkspaceTarget = { id: string; title: string };

export interface AgentSidebarDialogsProps {
  removeTarget: RemoveWorkspaceTarget | null;
  onCloseRemove: () => void;
  onConfirmRemove: () => void;
  groupEdit: GroupEditTarget | null;
  onChangeGroupEdit: (
    updater:
      | GroupEditTarget
      | null
      | ((current: GroupEditTarget | null) => GroupEditTarget | null),
  ) => void;
  organization: Organization;
  onUpdateOrganization: (next: Organization) => void;
}

export function AgentSidebarDialogs({
  removeTarget,
  onCloseRemove,
  onConfirmRemove,
  groupEdit,
  onChangeGroupEdit,
  organization,
  onUpdateOrganization,
}: AgentSidebarDialogsProps) {
  return (
    <>
      <Dialog
        open={!!removeTarget}
        onOpenChange={(open) => {
          if (!open) onCloseRemove();
        }}
      >
        <DialogContent className="gap-3 p-4 sm:max-w-[340px]" showCloseButton={false}>
          <DialogTitle data-dialog-drag-handle="" className="text-sm">
            移除项目“{removeTarget?.title}”？
          </DialogTitle>
          <DialogDescription className="text-xs">
            仅从侧边栏移除，不删除本地目录或会话。
          </DialogDescription>
          <div className="mt-1 flex justify-end gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onCloseRemove}
            >
              取消
            </Button>
            <Button type="button" size="sm" onClick={onConfirmRemove}>
              仅移除
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!groupEdit}
        onOpenChange={(open) => {
          if (!open) onChangeGroupEdit(null);
        }}
      >
        <DialogContent className="gap-3 p-4 sm:max-w-[340px]" showCloseButton={false}>
          <DialogTitle data-dialog-drag-handle="" className="text-sm">
            {organization.groups.some((group) => group.id === groupEdit?.id)
              ? "重命名分组"
              : "新建分组"}
          </DialogTitle>
          <DialogDescription className="sr-only">
            新建或重命名项目分组
          </DialogDescription>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!groupEdit?.name.trim()) return;
              const value = { ...groupEdit, name: groupEdit.name.trim() };
              onUpdateOrganization(upsertAgentGroup(organization, value));
              onChangeGroupEdit(null);
            }}
          >
            <Input
              autoFocus
              aria-label="分组名称"
              placeholder="分组名称"
              className="h-8 text-xs!"
              value={groupEdit?.name ?? ""}
              onChange={(event) =>
                onChangeGroupEdit((current) =>
                  current ? { ...current, name: event.target.value } : current,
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
    </>
  );
}
