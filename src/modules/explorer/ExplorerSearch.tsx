import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import Folder01Icon from "@hugeicons/core-free-icons/Folder01Icon";
import Search01Icon from "@hugeicons/core-free-icons/Search01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { Channel, fsSearchCancel, fsSearchQuery } from "@/shared/ipc";
import { currentWorkspaceEnv } from "@/modules/workspace";
import {
  Fragment,
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { fileIconUrl, useFileIconsReady } from "@/shared/file-icons";
import {
  openInDefaultApp,
  shouldOpenExternally,
} from "@/modules/reader";
import { copyToClipboard, revealInFinder } from "./lib/contextActions";
import { COMPACT_CONTENT, COMPACT_ITEM } from "@/shared/ui-primitives";
import { cn } from "@/lib/utils";
import { useT } from "@/lib/i18n";

type SearchHit = {
  path: string;
  rel: string;
  name: string;
  is_dir: boolean;
};

type SearchResult = {
  hits: SearchHit[];
  truncated: boolean;
  scanned: number;
  unreadable: number;
  scan_incomplete: boolean;
  matched: number;
};

const MIN_QUERY_LEN = 1;
const DEBOUNCE_MS = 300;

type Props = {
  rootPath: string;
  /** 可选：范围标签（用于显示当前限定搜索的子目录相对路径或目录名）。 */
  scopeLabel?: string;
  /** 清除子目录范围，切回根目录搜索。 */
  onClearScope?: () => void;
  onOpenFile: (path: string) => void;
  onRevealDirectory?: (path: string) => void;
  onAddAsRoot?: (path: string) => void;
  onCopyPaths?: (paths: string[]) => void;
  onCutPaths?: (paths: string[]) => void;
  clipboardAvailable?: boolean;
  onPasteTo?: (directory: string) => void;
  selectedPaths?: string[];
  onSelectPath?: (path: string, multi: boolean) => void;
  open: boolean;
  onRequestClose: () => void;
  onActiveChange?: (active: boolean) => void;
  onRevealInTerminal?: (path: string) => void;
};

/** 返回文件所在目录，用于从文件右键菜单加入其所在文件夹。 */
function parentOf(path: string, fallback: string): string {
  const i = path.lastIndexOf("/");
  return i > 0 ? path.slice(0, i) : fallback;
}

/** 高亮名称和路径中的字面量分词，不构造 HTML。 */
function SearchHighlight({ text, query }: { text: string; query: string }) {
  const words = query
    .toLowerCase()
    .replace(/\\/g, "/")
    .split(/\s+/)
    .filter(Boolean);
  const lower = text.toLowerCase();
  const marked = Array.from(text, () => false);
  for (const word of words) {
    let start = lower.indexOf(word);
    while (start >= 0) {
      for (let i = start; i < start + word.length; i++) marked[i] = true;
      start = lower.indexOf(word, start + word.length);
    }
  }
  const parts: Array<{ text: string; match: boolean }> = [];
  for (let i = 0; i < text.length; i++) {
    const match = !!marked[i];
    const last = parts[parts.length - 1];
    if (last?.match === match) last.text += text[i];
    else parts.push({ text: text[i], match });
  }
  return (
    <>
      {parts.map((part, i) =>
        part.match ? (
          <mark
            key={`${i}-${part.text}`}
            className="bg-transparent font-medium text-primary"
          >
            {part.text}
          </mark>
        ) : (
          <span key={`${i}-${part.text}`}>{part.text}</span>
        ),
      )}
    </>
  );
}

export type ExplorerSearchHandle = {
  focus: () => void;
  isFocused: () => boolean;
};

export const ExplorerSearch = forwardRef<ExplorerSearchHandle, Props>(
  function ExplorerSearch(
    {
      rootPath,
      scopeLabel,
      onClearScope,
      onOpenFile,
      onRevealDirectory,
      onAddAsRoot,
      onCopyPaths,
      onCutPaths,
      clipboardAvailable = false,
      onPasteTo,
      selectedPaths = [],
      onSelectPath,
      open,
      onRequestClose,
      onActiveChange,
      onRevealInTerminal,
    }: Props,
    ref,
  ) {
    const t = useT();
    const iconsReady = useFileIconsReady();
    const [query, setQuery] = useState("");
    const [results, setResults] = useState<SearchHit[]>([]);
    const [selectedIndex, setSelectedIndex] = useState(0);
    const [searching, setSearching] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [visibleCount, setVisibleCount] = useState(200);
    const sentinel = useRef<HTMLDivElement>(null);
    const [stats, setStats] = useState<SearchResult | null>(null);
    const [retryToken, setRetryToken] = useState(0);
    const inputRef = useRef<HTMLInputElement>(null);
    const scrollRef = useRef<HTMLDivElement>(null);
    const lastKeyboardNavAt = useRef(0);

    const active = query.trim().length > 0;

    useEffect(() => {
      onActiveChange?.(active);
    }, [active, onActiveChange]);

    useEffect(() => {
      if (open) {
        inputRef.current?.focus();
      } else {
        setQuery("");
        setResults([]);
        setSelectedIndex(0);
        setSearching(false);
        setError(null);
      }
    }, [open]);

    useEffect(() => {
      const q = query.trim();
      if (q.length < MIN_QUERY_LEN) {
        setResults([]);
        setSelectedIndex(0);
        setSearching(false);
        setError(null);
        return;
      }
      setResults([]);
      setStats(null);
      setSearching(true);
      setError(null);
      const requestId = crypto.randomUUID();
      let started = false;
      let alive = true;
      const handle = setTimeout(async () => {
        try {
          started = true;
          const onBatch = new Channel<SearchHit[]>();
          onBatch.onmessage = (hits) => {
            if (alive) setResults((current) => [...current, ...hits]);
          };
          const res = await fsSearchQuery<SearchResult, SearchHit>({
            requestId,
            root: rootPath,
            query: q,
            onBatch,
            workspace: currentWorkspaceEnv(),
          });
          if (alive) {
            setResults(res.hits);
            setStats(res);
            setSelectedIndex(0);
          }
        } catch (e) {
          if (alive) {
            setResults([]);
            setSelectedIndex(0);
            setError(String(e));
          }
        } finally {
          if (alive) setSearching(false);
        }
      }, DEBOUNCE_MS);

      return () => {
        alive = false;
        clearTimeout(handle);
        if (started) void fsSearchCancel(requestId).catch(() => {});
      };
    }, [query, retryToken, rootPath]);

    useEffect(() => {
      setVisibleCount(200);
      setStats(null);
    }, [query, rootPath]);
    const visible: Array<SearchHit & { depth: number; key: string }> = [];
    /** 结果列表保持与原文件树一致的平面命中顺序。 */
    const appendVisible = (
      hits: SearchHit[],
      depth: number,
      parent: string,
    ) => {
      for (const hit of hits) {
        const key = `${parent}/${hit.path}`;
        visible.push({ ...hit, depth, key });
      }
    };
    appendVisible(results.slice(0, visibleCount), 0, "");
    useEffect(() => {
      const node = sentinel.current;
      if (!node) return;
      const observer = new IntersectionObserver(
        ([entry]) => {
          if (entry.isIntersecting)
            setVisibleCount((count) => Math.min(results.length, count + 200));
        },
        { rootMargin: "200px" },
      );
      observer.observe(node);
      return () => observer.disconnect();
    }, [results.length, visibleCount]);
    useImperativeHandle(
      ref,
      () => ({
        focus: () => {
          requestAnimationFrame(() => {
            inputRef.current?.focus();
          });
        },
        isFocused: () => document.activeElement === inputRef.current,
      }),
      [],
    );

    useEffect(() => {
      if (active && results.length > 0) {
        const el = scrollRef.current?.querySelector(
          `[data-index="${selectedIndex}"]`,
        );
        el?.scrollIntoView({ block: "nearest" });
      }
    }, [selectedIndex, results, active]);

    /** 处理搜索结果点击与 Ctrl/⌘ 多选点击。 */
    const handleSelect = (hit: SearchHit, multi = false) => {
      if (multi) {
        onSelectPath?.(hit.path, true);
        return;
      }
      onSelectPath?.(hit.path, false);
      onRevealDirectory?.(hit.path);
      if (!hit.is_dir) onOpenFile(hit.path);
    };

    return (
      <div className={cn("flex flex-col", active && "min-h-0 flex-1")}>
        {open ? (
          <div className="relative shrink-0 px-2 py-1.5 animate-in fade-in-0 slide-in-from-top-3 duration-200 ease-out">
            <HugeiconsIcon
              icon={Search01Icon}
              size={13}
              strokeWidth={2}
              className="absolute top-1/2 left-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              ref={inputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  onRequestClose();
                  return;
                }
                if (
                  e.key === "Backspace" &&
                  !query &&
                  scopeLabel &&
                  onClearScope
                ) {
                  e.preventDefault();
                  onClearScope();
                  return;
                }
                if (visible.length > 0) {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    lastKeyboardNavAt.current = Date.now();
                    setSelectedIndex((prev) => (prev + 1) % visible.length);
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    lastKeyboardNavAt.current = Date.now();
                    setSelectedIndex(
                      (prev) => (prev - 1 + visible.length) % visible.length,
                    );
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    handleSelect(
                      visible[Math.min(selectedIndex, visible.length - 1)],
                    );
                  }
                }
              }}
              placeholder="搜索文件名 / 路径…"
              className="h-7 pr-7 pl-6.5 text-xs"
            />
            {query ? (
              <button
                type="button"
                onClick={() => setQuery("")}
                className="absolute top-1/2 right-3.5 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                aria-label={t("Clear search")}
              >
                <HugeiconsIcon icon={Cancel01Icon} size={11} strokeWidth={2} />
              </button>
            ) : (
              <button
                type="button"
                onClick={onRequestClose}
                className="absolute top-1/2 right-3.5 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                aria-label={t("Close")}
                title="关闭搜索 (Esc)"
              >
                <HugeiconsIcon icon={Cancel01Icon} size={11} strokeWidth={2} />
              </button>
            )}
          </div>
        ) : null}
        {open && scopeLabel ? (
          <div className="flex shrink-0 items-center gap-1 border-b border-border/50 bg-muted/25 px-2.5 py-1 text-[11px] text-muted-foreground">
            <span className="shrink-0">范围:</span>
            <span
              className="inline-flex min-w-0 items-center gap-1 rounded bg-accent/70 px-1.5 py-0.5 text-foreground"
              title={rootPath}
            >
              <HugeiconsIcon
                icon={Folder01Icon}
                size={11}
                strokeWidth={2}
                className="shrink-0 text-muted-foreground"
              />
              <span className="truncate">{scopeLabel}</span>
              {onClearScope ? (
                <button
                  type="button"
                  onClick={onClearScope}
                  className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-background/60 hover:text-foreground"
                  aria-label="切回整个根目录搜索"
                  title="切回整个根目录搜索"
                >
                  <HugeiconsIcon
                    icon={Cancel01Icon}
                    size={10}
                    strokeWidth={2}
                  />
                </button>
              ) : null}
            </span>
          </div>
        ) : null}

        {active ? (
          <ScrollArea className="min-h-0 flex-1">
            <div className="py-1" ref={scrollRef}>
              {error ? (
                <div className="flex flex-col gap-1 px-3 py-2 text-[11px] text-destructive">
                  <span>{t("Search failed")}</span>
                  <span
                    className="truncate text-[10px] text-destructive/70"
                    title={error}
                  >
                    {error}
                  </span>
                  <button
                    type="button"
                    className="w-fit rounded-sm px-1.5 py-0.5 text-[11px] text-foreground hover:bg-accent"
                    onClick={() => setRetryToken((v) => v + 1)}
                  >
                    {t("Retry")}
                  </button>
                </div>
              ) : query.trim().length < MIN_QUERY_LEN ? (
                <div className="px-3 py-2 text-[11px] text-muted-foreground">
                  输入文件名或路径
                </div>
              ) : searching && results.length === 0 ? (
                <div className="px-3 py-2 text-[11px] text-muted-foreground">
                  {t("Searching...")}
                </div>
              ) : results.length === 0 ? (
                <div className="px-3 py-2 text-[11px] text-muted-foreground">
                  {t("No matches")}
                </div>
              ) : (
                visible.map((hit, index) => {
                  const url = hit.is_dir
                    ? null
                    : fileIconUrl(hit.name, iconsReady);
                  const isSelected = selectedPaths.includes(hit.path);
                  const isActive = index === selectedIndex;
                  const menuPaths = isSelected ? selectedPaths : [hit.path];
                  return (
                    <Fragment key={hit.key}>
                      <ContextMenu>
                        <ContextMenuTrigger asChild>
                          <button
                            type="button"
                            data-index={index}
                            style={{ paddingLeft: 8 + hit.depth * 14 }}
                            onClick={(event) =>
                              handleSelect(hit, event.ctrlKey || event.metaKey)
                            }
                            onContextMenu={() => {
                              if (!isSelected) onSelectPath?.(hit.path, false);
                            }}
                            onMouseEnter={() => {
                              if (
                                Date.now() - lastKeyboardNavAt.current >
                                250
                              ) {
                                setSelectedIndex(index);
                              }
                            }}
                            className={cn(
                              "flex w-full items-center gap-1.5 px-2 py-1 text-left text-xs transition-colors",
                              isSelected || isActive
                                ? "bg-accent text-foreground"
                                : "hover:bg-accent/50 text-foreground/80",
                            )}
                            title={hit.path}
                          >
                            <span className="w-3 shrink-0" />
                            {url ? (
                              <img
                                src={url}
                                alt=""
                                className="size-3.5 shrink-0"
                              />
                            ) : (
                              <HugeiconsIcon
                                icon={Folder01Icon}
                                size={13}
                                strokeWidth={1.75}
                                className="shrink-0 text-muted-foreground"
                              />
                            )}
                            <span className="min-w-0 flex-1">
                              <span className="block truncate">
                                <SearchHighlight
                                  text={hit.name}
                                  query={query}
                                />
                              </span>
                              <span className="block truncate text-[10px] text-muted-foreground">
                                <SearchHighlight
                                  text={parentOf(hit.rel, ".")}
                                  query={query}
                                />
                              </span>
                            </span>
                          </button>
                        </ContextMenuTrigger>
                        <ContextMenuContent className={COMPACT_CONTENT}>
                          {!hit.is_dir && (
                            <ContextMenuItem
                              className={COMPACT_ITEM}
                              onSelect={() => {
                                if (shouldOpenExternally(hit.path)) {
                                  void openInDefaultApp(hit.path);
                                } else {
                                  onOpenFile(hit.path);
                                }
                              }}
                            >
                              {shouldOpenExternally(hit.path)
                                ? t("Open with Default App")
                                : t("Open")}
                            </ContextMenuItem>
                          )}
                          {hit.is_dir && onRevealInTerminal && (
                            <ContextMenuItem
                              className={COMPACT_ITEM}
                              onSelect={() => onRevealInTerminal(hit.path)}
                            >
                              {t("Open in Terminal")}
                            </ContextMenuItem>
                          )}
                          {onAddAsRoot && (
                            <ContextMenuItem
                              className={COMPACT_ITEM}
                              onSelect={() =>
                                onAddAsRoot(
                                  hit.is_dir
                                    ? hit.path
                                    : parentOf(hit.path, rootPath),
                                )
                              }
                            >
                              {t("Add folder to workspace")}
                            </ContextMenuItem>
                          )}
                          <ContextMenuItem
                            className={COMPACT_ITEM}
                            onSelect={() => void revealInFinder(hit.path)}
                          >
                            {t("Reveal in Finder")}
                          </ContextMenuItem>
                          {onCopyPaths && (
                            <ContextMenuItem
                              className={COMPACT_ITEM}
                              onSelect={() => onCopyPaths(menuPaths)}
                            >
                              {t("Copy")}
                            </ContextMenuItem>
                          )}
                          {onCutPaths && (
                            <ContextMenuItem
                              className={COMPACT_ITEM}
                              onSelect={() => onCutPaths(menuPaths)}
                            >
                              {t("Cut")}
                            </ContextMenuItem>
                          )}
                          {clipboardAvailable && onPasteTo && hit.is_dir ? (
                            <ContextMenuItem
                              className={COMPACT_ITEM}
                              onSelect={() => onPasteTo(hit.path)}
                            >
                              {t("Paste")}
                            </ContextMenuItem>
                          ) : null}
                          <ContextMenuSeparator className="my-0.5" />
                          <ContextMenuItem
                            className={COMPACT_ITEM}
                            onSelect={() =>
                              void copyToClipboard(menuPaths.join("\n"))
                            }
                          >
                            {t(
                              menuPaths.length > 1 ? "Copy Paths" : "Copy Path",
                            )}
                          </ContextMenuItem>
                        </ContextMenuContent>
                      </ContextMenu>
                    </Fragment>
                  );
                })
              )}
              {visibleCount < results.length && (
                <div ref={sentinel} className="h-1" />
              )}
              {stats?.scan_incomplete && (
                <div className="px-3 py-1.5 text-[10px] text-muted-foreground">
                  当前搜索范围过大&gt;20W文件，目前搜索结果无法搜全，如需请使用everything之类的软件来定位搜索
                </div>
              )}
            </div>
          </ScrollArea>
        ) : null}
      </div>
    );
  },
);
