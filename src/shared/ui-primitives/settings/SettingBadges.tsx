import { cn } from "@/lib/utils";
import type { ReactNode } from "react";

/**
 * 统一圆胶囊数字徽标：与供应商 / 模型面板和分区页眉保持同一视觉规格。
 */
export function SettingCountBadge({
  count,
  title,
  ariaLabel,
  className,
}: {
  count: number;
  title?: string;
  ariaLabel?: string;
  className?: string;
}) {
  return (
    <span
      title={title}
      aria-label={ariaLabel}
      className={cn(
        "inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full border border-border/50 bg-muted/40 px-1 text-[10px] font-medium tabular-nums text-muted-foreground/80",
        className,
      )}
    >
      {count}
    </span>
  );
}

export type SettingStatusTone =
  | "active"
  | "warning"
  | "info"
  | "dirty"
  | "danger"
  | "muted";

const STATUS_DOT_CLASSES: Record<SettingStatusTone, string> = {
  active: "bg-[var(--setting-dot-active)]",
  warning: "bg-[var(--setting-dot-warning)]",
  info: "bg-[var(--setting-dot-info)]",
  dirty: "bg-[var(--setting-dot-dirty)]",
  danger: "bg-[var(--setting-dot-danger)]",
  muted: "bg-[var(--setting-dot-muted)]",
};

/**
 * 统一克制 6px 状态圆点：桥接 settings-surface.css 中的 --setting-dot-* 令牌，禁止裸写颜色或带框胶囊。
 */
export function SettingStatusDot({
  tone = "muted",
  title,
  ariaLabel,
  className,
}: {
  tone?: SettingStatusTone;
  title?: string;
  ariaLabel?: string;
  className?: string;
}) {
  return (
    <span
      role={ariaLabel ? "img" : undefined}
      aria-label={ariaLabel}
      aria-hidden={ariaLabel ? undefined : true}
      title={title}
      className={cn(
        "size-1.5 shrink-0 rounded-full",
        STATUS_DOT_CLASSES[tone],
        className,
      )}
    />
  );
}

/**
 * 统一无框状态文本（6px 圆点 + 11px 文案）：用于技能、语音、定时任务、远程连接等低噪音状态展示。
 */
export function SettingStatusText({
  tone = "muted",
  label,
  title,
  className,
}: {
  tone?: SettingStatusTone;
  label: ReactNode;
  title?: string;
  className?: string;
}) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 text-[11px] whitespace-nowrap",
        tone === "muted" ? "text-muted-foreground/60" : "text-foreground/75",
        className,
      )}
    >
      <SettingStatusDot tone={tone} />
      {label}
    </span>
  );
}
