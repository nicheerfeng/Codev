import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { SettingCountBadge } from "@/shared/ui-primitives";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import DragDropVerticalIcon from "@hugeicons/core-free-icons/DragDropVerticalIcon";
import { HugeiconsIcon } from "@hugeicons/react";
import type { HTMLAttributes, ReactNode } from "react";

/**
 * 可拖拽排序的供应商折叠卡片壳：复用于 PiModelsPanel 与 HarnessModelsPanel。
 */
export function ProviderCardItem({
  orderId,
  name,
  baseUrl,
  modelCount,
  expanded,
  expandable = true,
  onToggleExpand,
  disabled = false,
  isDragging,
  dropBefore,
  dropAfter,
  dragHandleProps,
  leadingDot,
  titleMeta,
  actions,
  children,
}: {
  orderId: string;
  name: string;
  baseUrl?: string;
  modelCount?: number;
  expanded: boolean;
  expandable?: boolean;
  onToggleExpand?: () => void;
  disabled?: boolean;
  isDragging: boolean;
  dropBefore: boolean;
  dropAfter: boolean;
  dragHandleProps: HTMLAttributes<HTMLButtonElement>;
  leadingDot?: ReactNode;
  titleMeta?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  const t = useT();
  return (
    <li
      data-provider-id={orderId}
      data-frost="setting"
      className={cn(
        "relative overflow-hidden rounded-xl border transition-colors",
        expanded
          ? "border-border/75 bg-card/55"
          : "border-border/45 bg-card/35 hover:border-border/70",
        isDragging && "border-border/80 opacity-50",
        dropBefore && "border-t-2 border-t-primary/70",
        dropAfter && "border-b-2 border-b-primary/70",
      )}
    >
      <div className="flex items-center gap-1.5 px-2.5 py-1.5">
        <button
          type="button"
          aria-label={t("Drag to reorder {name}").replace("{name}", name)}
          title={t("Drag to reorder")}
          className="flex size-5 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground/35 transition-colors hover:bg-muted/40 hover:text-muted-foreground/80 active:cursor-grabbing"
          {...dragHandleProps}
        >
          <HugeiconsIcon icon={DragDropVerticalIcon} size={13} />
        </button>

        <button
          type="button"
          disabled={!expandable || disabled}
          aria-expanded={expandable ? expanded : undefined}
          className={cn(
            "flex min-w-0 flex-1 items-center gap-2 text-left",
            !expandable && "cursor-default",
          )}
          onClick={() => {
            if (expandable) onToggleExpand?.();
          }}
        >
          {expandable ? (
            <HugeiconsIcon
              icon={expanded ? ArrowDown01Icon : ArrowRight01Icon}
              size={14}
              className="shrink-0 text-muted-foreground/70"
            />
          ) : (
            <span className="inline-block size-3.5 shrink-0" aria-hidden="true" />
          )}
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {leadingDot}
            <span className="max-w-[180px] shrink-0 truncate text-[13px] font-medium text-foreground/90">
              {name}
            </span>
            {titleMeta}
            {baseUrl && (
              <span
                title={baseUrl}
                className="min-w-0 max-w-[260px] truncate font-mono text-[11px] text-muted-foreground/55"
              >
                {baseUrl}
              </span>
            )}
            {modelCount !== undefined && modelCount > 0 && (
              <SettingCountBadge
                count={modelCount}
                title={t("{count} models").replace(
                  "{count}",
                  String(modelCount),
                )}
                ariaLabel={t("{count} models").replace(
                  "{count}",
                  String(modelCount),
                )}
              />
            )}
          </div>
        </button>

        {actions && (
          <div className="flex shrink-0 items-center gap-1.5">{actions}</div>
        )}
      </div>

      {children}
    </li>
  );
}
