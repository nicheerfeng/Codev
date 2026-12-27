import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import HelpCircleIcon from "@hugeicons/core-free-icons/HelpCircleIcon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { SettingCountBadge } from "./SettingBadges";

/** 统一设置卡片外框表面常量（单一真相源），供 SettingCard / SettingDisclosure 与特例面板复用。 */
export const SETTING_CARD_SURFACE_CLASS =
  "overflow-hidden rounded-xl border border-border/45 bg-card/45";

const INSET_DIVIDERS =
  "[&>*+*]:relative [&>*+*]:before:absolute [&>*+*]:before:top-0 [&>*+*]:before:right-3.5 [&>*+*]:before:left-3.5 [&>*+*]:before:h-px [&>*+*]:before:bg-border/35 [&>*+*]:before:content-['']";

/**
 * 标题右侧的极弱圆框小问号：支持悬停预览与点击固定查看说明。
 */
export function SettingInfoHint({
  content,
  className,
}: {
  content: ReactNode;
  className?: string;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const closeTimer = useRef<number | null>(null);

  const clearTimer = () => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };

  useEffect(() => clearTimer, []);

  const handleEnter = () => {
    clearTimer();
    setOpen(true);
  };

  const handleLeave = () => {
    if (pinned) return;
    clearTimer();
    closeTimer.current = window.setTimeout(() => {
      setOpen(false);
    }, 120);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        clearTimer();
        setOpen(next);
        if (!next) setPinned(false);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t("View details")}
          onMouseEnter={handleEnter}
          onMouseLeave={handleLeave}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            clearTimer();
            setPinned((prev) => {
              const next = !prev;
              setOpen(next);
              return next;
            });
          }}
          className={cn(
            "inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground/45 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
            className,
          )}
        >
          <HugeiconsIcon icon={HelpCircleIcon} size={12} strokeWidth={1.5} />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={6}
        onMouseEnter={handleEnter}
        onMouseLeave={handleLeave}
        onOpenAutoFocus={(event) => event.preventDefault()}
        className="w-auto max-w-[320px] gap-0 rounded-lg border border-border/70 bg-popover px-2.5 py-1.5 text-[11px] leading-relaxed whitespace-pre-line break-all text-popover-foreground shadow-md ring-0 select-text [overflow-wrap:anywhere]"
      >
        {content}
      </PopoverContent>
    </Popover>
  );
}

/**
 * 统一设置分组卡片：弱外框 + 可选内缩细分隔线，全局复用于主设置与 Agent 设置。
 */
