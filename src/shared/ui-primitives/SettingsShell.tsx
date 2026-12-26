import type { ReactNode } from "react";
import { useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import Search01Icon from "@hugeicons/core-free-icons/Search01Icon";
import { HugeiconsIcon } from "@hugeicons/react";

export type SettingsSearchItem = {
  id: string;
  label: string;
  group?: string;
  keywords?: string;
};

/** 按标题、分组与关键词过滤设置项；无输入时返回空列表。 */
export function filterSettingsItems(
  items: SettingsSearchItem[],
  query: string,
  limit = 8,
): SettingsSearchItem[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [];
  return items
    .filter((item) =>
      `${item.label} ${item.group ?? ""} ${item.keywords ?? ""}`
        .toLowerCase()
        .includes(normalized),
    )
    .slice(0, limit);
}

/** 两处设置（独立窗口 / Agent 弹窗）共用的单页壳层：左导航 + 右内容。 */
export function SettingsShell({
  navigation,
  header,
  children,
  wide = false,
  className,
  overlay,
}: {
  navigation: ReactNode;
  header: ReactNode;
  children: ReactNode;
  wide?: boolean;
  className?: string;
  overlay?: ReactNode;
}) {
  return (
    <div
      className={cn("settings-shell", className)}
      data-wide={wide ? "true" : "false"}
    >
      <aside className="settings-nav">{navigation}</aside>
      <div className="settings-main">
        <header className="settings-header">{header}</header>
        <div className="settings-body reader-scrollbar">
          <div className="settings-content">{children}</div>
        </div>
      </div>
      {overlay}
    </div>
  );
}

export function SettingsNavSection({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="settings-nav-section">
      <span className="settings-nav-label">{label}</span>
      {children}
    </div>
  );
}

/** 导航项：图标 + 标题 + 可选状态点/徽标。 */
export function SettingsNavItem({
  active,
  icon,
  label,
  trailing,
  onClick,
  dragHandle = false,
  className,
}: {
  active: boolean;
  icon?: ReactNode;
  label: string;
  trailing?: ReactNode;
  onClick: () => void;
  dragHandle?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-current={active ? "page" : undefined}
      {...(dragHandle ? { "data-dialog-drag-handle": "" } : {})}
      onClick={onClick}
      className={cn("settings-nav-item", active && "is-active", className)}
    >
      {icon ? <span className="settings-nav-icon">{icon}</span> : null}
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      {trailing}
    </button>
  );
}

/**
 * 设置搜索：导航顶部的输入框，Ctrl/⌘+K 聚焦，结果直达任意设置面板。
 * 让深层设置可以被折叠，而用户仍能一秒找到。
 */
export function SettingsSearch({
  items,
  onSelect,
  placeholder = "搜索设置…",
}: {
  items: SettingsSearchItem[];
  onSelect: (id: string) => void;
  placeholder?: string;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const normalized = query.trim().toLowerCase();
  const results = filterSettingsItems(items, query);

  const pick = (id: string) => {
    onSelect(id);
    setQuery("");
    setOpen(false);
    inputRef.current?.blur();
  };

  return (
    <div
      ref={wrapRef}
      className="settings-search"
      onBlur={(event) => {
        if (!wrapRef.current?.contains(event.relatedTarget as Node | null)) {
          setOpen(false);
        }
      }}
    >
      <div className="settings-search-field">
        <HugeiconsIcon
          icon={Search01Icon}
          size={13}
          className="shrink-0 text-muted-foreground/70"
        />
        <input
          ref={inputRef}
          type="search"
          value={query}
          placeholder={placeholder}
          aria-label={placeholder}
          aria-controls={open && results.length > 0 ? listId : undefined}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              setQuery("");
              setOpen(false);
              inputRef.current?.blur();
            }
            if (event.key === "Enter" && results[0]) {
              event.preventDefault();
              pick(results[0].id);
            }
          }}
          className="min-w-0 flex-1 bg-transparent text-[12px] text-foreground outline-hidden placeholder:text-muted-foreground/60"
        />
        <kbd className="settings-search-kbd">⌘K</kbd>
      </div>
      {open && normalized ? (
        <div className="settings-search-results" role="listbox" id={listId}>
          {results.length > 0 ? (
            results.map((item) => (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected="false"
                className="settings-search-result"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(item.id)}
              >
                <span className="truncate">{item.label}</span>
                {item.group ? (
                  <span className="shrink-0 text-[11px] text-muted-foreground">
                    {item.group}
                  </span>
                ) : null}
              </button>
            ))
          ) : (
            <div className="px-2 py-1.5 text-[11px] text-muted-foreground">
              没有匹配的设置
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
