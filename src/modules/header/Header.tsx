import { UpdateNotice } from "./UpdateNotice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { WindowControls } from "@/components/WindowControls";
import { useT } from "@/lib/i18n";
import { IS_MAC, USE_CUSTOM_WINDOW_CONTROLS } from "@/lib/platform";
import { fileIconUrl, useFileIconsReady } from "@/shared/file-icons";
import type { Tab } from "@/modules/tabs";
import { labelFor } from "@/modules/tabs";
import { NotepadHeaderButton } from "@/modules/notepad";
import Files01Icon from "@hugeicons/core-free-icons/Files01Icon";
import FolderTreeIcon from "@hugeicons/core-free-icons/FolderTreeIcon";
import Globe02Icon from "@hugeicons/core-free-icons/Globe02Icon";
import InformationCircleIcon from "@hugeicons/core-free-icons/InformationCircleIcon";
import Settings01Icon from "@hugeicons/core-free-icons/Settings01Icon";
import TerminalIcon from "@hugeicons/core-free-icons/TerminalIcon";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  loadRecentWebUrls,
  normalizeWebUrl,
  rememberRecentWebUrl,
  webTabTitle,
} from "@/modules/web";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import {
  SearchInline,
  type SearchInlineHandle,
  type SearchTarget,
} from "./SearchInline";

export type HeaderPanelToggle = {
  kind: "workspace" | "dock";
  collapsed?: boolean;
  onToggle: () => void;
};

type Props = {
  leftPanelToggle: HeaderPanelToggle;
  rightPanelToggle: HeaderPanelToggle;
  dockNotepad?: boolean;
  onOpenSettings: () => void;
  searchTarget: SearchTarget;
  searchRef: RefObject<SearchInlineHandle | null>;
  openFileTabs: Tab[];
  activeFileId: number | null;
  onSelectFile: (id: number) => void;
  onOpenWebUrl: (url: string) => void;
};

type PanelToggleDescriptor = {
  icon: typeof FolderTreeIcon;
  iconSize: number;
  title: (collapsed: boolean, t: ReturnType<typeof useT>) => string;
  ariaLabel: (collapsed: boolean, t: ReturnType<typeof useT>) => string;
};

const PANEL_TOGGLE_DESCRIPTORS: Record<
  HeaderPanelToggle["kind"],
  PanelToggleDescriptor
> = {
  workspace: {
    icon: FolderTreeIcon,
    iconSize: 16,
    title: () => "多根工作区",
    ariaLabel: (_collapsed, t) => t("Toggle sidebar"),
  },
  dock: {
    icon: TerminalIcon,
    iconSize: 15,
    title: (collapsed, t) =>
      t(collapsed ? "Show plugin panel" : "Hide plugin panel"),
    ariaLabel: (collapsed, t) =>
      t(collapsed ? "Show plugin panel" : "Hide plugin panel"),
  },
};

function HeaderPanelToggleButton({ toggle }: { toggle: HeaderPanelToggle }) {
  const t = useT();
  const meta = PANEL_TOGGLE_DESCRIPTORS[toggle.kind];
  const collapsed = Boolean(toggle.collapsed);
  const title = meta.title(collapsed, t);
  const ariaLabel = meta.ariaLabel(collapsed, t);
  return (
    <Button
      variant="ghost"
      size="icon"
      className="size-7 shrink-0 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
      onClick={toggle.onToggle}
      title={title}
      aria-label={ariaLabel}
    >
      <HugeiconsIcon
        icon={meta.icon}
        size={meta.iconSize}
        strokeWidth={1.75}
      />
    </Button>
  );
}

const COMPACT_WIDTH = 720;

type FileTab = Exclude<Tab, { kind: "terminal" } | { kind: "git-history" }>;

/** 判断标签是否为可切换的视口标签（文件或内嵌网页）。 */
function isFileTab(tab: Tab): tab is FileTab {
  return tab.kind !== "terminal" && tab.kind !== "git-history";
}

/** 返回标签的来源提示，文件路径取父目录，网页取主机/地址。 */
function tabLocationHint(tab: FileTab): string {
  if (tab.kind === "web") return tab.url;
  const parts = tab.path.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts.length > 1 ? (parts[parts.length - 2] ?? "") : "";
}

