import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import {
  ALL_LANGUAGES,
  EXPOSED_LANGUAGES,
} from "@/modules/editor/lib/languageDefinitions";
import { resolveDisplayName } from "@/modules/editor/lib/languageResolver";
import { fileIconUrl } from "@/modules/explorer/lib/iconResolver";
import { copyToClipboard } from "@/modules/explorer/lib/contextActions";
import { openExternalUrl } from "@/lib/external-link";
import { openStandaloneWebWindow } from "@/modules/web/url";
import {
  AppWindowIcon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  Cancel01Icon,
  ComputerTerminal02Icon,
  Copy01Icon,
  Globe02Icon,
  LinkSquare02Icon,
  PencilEdit02Icon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { labelFor } from "./lib/tabLabel";
import { tabWheelDelta } from "./lib/tabScroll";
import type { EditorTab, Tab } from "./lib/useTabs";

type FileTab = Exclude<
  Tab,
  { kind: "terminal" } | { kind: "git-history" } | { kind: "web" }
>;

/** 判断标签是否承载工作区文件。 */
function isFileTab(tab: Tab): tab is FileTab {
  return (
    tab.kind !== "terminal" &&
    tab.kind !== "git-history" &&
    tab.kind !== "web"
  );
}

type Props = {
  tabs: Tab[];
  activeId: number;
  onSelect: (id: number) => void;
  onClose: (id: number) => void;
  /** Chrome-style: close every tab to the left of the given tab. */
  onCloseTabsToLeft?: (id: number) => void;
  /** Chrome-style: close every tab to the right of the given tab. */
  onCloseTabsToRight: (id: number) => void;
  /** Close all tabs in this tab bar. */
  onCloseAllTabs?: (id: number) => void;
  /** Pin (promote) a preview tab to persistent on double-click. */
  onPin: (id: number) => void;
  /** Set a terminal tab's custom label; empty string resets to default. */
  onRename: (id: number, title: string) => void;
  /** Move a dragged tab to a new position (insertion gap index 0..tabs.length). */
  onReorder: (fromId: number, toGapIndex: number) => void;
  onOverrideLanguage?: (id: number, lang: string | null) => void;
  workspaceRoots?: string[];
  labelScopeTabs?: Tab[];
  groupId?: "primary" | "secondary";
  onMoveToGroup?: (id: number, group: "primary" | "secondary") => void;
  compact?: boolean;
};

/** 返回文件所属工作区根目录的可读名称。 */
function workspaceLabelFor(tab: Tab, roots: string[]): string | null {
  if (!isFileTab(tab)) return null;
  const path = tab.path.replace(/\\/g, "/");
  const root = roots
    .map((item) => item.replace(/\\/g, "/").replace(/\/+$/, ""))
    .filter((item) => path === item || path.startsWith(`${item}/`))
    .sort((a, b) => b.length - a.length)[0];
  if (!root) return null;
  const parts = root.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? null;
}

/** 返回文件路径中紧邻文件名的父文件夹名称。 */
function parentFolderFor(tab: Tab): string | null {
  if (!isFileTab(tab)) return null;
  const parts = tab.path.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts.length > 1 ? (parts[parts.length - 2] ?? null) : null;
}

/** 仅在窗口内出现同名文件时返回最小必要的标签后缀。 */
function displaySuffixFor(
  tab: Tab,
  scopeTabs: Tab[],
  roots: string[],
  groupId?: "primary" | "secondary",
): string | null {
  if (!isFileTab(tab)) return null;
  const name = labelFor(tab);
  const peers = scopeTabs.filter(
    (candidate) =>
      candidate.id !== tab.id &&
      isFileTab(candidate) &&
      labelFor(candidate) === name,
  );
  if (peers.length === 0) return null;

  const collision = [tab, ...peers];
  const parentNames = new Set(
    collision
      .map(parentFolderFor)
      .filter((value): value is string => value !== null),
  );
  const parent = parentFolderFor(tab);
  if (parentNames.size > 1 && parent) return parent;

  const root = workspaceLabelFor(tab, roots);
  const rootNames = new Set(
    collision
      .map((candidate) => workspaceLabelFor(candidate, roots))
      .filter((value): value is string => value !== null),
  );
  if (rootNames.size > 1 && root) return root;

  const normalizedPath = tab.path.replace(/\\/g, "/");
  if (
    groupId &&
    collision.some(
      (candidate) =>
        isFileTab(candidate) &&
        candidate.path.replace(/\\/g, "/") === normalizedPath,
    )
  ) {
    return groupId === "secondary" ? "侧边" : "主阅览器";
  }
  return parent ?? root;
}

export function TabBar({
  tabs,
  activeId,
  onSelect,
  onClose,
  onCloseTabsToLeft,
  onCloseTabsToRight,
  onCloseAllTabs,
  onPin,
  onRename,
  onReorder,
  onOverrideLanguage,
  workspaceRoots = [],
  labelScopeTabs = tabs,
  groupId,
  onMoveToGroup,
  compact,
}: Props) {
  const translate = useT();
  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [draggingId, setDraggingId] = useState<number | null>(null);
  const [dropGap, setDropGap] = useState<number | null>(null);
  const [showAllLanguages, setShowAllLanguages] = useState(false);
  const [scrollState, setScrollState] = useState({
    left: false,
    right: false,
  });
  const drag = useRef<{
    pointerId: number;
    startX: number;
    fromId: number;
    active: boolean;
    targetGroup: "primary" | "secondary" | null;
  } | null>(null);

  // Play the enter animation only for tabs opened after the first paint, never
  // the restored set and never on switch/reorder (triggers are keyed, so they
  // don't remount then). The ref is seeded with the initial ids on first render.
  const seenRef = useRef<Set<number> | null>(null);
  const firstRender = seenRef.current === null;
  let seen = seenRef.current;
  if (seen === null) {
    seen = new Set(tabs.map((t) => t.id));
    seenRef.current = seen;
  }
  useEffect(() => {
    seenRef.current = new Set(tabs.map((t) => t.id));
  }, [tabs]);

  /** 同步标签栏的横向溢出状态，控制左右滚动按钮的显隐。 */
  const updateScrollState = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    const next = {
      left: el.scrollLeft > 1,
      right: el.scrollLeft < maxScroll - 1,
    };
    setScrollState((current) =>
      current.left === next.left && current.right === next.right
        ? current
        : next,
    );
  }, []);

  /** 按固定步长滚动文件标签，避免用户必须拖动不可见滚动条。 */
  const scrollTabs = useCallback((direction: -1 | 1) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollBy({
      left: direction * Math.max(160, el.clientWidth * 0.65),
      behavior: "smooth",
    });
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    const list = listRef.current;
    if (!el || !list) return;
    const onScroll = () => updateScrollState();
    const onWheel = (event: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return;
      const delta = tabWheelDelta(
        event.deltaX,
        event.deltaY,
        event.deltaMode,
        el.clientWidth,
      );
      if (!delta) return;
      event.preventDefault();
      event.stopPropagation();
      el.scrollLeft += delta;
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("wheel", onWheel, { capture: true, passive: false });
    const ro = new ResizeObserver(updateScrollState);
    ro.observe(el);
    ro.observe(list);
    updateScrollState();
    return () => {
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("wheel", onWheel, true);
      ro.disconnect();
    };
  }, [updateScrollState]);

  const gapAtX = (clientX: number) => {
    const els = Array.from(
      scrollRef.current?.querySelectorAll<HTMLElement>("[data-tab-id]") ?? [],
    );
    for (let i = 0; i < els.length; i++) {
      const r = els[i].getBoundingClientRect();
      if (clientX < r.left + r.width / 2) return i;
    }
    return els.length;
  };

  const endDrag = (currentTarget: HTMLElement) => {
    const st = drag.current;
    if (st) currentTarget.releasePointerCapture?.(st.pointerId);
    drag.current = null;
    setDraggingId(null);
    setDropGap(null);
    document.body.style.userSelect = "";
  };

  // Keep the active tab visible after selection / open.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const active = el.querySelector<HTMLElement>(`[data-tab-id="${activeId}"]`);
    active?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId]);

  return (
    <div className="flex min-w-0 flex-1 items-center gap-0.5">
      {scrollState.left && (
        <button
          type="button"
          data-no-drag
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          onClick={() => scrollTabs(-1)}
          title={translate("Scroll tabs left")}
          aria-label={translate("Scroll tabs left")}
        >
          <HugeiconsIcon icon={ArrowLeft01Icon} size={13} strokeWidth={1.75} />
        </button>
      )}
      <div
        ref={scrollRef}
        className="min-w-0 flex-1 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        <div className="flex min-w-full w-max items-center gap-0.5">
          <Tabs
            value={String(activeId)}
            onValueChange={(v) => onSelect(Number(v))}
            className="w-max"
          >
            <TabsList
              ref={listRef}
              className="h-7 w-max gap-0.5 bg-transparent p-0"
            >
              {tabs.map((t, i) => {
                const isPreview = t.kind === "editor" && t.preview;
                const isActive = t.id === activeId;
                const isNew = !firstRender && !seen.has(t.id);
                const displaySuffix = displaySuffixFor(
                  t,
                  labelScopeTabs,
                  workspaceRoots,
                  groupId,
                );

                const srcIndex = tabs.findIndex((x) => x.id === draggingId);
                const showGap = (gap: number) =>
                  draggingId !== null &&
                  dropGap === gap &&
                  gap !== srcIndex &&
                  gap !== srcIndex + 1;

                // While renaming, render a non-button cell so the <input> is not
                // nested inside the trigger <button> (invalid HTML, and WebKit
                // blocks focus/selection on inputs inside buttons).
                if (editingId === t.id && t.kind === "terminal") {
                  return (
                    <Fragment key={t.id}>
                      {showGap(i) && <DropIndicator />}
                      <div
                        data-tab-id={t.id}
                        className={cn(
                          "flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-accent text-xs text-foreground",
                          compact ? "px-1.5" : "px-2",
                        )}
                      >
                        <TabIcon tab={t} />
                        <TabRenameInput
                          initial={labelFor(t)}
                          onCommit={(value) => {
                            onRename(t.id, value);
                            setEditingId(null);
                          }}
                          onCancel={() => setEditingId(null)}
                        />
                      </div>
                      {i === tabs.length - 1 && showGap(tabs.length) && (
                        <DropIndicator />
                      )}
                    </Fragment>
                  );
                }

                const trigger = (
                  <TabsTrigger
                    value={String(t.id)}
                    data-tab-id={t.id}
                    data-tab-active={isActive ? "true" : undefined}
                    title={t.kind === "web" ? t.url : undefined}
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      if ((e.target as HTMLElement).closest("[data-no-drag]"))
                        return;
                      drag.current = {
                        pointerId: e.pointerId,
                        startX: e.clientX,
                        fromId: t.id,
                        active: false,
                        targetGroup: null,
                      };
                      e.currentTarget.setPointerCapture(e.pointerId);
                    }}
                    onPointerMove={(e) => {
                      const st = drag.current;
                      if (!st || st.pointerId !== e.pointerId) return;
                      if (!st.active) {
                        if (Math.abs(e.clientX - st.startX) < 4) return;
                        st.active = true;
                        setDraggingId(st.fromId);
                        document.body.style.userSelect = "none";
                      }
                      e.preventDefault();
                      const target = document
                        .elementFromPoint(e.clientX, e.clientY)
                        ?.closest<HTMLElement>("[data-editor-group]")
                        ?.dataset.editorGroup;
                      const targetGroup =
                        target === "primary" || target === "secondary"
                          ? target
                          : null;
                      if (
                        onMoveToGroup &&
                        groupId &&
                        targetGroup &&
                        targetGroup !== groupId
                      ) {
                        st.targetGroup = targetGroup;
                        setDropGap(null);
                      } else {
                        st.targetGroup = null;
                        setDropGap(gapAtX(e.clientX));
                      }
                    }}
                    onPointerUp={(e) => {
                      const st = drag.current;
                      if (st?.active && st.targetGroup && onMoveToGroup) {
                        onMoveToGroup(st.fromId, st.targetGroup);
                      } else if (st?.active && dropGap !== null) {
                        onReorder(st.fromId, dropGap);
                      } else if (st && !st.active) {
                        onSelect(t.id);
                      }
                      endDrag(e.currentTarget);
                    }}
                    onPointerCancel={(e) => endDrag(e.currentTarget)}
                    onDoubleClick={() => isPreview && onPin(t.id)}
                    onAuxClick={(e) => {
                      if (e.button === 1 && tabs.length > 1) {
                        e.preventDefault();
                        e.stopPropagation();
                        onClose(t.id);
                      }
                    }}
                    // Suppress Radix's switch-on-mousedown so a tab grabbed to
                    // drag (or a plain click) only activates on release.
                    onMouseDown={(e) => {
                      if (e.button === 1) {
                        e.preventDefault();
                        return;
                      }
                      if (
                        e.button === 0 &&
                        !(e.target as HTMLElement).closest("[data-no-drag]")
                      ) {
                        e.preventDefault();
                      }
                    }}
                    className={cn(
                      "group relative z-[1] h-7 shrink-0 justify-between gap-1.5 rounded-md bg-transparent text-xs transition-colors data-active:bg-transparent dark:data-active:bg-transparent",
                      isNew && "codev-tab-in",
                      isActive
                        ? "text-foreground dark:text-foreground"
                        : "text-muted-foreground hover:text-foreground/80 dark:text-muted-foreground",
                      draggingId === t.id && "opacity-50",
                      compact
                        ? "px-1.5!"
                        : tabs.length === 1
                          ? "px-2!"
                          : "ps-2! pe-1!",
                    )}
                  >
                    {isActive && (
                      <span
                        aria-hidden
                        className="pointer-events-none absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-primary/70"
                      />
                    )}
                    <span
                      className={cn(
                        "flex min-w-0 items-center gap-1.5",
                        compact ? "max-w-48" : "max-w-80",
                      )}
                    >
                      {t.kind === "editor" ? (
                        <DropdownMenu
                          onOpenChange={(open) => {
                            if (!open) setShowAllLanguages(false);
                          }}
                        >
                          <DropdownMenuTrigger asChild>
                            {/* span, not button: a button nested in the TabsTrigger button is invalid DOM and breaks WebKit focus. */}
                            <span
                              role="button"
                              tabIndex={-1}
                              data-no-drag
                              onPointerDown={(e) => e.stopPropagation()}
                              onMouseDown={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                              }}
                              className="inline-flex shrink-0 cursor-pointer items-center justify-center rounded-sm p-1 -m-1 transition-all hover:bg-accent hover:text-accent-foreground hover:ring-1 hover:ring-primary/30 hover:shadow-[0_0_4px_var(--color-popover-foreground)]"
                            >
                              <TabIcon tab={t} />
                            </span>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent
                            align="start"
                            side="bottom"
                            sideOffset={6}
                            alignOffset={-4}
                            className="max-h-75 w-48 overflow-y-auto rounded-xl border border-border/40 bg-popover/90 p-1 backdrop-blur-md shadow-lg"
                            onClick={(e) => e.stopPropagation()}
                            onPointerDown={(e) => e.stopPropagation()}
                            onPointerUp={(e) => e.stopPropagation()}
                          >
                            <DropdownMenuItem
                              onSelect={() => {
                                onOverrideLanguage?.(t.id, null);
                              }}
                              className="flex items-center gap-2 px-2.5 py-1.5 text-xs rounded-lg cursor-default focus:bg-accent focus:text-accent-foreground"
                            >
                              <img
                                src={fileIconUrl(t.title)}
                                className="size-3.5 shrink-0 object-contain"
                                alt=""
                              />
                              <div className="flex flex-1 flex-col">
                                <span>{translate("Auto Detect")}</span>
                                <span className="text-[10px] text-muted-foreground italic">
                                  Mode: {resolveDisplayName(t.title)}
                                </span>
                              </div>
                              {!(t as EditorTab).overrideLanguage && (
                                <HugeiconsIcon
                                  icon={Tick02Icon}
                                  className="size-3.5 text-primary"
                                />
                              )}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onSelect={(e) => {
                                e.preventDefault();
                                setShowAllLanguages((v) => !v);
                              }}
                              className="w-full px-2.5 py-1.5 text-left text-xs text-primary/60 hover:text-primary rounded-lg transition-colors hover:bg-accent"
                            >
                              {showAllLanguages
                                ? translate("↑ Fewer languages")
                                : translate("↓ All languages")}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator className="my-1 border-t border-border/30" />
                            {(showAllLanguages
                              ? ALL_LANGUAGES
                              : EXPOSED_LANGUAGES
                            ).map((lang) => {
                              const isSelected =
                                (t as EditorTab).overrideLanguage === lang.ext;
                              return (
                                <DropdownMenuItem
                                  key={lang.ext}
                                  onSelect={() =>
                                    onOverrideLanguage?.(t.id, lang.ext)
                                  }
                                  className="flex items-center gap-2 px-2.5 py-1.5 text-xs rounded-lg cursor-default focus:bg-accent focus:text-accent-foreground"
                                >
                                  <img
                                    src={fileIconUrl(`dummy.${lang.ext}`)}
                                    className="size-3.5 shrink-0 object-contain"
                                    alt=""
                                  />
                                  <span className="flex-1">{lang.name}</span>
                                  {isSelected && (
                                    <HugeiconsIcon
                                      icon={Tick02Icon}
                                      className="size-3.5 text-primary"
                                    />
                                  )}
                                </DropdownMenuItem>
                              );
                            })}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      ) : (
                        <TabIcon tab={t} />
                      )}
                      {/* Preview tabs use italic to signal the transient state,
                        matching the visual convention from VSCode. */}
                      <span className="flex min-w-0 items-center gap-1 truncate">
                        <span className={cn("truncate", isPreview && "italic")}>
                          {labelFor(t)}
                        </span>
                        {displaySuffix && (
                          <span className="shrink-0 text-[10px] text-muted-foreground/70">
                            · {displaySuffix}
                          </span>
                        )}
                      </span>
                      {t.kind !== "terminal" &&
                      t.kind !== "git-diff" &&
                      t.kind !== "git-history" &&
                      t.kind !== "web" &&
                      t.dirty ? (
                        <span
                          aria-label={translate("Unsaved changes")}
                          className="size-1.5 shrink-0 rounded-full bg-foreground/70"
                        />
                      ) : null}
                    </span>
                    {tabs.length > 0 && (
                      <span
                        role="button"
                        aria-label={translate("Close tab")}
                        data-no-drag
                        onPointerDown={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                        }}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          onClose(t.id);
                        }}
                        className="rounded p-0.5 text-muted-foreground/70 transition-opacity hover:bg-accent hover:text-foreground"
                      >
                        <HugeiconsIcon
                          icon={Cancel01Icon}
                          size={11}
                          strokeWidth={2}
                        />
                      </span>
                    )}
                  </TabsTrigger>
                );

                const hasTabsToLeft = i > 0;
                const hasTabsToRight = i < tabs.length - 1;

                const tabNode = (
                  <ContextMenu>
                    <ContextMenuTrigger asChild>{trigger}</ContextMenuTrigger>
                    <ContextMenuContent
                      className="min-w-32 p-1"
                      onCloseAutoFocus={(e) => e.preventDefault()}
                    >
                      {isFileTab(t) && (
                        <>
                          <ContextMenuItem
                            className="gap-2 rounded-xl px-2.5 py-1.5 text-[13px]"
                            onSelect={() => void copyToClipboard(t.path)}
                          >
                            <HugeiconsIcon
                              icon={Copy01Icon}
                              size={13}
                              strokeWidth={1.75}
                            />
                            <span className="flex-1">
                              {translate("Copy Absolute Path")}
                            </span>
                          </ContextMenuItem>
                          <ContextMenuSeparator />
                        </>
                      )}
                      {t.kind === "web" && (
                        <>
                          <ContextMenuItem
                            className="gap-2 rounded-xl px-2.5 py-1.5 text-[13px]"
                            onSelect={() => void copyToClipboard(t.url)}
                          >
                            <HugeiconsIcon
                              icon={Copy01Icon}
                              size={13}
                              strokeWidth={1.75}
                            />
                            <span className="flex-1">
                              {translate("Copy URL")}
                            </span>
                          </ContextMenuItem>
                          <ContextMenuItem
                            className="gap-2 rounded-xl px-2.5 py-1.5 text-[13px]"
                            onSelect={() => void openStandaloneWebWindow(t.url)}
                          >
                            <HugeiconsIcon
                              icon={AppWindowIcon}
                              size={13}
                              strokeWidth={1.75}
                            />
                            <span className="flex-1">
                              {translate("Open in Standalone Window")}
                            </span>
                          </ContextMenuItem>
                          <ContextMenuItem
                            className="gap-2 rounded-xl px-2.5 py-1.5 text-[13px]"
                            onSelect={() => void openExternalUrl(t.url)}
                          >
                            <HugeiconsIcon
                              icon={LinkSquare02Icon}
                              size={13}
                              strokeWidth={1.75}
                            />
                            <span className="flex-1">
                              {translate("Open in External Browser")}
                            </span>
                          </ContextMenuItem>
                          <ContextMenuSeparator />
                        </>
                      )}
                      {t.kind === "terminal" && (
                        <>
                          <ContextMenuItem
                            className="gap-2 rounded-xl px-2.5 py-1.5 text-[13px]"
                            onSelect={() => setEditingId(t.id)}
                          >
                            <HugeiconsIcon
                              icon={PencilEdit02Icon}
                              size={13}
                              strokeWidth={1.75}
                            />
                            <span className="flex-1">
                              {translate("Rename")}
                            </span>
                          </ContextMenuItem>
                          {tabs.length > 1 && (
                            <>
                              <ContextMenuSeparator />
                              <ContextMenuItem
                                className="gap-2 rounded-xl px-2.5 py-1.5 text-[13px]"
                                onSelect={() => onClose(t.id)}
                              >
                                <HugeiconsIcon
                                  icon={Cancel01Icon}
                                  size={13}
                                  strokeWidth={1.75}
                                />
                                <span className="flex-1">
                                  {translate("Close")}
                                </span>
                              </ContextMenuItem>
                            </>
                          )}
                        </>
                      )}
                      {onCloseTabsToLeft && (
                        <ContextMenuItem
                          className="gap-2 rounded-xl px-2.5 py-1.5 text-[13px]"
                          disabled={!hasTabsToLeft}
                          onSelect={() => onCloseTabsToLeft(t.id)}
                        >
                          <HugeiconsIcon
                            icon={ArrowLeft01Icon}
                            size={13}
                            strokeWidth={1.75}
                          />
                          <span className="flex-1">
                            {translate("Close tabs to the left")}
                          </span>
                        </ContextMenuItem>
                      )}
                      <ContextMenuItem
                        className="gap-2 rounded-xl px-2.5 py-1.5 text-[13px]"
                        disabled={!hasTabsToRight}
                        onSelect={() => onCloseTabsToRight(t.id)}
                      >
                        <HugeiconsIcon
                          icon={ArrowRight01Icon}
                          size={13}
                          strokeWidth={1.75}
                        />
                        <span className="flex-1">
                          {translate("Close tabs to the right")}
                        </span>
                      </ContextMenuItem>
                      {onCloseAllTabs && (
                        <ContextMenuItem
                          className="gap-2 rounded-xl px-2.5 py-1.5 text-[13px]"
                          disabled={tabs.length === 0}
                          onSelect={() => onCloseAllTabs(t.id)}
                        >
                          <HugeiconsIcon
                            icon={Cancel01Icon}
                            size={13}
                            strokeWidth={1.75}
                          />
                          <span className="flex-1">
                            {translate("Close all tabs")}
                          </span>
                        </ContextMenuItem>
                      )}
                    </ContextMenuContent>
                  </ContextMenu>
                );

                return (
                  <Fragment key={t.id}>
                    {showGap(i) && <DropIndicator />}
                    {tabNode}
                    {i === tabs.length - 1 && showGap(tabs.length) && (
                      <DropIndicator />
                    )}
                  </Fragment>
                );
              })}
            </TabsList>
          </Tabs>
        </div>
      </div>
      {scrollState.right && (
        <button
          type="button"
          data-no-drag
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          onClick={() => scrollTabs(1)}
          title={translate("Scroll tabs right")}
          aria-label={translate("Scroll tabs right")}
        >
          <HugeiconsIcon icon={ArrowRight01Icon} size={13} strokeWidth={1.75} />
        </button>
      )}
    </div>
  );
}

