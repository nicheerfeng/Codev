import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { useLocale, useT } from "@/lib/i18n";

/**
 * Bot 管家说明书弹窗：面向普通用户说明创建方式、角色分工与日常用法。
 */
export function BotManualDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const isEn = locale === "en";

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent draggable className="codev-settings-surface sm:max-w-lg">
        <DialogTitle
          data-dialog-drag-handle=""
          className="cursor-grab text-[13px] font-semibold select-none active:cursor-grabbing"
        >
          {t("Bot Steward Guide")}
        </DialogTitle>
        <DialogDescription className="sr-only">
          {t("How to create and use Master and Project Bots")}
        </DialogDescription>

        <div className="reader-scrollbar max-h-[68dvh] space-y-4 overflow-y-auto pr-1 text-[11.5px] leading-relaxed text-muted-foreground">
          <section className="space-y-1.5">
            <h3 className="text-[12px] font-medium text-foreground">
              {t("How to create Master & Project Bots")}
            </h3>
            <ol className="list-decimal space-y-1.5 pl-4">
              <li>
                <strong className="font-medium text-foreground">
                  {t("Turn on Bot Steward")}
                </strong>
                {isEn
                  ? ': Enable "Enable Bot Steward" on this page first.'
                  : "：先在本页打开「启用 Bot 管家」开关。"}
              </li>
              <li>
                <strong className="font-medium text-foreground">
                  {t("Create Master")}
                </strong>
                {isEn
                  ? ': In the Agent sidebar under "Chat", right-click any thread and choose "Set as Chief" (one global Master, pinned with a Master badge).'
                  : "：在 Agent 侧栏「聊天」中新建或任选一条对话，右键选择「设为总管家」（全局唯一，显示 Master 徽标并置顶）。"}
              </li>
              <li>
                <strong className="font-medium text-foreground">
                  {t("Create a Project Bot")}
                </strong>
                {isEn
                  ? ': Under any project workspace, right-click a thread and choose "Bind as Project Bot" (one per project, pinned with a Bot badge).'
                  : "：在任意项目工作区下新建或任选一条对话，右键选择「绑定为项目 Bot」（每个项目一个，显示 Bot 徽标并置顶）。"}
              </li>
              <li>
                <strong className="font-medium text-foreground">
                  {t("Replace or unbind anytime")}
                </strong>
                {isEn
                  ? ": Right-click a bound thread to unbind it, or right-click another thread to replace it directly."
                  : "：右键已绑定的对话可随时「解绑」，右键其他对话可直接「替换」。"}
              </li>
            </ol>
          </section>

          <section className="space-y-1.5 border-t border-border/40 pt-3.5">
            <h3 className="text-[12px] font-medium text-foreground">
              {t("How the two roles work together")}
            </h3>
            <ul className="list-disc space-y-1.5 pl-4">
              <li>
                <strong className="font-medium text-foreground">
                  {t("Master")}
                </strong>
                {isEn
                  ? ": Coordinates across all projects, gathers summaries and lessons learned, and dispatches work to the right Project Bot instead of editing code directly."
                  : "：跨项目统筹协调，负责汇总各项目进展与沉淀经验，需要执行具体任务时派发给对应项目 Bot，默认不直接修改业务代码。"}
              </li>
              <li>
                <strong className="font-medium text-foreground">
                  {t("Project Bot")}
                </strong>
                {isEn
                  ? ": Dedicated to one workspace, keeping long-term project context and architecture memory. On first setup, it confirms the project's intent with you."
                  : "：常驻单个项目，长期记住项目上下文与架构约定；首次启用时会先向你确认项目定位，日常按指令推进工作。"}
              </li>
            </ul>
          </section>

          <section className="space-y-1.5 border-t border-border/40 pt-3.5">
            <h3 className="text-[12px] font-medium text-foreground">
              {t("Everyday usage")}
            </h3>
            <ul className="list-disc space-y-1.5 pl-4">
              <li>
                <strong className="font-medium text-foreground">
                  {t("Quick entry")}
                </strong>
                {isEn
                  ? ": Appears as a floating desktop pet by default—click to open the Bot workspace. Right-click the pet to hide it into the Agent header, and right-click the header icon to bring it back."
                  : "：开启后默认以桌面悬浮桌宠常驻，点击即可打开工作台；右键桌宠可隐藏并移至 Agent 顶栏，右键顶栏图标可随时恢复。"}
              </li>
              <li>
                <strong className="font-medium text-foreground">
                  {t("Low-noise notifications")}
                </strong>
                {isEn
                  ? ": Routine progress and background checks stay silent; you are only notified when a decision, approval, or issue needs your attention."
                  : "：常规进展与后台巡检默认静默记录，仅在需要你拍板、审批或处理异常时才会提醒。"}
              </li>
              <li>
                <strong className="font-medium text-foreground">
                  {t("Auto continuation")}
                </strong>
                {isEn
                  ? ": When a conversation approaches the context limit, it automatically summarizes and continues in a fresh chat—no need to repeat background context."
                  : "：对话上下文接近上限时会自动摘要并续接新对话，配合定时总结与自检，无需反复交代背景。"}
              </li>
            </ul>
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
