import { ContextMenuItem } from "@/components/ui/context-menu";
import { usePluginStore } from "@/modules/plugins";
import { agentClient, HOST_OPS, type Workspace } from "@/shared/host-rpc";
import { COMPACT_ITEM } from "@/shared/ui-primitives";
import { requestAgentProject } from "@/shared/workspace-org";
import { toast } from "sonner";

export function AgentProjectMenuItems({
  cwd,
  isFile = false,
}: {
  cwd: string;
  isFile?: boolean;
}) {
  const enabled = usePluginStore((state) => state.enabled["agent-host"]);
  const handleSelect = () => {
    requestAgentProject(cwd);
    void agentClient
      .request<Workspace>(HOST_OPS.workspaceAdd, { path: cwd })
      .then((workspace) => {
        if (workspace?.cwd) requestAgentProject(workspace.cwd);
      })
      .catch((error) => {
        toast.error("添加到 Agent 工作区失败", {
          description: error instanceof Error ? error.message : String(error),
        });
      });
  };
  return (
    <ContextMenuItem
      className={COMPACT_ITEM}
      disabled={!enabled}
      title={
        enabled
          ? isFile
            ? `添加文件所在目录：${cwd}`
            : cwd
          : "请先启用 Agent 工作区"
      }
      onSelect={handleSelect}
    >
      添加到 Agent 工作区
    </ContextMenuItem>
  );
}
