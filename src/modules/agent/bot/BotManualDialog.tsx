import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * Bot 管家说明书弹窗：精炼介绍两级角色、核心协作约定与入口/自动化节奏。
 */
export function BotManualDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent draggable className="sm:max-w-lg">
        <DialogTitle
          data-dialog-drag-handle=""
          className="cursor-grab text-[13px] font-semibold select-none active:cursor-grabbing"
        >
          Bot 管家说明书
        </DialogTitle>
        <DialogDescription className="sr-only">
          Bot 管家主要工作逻辑与协作约定
        </DialogDescription>

        <div className="reader-scrollbar max-h-[68dvh] space-y-4 overflow-y-auto pr-1 text-[11.5px] leading-relaxed text-muted-foreground">
          <section className="space-y-1.5">
            <h3 className="text-[12px] font-medium text-foreground">
              两级角色与目录骨架
            </h3>
            <ul className="list-disc space-y-1.5 pl-4">
              <li>
                <strong className="font-medium text-foreground">总管家（Chief）</strong>
                ：跨项目认知总管（<code className="font-mono text-[11px] text-foreground/85">&lt;appData&gt;/bots/chief/</code>），维护{" "}
                <code className="font-mono text-[11px]">SOUL.md</code>、
                <code className="font-mono text-[11px]">MEMORY.md</code>、
                <code className="font-mono text-[11px]">GLOBAL-PROJECT-MAP.md</code>、
                <code className="font-mono text-[11px]">playbooks/</code> 与{" "}
                <code className="font-mono text-[11px]">growth/</code>；默认不直接修改业务代码，跨项目执行派发给对应项目 Bot。
              </li>
              <li>
                <strong className="font-medium text-foreground">项目 Bot（Project）</strong>
                ：单工作区长期架构守门人（<code className="font-mono text-[11px] text-foreground/85">&lt;workspace&gt;/.agents/.codev/bot/</code>），维护{" "}
                <code className="font-mono text-[11px]">SOUL.md</code>、
                <code className="font-mono text-[11px]">MEMORY.md</code> 与{" "}
                <code className="font-mono text-[11px]">PROJECT-MAP.md</code>；首次初始化需先拉人类拍板确认原框架意图。
              </li>
            </ul>
          </section>

          <section className="space-y-1.5 border-t border-border/40 pt-3.5">
            <h3 className="text-[12px] font-medium text-foreground">
              四项核心协作约定
            </h3>
            <ul className="list-disc space-y-1 pl-4">
              <li>
                <strong className="font-medium text-foreground">零唤醒白板</strong>
                ：白板写入与纠错标记永不自动唤醒任何 Bot。
              </li>
              <li>
                <strong className="font-medium text-foreground">单跳扇出</strong>
                ：多 <code className="font-mono text-[11px]">@</code> 并发询问锁定非级联回执，避免消息雪崩。
              </li>
              <li>
                <strong className="font-medium text-foreground">免回协议</strong>
                ：汇报与治理类消息为单向终态，禁止「收到 / 谢谢」乒乓回复。
              </li>
              <li>
                <strong className="font-medium text-foreground">注意力分级</strong>
                ：常规进展静默落盘（FYI），仅审批、决策与交接异常进入 Needs you。
              </li>
            </ul>
          </section>

          <section className="space-y-1.5 border-t border-border/40 pt-3.5">
            <h3 className="text-[12px] font-medium text-foreground">
              入口与自动化节奏
            </h3>
            <ul className="list-disc space-y-1 pl-4">
              <li>
                <strong className="font-medium text-foreground">双模式入口</strong>
                ：启用后默认展示桌面悬浮入口；右键悬浮桌宠可隐藏悬浮窗，隐藏后入口自动移至 Agent 顶栏（点击以应用内弹窗打开工作台，右键顶栏图标可恢复悬浮窗）。
              </li>
              <li>
                <strong className="font-medium text-foreground">自动化任务</strong>
                ：上下文达阈值自动交接新对话（Handoff）、每日 06:00 项目自我蒸馏与总管家跨项目收菜、周期心跳静默自检。
              </li>
            </ul>
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