/** 渲染顶部已打开文件筛选器，直接切换主阅览器或侧边阅览器文件。 */
function OpenFilePicker({
  tabs,
  activeId,
  onSelect,
}: {
  tabs: Tab[];
  activeId: number | null;
  onSelect: (id: number) => void;
}) {
  const t = useT();
  const iconsReady = useFileIconsReady();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const fileTabs = useMemo(() => tabs.filter(isFileTab), [tabs]);
  const visibleTabs = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    if (!needle) return fileTabs;
    return fileTabs.filter((tab) =>
      `${labelFor(tab)} ${tab.kind === "web" ? tab.url : tab.path}`
        .toLocaleLowerCase()
        .includes(needle),
    );
  }, [fileTabs, query]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  if (fileTabs.length === 0) return null;
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          data-no-drag
          className="size-7 shrink-0 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          title={t("Open files")}
          aria-label={t("Open files")}
        >
          <HugeiconsIcon icon={Files01Icon} size={15} strokeWidth={1.75} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        sideOffset={6}
        className="w-80 max-w-[calc(100vw-1rem)] p-1.5"
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        <div
          className="px-1 pb-1"
          onPointerDown={(event) => event.stopPropagation()}
        >
          <Input
            ref={inputRef}
            autoFocus
            value={query}
            placeholder={t("Filter open files")}
            className="h-7 rounded-md px-2 text-xs! focus-visible:ring-0"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => event.stopPropagation()}
          />
        </div>
        <div className="max-h-72 overflow-y-auto">
          {visibleTabs.length > 0 ? (
            visibleTabs.map((tab) => (
              <DropdownMenuItem
                key={tab.id}
                className="min-w-0 gap-2 rounded-md px-2 py-1.5 text-xs"
                onSelect={() => {
                  onSelect(tab.id);
                  setOpen(false);
                }}
              >
                {tab.kind === "web" ? (
                  <HugeiconsIcon
                    icon={Globe02Icon}
                    size={14}
                    strokeWidth={1.75}
                    className="shrink-0 text-sky-500"
                  />
                ) : (
                  <img
                    src={fileIconUrl(tab.title, iconsReady)}
                    alt=""
                    className="size-3.5 shrink-0 object-contain"
                  />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{labelFor(tab)}</span>
                  <span className="block truncate text-[10px] text-muted-foreground/70">
                    {tabLocationHint(tab)}
                  </span>
                </span>
                {tab.id === activeId && (
                  <span className="size-1.5 shrink-0 rounded-full bg-primary" />
                )}
              </DropdownMenuItem>
            ))
          ) : (
            <div className="px-2 py-2 text-xs text-muted-foreground">
              {t("No open files match")}
            </div>
          )}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 顶部搜索框左侧的网页 URL 打开入口，支持输入任意本地服务或在线网页地址并在主视口接入显示。 */
function WebUrlLauncher({
  onOpenUrl,
}: {
  onOpenUrl: (url: string) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [urlInput, setUrlInput] = useState("");
  const [error, setError] = useState(false);
  const [recentUrls, setRecentUrls] = useState<string[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setError(false);
      return;
    }
    setRecentUrls(loadRecentWebUrls());
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const openNormalized = (raw: string) => {
    const normalized = normalizeWebUrl(raw);
    if (!normalized) {
      setError(true);
      return;
    }
    setError(false);
    setRecentUrls(rememberRecentWebUrl(normalized));
    setUrlInput("");
    setOpen(false);
    onOpenUrl(normalized);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          data-no-drag
          className="size-7 shrink-0 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          title={t("Open any web page in main viewport")}
          aria-label={t("Open any web page in main viewport")}
        >
          <HugeiconsIcon icon={Globe02Icon} size={15} strokeWidth={1.75} />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={6}
        className="w-88 max-w-[calc(100vw-1rem)] gap-2.5 rounded-xl p-3"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          <span>{t("Open Web Page in Viewport")}</span>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={t(
                  "Access local services, dev previews, docs, or online web apps directly in an isolated viewport.",
                )}
                className="inline-flex size-4 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <HugeiconsIcon
                  icon={InformationCircleIcon}
                  size={13}
                  strokeWidth={1.75}
                />
              </button>
            </TooltipTrigger>
            <TooltipContent
              side="top"
              sideOffset={6}
              className="max-w-60 text-[11px] leading-relaxed"
            >
              {t(
                "Access local services, dev previews, docs, or online web apps directly in an isolated viewport.",
              )}
            </TooltipContent>
          </Tooltip>
        </div>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            openNormalized(urlInput);
          }}
          className="flex items-center gap-1.5"
        >
          <Input
            ref={inputRef}
            value={urlInput}
            placeholder={t("https://example.com or localhost:3000")}
            aria-label={t("Web URL")}
            aria-invalid={error || undefined}
            className="h-7 min-w-0 flex-1 rounded-md px-2 font-mono text-xs! focus-visible:ring-1"
            onChange={(event) => {
              setUrlInput(event.target.value);
              if (error) setError(false);
            }}
            onKeyDown={(event) => event.stopPropagation()}
          />
          <Button type="submit" size="sm" className="h-7 shrink-0 px-2.5 text-xs">
            {t("Confirm")}
          </Button>
        </form>
        {error && (
          <div className="text-[11px] text-destructive">
            {t("Please enter a valid http/https URL")}
          </div>
        )}
        {recentUrls.length > 0 && (
          <div className="flex flex-col gap-1 border-t border-border/60 pt-2">
            <div className="text-[10px] font-medium text-muted-foreground">
              {t("Recent URLs")}
            </div>
            <div className="flex max-h-36 flex-col gap-0.5 overflow-y-auto">
              {recentUrls.map((item) => (
                <button
                  key={item}
                  type="button"
                  onClick={() => openNormalized(item)}
                  className="flex items-center gap-2 rounded-md px-2 py-1 text-left text-xs text-foreground/90 transition-colors hover:bg-accent"
                  title={item}
                >
                  <HugeiconsIcon
                    icon={Globe02Icon}
                    size={13}
                    strokeWidth={1.75}
                    className="shrink-0 text-sky-500"
                  />
                  <span className="min-w-0 flex-1 truncate font-mono text-[11px]">
                    {webTabTitle(item)}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

export function Header({
  leftPanelToggle,
  rightPanelToggle,
  dockNotepad = false,
  onOpenSettings,
  searchTarget,
  searchRef,
  openFileTabs,
  activeFileId,
  onSelectFile,
  onOpenWebUrl,
}: Props) {
  const t = useT();
  const rootRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      setCompact(w < COMPACT_WIDTH);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const settingsButton = (
    <Button
      variant="ghost"
      size="icon"
      className="size-7 shrink-0 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
      onClick={onOpenSettings}
      title={t("Settings")}
    >
      <HugeiconsIcon icon={Settings01Icon} size={15} strokeWidth={1.75} />
    </Button>
  );

  return (
    <div ref={rootRef} className="shrink-0 bg-card select-none">
      <div
        data-tauri-drag-region
        className={`relative flex h-10 items-center gap-2 border-b border-border/60 ${
          IS_MAC ? "pr-2 pl-20" : "pr-0 pl-2"
        }`}
      >
        <div className="flex shrink-0 items-center gap-0.5">
          <HeaderPanelToggleButton toggle={leftPanelToggle} />
          {dockNotepad && <NotepadHeaderButton />}
        </div>

        <div data-tauri-drag-region className="h-full min-w-0 flex-1" />

        <div className="pointer-events-auto absolute left-1/2 top-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center gap-1">
          <OpenFilePicker
            tabs={openFileTabs}
            activeId={activeFileId}
            onSelect={onSelectFile}
          />
          <WebUrlLauncher onOpenUrl={onOpenWebUrl} />
          <SearchInline
            ref={searchRef}
            target={searchTarget}
            compact={compact}
          />
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <UpdateNotice />
          {settingsButton}

          <HeaderPanelToggleButton toggle={rightPanelToggle} />

          {USE_CUSTOM_WINDOW_CONTROLS && (
            <>
              <span className="ml-1 h-5 w-px shrink-0 bg-border/60" />
              <WindowControls />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
