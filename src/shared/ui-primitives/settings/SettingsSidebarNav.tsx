import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { HTMLAttributes, ReactNode } from "react";

export type SettingsSidebarNavItem = {
  id: string;
  label: ReactNode;
  icon: ReactNode;
  trailing?: ReactNode;
};

export type SettingsSidebarNavSection = {
  label: string;
  items: ReadonlyArray<SettingsSidebarNavItem>;
};

/**
 * 统一设置左侧导航栏：主设置窗口（滚动定位）与 Agent 设置弹窗（面板切换）共用同一结构与视觉尺度。
 */
export function SettingsSidebarNav({
  title,
  ariaLabel,
  sections,
  activeId,
  onSelect,
  headerProps,
  headerClassName,
  className,
}: {
  title: ReactNode;
  ariaLabel: string;
  sections: ReadonlyArray<SettingsSidebarNavSection>;
  activeId: string;
  onSelect: (id: string) => void;
  headerProps?: HTMLAttributes<HTMLDivElement>;
  headerClassName?: string;
  className?: string;
}) {
  return (
    <nav
      aria-label={ariaLabel}
      className={cn(
        "flex w-[176px] shrink-0 flex-col gap-3.5 overflow-y-auto border-r border-border/55 bg-muted/25 pb-3.5",
        className,
      )}
    >
      <div
        {...headerProps}
        className={cn(
          "flex h-[52px] shrink-0 items-center border-b border-border/50 px-[18px]",
          headerClassName,
          headerProps?.className,
        )}
      >
        <h2 className="pointer-events-none truncate text-[13px] font-semibold tracking-tight text-foreground">
          {title}
        </h2>
      </div>

      {sections.map((section) => (
        <div key={section.label} className="flex flex-col gap-0.5 px-2.5">
          <span className="px-2 pt-0.5 pb-1 text-[11px] font-medium tracking-wide text-muted-foreground/80">
            {section.label}
          </span>
          {section.items.map((item) => {
            const active = activeId === item.id;
            return (
              <Button
                key={item.id}
                size="sm"
                variant={active ? "secondary" : "ghost"}
                data-glass-nav-item={active ? "active" : "idle"}
                className={cn(
                  "w-full justify-start gap-2 px-2.5 text-xs",
                  active
                    ? "font-medium text-foreground"
                    : "text-muted-foreground",
                )}
                onClick={() => onSelect(item.id)}
              >
                {item.icon}
                <span className="flex-1 truncate text-left">{item.label}</span>
                {item.trailing}
              </Button>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
