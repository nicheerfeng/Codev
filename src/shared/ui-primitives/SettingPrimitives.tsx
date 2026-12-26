import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import HelpCircleIcon from "@hugeicons/core-free-icons/HelpCircleIcon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useRef, useState, type ReactNode } from "react";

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
          aria-label="查看说明"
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
 * 统一设置分组卡片：弱外框 + 内缩细分隔线，全局复用于主设置与 Agent 设置。
 */
export function SettingCard({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      data-frost="setting"
      className={cn(
        "overflow-hidden rounded-xl border border-border/45 bg-card/45 [&>*+*]:relative [&>*+*]:before:absolute [&>*+*]:before:top-0 [&>*+*]:before:right-3.5 [&>*+*]:before:left-3.5 [&>*+*]:before:h-px [&>*+*]:before:bg-border/35 [&>*+*]:before:content-['']",
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * 卡片内单行设置项：统一紧凑行高与标题字号，支持子项缩进（`indented`）、问号说明与底部展开区。
 * `variant="surface"` 用于独立卡片式设置行（兼容旧用法）。
 */
export function SettingRow({
  title,
  info,
  description,
  htmlFor,
  control,
  children,
  indented = false,
  variant = "card",
  className,
}: {
  title: ReactNode;
  info?: ReactNode;
  description?: ReactNode;
  htmlFor?: string;
  control?: ReactNode;
  children?: ReactNode;
  indented?: boolean;
  variant?: "card" | "surface";
  className?: string;
}) {
  if (variant === "surface") {
    const LabelTag = htmlFor ? "label" : "span";
    return (
      <div
        data-frost="setting"
        className={cn(
          "flex min-h-[42px] items-center justify-between gap-3 rounded-xl border border-border/45 bg-card/45 px-3.5 py-2",
          className,
        )}
      >
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex items-center gap-1.5">
            <LabelTag
              {...(htmlFor ? { htmlFor } : {})}
              className={cn("text-[12.5px] font-medium", htmlFor && "cursor-pointer")}
            >
              {title}
            </LabelTag>
            {info ? <SettingInfoHint content={info} /> : null}
          </div>
          {description ? (
            <span className="text-[10px] leading-snug text-muted-foreground">
              {description}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center">{control ?? children}</div>
      </div>
    );
  }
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
          {count !== undefined && (
            <span className="inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full border border-border/70 bg-muted/50 px-1.5 text-[10px] font-medium text-muted-foreground">
              {count}
            </span>
          )}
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

export type SettingSegmentOption<T extends string> = {
  value: T;
  label: ReactNode;
  icon?: ReactNode;
  title?: string;
};

/**
 * 统一分段选择器：外层微弱轨道，内部选中项无边框，仅靠柔和底色与字重区分状态。
 */
export function SettingSegmentedControl<T extends string>({
  options,
  value,
  onChange,
  role,
  ariaLabel,
  className,
}: {
  options: ReadonlyArray<SettingSegmentOption<T>>;
  value: T;
  onChange: (value: T) => void;
  role?: "tablist";
  ariaLabel?: string;
  className?: string;
}) {
  const isTablist = role === "tablist";
  return (
    <div
      role={role}
      aria-label={ariaLabel}
      className={cn(
        "inline-flex shrink-0 items-center gap-0.5 rounded-md border border-border/50 bg-muted/40 p-0.5",
        className,
      )}
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role={isTablist ? "tab" : undefined}
            aria-selected={isTablist ? selected : undefined}
            aria-pressed={isTablist ? undefined : selected}
            title={option.title}
            onClick={() => onChange(option.value)}
            className={cn(
              "inline-flex h-6 items-center gap-1 rounded-[5px] px-2 text-[11px] transition-colors",
              selected
                ? "bg-accent font-medium text-accent-foreground shadow-xs"
                : "text-muted-foreground hover:bg-muted/70 hover:text-foreground",
            )}
          >
            {option.icon}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

export type SettingSelectOption<T extends string = string> = {
  value: T;
  label: ReactNode;
};

const SETTING_SELECT_WIDTHS = {
  default: "w-24",
  medium: "w-32",
  wide: "w-52",
} as const;

/**
 * 统一设置下拉选择器：全局锁定一致高度与宽度档位，消除不同设置页下拉框参差不齐。
 */
export function SettingSelect<T extends string = string>({
  value,
  onValueChange,
  options,
  width = "default",
  disabled,
  ariaLabel,
  placeholder,
  className,
}: {
  value: T;
  onValueChange: (value: T) => void;
  options: ReadonlyArray<SettingSelectOption<T>>;
  width?: keyof typeof SETTING_SELECT_WIDTHS;
  disabled?: boolean;
  ariaLabel?: string;
  placeholder?: string;
  className?: string;
}) {
  return (
    <Select
      value={value}
      disabled={disabled}
      onValueChange={(next) => onValueChange(next as T)}
    >
      <SelectTrigger
        size="sm"
        aria-label={ariaLabel}
        className={cn(
          "h-7 rounded-md border-border/50 text-[11px]",
          SETTING_SELECT_WIDTHS[width],
          className,
        )}
      >
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent align="end">
        {options.map((option) => (
          <SelectItem
            key={option.value}
            value={option.value}
            className="text-[11px]"
          >
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const INSET_DIVIDERS =
  "[&>*+*]:relative [&>*+*]:before:absolute [&>*+*]:before:top-0 [&>*+*]:before:right-3.5 [&>*+*]:before:left-3.5 [&>*+*]:before:h-px [&>*+*]:before:bg-border/35 [&>*+*]:before:content-['']";

/**
 * 独立折叠卡片（手风琴）：与 `SettingCard` 共用同一外框材质，展开后子项直接平铺在卡内，不再套内层卡片。
 * - `variant="rows"`（默认）：直接放置 `SettingRow` 或平铺分区块，自动带内缩细分隔线。
 * - `variant="content"`：放置自定义内容区（如提示词列表），仅保留顶部分隔线与内边距。
 */
export function SettingDisclosure({
  title,
  info,
  summary,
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

  return (
    <div
      data-frost="setting"
      className={cn(
        "overflow-hidden rounded-xl border border-border/45 bg-card/45",
        className,
      )}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={toggle}
        className="flex min-h-[42px] w-full items-center gap-2 px-3.5 py-2 text-left text-[12.5px] transition-colors hover:bg-accent/30"
      >
        <HugeiconsIcon
          icon={open ? ArrowDown01Icon : ArrowRight01Icon}
          size={13}
          className="shrink-0 text-muted-foreground"
        />
        <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-foreground">
          <span className="truncate">{title}</span>
          {info ? <SettingInfoHint content={info} /> : null}
        </span>
        {summary !== undefined && summary !== null && summary !== "" ? (
          <span className="ml-auto shrink-0 truncate pl-3 text-[11px] text-muted-foreground">
            {summary}
          </span>
        ) : null}
      </button>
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

/**
 * 卡片内嵌折叠行（用于 `SettingCard` 内部的“高级选项”）：展开后子行以缩进方式平铺，不再套内层圆角边框。
 */
export function SettingInlineDisclosure({
  title,
  summary,
  expandLabel = "展开",
  collapseLabel = "收起",
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  className,
  children,
}: {
  title: ReactNode;
  summary?: ReactNode;
  expandLabel?: ReactNode;
  collapseLabel?: ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  children: ReactNode;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const open = controlledOpen ?? uncontrolledOpen;
  const toggle = () => {
    const next = !open;
    if (controlledOpen === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };

  return (
    <div className={cn("flex flex-col", className)}>
      <button
        type="button"
        aria-expanded={open}
        onClick={toggle}
        className="flex min-h-[42px] w-full items-center justify-between gap-3 px-3.5 py-2 text-left transition-colors hover:bg-accent/25"
      >
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-[12.5px] font-medium text-foreground">
            {title}
          </span>
          {summary ? (
            <span className="truncate text-[11px] text-muted-foreground">
              {summary}
            </span>
          ) : null}
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
          <span>{open ? collapseLabel : expandLabel}</span>
          <HugeiconsIcon
            icon={open ? ArrowDown01Icon : ArrowRight01Icon}
            size={12}
          />
        </span>
      </button>
      {open && (
        <div
          className={cn(
            "border-t border-border/30 bg-muted/15",
            INSET_DIVIDERS,
          )}
        >
          {children}
        </div>
      )}
    </div>
  );
}
