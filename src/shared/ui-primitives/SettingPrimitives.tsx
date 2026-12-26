import type { ReactNode } from "react";
import { useId, useState } from "react";
import { cn } from "@/lib/utils";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import HelpCircleIcon from "@hugeicons/core-free-icons/HelpCircleIcon";
import ChevronDownIcon from "@hugeicons/core-free-icons/ChevronDownIcon";
import { HugeiconsIcon } from "@hugeicons/react";

/**
 * 设置分组：小标题 + 留白分组，默认不画容器边框。
 * 只有危险区（tone="danger"）和可折叠的高级区使用轻描边。
 */
export function SettingGroup({
  title,
  hint,
  actions,
  collapsible = false,
  defaultOpen = false,
  tone = "default",
  children,
  className,
}: {
  title: ReactNode;
  hint?: ReactNode;
  actions?: ReactNode;
  collapsible?: boolean;
  defaultOpen?: boolean;
  tone?: "default" | "danger";
  children: ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(defaultOpen || !collapsible);
  const contentId = useId();
  const header = (
    <div className="flex min-h-6 items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-1.5">
        {collapsible ? (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={contentId}
            onClick={() => setOpen((value) => !value)}
            className="group inline-flex items-center gap-1.5 rounded-sm text-left outline-hidden focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            <HugeiconsIcon
              icon={ChevronDownIcon}
              size={14}
              className={cn(
                "shrink-0 text-muted-foreground transition-transform duration-150",
                !open && "-rotate-90",
              )}
            />
            <span
              className={cn(
                "setting-group-title",
                tone === "danger" && "text-destructive",
              )}
            >
              {title}
            </span>
          </button>
        ) : (
          <h3
            className={cn(
              "setting-group-title",
              tone === "danger" && "text-destructive",
            )}
          >
            {title}
          </h3>
        )}
        {hint ? <SettingHint text={hint} /> : null}
      </div>
      {actions ? (
        <div className="flex shrink-0 items-center gap-1.5">{actions}</div>
      ) : null}
    </div>
  );

  return (
    <section
      className={cn(
        "setting-group",
        tone === "danger" && "setting-group-danger",
        className,
      )}
      data-setting-group
    >
      {header}
      {open ? (
        <div
          id={contentId}
          className={cn(
            "setting-group-body",
            collapsible && tone === "danger" && "setting-group-body-outlined",
          )}
        >
          {children}
        </div>
      ) : null}
    </section>
  );
}

/**
 * 设置行：标题在左、控件在右；说明默认收进「按需展开」的提示气泡。
 * `hint` 承载“不读会做错事”的解释，`description` 只留给当前值 / 路径等真实信息。
 */
export function SettingRow({
  title,
  description,
  hint,
  htmlFor,
  control,
  children,
  variant: _variant = "card",
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  hint?: ReactNode;
  htmlFor?: string;
  control?: ReactNode;
  children?: ReactNode;
  /** @deprecated 两种变体已统一为安静行，保留仅为兼容旧调用点。 */
  variant?: "card" | "surface";
  className?: string;
}) {
  const LabelTag = htmlFor ? "label" : "span";
  return (
    <div className={cn("setting-row", className)} data-setting-row>
      <div className="setting-row-head">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <LabelTag
            {...(htmlFor ? { htmlFor } : {})}
            className={cn("setting-row-title", htmlFor && "cursor-pointer")}
          >
            {title}
          </LabelTag>
          {hint ? <SettingHint text={hint} /> : null}
          {description ? (
            <span className="setting-row-meta">{description}</span>
          ) : null}
        </div>
        <div className="setting-row-control">{control ?? children}</div>
      </div>
      {control !== undefined && children ? (
        <div className="setting-row-extra">{children}</div>
      ) : null}
    </div>
  );
}

/** 按需展开的行内说明气泡。 */
export function SettingHint({ text }: { text: ReactNode }) {
  if (text === null || text === undefined || text === "") return null;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="查看说明"
          className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-muted-foreground/60 transition-colors outline-hidden hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <HugeiconsIcon icon={HelpCircleIcon} size={13} strokeWidth={1.75} />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={6}
        className="max-w-72 gap-0 rounded-lg p-2.5 text-[11px] leading-relaxed text-muted-foreground shadow-md"
      >
        {text}
      </PopoverContent>
    </Popover>
  );
}

/**
 * 兼容旧版卡片容器：现在渲染为无边框的安静分组，组内元素靠细分隔线排列。
 */
export function SettingCard({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("setting-card", className)} data-setting-card>
      {children}
    </div>
  );
}

/**
 * 提示块：克制底色，不再用大边框和饱满色块占据注意力。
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
        "setting-note",
        tone === "destructive"
          ? "border-destructive/25 bg-destructive/6 text-destructive"
          : tone === "warning"
            ? "border-amber-500/25 bg-amber-500/6 text-amber-700 dark:text-amber-300"
            : "border-border/50 bg-muted/25 text-muted-foreground",
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * 分区页眉（旧用法保留）：小标题 + 计数 + 操作按钮。
 */
export function SettingSectionHeader({
  title,
  count,
  description,
  actions,
  className,
}: {
  title: ReactNode;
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
        <div className="flex items-center gap-2">
          <h3 className="text-[13px] font-semibold text-foreground">{title}</h3>
          {count !== undefined && (
            <span className="inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-muted/60 px-1.5 text-[11px] font-medium tabular-nums text-muted-foreground">
              {count}
            </span>
          )}
        </div>
        {description && (
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            {description}
          </p>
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
 * 多行编辑区：设置页里少数配得上容器的对象。
 * 只有副本被修改时才出现保存动作，避免“设置页里处处保存按钮”。
 */
export function SettingEditor({
  id,
  title,
  path,
  dirty,
  disabled,
  onSave,
  onReset,
  hint,
  status,
  children,
  className,
}: {
  id: string;
  title: ReactNode;
  path?: ReactNode;
  dirty: boolean;
  disabled?: boolean;
  onSave: () => void;
  onReset?: () => void;
  hint?: ReactNode;
  status?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("setting-editor", className)} data-setting-editor>
      <header className="setting-editor-head">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex items-center gap-1.5">
            <label
              htmlFor={id}
              className="text-[12.5px] font-medium text-foreground"
            >
              {title}
            </label>
            {hint ? <SettingHint text={hint} /> : null}
            {dirty ? (
              <span className="setting-dirty-dot" aria-label="未保存" />
            ) : null}
          </div>
          {path ? <span className="setting-editor-path">{path}</span> : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {status ? (
            <span className="text-[11px] text-muted-foreground">{status}</span>
          ) : null}
          {dirty && onReset ? (
            <button
              type="button"
              className="setting-text-button"
              onClick={onReset}
            >
              撤销
            </button>
          ) : null}
          {dirty ? (
            <button
              type="button"
              className="setting-primary-button"
              disabled={disabled}
              onClick={onSave}
            >
              保存
            </button>
          ) : null}
        </div>
      </header>
      <div className="setting-editor-body">{children}</div>
    </section>
  );
}