function DropIndicator() {
  return (
    <span
      aria-hidden
      className="my-0.5 w-0.5 shrink-0 self-stretch rounded-full bg-primary"
    />
  );
}

export function TabIcon({ tab }: { tab: Tab }) {
  if (tab.kind === "web") {
    return (
      <HugeiconsIcon
        icon={Globe02Icon}
        size={14}
        strokeWidth={1.75}
        className="shrink-0 text-sky-500"
      />
    );
  }
  if (isFileTab(tab)) {
    const url =
      tab.kind === "editor" && tab.overrideLanguage
        ? fileIconUrl(`dummy.${tab.overrideLanguage}`)
        : fileIconUrl(tab.title);
    return url ? (
      <img
        src={url}
        alt=""
        className="size-3.5 shrink-0 object-contain"
        onError={(e) => {
          const img = e.currentTarget;
          if (img.dataset.fallback) return;
          img.dataset.fallback = "1";
          img.src = fileIconUrl("dummy.txt");
        }}
      />
    ) : null;
  }
  return (
    <HugeiconsIcon
      icon={ComputerTerminal02Icon}
      size={14}
      strokeWidth={2}
      className="shrink-0"
    />
  );
}

function TabRenameInput({
  initial,
  onCommit,
  onCancel,
}: {
  initial: string;
  onCommit: (value: string) => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  // Guards against a trailing blur re-resolving an edit that Enter/Escape
  // already finished (Escape must never commit).
  const done = useRef(false);

  useEffect(() => {
    // Focus on the next frame so it runs after the context menu restores focus
    // to its trigger when closing; a synchronous focus would be stolen.
    const raf = requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.select();
    });
    return () => cancelAnimationFrame(raf);
  }, []);

  const finish = (fn: () => void) => {
    if (done.current) return;
    done.current = true;
    fn();
  };

  // explicit = the user pressed Enter, which pins even the unchanged label. A
  // plain blur with no change must not freeze the cwd-derived default into a
  // custom title.
  const commit = (value: string, explicit: boolean) => {
    if (!explicit && value.trim() === initial.trim()) finish(onCancel);
    else finish(() => onCommit(value));
  };

  return (
    <input
      ref={ref}
      defaultValue={initial}
      aria-label="Rename tab"
      className={cn(
        "w-28 min-w-0 rounded-sm bg-background px-1 text-xs text-foreground",
        "outline-none ring-1 ring-border focus:ring-ring",
      )}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") commit(e.currentTarget.value, true);
        else if (e.key === "Escape") finish(onCancel);
      }}
      onBlur={(e) => {
        // Switching windows/apps blurs the input; keep the edit open instead
        // of resolving it on the way out.
        if (!document.hasFocus()) return;
        commit(e.currentTarget.value, false);
      }}
    />
  );
}
