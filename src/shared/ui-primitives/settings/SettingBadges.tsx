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

export type SettingBadgeTone =
  | "neutral"
  | "success"
  | "info"
  | "warning"
  | "destructive";

const BADGE_TONE_CLASSES: Record<
  SettingBadgeTone,
  { container: string; dot: string }
> = {
  neutral: {
    container: "border-border/60 bg-muted/50 text-muted-foreground",
    dot: "bg-muted-foreground/50",
  },
  success: {
    container:
      "border-emerald-500/30 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
    dot: "bg-emerald-500",
  },
  info: {
    container:
      "border-sky-500/30 bg-sky-500/12 text-sky-700 dark:text-sky-300",
    dot: "bg-sky-500",
  },
  warning: {
    container:
      "border-amber-500/30 bg-amber-500/12 text-amber-700 dark:text-amber-300",
    dot: "bg-amber-500",
  },
  destructive: {
    container:
      "border-destructive/30 bg-destructive/10 text-destructive",
    dot: "bg-destructive",
  },
};

/**
 * 统一语义状态徽标：收口主设置、语音、定时任务、内置技能与远程连接的状态标签配色。
 */
export function SettingBadge({
  children,
  tone = "neutral",
  dot = false,
  pill = true,
  className,
}: {
  children: ReactNode;
  tone?: SettingBadgeTone;
  dot?: boolean;
  pill?: boolean;
  className?: string;
}) {
  const styles = BADGE_TONE_CLASSES[tone];
  return (
    <span
      className={cn(
        "inline-flex h-[18px] shrink-0 items-center gap-1 border px-1.5 text-[11px] leading-none font-medium whitespace-nowrap",
        pill ? "rounded-full" : "rounded",
        styles.container,
        className,
      )}
    >
      {dot && (
        <span
          aria-hidden="true"
          className={cn("size-1.5 shrink-0 rounded-full", styles.dot)}
        />
      )}
      {children}
    </span>
  );
}
