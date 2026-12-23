import {
  ContextMenuItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import {
  DEFAULT_WORKSPACE_GROUP_ID,
  DEFAULT_WORKSPACE_GROUP_NAME,
  type WorkspaceProjectGroup,
} from "@/shared/workspace-org";

export type RemoteFileTarget = {
  path: string;
  directory: boolean;
  isRoot?: boolean;
};

export type RemoteFileGroupOptions = {
  groups: WorkspaceProjectGroup[];
  currentGroupId: string;
};

export type RemoteFileActions = {
  create: (directory: string, kind: "file" | "dir") => void;
  upload: (directory: string) => void;
  refresh: () => void;
  open: (path: string) => void;
  download: (path: string) => void;
  moveToGroup?: (root: string, groupId: string) => void;
  createGroupForRoot?: (root: string) => void;
  groupOptions?: RemoteFileGroupOptions;
};

/** Both mouse and touch menus dispatch actions against the item that opened them. */
export function RemoteFileMenuItems({
  target,
  actions,
  dropdown = false,
  groupOptions,
}: {
  target: RemoteFileTarget;
  actions: RemoteFileActions;
  dropdown?: boolean;
  groupOptions?: RemoteFileGroupOptions;
}) {
  const Item = dropdown ? DropdownMenuItem : ContextMenuItem;
  const Separator = dropdown ? DropdownMenuSeparator : ContextMenuSeparator;
  const activeGroupOptions = groupOptions ?? actions.groupOptions;
  const showGroupActions = Boolean(
    target.directory &&
      target.isRoot &&
      actions.moveToGroup &&
      actions.createGroupForRoot,
  );
  const assignableGroups = activeGroupOptions?.groups.length
    ? activeGroupOptions.groups
    : [
        {
          id: DEFAULT_WORKSPACE_GROUP_ID,
          name: DEFAULT_WORKSPACE_GROUP_NAME,
        },
      ];
  return target.directory ? (
    <>
      <Item onSelect={() => actions.create(target.path, "file")}>新建文件</Item>
      <Item onSelect={() => actions.create(target.path, "dir")}>
        新建文件夹
      </Item>
      <Item onSelect={() => actions.upload(target.path)}>上传到此目录</Item>
      <Separator />
      <Item onSelect={actions.refresh}>刷新目录</Item>
      {showGroupActions && (
        <>
          <Separator />
          {assignableGroups.map((group) => {
            const isCurrent =
              (activeGroupOptions?.currentGroupId ??
                DEFAULT_WORKSPACE_GROUP_ID) === group.id;
            return (
              <Item
                key={group.id || "__default__"}
                onSelect={() => actions.moveToGroup?.(target.path, group.id)}
              >
                <span className="flex w-full items-center justify-between gap-2">
                  <span className="truncate">
                    移到：{group.name}
                  </span>
                  {isCurrent && (
                    <span className="shrink-0 text-[10px] text-primary">✓</span>
                  )}
                </span>
              </Item>
            );
          })}
          <Item onSelect={() => actions.createGroupForRoot?.(target.path)}>
            新建分类并移入…
          </Item>
        </>
      )}
    </>
  ) : (
    <>
      <Item onSelect={() => actions.open(target.path)}>打开文件</Item>
      <Item onSelect={() => actions.download(target.path)}>下载文件</Item>
    </>
  );
}