export function SettingCard({
  insetDividers = true,
  className,
  children,
}: {
  insetDividers?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      data-frost="setting"
      className={cn(
        SETTING_CARD_SURFACE_CLASS,
        insetDividers && INSET_DIVIDERS,
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * 卡片内单行设置项：统一紧凑行高与标题字号，支持子项缩进（`indented`）、问号说明与底部展开区。
 */
export function SettingRow({
  title,
  info,
  description,
  htmlFor,
  control,
  children,
  indented = false,
  className,
}: {
  title: ReactNode;
  info?: ReactNode;
  description?: ReactNode;
  htmlFor?: string;
  control?: ReactNode;
  children?: ReactNode;
  indented?: boolean;
  className?: string;
}) {
  const LabelTag = htmlFor ? "label" : "div";
  return (
    <div
      className={cn(
        "flex flex-col justify-center gap-2",
        indented ? "min-h-[40px] py-2 pr-3.5 pl-6" : "min-h-[42px] px-3.5 py-2",
        className,
      )}
    >
      <div
        className={cn(
          "flex justify-between gap-3",
          description ? "items-start" : "items-center",
        )}
      >
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex items-center gap-1.5">
            <LabelTag
              {...(htmlFor ? { htmlFor } : {})}
              className={cn(
                indented
                  ? "text-[12px] font-medium text-foreground/90"
                  : "text-[12.5px] font-medium text-foreground",
                htmlFor && "cursor-pointer",
              )}
            >
              {title}
            </LabelTag>
            {info ? <SettingInfoHint content={info} /> : null}
          </div>
          {description && (
            <div className="text-[11px] leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
              {description}
            </div>
          )}
        </div>
        {control && <div className="flex shrink-0 items-center gap-2">{control}</div>}
      </div>
      {children}
    </div>
  );
}

/**
 * 卡片风格的说明 / 警告提示块，与周围 `SettingCard` 保持同一视觉语言。
 */
export function SettingNote({
  children,
  tone = "default",
  role,
  className,
}: {
  children: ReactNode;
  tone?: "default" | "warning" | "destructive";
  role?: "alert" | "status";
  className?: string;
}) {
  return (
    <div
      role={role}
      className={cn(
        "rounded-xl border px-3.5 py-2.5 text-[11px] leading-relaxed [overflow-wrap:anywhere]",
        tone === "destructive"
          ? "border-destructive/35 bg-destructive/8 text-destructive"
          : tone === "warning"
            ? "border-amber-500/35 bg-amber-500/8 text-amber-700 dark:text-amber-300"
            : "border-border/75 bg-muted/25 text-muted-foreground",
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * 分区页眉：左侧标题 + 可选问号说明 + 数量徽标 + 副标题，右侧操作按钮组。
 */
export function SettingSectionHeader({
  title,
  info,
  count,
  description,
  actions,
  className,
}: {
  title: ReactNode;
  info?: ReactNode;
  count?: number;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-3",
        className,
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <h3 className="text-[13px] font-medium text-foreground/90">{title}</h3>
          {info ? <SettingInfoHint content={info} /> : null}
          {count !== undefined && <SettingCountBadge count={count} />}
        </div>
        {description && (
          <p className="mt-0.5 text-[11px] text-muted-foreground">{description}</p>
        )}
      </div>
      {actions && (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {actions}
        </div>
      )}
    </div>
  );
}

/**
 * 分区容器：统一外层间距与可选页眉（支持 React 19 ref 透传以配合滚动定位）。
 */
export function SettingSection({
  ref,
  title,
  info,
  count,
  description,
  actions,
  className,
  children,
}: {
  ref?: Ref<HTMLElement>;
  title?: ReactNode;
  info?: ReactNode;
  count?: number;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section ref={ref} className={cn("space-y-2.5", className)}>
      {title !== undefined && (
        <SettingSectionHeader
          title={title}
          info={info}
          count={count}
          description={description}
          actions={actions}
        />
      )}
      {children}
    </section>
  );
}

/**
 * 卡片内紧凑可展开列表行（与独立外框折叠卡 SettingDisclosure 明确分工）。
 * 右侧 actions / trailing 与展开按钮为兄弟节点，杜绝嵌套 button。
 */
export function SettingAccordionRow({
  expanded,
  onToggle,
  leading,
  title,
  meta,
  actions,
  trailing,
  bodyClassName,
  children,
}: {
  expanded: boolean;
  onToggle: () => void;
  leading?: ReactNode;
  title: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  trailing?: ReactNode;
  bodyClassName?: string;
  children: ReactNode;
}) {
  return (
    <div>
      <div className="flex min-h-[40px] items-center gap-2 px-3.5 py-1.5 transition-colors hover:bg-accent/25">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={onToggle}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <HugeiconsIcon
            icon={expanded ? ArrowDown01Icon : ArrowRight01Icon}
            size={12}
            className="shrink-0 text-muted-foreground/70"
          />
          {leading}
          <span className="min-w-0 truncate text-[12px] font-medium text-foreground">
            {title}
          </span>
          {meta}
        </button>

        {(actions || trailing) && (
          <div className="flex shrink-0 items-center gap-2">
            {actions}
            {trailing}
          </div>
        )}
      </div>

      {expanded && (
        <div
          className={cn(
            "space-y-2.5 border-t border-border/30 bg-muted/15 px-3.5 py-3",
            bodyClassName,
          )}
        >
          {children}
        </div>
      )}
    </div>
  );
}

/**
 * 独立折叠卡片（手风琴）：与 `SettingCard` 共用同一外框材质，展开后子项直接平铺在卡内，不再套内层卡片。
 * - `variant="rows"`（默认）：直接放置 `SettingRow` 或平铺分区块，自动带内缩细分隔线。
 * - `variant="content"`：放置自定义内容区（如提示词列表 / SKILL.md），仅保留顶部分隔线与内边距。
 */
export function SettingDisclosure({
  title,
  info,
  summary,
  headerActions,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  variant = "rows",
  className,
  bodyClassName,
  children,
}: {
  title: ReactNode;
  info?: ReactNode;
  summary?: ReactNode;
  headerActions?: ReactNode | ((open: boolean) => ReactNode);
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  variant?: "rows" | "content";
  className?: string;
  bodyClassName?: string;
  children: ReactNode;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const open = controlledOpen ?? uncontrolledOpen;
  const toggle = () => {
    const next = !open;
    if (controlledOpen === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };
  const resolvedActions =
    typeof headerActions === "function" ? headerActions(open) : headerActions;

  return (
    <div
      data-frost="setting"
      className={cn(SETTING_CARD_SURFACE_CLASS, className)}
    >
      <div className="flex min-h-[42px] w-full items-center transition-colors hover:bg-accent/30">
        <button
          type="button"
          aria-expanded={open}
          onClick={toggle}
          className={cn(
            "flex min-h-[42px] min-w-0 flex-1 items-center gap-2 py-2 pl-3.5 text-left text-[12.5px]",
            resolvedActions ? "pr-2" : "pr-3.5",
          )}
        >
          <HugeiconsIcon
            icon={open ? ArrowDown01Icon : ArrowRight01Icon}
            size={13}
            className="shrink-0 text-muted-foreground"
          />
          <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-foreground">
            {title}
            {info ? <SettingInfoHint content={info} /> : null}
          </span>
          {summary !== undefined && summary !== null && summary !== "" ? (
            <span className="ml-auto flex shrink-0 items-center gap-2 truncate pl-3 text-[11px] text-muted-foreground">
              {summary}
            </span>
          ) : null}
        </button>
        {resolvedActions ? (
          <div className="flex shrink-0 items-center pr-2.5">
            {resolvedActions}
          </div>
        ) : null}
      </div>
      {open && (
        <div
          className={cn(
            "border-t border-border/35",
            variant === "rows" ? INSET_DIVIDERS : "px-3.5 py-2.5",
            bodyClassName,
          )}
        >
          {children}
        </div>
      )}
    </div>
  );
}
