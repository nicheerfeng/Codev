import type { SessionReference } from "@/shared/host-rpc";
import { useAgentStore } from "./store";

export function SessionReferences({
  items,
  remove,
}: {
  items?: SessionReference[];
  remove?: (id: string) => void;
}) {
  const sessions = useAgentStore((state) => state.sessions);
  const workspaces = useAgentStore((state) => state.workspaces);
  if (!items?.length) return null;
  return (
    <div
      className={
        remove ? "agent-draft-files" : "agent-file-chips mt-1 justify-end"
      }
    >
      {items.map(({ id, title }) => {
        const target = sessions[id];
        const name = target?.title || title || "未命名线程";
        const workspace = workspaces.find((w) => w.id === target?.workspaceId);
        const details = target
          ? [workspace?.title, target.harnessId, name, id].join(" · ")
          : "原线程不可用";
        return (
          <span
            key={id}
            className="agent-draft-file-chip min-w-0 max-w-full"
            title={details}
          >
            <button
              type="button"
              className="max-w-56 truncate text-primary disabled:text-muted-foreground"
              disabled={!target}
              onClick={() => {
                const store = useAgentStore.getState();
                void store.select(id).catch(store.report);
              }}
            >
              @{name}
              {!target && "（不可用）"}
            </button>
            {remove && (
              <button
                type="button"
                aria-label={`移除引用 ${name}`}
                onClick={() => remove(id)}
              >
                ×
              </button>
            )}
          </span>
        );
      })}
    </div>
  );
}
