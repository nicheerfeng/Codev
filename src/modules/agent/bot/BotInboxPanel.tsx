import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { formatShortTime } from "./helpers";
import { useBotStore } from "./store";

export function BotInboxPanel() {
  const inbox = useBotStore((s) => s.inbox);
  const answerInboxItem = useBotStore((s) => s.answerInboxItem);
  const dismissInboxItem = useBotStore((s) => s.dismissInboxItem);
  const postChiefDigest = useBotStore((s) => s.postChiefDigest);

  const needsYou = inbox.filter((i) => i.severity === "needs_you");
  const fyi = inbox.filter((i) => i.severity === "fyi");

  const kindBadge = (kind: (typeof inbox)[number]["kind"]) => {
    switch (kind) {
      case "transfer":
        return { label: "经验迁移", cls: "bg-sky-500/15 text-sky-600 dark:text-sky-300" };
      case "mirror":
        return { label: "盲区镜子", cls: "bg-purple-500/15 text-purple-600 dark:text-purple-300" };
      case "growth":
        return { label: "成长复盘", cls: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300" };
      default:
        return null;
    }
  };

  const renderCard = (item: (typeof inbox)[number]) => {
    const reflectBadge = kindBadge(item.kind);
    return (
    <article
      key={item.id}
      className={`rounded-lg border p-3 ${
        item.status === "open" && item.severity === "needs_you"
          ? "border-amber-500/45 bg-amber-500/5"
          : "border-border bg-card"
      }`}
    >
      <div className="flex items-center gap-2">
        <span
          className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
            item.severity === "needs_you"
              ? "bg-amber-500/18 text-amber-700 dark:text-amber-300"
              : "bg-muted text-muted-foreground"
          }`}
        >
          {item.severity === "needs_you" ? "等你拍板" : "FYI 静默"}
        </span>
        {reflectBadge && (
          <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${reflectBadge.cls}`}>
            {reflectBadge.label}
          </span>
        )}
        <span className="text-[10px] text-muted-foreground">{item.botName}</span>
        <span className="ml-auto text-[10px] text-muted-foreground">
          {formatShortTime(item.createdAt)}
        </span>
      </div>
      <h4 className="mt-1.5 text-[12.5px] font-medium">{item.title}</h4>
      <p className="mt-1 whitespace-pre-wrap text-[11.5px] leading-relaxed text-muted-foreground">
        {item.summary}
      </p>
      {item.status === "open" ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          {item.options?.map((option) => (
            <Button
              key={option}
              size="xs"
              variant="outline"
              onClick={() =>
                void answerInboxItem(item.id, option).catch((err) =>
                  toast.error(String(err)),
                )
              }
            >
              {option}
            </Button>
          ))}
          <Button
            size="xs"
            variant="ghost"
            className="ml-auto text-muted-foreground"
            onClick={() =>
              void dismissInboxItem(item.id).catch((err) =>
                toast.error(String(err)),
              )
            }
          >
            已知晓
          </Button>
        </div>
      ) : (
        <div className="mt-2 text-[10.5px] text-muted-foreground">
          {item.status === "answered"
            ? `已处理：${item.answer}`
            : "已归档（不再提醒）"}
        </div>
      )}
    </article>
  );
  };

  return (
    <div className="reader-scrollbar min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-[13px] font-medium">Freedom 信息箱</h3>
          <p className="text-[11px] text-muted-foreground">
            集中处理审批与决策卡，常规汇总静默收纳。
          </p>
        </div>
        <Button
          size="xs"
          variant="outline"
          onClick={() =>
            void postChiefDigest().catch((err) => toast.error(String(err)))
          }
        >
          总管家收菜
        </Button>
      </div>
      <section className="space-y-2">
        <div className="text-[11px] font-medium text-amber-600 dark:text-amber-300">
          等你拍板（{needsYou.filter((i) => i.status === "open").length} 待处理）
        </div>
        {needsYou.length > 0 ? (
          needsYou.map(renderCard)
        ) : (
          <p className="text-[11px] text-muted-foreground">当前没有需要拍板的事项。</p>
        )}
      </section>
      <section className="space-y-2">
        <div className="text-[11px] font-medium text-muted-foreground">
          静默汇总（FYI）
        </div>
        {fyi.length > 0 ? (
          fyi.map(renderCard)
        ) : (
          <p className="text-[11px] text-muted-foreground">暂无静默汇总。</p>
        )}
      </section>
    </div>
  );
}
