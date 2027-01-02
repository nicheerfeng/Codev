import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { HugeiconsIcon } from "@hugeicons/react";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowUp01Icon from "@hugeicons/core-free-icons/ArrowUp01Icon";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { usePreferencesStore } from "@/modules/settings";
import { useVoiceConfig } from "@/modules/voice";
import { HOST_OPS, type VcsTurnDiffSummary } from "@/shared/host-rpc";
import { writeClipboardText } from "@/shared/ui-primitives";
import { useT } from "@/lib/i18n";
import {
  evictThumbCaches,
  fetchSessionImagePayload,
  formatTurnNavTime,
  Message,
} from "./AgentTranscriptMessage";
import { TurnProcessView } from "./AgentTurnProcess";
import { splitUserAttachmentText } from "./attachments";
import {
  PlanProgressStrip,
  StructuredRequestCard,
  TurnFileChangesBar,
} from "./PlanAndRequest";
import {
  formatSpecialNoticePreview,
  splitReferences,
} from "./sessionReferences";
import { collectTurnFileChanges } from "./toolFormat";
import { buildTranscriptBlocks } from "./turnTimeline";
import {
  TranscriptSelectionBar,
  type TranscriptSelectionAction,
} from "./TranscriptSelectionBar";
import { useAgentStore } from "./store";
import {
  isBusy,
  isChatWorkspace,
  statusLabel,
  type AgentImage,
  type SessionView,
} from "./types";

export { formatTurnNavTime, TurnProcessView };

type ScrollMemoryEntry = {
  id: string;
  offset: number;
  following: boolean;
};

const MAX_SCROLL_MEMORY = 40;
const scrollMemory = new Map<string, ScrollMemoryEntry>();
function rememberScrollEntry(
  sessionId: string,
  entry: ScrollMemoryEntry,
): void {
  if (scrollMemory.has(sessionId)) scrollMemory.delete(sessionId);
  else if (scrollMemory.size >= MAX_SCROLL_MEMORY) {
    const oldest = scrollMemory.keys().next().value;
    if (oldest) scrollMemory.delete(oldest);
  }
  scrollMemory.set(sessionId, entry);
}

export function evictTranscriptSessionCaches(sessionIds: string[]): void {
  if (!sessionIds.length) return;
  for (const id of sessionIds) {
    scrollMemory.delete(id);
  }
  evictThumbCaches(sessionIds);
}

export function sendKeyOf(message: { id: string; optimisticId?: string }): string {
  return message.optimisticId || message.id;
}

