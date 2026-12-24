import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { formatShortTime } from "./helpers";
import { useBotPrototypeStore } from "./store";

export function BotInboxPanel() {
  const inbox = useBotPrototypeStore((s) => s.inbox);
  const answerInboxItem = useBotPrototypeStore((s) => s.answerInboxItem);
  const dismissInboxItem = useBotPrototypeStore((s) => s.dismissInboxItem);
  const postChiefDigest = useBotPrototypeStore((s) => s.postChiefDigest);

  const needsYou = inbox.filter((i) => i.severity === "needs_you");
  const fyi = inbox.filter((i) => i.severity === "fyi");

  const renderCard = (item: (typeof inbox)[number]) => (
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
