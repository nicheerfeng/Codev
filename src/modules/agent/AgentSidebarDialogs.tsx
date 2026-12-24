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
        <DialogContent className="sm:max-w-sm" showCloseButton={false}>
          <DialogTitle>移除项目“{removeTarget?.title}”？</DialogTitle>
          <DialogDescription>
            仅从 Agent 侧边栏移除该项目，不会删除本地目录或任何会话文件。
          </DialogDescription>
          <div className="mt-2 flex justify-end gap-2">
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
        <DialogContent showCloseButton={false}>
          <DialogTitle>
            {organization.groups.some((group) => group.id === groupEdit?.id)
              ? "重命名组"
              : "新建组"}
          </DialogTitle>
          <DialogDescription>将项目整理到组中。</DialogDescription>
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
              aria-label="组名称"
              value={groupEdit?.name ?? ""}
              onChange={(event) =>
                onChangeGroupEdit((current) =>
                  current ? { ...current, name: event.target.value } : current,
                )
              }
            />
            <div className="mt-4 flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => onChangeGroupEdit(null)}
              >
                取消
              </Button>
              <Button type="submit" disabled={!groupEdit?.name.trim()}>
                保存
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
