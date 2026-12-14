import {
  ContextMenuItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";

export type RemoteFileTarget = { path: string; directory: boolean };
export type RemoteFileActions = {
  create: (directory: string, kind: "file" | "dir") => void;
  upload: (directory: string) => void;
  refresh: () => void;
  open: (path: string) => void;
  download: (path: string) => void;
};

/** Both mouse and touch menus dispatch actions against the item that opened them. */
export function RemoteFileMenuItems({
  target,
  actions,
  dropdown = false,
}: {
  target: RemoteFileTarget;
  actions: RemoteFileActions;
  dropdown?: boolean;
}) {
  const Item = dropdown ? DropdownMenuItem : ContextMenuItem;
  const Separator = dropdown ? DropdownMenuSeparator : ContextMenuSeparator;
  return target.directory ? (
    <>
      <Item onSelect={() => actions.create(target.path, "file")}>新建文件</Item>
      <Item onSelect={() => actions.create(target.path, "dir")}>
        新建文件夹
      </Item>
      <Item onSelect={() => actions.upload(target.path)}>上传到此目录</Item>
      <Separator />
      <Item onSelect={actions.refresh}>刷新目录</Item>
    </>
  ) : (
    <>
      <Item onSelect={() => actions.open(target.path)}>打开文件</Item>
      <Item onSelect={() => actions.download(target.path)}>下载文件</Item>
    </>
  );
}