export function AgentTranscript({
  session,
  onOpenFile,
  onOpenDiff,
  onFork,
  onQuote,
  onSideAsk,
  searchOpen,
  onCloseSearch,
  compact = false,
  footer,
  emptyHint,
}: {
  session: SessionView;
  onOpenFile?: (path: string) => void;
  onOpenDiff?: (
    path: string,
    diff: string,
    options?: { activate?: boolean },
  ) => void;
  onFork?: (entryId: string) => void;
  onQuote?: (action: TranscriptSelectionAction) => void;
  onSideAsk?: (action: TranscriptSelectionAction) => void;
  searchOpen: boolean;
  onCloseSearch: () => void;
  compact?: boolean;
  footer?: ReactNode;
  emptyHint?: string;
}) {
  const t = useT();
  const scroll = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const sendRevision = useAgentStore((s) => s.sendRevisions[session.id] ?? 0);
  const seenSend = useRef(sendRevision);
  const userUntil = useRef(0);
  const lastScrollTop = useRef(0);
  const saved = useRef<ScrollMemoryEntry | null>(
    scrollMemory.get(session.id) ?? null,
  );
  const following = useRef(saved.current ? saved.current.following : true);
  const previous = useRef({ first: "", height: 0 });
  const [away, setAway] = useState(!following.current);
  const [filter, setFilter] = useState("");
  const [hit, setHit] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [file, setFile] = useState<{ path: string; content: string } | null>(
    null,
  );
  const selectedText = useRef("");
  const [hasSelection, setHasSelection] = useState(false);
  const restored = useRef(false);
  const rememberScroll = (node: HTMLElement) => {
    if (!node.clientHeight) return;
    const top = node.getBoundingClientRect().top;
    const anchor = Array.from(
      node.querySelectorAll<HTMLElement>("[data-agent-message-id]"),
    ).find((item) => item.getBoundingClientRect().bottom > top);
    rememberScrollEntry(session.id, {
      id: anchor?.dataset.agentMessageId ?? "",
      offset: anchor ? anchor.getBoundingClientRect().top - top : 0,
      following: following.current,
    });
  };
  const running = isBusy(session);
  const turnRunning =
    session.state === "working" || session.state === "stopping";
  const mobile = useAgentStore((s) => s.mobile);
  const sessionWorkspace = useAgentStore((s) =>
    s.workspaces.find((w) => w.id === session.workspaceId),
  );
  const parentTitle = useAgentStore((s) => {
    const pid = session.subagent?.originParentSessionId;
    if (!pid) return "";
    const parent = s.sessions[pid];
    return parent?.subagent?.agentName || parent?.title || pid.slice(-6);
  });
  const chatMode = isChatWorkspace(sessionWorkspace);
  const gitUiEnabled = usePreferencesStore((s) => s.gitUiEnabled) && !chatMode;
  const cwd = sessionWorkspace?.cwd ?? "";
  const turnGit = gitUiEnabled
    ? ((session.statuses?.turnGit as VcsTurnDiffSummary | undefined) ?? null)
    : null;
  const blocks = useMemo(() => {
    // 插队尚未被原生运行器消费时，显示在流末尾，但不截断当前工具轮次。
    const pending = session.messages.filter((m) => m.rawKind === "pending_steer");
    const messages = pending.length
      ? session.messages.filter((m) => m.rawKind !== "pending_steer")
      : session.messages;
    const result = buildTranscriptBlocks(messages, turnRunning, cwd, turnGit);
    for (const message of pending) {
      result.push({ kind: "message", id: message.id, message });
    }
    return result;
  }, [session.messages, turnRunning, cwd, turnGit]);
  const blockIndexByMessageId = useMemo(() => {
    const map = new Map<string, number>();
    blocks.forEach((block, index) => {
      if (block.kind === "message") {
        map.set(block.message.id, index);
      } else {
        for (const step of block.steps) {
          if (step.kind === "explore") {
            for (const msg of step.messages) map.set(msg.id, index);
          } else if ("message" in step) {
            map.set(step.message.id, index);
          } else {
            map.set(step.id, index);
          }
        }
      }
    });
    return map;
  }, [blocks]);
  const hasTurnChanges = useMemo(
    () => blocks.some((b) => b.kind === "process" && b.fileChanges.length > 0),
    [blocks],
  );
  const fallbackTurnChanges = useMemo(
    () => (hasTurnChanges ? [] : collectTurnFileChanges(session.messages, cwd)),
    [hasTurnChanges, session.messages, cwd],
  );
  const virtualListRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: blocks.length,
    getScrollElement: () => scroll.current,
    estimateSize: (index) => {
      const block = blocks[index];
      if (!block) return 96;
      if (block.kind === "process") {
        return 44 + Math.min(block.steps.length, 4) * 24;
      }
      const lineCount = Math.min(
        36,
        Math.max(1, Math.ceil(block.message.text.length / 56)),
      );
      return block.message.role === "user"
        ? Math.max(64, 44 + lineCount * 22)
        : Math.max(
            88,
            48 + lineCount * 24 + (block.message.images.length ? 160 : 0),
          );
    },
    overscan: 6,
    getItemKey: (index) => {
      const block = blocks[index];
      return block?.kind === "process"
        ? block.id
        : block
          ? sendKeyOf(block.message)
          : index;
    },
  });
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (
    item,
    _delta,
    instance,
  ) => !following.current && item.start < (instance.scrollOffset ?? 0);
  const virtualRows = virtualizer.getVirtualItems();
  useLayoutEffect(() => {
    if (!turnRunning) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [turnRunning]);
  const openPath = (path: string) => {
    if (onOpenFile) {
      onOpenFile(path);
      return;
    }
    void useAgentStore
      .getState()
      .command<{ content: string }>(
        HOST_OPS.sessionFileRead,
        { path, limit: 2000 },
        session.id,
      )
      .then((result) => setFile({ path, content: result.content }))
      .catch((error) => useAgentStore.getState().report(error));
  };
  const detachFollowing = (node: HTMLElement) => {
    if (following.current) {
      following.current = false;
      setAway(true);
    }
    if (restored.current) rememberScroll(node);
  };
  useLayoutEffect(() => {
    const node = scroll.current;
    const body = content.current;
    if (!node || !body || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (following.current && node.clientHeight > 0) {
        node.scrollTop = node.scrollHeight;
        lastScrollTop.current = node.scrollTop;
      }
    });
    observer.observe(node);
    observer.observe(body);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (sendRevision === seenSend.current) return;
    seenSend.current = sendRevision;
    userUntil.current = 0;
    following.current = true;
    setAway(false);
    rememberScrollEntry(session.id, { id: "", offset: 0, following: true });
    const pin = () => {
      const node = scroll.current;
      if (node) {
        node.scrollTop = node.scrollHeight;
        lastScrollTop.current = node.scrollTop;
      }
    };
    pin();
    const frame = requestAnimationFrame(() => {
      if (following.current) pin();
    });
    return () => cancelAnimationFrame(frame);
  }, [sendRevision, session.id]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: pending requests and state change the measured height
  useLayoutEffect(() => {
    const node = scroll.current;
    if (!node) return;
    const first = session.messages[0]?.id ?? "";
    let restoreFrame: number | undefined;
    if (!restored.current && session.messages.length) {
      restored.current = true;
      const savedEntry = saved.current;
      if (savedEntry?.id && !savedEntry.following) {
        following.current = false;
        setAway(true);
        const blockIdx = blockIndexByMessageId.get(savedEntry.id);
        if (blockIdx !== undefined) {
          virtualizer.scrollToIndex(blockIdx, { align: "start" });
        }
        const savedId = savedEntry.id;
        const savedOffset = savedEntry.offset;
        const refine = () => {
          const anchor = node.querySelector<HTMLElement>(
            `[data-agent-message-id="${CSS.escape(savedId)}"]`,
          );
          if (anchor) {
            node.scrollTop +=
              anchor.getBoundingClientRect().top -
              node.getBoundingClientRect().top -
              savedOffset;
            lastScrollTop.current = node.scrollTop;
          }
        };
        refine();
        restoreFrame = requestAnimationFrame(refine);
      } else if (following.current) {
        node.scrollTop = node.scrollHeight;
      }
    }
    if (
      !following.current &&
      previous.current.first &&
      previous.current.first !== first &&
      session.messages.some((message) => message.id === previous.current.first)
    ) {
      node.scrollTop += node.scrollHeight - previous.current.height;
    } else if (following.current) {
      node.scrollTop = node.scrollHeight;
    }
    lastScrollTop.current = node.scrollTop;
    previous.current = { first, height: node.scrollHeight };
    return () => {
      if (restoreFrame !== undefined) cancelAnimationFrame(restoreFrame);
    };
  }, [session.messages, session.pendingRequests, session.state]);
  const bottom = () => {
    userUntil.current = 0;
    following.current = true;
    setAway(false);
    rememberScrollEntry(session.id, { id: "", offset: 0, following: true });
    scroll.current?.scrollTo({
      top: scroll.current.scrollHeight,
      behavior: "smooth",
    });
  };
  const voiceConfig = useVoiceConfig();
  const voicePlaybackEnabled = !!(
    voiceConfig?.enabled &&
    voiceConfig?.tts?.enabled &&
    voiceConfig?.hasKey
  );
  const lastUserMessageId = useMemo(() => {
    for (let i = session.messages.length - 1; i >= 0; i -= 1) {
      const m = session.messages[i];
      if (m.role === "user") return m.id;
    }
    return undefined;
  }, [session.messages]);
  const editingLast = useRef(false);
  const [isEditingLast, setEditingLast] = useState(false);
  const handleEditToComposer = async (text: string) => {
    const store = useAgentStore.getState();
    const current = store.views[session.id];
    if (
      !current ||
      isBusy(current) ||
      !lastUserMessageId ||
      editingLast.current
    )
      return;
    const idx = current.messages.findIndex((m) => m.id === lastUserMessageId);
    const lastMessage = idx >= 0 ? current.messages[idx] : undefined;
    const parsed = splitReferences(lastMessage?.text ?? text);
    const attachments = splitUserAttachmentText(parsed.text);
    const rawImages = lastMessage?.images ?? [];
    editingLast.current = true;
    setEditingLast(true);
    try {
      const images = await Promise.all(
        rawImages.map(async (image) => {
          if (image.data) return image;
          if (!image.uri) return null;
          const original = await fetchSessionImagePayload(
            session.id,
            image.uri,
          );
          return original ? { ...image, ...original } : null;
        }),
      );
      store.setDraft(session.id, {
        text: attachments.body,
        sessionRefs: parsed.refs,
        files: attachments.attachments,
        images: images.filter((image): image is AgentImage => !!image),
      });
      if (images.some((image) => !image)) {
        toast.warning("部分原图无法读取，已保留其他草稿内容");
      }
      const root = scroll.current?.closest(".agent-viewport") ?? document;
      requestAnimationFrame(() => {
        const input = root.querySelector<HTMLTextAreaElement>(
          ".agent-composer textarea",
        );
        if (input) {
          input.focus();
          const len = attachments.body.length;
          input.setSelectionRange(len, len);
        }
      });
    } finally {
      editingLast.current = false;
      setEditingLast(false);
    }
  };
  const query = filter.trim().toLowerCase();
  const canForkMessage =
    !session.readOnly &&
    !mobile &&
    !!session.capabilities.supportsFork &&
    session.capabilities.supportsPartialFork !== false &&
    session.state !== "starting" &&
    session.state !== "compacting" &&
    (!running || session.capabilities.supportsLiveFork !== false);
  const matches = useMemo(
    () =>
      query
        ? session.messages.filter((message) => {
            const argsText =
              message.arguments == null
                ? ""
                : typeof message.arguments === "string"
                  ? message.arguments
                  : JSON.stringify(message.arguments);
            return `${message.text} ${message.thinking} ${message.toolName} ${argsText}`
              .toLowerCase()
              .includes(query);
          })
        : [],
    [session.messages, query],
  );
  const jump = (index: number) => {
    if (!matches.length) return;
    const next = (index + matches.length) % matches.length;
    setHit(next);
    const targetId = matches[next].id;
    userUntil.current = performance.now() + 1000;
    const blockIdx = blockIndexByMessageId.get(targetId);
    if (blockIdx !== undefined) {
      virtualizer.scrollToIndex(blockIdx, { align: "center" });
    }
    const focusMatchElement = () => {
      const el = scroll.current?.querySelector<HTMLElement>(
        `[data-agent-message-id="${CSS.escape(targetId)}"]`,
      );
      if (!el) return false;
      let parent = el.parentElement;
      while (parent && parent !== scroll.current) {
        if (parent instanceof HTMLDetailsElement && !parent.open) {
          parent.open = true;
        }
        parent = parent.parentElement;
      }
      userUntil.current = performance.now() + 1000;
      el.scrollIntoView({ block: "center", behavior: "smooth" });
      return true;
    };
    if (!focusMatchElement()) {
      requestAnimationFrame(() => {
        focusMatchElement();
      });
    }
  };
  useEffect(() => {
    if (!searchOpen) {
      setFilter("");
      setHit(0);
    }
  }, [searchOpen]);
  const userTurns = useMemo(
    () =>
      session.messages
        .filter((m) => m.role === "user" && m.kind === "message")
        .map((m, idx) => {
          const parsed = splitReferences(m.text);
          return {
            id: m.id,
            index: idx + 1,
            label:
              formatSpecialNoticePreview(parsed) ||
              parsed.text.replace(/\s+/g, " ").trim() ||
              `提问 ${idx + 1}`,
            time: formatTurnNavTime(m.createdAt),
          };
        }),
    [session.messages],
  );
  const userTurnsRef = useRef(userTurns);
  userTurnsRef.current = userTurns;
  const navRef = useRef<HTMLElement>(null);
  const [activeTurnId, setActiveTurnId] = useState<string | undefined>(undefined);
  const turnSyncRaf = useRef<number | null>(null);
  const syncActiveTurnNow = (node: HTMLElement) => {
    const turns = userTurnsRef.current;
    if (!turns.length) {
      setActiveTurnId(undefined);
      return;
    }
    if (following.current) {
      const lastId = turns[turns.length - 1].id;
      setActiveTurnId((prev) => (prev === lastId ? prev : lastId));
      return;
    }
    const anchorOffset = Math.min(
      180,
      Math.max(48, node.clientHeight * 0.35),
    );
    const anchorScreenY = node.getBoundingClientRect().top + anchorOffset;
    const listOffsetInScroll = virtualListRef.current
      ? virtualListRef.current.getBoundingClientRect().top -
        node.getBoundingClientRect().top +
        node.scrollTop
      : 0;
    const anchorVirtualY = node.scrollTop + anchorOffset - listOffsetInScroll;
    let active = turns[0].id;
    for (const turn of turns) {
      const el = node.querySelector<HTMLElement>(
        `[data-agent-message-id="${CSS.escape(turn.id)}"]`,
      );
      if (el) {
        if (el.getBoundingClientRect().top <= anchorScreenY) {
          active = turn.id;
        } else {
          break;
        }
        continue;
      }
      const blockIdx = blockIndexByMessageId.get(turn.id);
      if (blockIdx === undefined) continue;
      const offset = virtualizer.measurementsCache[blockIdx]?.start;
      if (offset === undefined) continue;
      if (offset <= anchorVirtualY) {
        active = turn.id;
      } else {
        break;
      }
    }
    setActiveTurnId((prev) => (prev === active ? prev : active));
  };
  const scheduleSyncActiveTurn = (node: HTMLElement) => {
    if (turnSyncRaf.current !== null) return;
    turnSyncRaf.current = requestAnimationFrame(() => {
      turnSyncRaf.current = null;
      syncActiveTurnNow(node);
    });
  };
  useEffect(() => {
    if (scroll.current) syncActiveTurnNow(scroll.current);
  }, [userTurns, away]);
  useEffect(() => {
    const nav = navRef.current;
    if (!nav || !activeTurnId) return;
    const btn = nav.querySelector<HTMLElement>(
      `[data-turn-nav-id="${CSS.escape(activeTurnId)}"]`,
    );
    if (!btn) return;
    const targetTop = btn.offsetTop - nav.clientHeight / 2 + btn.clientHeight / 2;
    nav.scrollTop = Math.max(0, targetTop);
  }, [activeTurnId, userTurns.length]);
  useEffect(
    () => () => {
      if (turnSyncRaf.current !== null) {
        cancelAnimationFrame(turnSyncRaf.current);
      }
    },
    [],
  );
  const jumpToTurn = (turnId: string) => {
    const node = scroll.current;
    if (!node) return;
    userUntil.current = performance.now() + 1000;
    setActiveTurnId(turnId);
    const isLast =
      userTurnsRef.current[userTurnsRef.current.length - 1]?.id === turnId;
    if (!isLast && following.current) {
      following.current = false;
      setAway(true);
    }
    const blockIdx = blockIndexByMessageId.get(turnId);
    if (blockIdx !== undefined) {
      virtualizer.scrollToIndex(blockIdx, { align: "start" });
    }
    const el = node.querySelector<HTMLElement>(
      `[data-agent-message-id="${CSS.escape(turnId)}"]`,
    );
    if (el) {
      el.scrollIntoView({ block: "start", behavior: "smooth" });
    } else {
      requestAnimationFrame(() => {
        scroll.current
          ?.querySelector<HTMLElement>(
            `[data-agent-message-id="${CSS.escape(turnId)}"]`,
          )
          ?.scrollIntoView({ block: "start", behavior: "auto" });
      });
    }
  };
  return (
    <div
      className="agent-transcript-wrap"
      data-compact={compact ? "true" : undefined}
    >
      <PlanProgressStrip messages={session.messages} />
      {searchOpen && (
        <div className="agent-transcript-actions is-searching">
          <>
            <Input
              autoFocus
              aria-label="搜索当前对话"
              placeholder="搜索已加载对话"
              value={filter}
              onChange={(event) => {
                setFilter(event.target.value);
                setHit(0);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  jump(hit + (event.shiftKey ? -1 : 1));
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  onCloseSearch();
                }
              }}
            />
            {query && (
              <span className="agent-search-count">
                {matches.length ? `${hit + 1}/${matches.length}` : "0/0"}
              </span>
            )}
            {query && (
              <>
                <button
                  type="button"
                  aria-label="上一个匹配"
                  disabled={!matches.length}
                  onClick={() => jump(hit - 1)}
                >
                  <HugeiconsIcon icon={ArrowUp01Icon} size={14} />
                </button>
                <button
                  type="button"
                  aria-label="下一个匹配"
                  disabled={!matches.length}
                  onClick={() => jump(hit + 1)}
                >
                  <HugeiconsIcon icon={ArrowDown01Icon} size={14} />
                </button>
              </>
            )}
            <button
              type="button"
              aria-label="关闭搜索"
              title="关闭搜索"
              onClick={onCloseSearch}
            >
              <HugeiconsIcon icon={Cancel01Icon} size={14} />
            </button>
          </>
        </div>
      )}
      <section
        ref={scroll}
        tabIndex={-1}
        aria-label="对话记录"
        className="agent-transcript reader-scrollbar select-text outline-none"
        onLoadCapture={() => {
          if (following.current && scroll.current) {
            scroll.current.scrollTop = scroll.current.scrollHeight;
            lastScrollTop.current = scroll.current.scrollTop;
          }
        }}
        onClickCapture={(event) => {
          const anchor = (event.target as Element).closest<HTMLAnchorElement>(
            "a[href]",
          );
          const href = anchor?.getAttribute("href");
          if (!href || href.startsWith("#")) return;
          const mobile = useAgentStore.getState().mobile;
          if (/^(https?:|mailto:|tel:|\/\/)/i.test(href)) {
            if (!mobile) {
              event.preventDefault();
              void import("@tauri-apps/plugin-opener")
                .then((module) => module.openUrl(href))
                .catch((error) => useAgentStore.getState().report(error));
            }
            return;
          }
          event.preventDefault();
          if (
            /^[a-z][a-z0-9+.-]*:/i.test(href) &&
            !/^file:/i.test(href) &&
            !/^[a-z]:[\\/]/i.test(href)
          )
            return;
          let path: string;
          try {
            path = decodeURIComponent(
              href.startsWith("file:")
                ? new URL(href).pathname
                : href.split("#")[0],
            );
          } catch {
            return;
          }
          path = path.replace(/^\/([a-z]:\/)/i, "$1").replace(/\\/g, "/");
          const cwd =
            useAgentStore
              .getState()
              .workspaces.find(
                (workspace) => workspace.id === session.workspaceId,
              )?.cwd ?? "";
          if (!path.startsWith("/") && !/^[a-z]:\//i.test(path))
            path = `${cwd}/${path}`;
          openPath(path);
        }}
        onWheel={(event) => {
          userUntil.current = performance.now() + 1000;
          if (event.deltaY < 0) {
            detachFollowing(event.currentTarget);
          }
        }}
        onPointerDown={() => {
          userUntil.current = performance.now() + 1000;
        }}
        onTouchStart={() => {
          userUntil.current = performance.now() + 1000;
        }}
        onKeyDown={(event) => {
          if (
            [
              "PageUp",
              "ArrowUp",
              "Home",
              "PageDown",
              "ArrowDown",
              "End",
              " ",
            ].includes(event.key)
          ) {
            userUntil.current = performance.now() + 1000;
            if (["PageUp", "ArrowUp", "Home"].includes(event.key)) {
              detachFollowing(event.currentTarget);
            }
          }
        }}
        onScroll={(event) => {
          const node = event.currentTarget;
          if (!node.clientHeight) return;
          const prevTop = lastScrollTop.current;
          lastScrollTop.current = node.scrollTop;
          const nearBottom =
            node.scrollHeight - node.clientHeight - node.scrollTop < 48;
          const userScrolling = performance.now() < userUntil.current;
          if (userScrolling) userUntil.current = performance.now() + 200;
          scheduleSyncActiveTurn(node);
          if (userScrolling && node.scrollTop < prevTop - 1) {
            detachFollowing(node);
            return;
          }
          if (nearBottom) {
            if (!following.current) {
              following.current = true;
              setAway(false);
            }
          } else if (userScrolling && following.current) {
            following.current = false;
            setAway(true);
          }
          if (restored.current) rememberScroll(node);
        }}
      >
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <div
              ref={content}
              className="agent-transcript-content select-text"
              onContextMenuCapture={() => {
                const text = window.getSelection()?.toString() ?? "";
                selectedText.current = text;
                setHasSelection(text.length > 0);
              }}
            >
              {session.subagent && !session.subagent.promoted && (
                <div className="mb-2 flex flex-wrap items-center gap-2 rounded-md border border-border/70 bg-muted/40 px-3 py-1.5 text-xs">
                  <span className="text-muted-foreground">
                    {t("Subagent of")} · <strong className="text-foreground">{parentTitle}</strong>
                  </span>
                  <div className="ml-auto flex items-center gap-1.5">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      className="h-6 px-2 text-[11px]"
                      onClick={() => {
                        void useAgentStore
                          .getState()
                          .select(session.subagent!.originParentSessionId)
                          .catch((err) => useAgentStore.getState().report(err));
                      }}
                    >
                      {t("Back to parent")}
                    </Button>
                    {!session.readOnly && (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        className="h-6 px-2 text-[11px]"
                        onClick={() => {
                          void useAgentStore
                            .getState()
                            .promoteSubagent(session.id)
                            .catch((err) => useAgentStore.getState().report(err));
                        }}
                      >
                        {session.subagent.adopted
                          ? t("Detach to top-level")
                          : t("Promote to top-level")}
                      </Button>
                    )}
                  </div>
                </div>
              )}
              {session.historyOffset > 0 && (
                <Button
                  variant="ghost"
                  className="mx-auto block text-xs"
                  onClick={() =>
                    void useAgentStore
                      .getState()
                      .command(
                        HOST_OPS.sessionHistory,
                        { before: session.historyOffset },
                        session.id,
                      )
                      .catch((error) => useAgentStore.getState().report(error))
                  }
                >
                  加载更早的原生历史
                </Button>
              )}
              {session.truncated && (
                <p className="agent-notice">
                  为保持阅读流畅，较早内容已从实时视图释放；原生历史保留。
                </p>
              )}
              {!session.messages.length && !running && !footer && (
                <div className="agent-empty">
                  <h3>从一个任务开始</h3>
                  <p>
                    {emptyHint ??
                      (session.readOnly
                        ? "这份原生历史当前以只读方式打开。"
                        : "在下方输入任务。模型、权限和会话由当前代理管理。")}
                  </p>
                </div>
              )}
              {!session.historyAvailable &&
                session.imported &&
                session.capabilities.providerConfigMode !== "pi" &&
                !session.readOnly && (
                  <p className="agent-notice">
                    历史展示由代理的会话恢复结果提供。
                  </p>
                )}
              {blocks.length > 0 && (
                <div
                  ref={virtualListRef}
                  style={{
                    height: `${virtualizer.getTotalSize()}px`,
                    width: "100%",
                    position: "relative",
                  }}
                >
                  {virtualRows.map((vRow) => {
                    const block = blocks[vRow.index];
                    if (!block) return null;
                    const previous = blocks[vRow.index - 1];
                    const footer = block.kind === "process"
                      ? (!block.finalMessageId ? block : undefined)
                      : previous?.kind === "process" && previous.finalMessageId === block.id
                        ? previous : undefined;
                    return (
                      <div
                        key={vRow.key}
                        data-index={vRow.index}
                        data-agent-virtual-row=""
                        ref={virtualizer.measureElement}
                        style={{
                          position: "absolute",
                          top: 0,
                          left: 0,
                          width: "100%",
                          transform: `translateY(${vRow.start}px)`,
                        }}
                      >
                        {block.kind === "process" ? (
                          <TurnProcessView
                            block={block}
                            sessionId={session.id}
                            now={now}
                            searchQuery={query}
                            onOpenDiff={onOpenDiff}
                          />
                        ) : (
                          <div
                            data-agent-message-id={block.message.id}
                            className={
                              query &&
                              block.message.text.toLowerCase().includes(query)
                                ? "agent-search-hit"
                                : undefined
                            }
                          >
                            <Message
                              message={block.message}
                              sessionId={session.id}
                              hideThinking={block.hideThinking}
                              canFork={
                                canForkMessage &&
                                block.message.role === "assistant" &&
                                block.message.status !== "streaming" &&
                                block.message.status !== "running" &&
                                block.message.status !== "pending"
                              }
                              canEdit={
                                !session.readOnly &&
                                !running &&
                                !isEditingLast &&
                                block.message.role === "user" &&
                                block.message.id === lastUserMessageId
                              }
                              voicePlaybackEnabled={voicePlaybackEnabled}
                              onFork={onFork}
                              onEditToComposer={handleEditToComposer}
                              onOpenDiff={onOpenDiff}
                              onOpenFile={openPath}
                              sessionReadOnly={session.readOnly}
                              sessionBusy={turnRunning}
                            />
                          </div>
                        )}
                        {footer && !footer.running && footer.fileChanges.length > 0 && (
                          <TurnFileChangesBar
                            changes={footer.fileChanges}
                            cwd={cwd}
                            mobile={mobile}
                            onOpenFile={openPath}
                            onOpenDiff={onOpenDiff}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              <TurnFileChangesBar
                changes={fallbackTurnChanges}
                cwd={cwd}
                mobile={mobile}
                onOpenFile={openPath}
                onOpenDiff={onOpenDiff}
              />
              {session.pendingRequests.map((request) => (
                <StructuredRequestCard
                  key={request.id}
                  request={request}
                  session={session}
                />
              ))}
              {session.state === "starting" && (
                <div className="agent-activity">
                  <span className="agent-state-dot is-working" />
                  {statusLabel(session.state)}
                </div>
              )}
              {footer}
            </div>
          </ContextMenuTrigger>
          <ContextMenuContent
            onCloseAutoFocus={(event) => event.preventDefault()}
          >
            <ContextMenuItem
              disabled={!hasSelection}
              onSelect={() => {
                const text = selectedText.current;
                if (!text) return;
                void writeClipboardText(text).catch((error) => {
                  toast.error(`复制失败：${String(error)}`);
                });
              }}
            >
              复制<ContextMenuShortcut>Ctrl+C</ContextMenuShortcut>
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      </section>
      {!compact && userTurns.length >= 4 && (
        <nav
          ref={navRef}
          className="agent-conv-nav"
          aria-label="对话回合快速跳转"
        >
          {userTurns.map((turn) => {
            const active = turn.id === activeTurnId;
            return (
              <Tooltip key={turn.id}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    data-turn-nav-id={turn.id}
                    className={active ? "is-active" : undefined}
                    aria-label={`跳转到第 ${turn.index} 轮`}
                    aria-current={active ? "location" : undefined}
                    onClick={() => jumpToTurn(turn.id)}
                  >
                    {turn.index}
                  </button>
                </TooltipTrigger>
                <TooltipContent
                  side="right"
                  sideOffset={8}
                  className="pointer-events-none max-w-72 flex-col items-start gap-1 overflow-hidden text-[11px] leading-relaxed"
                >
                  <div className="line-clamp-3 w-full break-all">
                    <span className="mr-1.5 font-mono text-muted-foreground">
                      #{turn.index}
                    </span>
                    {turn.label}
                  </div>
                  {turn.time && (
                    <div className="font-mono text-[10px] text-muted-foreground/85">
                      {turn.time}
                    </div>
                  )}
                </TooltipContent>
              </Tooltip>
            );
          })}
        </nav>
      )}
      {away && (
        <Button
          className="agent-jump"
          variant="secondary"
          size="sm"
          onClick={bottom}
        >
          回到最新 ↓
        </Button>
      )}
      {onQuote && (
        <TranscriptSelectionBar
          containerRef={content}
          canSideAsk={Boolean(
            onSideAsk && session.capabilities.supportsFork && !session.readOnly,
          )}
          onQuote={onQuote}
          onSideAsk={onSideAsk ?? (() => {})}
        />
      )}
      <Dialog
        open={!!file}
        onOpenChange={(open) => {
          if (!open) setFile(null);
        }}
      >
        <DialogContent className="max-w-3xl">
          <DialogTitle data-dialog-drag-handle="" className="break-all text-xs">
            {file?.path}
          </DialogTitle>
          <DialogDescription className="text-[11px]">
            只读预览（最多 2000 行）
          </DialogDescription>
          <pre className="reader-scrollbar max-h-[65vh] overflow-auto whitespace-pre-wrap text-xs">
            {file?.content}
          </pre>
        </DialogContent>
      </Dialog>
    </div>
  );
}

