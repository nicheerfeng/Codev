import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Streamdown } from "streamdown";
import { writeClipboardText } from "@/shared/ui-primitives";
import { HugeiconsIcon } from "@hugeicons/react";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowTurnBackwardIcon from "@hugeicons/core-free-icons/ArrowTurnBackwardIcon";
import ArrowUp01Icon from "@hugeicons/core-free-icons/ArrowUp01Icon";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import Copy01Icon from "@hugeicons/core-free-icons/Copy01Icon";
import File01Icon from "@hugeicons/core-free-icons/File01Icon";
import GitForkIcon from "@hugeicons/core-free-icons/GitForkIcon";
import Globe02Icon from "@hugeicons/core-free-icons/Globe02Icon";
import PencilEdit01Icon from "@hugeicons/core-free-icons/PencilEdit01Icon";
import StopIcon from "@hugeicons/core-free-icons/StopIcon";
import Tick02Icon from "@hugeicons/core-free-icons/Tick02Icon";
import VolumeHighIcon from "@hugeicons/core-free-icons/VolumeHighIcon";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { MarkdownLink } from "@/modules/markdown";
import { MarkdownTable } from "@/modules/markdown";
import { ZoomableImage } from "@/modules/reader";
import {
  base64ImageSrc,
  createThumbnailBase64,
  splitUserAttachmentText,
} from "./attachments";
import {
  speakVoice,
  stopVoiceOutput,
  useVoiceOutput,
  useVoiceScopeConfig,
} from "@/modules/voice";
import { splitInlineThinking } from "./inlineThinking";
import { usePreferencesStore } from "@/modules/settings";
import type { VcsTurnDiffSummary } from "@/shared/host-rpc";
import {
  EditDiffView,
  PlanCard,
  PlanProgressStrip,
  StructuredRequestCard,
  TurnFileChangesBar,
} from "./PlanAndRequest";
import {
  collectTurnFileChanges,
  compactToolTitlePaths,
  describeToolCall,
} from "./toolFormat";
import {
  buildTranscriptBlocks,
  type TurnProcessBlock,
  type TurnStep,
} from "./turnTimeline";
import { onHostEvent } from "@/shared/host-rpc";
import { useAgentStore } from "./store";
import { SessionReferences } from "./SessionReferenceChips";
import { SubagentInvocationCard } from "./SubagentInvocationCard";
import { parseSubagentRun } from "./subagentParser";
import { useT } from "@/lib/i18n";
import {
  formatSpecialNoticePreview,
  mailKindLabel,
  splitReferences,
} from "./sessionReferences";
import {
  isBusy,
  isChatWorkspace,
  isPiHarness,
  statusLabel,
  type AgentImage,
  type AgentMessage,
  type SessionView,
} from "./types";

const markdownComponents = {
  a: MarkdownLink,
  img: ZoomableImage,
  table: MarkdownTable,
};
const STREAMDOWN_CONTROLS = {
  code: { copy: true, download: false },
  table: false,
} as const;

type ScrollMemoryEntry = {
  id: string;
  offset: number;
  following: boolean;
};

const MAX_SCROLL_MEMORY = 40;
const scrollMemory = new Map<string, ScrollMemoryEntry>();
const MAX_CACHED_IMAGE_THUMBS = 120;
const sessionThumbCache = new Map<string, string>();
const sessionThumbInflight = new Map<string, Promise<string | null>>();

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
  for (const sessionId of sessionIds) {
    scrollMemory.delete(sessionId);
    const prefix = `${sessionId}:`;
    for (const key of sessionThumbCache.keys()) {
      if (key.startsWith(prefix)) sessionThumbCache.delete(key);
    }
    for (const key of sessionThumbInflight.keys()) {
      if (key.startsWith(prefix)) sessionThumbInflight.delete(key);
    }
  }
}

onHostEvent("views.evicted", ({ sessionIds }) => {
  evictTranscriptSessionCaches(sessionIds);
});

function rememberThumbCache(key: string, src: string): void {
  if (sessionThumbCache.size >= MAX_CACHED_IMAGE_THUMBS) {
    const oldest = sessionThumbCache.keys().next().value;
    if (oldest) sessionThumbCache.delete(oldest);
  }
  sessionThumbCache.set(key, src);
}

async function fetchSessionImagePayload(
  sessionId: string,
  uri: string,
): Promise<{ data: string; mimeType: string } | null> {
  try {
    const res = await useAgentStore
      .getState()
      .command<{ data?: string; mimeType?: string }>(
        "session.image.read",
        { uri },
        sessionId,
      );
    if (!res?.data) return null;
    return { data: res.data, mimeType: res.mimeType || "image/png" };
  } catch {
    return null;
  }
}

async function resolveSessionThumbSrc(
  sessionId: string,
  uri: string,
  fallbackMime: string,
): Promise<string | null> {
  const key = `${sessionId}:${uri}`;
  const cached = sessionThumbCache.get(key);
  if (cached) return cached;
  let pending = sessionThumbInflight.get(key);
  if (!pending) {
    pending = (async () => {
      const full = await fetchSessionImagePayload(sessionId, uri);
      if (!full) return null;
      let thumbPayload = full.data;
      if (full.data.length > 160 * 1024 && typeof atob === "function") {
        try {
          const decoded = atob(full.data);
          const bytes = new Uint8Array(decoded.length);
          for (let i = 0; i < decoded.length; i += 1) {
            bytes[i] = decoded.charCodeAt(i);
          }
          const small = await createThumbnailBase64(bytes, full.mimeType);
          if (small) thumbPayload = small;
        } catch {
          // keep full data URL fallback if thumbnail conversion fails
        }
      }
      const src = base64ImageSrc(thumbPayload, full.mimeType || fallbackMime);
      rememberThumbCache(key, src);
      return src;
    })().finally(() => {
      sessionThumbInflight.delete(key);
    });
    sessionThumbInflight.set(key, pending);
  }
  return pending;
}

function AgentMessageThumbnail({
  image,
  sessionId,
  messageId,
}: {
  image: AgentImage;
  sessionId?: string;
  messageId: string;
}) {
  const inlinePayload = image.thumbnailData || image.data;
  const inlineSrc = inlinePayload
    ? base64ImageSrc(inlinePayload, image.mimeType)
    : "";
  const cacheKey = sessionId && image.uri ? `${sessionId}:${image.uri}` : "";
  const cachedSrc = cacheKey ? (sessionThumbCache.get(cacheKey) ?? null) : null;
  const [loadedSrc, setLoadedSrc] = useState<string | null>(cachedSrc);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    if (inlineSrc || !image.uri || image.unavailable || !sessionId) {
      setLoadedSrc(cachedSrc);
      return;
    }
    if (cachedSrc) {
      setLoadedSrc(cachedSrc);
      return;
    }
    let cancelled = false;
    void resolveSessionThumbSrc(sessionId, image.uri, image.mimeType).then(
      (src) => {
        if (cancelled) return;
        if (src) setLoadedSrc(src);
        else setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [
    inlineSrc,
    cachedSrc,
    image.uri,
    image.mimeType,
    image.unavailable,
    sessionId,
  ]);

  const displaySrc = inlineSrc || loadedSrc;
  const canUpgradeFromUri = Boolean(
    sessionId && image.uri && !image.unavailable,
  );
  const canUpgradeInline = Boolean(
    image.data && image.thumbnailData && image.data !== image.thumbnailData,
  );

  if (displaySrc) {
    return (
      <ZoomableImage
        src={displaySrc}
        resolveFullSrc={
          canUpgradeFromUri
            ? async () => {
                const full = await fetchSessionImagePayload(
                  sessionId!,
                  image.uri!,
                );
                return full
                  ? base64ImageSrc(full.data, full.mimeType)
                  : undefined;
              }
            : canUpgradeInline
              ? async () => base64ImageSrc(image.data, image.mimeType)
              : undefined
        }
        alt="消息附件"
        loading="lazy"
      />
    );
  }
  if (!image.unavailable && image.uri && sessionId && !failed) {
    return <span key={`${messageId}:loading-image`}>加载图片…</span>;
  }
  return <span key={`${messageId}:native-image`}>原生历史中的图片</span>;
}

function formatClockTime(ts?: number): string {
  if (!ts || ts <= 0) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function formatTurnNavTime(ts?: number, nowTs = Date.now()): string {
  const hhmm = formatClockTime(ts);
  if (!hhmm || !ts) return "";
  const d = new Date(ts);
  const now = new Date(nowTs);
  if (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    return hhmm;
  }
  const mmdd = `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  if (d.getFullYear() === now.getFullYear()) return `${mmdd} ${hhmm}`;
  return `${d.getFullYear()}-${mmdd} ${hhmm}`;
}

const Message = memo(function Message({
  message,
  sessionId,
  sessionBusy,
  canFork,
  canEdit,
  voicePlaybackEnabled,
  hideThinking,
  recoveredAfterFailure,
  onFork,
  onEditToComposer,
  onOpenDiff,
}: {
  message: AgentMessage;
  sessionId?: string;
  sessionBusy?: boolean;
  canFork?: boolean;
  canEdit?: boolean;
  voicePlaybackEnabled?: boolean;
  hideThinking?: boolean;
  recoveredAfterFailure?: boolean;
  onFork?: (entryId: string) => void;
  onEditToComposer?: (text: string) => void;
  onOpenDiff?: (path: string, diff: string) => void;
}) {
  const voice = useVoiceOutput();
  const parsedRun = useMemo(() =>
    message.kind === "toolCall" || message.kind === "toolResult" ? parseSubagentRun(message) : null,
    [message],
  );
  const isChildRun = useAgentStore((s) => Boolean(sessionId && parsedRun?.sessionId &&
    s.sessions[parsedRun.sessionId]?.subagent?.originParentSessionId === sessionId));
  const [speakingThis, setSpeakingThis] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (voice.status !== "playing" && speakingThis) {
      setSpeakingThis(false);
    }
  }, [voice.status, speakingThis]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  if (message.kind === "toolCall" || message.kind === "toolResult") {
    const desc = describeToolCall(message);
    const subagentCall = isChildRun ? parsedRun : null;
    const failed =
      !desc.isGrepEmpty &&
      (message.isError ||
        message.status === "error" ||
        message.status === "failed");
    const runningTool =
      message.status === "running" ||
      message.status === "in_progress" ||
      message.status === "pending";
    if (subagentCall) {
      return (
        <div data-agent-message-id={message.id}>
          <SubagentInvocationCard
            parsed={subagentCall}
            runningTool={runningTool}
            failed={failed}
            parentSessionId={sessionId}
          />
        </div>
      );
    }
    const statusText = desc.isGrepEmpty
      ? "无匹配"
      : runningTool
        ? "执行中"
        : failed
          ? "执行失败"
          : "已完成";
    const toneClass = desc.isGrepEmpty
      ? "is-neutral"
      : failed
        ? "is-error"
        : runningTool
          ? "is-running"
          : "is-done";
    const summaryTarget =
      desc.category === "command" && desc.commandText
        ? `${desc.badge} · ${desc.commandText}`
        : desc.target
          ? `${desc.badge} · ${desc.target}`
          : compactToolTitlePaths(desc.title);
    const fullTargetTitle =
      desc.paths[0] ??
      (message.toolName && message.toolName !== summaryTarget
        ? message.toolName
        : undefined);
    const tailLines =
      desc.category === "command" && message.text
        ? message.text.trimEnd().split(/\r?\n/u).slice(-14).join("\n")
        : message.text;

    return (
      <details
        data-agent-message-id={message.id}
        className={`agent-step-row ${toneClass}`}
      >
        <summary className="agent-step-summary" title={fullTargetTitle}>
          <HugeiconsIcon
            icon={File01Icon}
            size={13}
            className="agent-step-icon"
          />
          <span className="agent-step-status">{statusText}</span>
          <span aria-hidden="true">·</span>
          <span className="agent-step-target">{summaryTarget}</span>
          {recoveredAfterFailure && (
            <span
              className="agent-tool-recovered"
              title="先前的同类步骤失败后，在此步骤恢复"
            >
              已恢复
            </span>
          )}
        </summary>
        <div className="agent-step-body reader-scrollbar max-h-80 overflow-auto">
          {desc.commandText && (
            <pre className="agent-cmd-line">$ {desc.commandText}</pre>
          )}
          {desc.diff && (
            <EditDiffView
              diff={desc.diff}
              path={desc.paths[0]}
              onOpenDiff={onOpenDiff}
            />
          )}
          {tailLines && !desc.diff && <pre>{tailLines}</pre>}
          {(message.arguments != null || (desc.diff && message.text)) && (
            <details className="mt-1 text-[10px] text-muted-foreground">
              <summary className="cursor-pointer select-none">
                查看原始参数与输出
              </summary>
              {message.arguments != null && (
                <pre className="mt-1">
                  {typeof message.arguments === "string"
                    ? message.arguments
                    : JSON.stringify(message.arguments, null, 2)}
                </pre>
              )}
              {message.text && <pre>{message.text}</pre>}
            </details>
          )}
        </div>
      </details>
    );
  }
  if (message.kind === "plan") {
    return <PlanCard raw={message.text} />;
  }
  if (message.kind === "notice") {
    if (message.isError) {
      const firstLine = message.text.split(/\r?\n/, 1)[0] ?? message.text;
      return (
        <details className="my-1.5 rounded-md border border-red-500/25 bg-red-500/5 px-2.5 py-1.5 text-[11px] text-red-600/90 dark:text-red-400/90">
          <summary className="cursor-pointer truncate">
            本轮调用失败：{firstLine}
          </summary>
          <div className="mt-1 whitespace-pre-wrap break-words opacity-85">
            {message.text}
          </div>
        </details>
      );
    }
    return (
      <details className="agent-notice">
        <summary>{message.text}</summary>
      </details>
    );
  }
  const user = message.role === "user";
  const referenced = user ? splitReferences(message.text) : null;
  if (referenced?.mailNotice) {
    const mail = referenced.mailNotice;
    const kindLabel = mailKindLabel(mail.kind);
    return (
      <div
        data-agent-message-id={message.id}
        className="my-1.5 rounded-md border border-sky-500/30 bg-sky-500/5 px-3 py-2 text-xs"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-foreground">{mail.fromName}</span>
          <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-600 dark:text-sky-400">
            {kindLabel}
          </span>
          {mail.hop > 0 && (
            <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
              hop {mail.hop}
            </span>
          )}
        </div>
        {mail.body && (
          <p className="mt-1 line-clamp-4 whitespace-pre-wrap break-words text-[11px] text-muted-foreground">
            {mail.body}
          </p>
        )}
      </div>
    );
  }
  if (referenced?.subagentResult) {
    const res = referenced.subagentResult;
    const failedResult =
      res.outcome === "failed" || res.outcome === "budget_exceeded";
    return (
      <div
        data-agent-message-id={message.id}
        className="my-1.5 rounded-md border border-border/60 bg-muted/40 px-3 py-2 text-xs"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-foreground">{res.name}</span>
          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
            #{res.runSeq}
          </span>
          <span
            className={`rounded px-1.5 py-0.5 text-[10px] ${
              failedResult
                ? "bg-red-500/15 text-red-600 dark:text-red-400"
                : "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
            }`}
          >
            {res.outcome}
          </span>
        </div>
        {res.summary && (
          <p className="mt-1 line-clamp-3 whitespace-pre-wrap break-words text-[11px] text-muted-foreground">
            {res.summary}
          </p>
        )}
      </div>
    );
  }
  const userParsed = referenced ? splitUserAttachmentText(referenced.text) : null;
  const resolved = user
    ? { thinking: message.thinking, text: userParsed?.body ?? message.text }
    : splitInlineThinking(message.text, message.thinking, message.streaming);
  const clock = formatClockTime(message.createdAt);
  const activelyStreaming = !user && message.streaming && Boolean(sessionBusy);
  const isPlaying = speakingThis && voice.status === "playing";
  const imageList = !!message.images?.length && (
    <div className="agent-message-images">
      {message.images.map((image, idx) => (
        <AgentMessageThumbnail
          key={
            image.id ??
            image.uri ??
            `${image.mimeType}:${(image.thumbnailData || image.data || String(idx)).slice(-32)}`
          }
          image={image}
          sessionId={sessionId}
          messageId={message.id}
        />
      ))}
    </div>
  );
  return (
    <article
      className={`agent-message ${user ? "agent-user" : "agent-assistant"} ${message.status === "error" ? "agent-message-error" : ""}`}
    >
      {!hideThinking && resolved.thinking && (
        <details className="agent-thinking">
          <summary>{message.streaming ? "正在思考…" : "思考过程"}</summary>
          <div>
            <Streamdown
              isAnimating={message.streaming}
              controls={STREAMDOWN_CONTROLS}
              components={markdownComponents}
            >
              {resolved.thinking}
            </Streamdown>
          </div>
        </details>
      )}
      {user && imageList}
      {user && referenced?.cronNotice && (
        <span className="mb-1 inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-600 dark:text-amber-400">
          定时任务 · {referenced.cronNotice.title || referenced.cronNotice.id}
        </span>
      )}
      {!!referenced?.refs.length && <SessionReferences items={referenced.refs} />}
      {resolved.text && (
        <div className={user ? "agent-user-bubble" : "agent-markdown"}>
          {user ? (
            resolved.text
          ) : (
            <Streamdown
              isAnimating={message.streaming}
              controls={STREAMDOWN_CONTROLS}
              components={markdownComponents}
            >
              {resolved.text}
            </Streamdown>
          )}
        </div>
      )}
      {user && referenced?.runSeq != null && (
        <span className="mt-0.5 text-[10px] font-mono text-muted-foreground/75">
          #{referenced.runSeq}
        </span>
      )}
      {(!!userParsed?.attachments.length || !!referenced?.browser) && (
        <div className="agent-file-chips mt-1 justify-end">
          {referenced?.browser && (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="agent-draft-file-chip cursor-default">
                  <HugeiconsIcon
                    icon={Globe02Icon}
                    size={12}
                    className="shrink-0 text-teal-500"
                  />
                  <span className="agent-file-chip-kind">浏览器</span>
                  <span>已授权本轮操作</span>
                </span>
              </TooltipTrigger>
              <TooltipContent
                side="bottom"
                align="end"
                className="block max-w-md whitespace-pre-wrap break-words text-left leading-relaxed"
              >
                <div className="mb-1.5 font-medium">已随本轮注入浏览器协作指引</div>
                <div className="text-[11px] opacity-85">{referenced.browser}</div>
              </TooltipContent>
            </Tooltip>
          )}
          {userParsed?.attachments.map((att) => (
            <span
              key={att.path}
              title={att.path}
              className="agent-draft-file-chip"
            >
              <span className="agent-file-chip-kind">
                {att.kind === "dir" ? "目录" : "文件"}
              </span>
              <span className="max-w-48 truncate">{att.name}</span>
            </span>
          ))}
        </div>
      )}
      {user && message.rawKind === "pending_steer" && (
        <span className="text-[11px] text-muted-foreground">
          {message.status === "queued" ? "已插队 · 等待接收" : "插队中…"}
        </span>
      )}
      {!user && imageList}
      {!activelyStreaming && (resolved.text || clock) && (
        <div className="agent-message-actions">
          {clock && <span className="agent-msg-time">{clock}</span>}
          {resolved.text && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              title={copied ? "已复制" : "复制消息"}
              aria-label={copied ? "已复制" : "复制消息"}
              onClick={() => {
                void writeClipboardText(resolved.text)
                  .then(() => {
                    setCopied(true);
                  })
                  .catch((error) => useAgentStore.getState().report(error));
              }}
            >
              <HugeiconsIcon
                icon={copied ? Tick02Icon : Copy01Icon}
                size={13}
                className={copied ? "text-emerald-500" : undefined}
              />
            </Button>
          )}
          {!user && voicePlaybackEnabled && resolved.text && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              title={isPlaying ? "停止朗读" : "朗读消息"}
              aria-label={isPlaying ? "停止朗读" : "朗读消息"}
              onClick={() => {
                if (isPlaying) {
                  stopVoiceOutput();
                  setSpeakingThis(false);
                } else {
                  setSpeakingThis(true);
                  void speakVoice(resolved.text);
                }
              }}
            >
              <HugeiconsIcon
                icon={isPlaying ? StopIcon : VolumeHighIcon}
                size={13}
              />
            </Button>
          )}
          {user &&
            canEdit &&
            (resolved.text || message.images?.length) &&
            onEditToComposer && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                title="撤回上一条消息并放入输入框重新编辑"
                aria-label="编辑上一条消息"
                onClick={() => onEditToComposer(resolved.text)}
              >
                <HugeiconsIcon icon={ArrowTurnBackwardIcon} size={13} />
              </Button>
            )}
          {canFork &&
            message.sourceEventId &&
            onFork &&
            (() => {
              const entryId = message.sourceEventId;
              return (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  title="从此消息分叉为新会话"
                  aria-label="从此消息分叉为新会话"
                  onClick={() => onFork(entryId)}
                >
                  <HugeiconsIcon icon={GitForkIcon} size={13} />
                </Button>
              );
            })()}
        </div>
      )}
    </article>
  );
});

function formatElapsed(milliseconds: number) {
  const total = Math.max(0, Math.floor(milliseconds / 1000));
  const minutes = Math.floor(total / 60);
  return minutes ? `${minutes}分${total % 60}秒` : `${total}秒`;
}

function renderTurnStep(
  step: TurnStep,
  sessionId: string,
  onOpenDiff?: (path: string, diff: string) => void,
) {
  if (step.kind === "thinking") {
    const preview = step.text.replace(/\s+/gu, " ").trim();
    const short = preview.length > 140 ? `${preview.slice(0, 140)}…` : preview;
    return (
      <details key={step.id} className="agent-step-row">
        <summary className="agent-step-summary">
          <HugeiconsIcon
            icon={PencilEdit01Icon}
            size={13}
            className="agent-step-icon"
          />
          <span className="agent-step-status">
            {step.streaming ? "思考中" : "已思考"}
          </span>
          <span aria-hidden="true">·</span>
          <span className="agent-step-target">{short || "等待思考内容"}</span>
        </summary>
        <div className="agent-step-body agent-markdown">
          <Streamdown
            isAnimating={step.streaming}
            controls={STREAMDOWN_CONTROLS}
            components={markdownComponents}
          >
            {step.text}
          </Streamdown>
        </div>
      </details>
    );
  }
  if (step.kind === "narrative") {
    return (
      <div
        key={step.id}
        data-agent-message-id={step.message.id}
        className="agent-step-narrative agent-markdown"
      >
        <Streamdown
          isAnimating={step.message.streaming}
          controls={STREAMDOWN_CONTROLS}
          components={markdownComponents}
        >
          {step.text}
        </Streamdown>
      </div>
    );
  }
  if (step.kind === "plan") {
    return (
      <div key={step.id} data-agent-message-id={step.message.id}>
        <PlanCard raw={step.message.text} />
      </div>
    );
  }
  if (step.kind === "notice") {
    return (
      <div key={step.id} data-agent-message-id={step.message.id}>
        <Message message={step.message} sessionId={sessionId} />
      </div>
    );
  }
  if (step.kind === "explore") {
    if (step.messages.length === 1) {
      return (
        <Message
          key={step.messages[0].id}
          message={step.messages[0]}
          sessionId={sessionId}
          onOpenDiff={onOpenDiff}
        />
      );
    }
    const sampleTargets = step.messages
      .map((m) => describeToolCall(m).target)
      .filter(Boolean);
    const uniqueTargets = [...new Set(sampleTargets)];
    const preview =
      uniqueTargets.length > 0
        ? uniqueTargets.slice(0, 2).join("、") +
          (uniqueTargets.length > 2 ? " 等" : "")
        : `${step.messages.length} 个文件或检索`;
    const allRunning = step.messages.some(
      (m) =>
        m.status === "running" ||
        m.status === "in_progress" ||
        m.status === "pending",
    );
    return (
      <details key={step.id} className="agent-step-row agent-explore-sub">
        <summary className="agent-step-summary">
          <HugeiconsIcon
            icon={File01Icon}
            size={13}
            className="agent-step-icon"
          />
          <span className="agent-step-status">
            {allRunning ? "正在探索" : "已探索"}
          </span>
          <span aria-hidden="true">·</span>
          <span className="agent-step-target">
            {step.messages.length} 项 · {preview}
          </span>
        </summary>
        <div className="agent-explore-sublist">
          {step.messages.map((m) => (
            <Message
              key={m.id}
              message={m}
              sessionId={sessionId}
              onOpenDiff={onOpenDiff}
            />
          ))}
        </div>
      </details>
    );
  }
  return (
    <Message
      key={step.id}
      message={step.message}
      sessionId={sessionId}
      recoveredAfterFailure={step.recoveredAfterFailure}
      onOpenDiff={onOpenDiff}
    />
  );
}

export function TurnProcessView({
  block,
  sessionId,
  now,
  searchQuery,
  onOpenDiff,
}: {
  block: TurnProcessBlock;
  sessionId: string;
  now: number;
  searchQuery?: string;
  onOpenDiff?: (
    path: string,
    diff: string,
    options?: { activate?: boolean },
  ) => void;
}) {
  const [open, setOpen] = useState(false);

  const searchMatched = useMemo(() => {
    const q = searchQuery?.trim().toLowerCase();
    if (!q) return false;
    return block.rawMessages.some((m) => {
      const argsText =
        m.arguments == null
          ? ""
          : typeof m.arguments === "string"
            ? m.arguments
            : JSON.stringify(m.arguments);
      return `${m.text} ${m.thinking} ${m.toolName} ${argsText}`
        .toLowerCase()
        .includes(q);
    });
  }, [block.rawMessages, searchQuery]);

  useEffect(() => {
    if (searchMatched) setOpen(true);
  }, [searchMatched]);

  const elapsedMs = !block.startedAt
    ? 0
    : block.running
      ? Math.max(0, now - block.startedAt)
      : block.finishedAt && block.finishedAt > block.startedAt
        ? block.finishedAt - block.startedAt
        : 0;
  const elapsed = !block.startedAt
    ? ""
    : block.running
      ? `用时 ${formatElapsed(elapsedMs)}`
      : elapsedMs >= 1000
        ? `用时 ${formatElapsed(elapsedMs)}`
        : block.finishedAt && block.finishedAt > block.startedAt
          ? "用时 <1秒"
          : "";

  const tickerWindow = useRef<HTMLDivElement>(null);
  const tickerFollowing = useRef(true);
  const visibleTicker = block.tickerItems;
  useLayoutEffect(() => {
    const node = tickerWindow.current;
    if (!node || !block.running || open || !tickerFollowing.current) return;
    node.scrollTop = node.scrollHeight;
  }, [block.running, open, visibleTicker]);
  const stepSummary =
    block.stepCount > 0
      ? `${block.stepCount} 个步骤${block.toolCount > 0 ? ` · ${block.toolCount} 次工具调用` : ""}`
      : block.running
        ? ""
        : "思考过程";
  const metaText = [stepSummary, elapsed].filter(Boolean).join(" · ");

  return (
    <div className={`agent-turn-process ${block.running ? "is-live" : ""}`}>
      <details
        className="agent-process"
        open={open}
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary
          className="agent-turn-summary"
          title={
            !block.running && block.summaryText ? block.summaryText : undefined
          }
        >
          <span className="agent-turn-chevron" aria-hidden="true">
            ▸
          </span>
          {block.running && <span className="agent-state-dot is-working" />}
          <span
            className={`agent-process-title ${block.running ? "is-live" : ""}`}
          >
            {block.statusTitle}
          </span>
          {metaText && <span className="agent-process-meta">{metaText}</span>}
        </summary>

        {open && (
          <div className="agent-turn-timeline">
            {block.steps.length ? (
              block.steps.map((step) =>
                renderTurnStep(step, sessionId, onOpenDiff),
              )
            ) : (
              <div className="agent-step-narrative">等待首条步骤返回…</div>
            )}
          </div>
        )}
      </details>

      {block.running && !open && visibleTicker.length > 0 && (
        <div className="agent-ticker-shell">
          <div
            ref={tickerWindow}
            className="agent-ticker-window reader-scrollbar"
            role="log"
            aria-label="当前执行步骤"
            onWheel={(event) => {
              if (event.deltaY < 0) tickerFollowing.current = false;
              const node = event.currentTarget;
              if (node.scrollHeight > node.clientHeight) {
                event.stopPropagation();
              }
            }}
            onScroll={(event) => {
              const node = event.currentTarget;
              tickerFollowing.current =
                node.scrollHeight - node.clientHeight - node.scrollTop < 12;
            }}
          >
            {visibleTicker.map((item, idx) => {
              const isCurrent = idx === visibleTicker.length - 1;
              const statusWord =
                item.status === "running"
                  ? item.verb === "思考"
                    ? "思考中"
                    : "执行中"
                  : item.status === "error"
                    ? "执行失败"
                    : item.verb === "思考"
                      ? "已思考"
                      : "已完成";
              return (
                <div
                  key={item.id}
                  className={`agent-ticker-row is-${item.status} ${isCurrent ? "is-current" : "is-past"}`}
                >
                  <HugeiconsIcon
                    icon={item.verb === "思考" ? PencilEdit01Icon : File01Icon}
                    size={12}
                    className="agent-step-icon"
                  />
                  <span className="agent-ticker-status">{statusWord}</span>
                  <span aria-hidden="true">·</span>
                  <span className="agent-ticker-text">
                    {item.verb === "思考" || item.verb === "说明"
                      ? item.text
                      : `${item.verb} · ${item.text}`}
                  </span>
                </div>
              );
            })}
          </div>
          {block.tickerItems.length > 3 && (
            <button
              type="button"
              className="agent-ticker-expand"
              onClick={() => setOpen(true)}
            >
              展开全部 {block.tickerItems.length} 步
            </button>
          )}
        </div>
      )}
      {!open &&
        (() => {
          const seen = new Set<string>();
          return block.rawMessages.map((m) => {
              if (m.kind !== "toolCall" && m.kind !== "toolResult") return null;
              const parsed = parseSubagentRun(m);
              if (!parsed?.sessionId || !sessionId) return null;
              const key = `${parsed.sessionId}:${parsed.runSeq}`;
              if (seen.has(key)) return null;
              seen.add(key);
              return (
                <SubagentInvocationCard
                  key={`pinned-${key}`}
                  parsed={parsed}
                  parentSessionId={sessionId}
                  runningTool={
                    m.status === "running" ||
                    m.status === "in_progress" ||
                    m.status === "pending"
                  }
                  failed={
                    m.isError || m.status === "error" || m.status === "failed"
                  }
                />
              );
            });
        })()}

    </div>
  );
}

export function AgentTranscript({
  session,
  onOpenFile,
  onOpenDiff,
  onFork,
  searchOpen,
  onCloseSearch,
}: {
  session: SessionView;
  onOpenFile?: (path: string) => void;
  onOpenDiff?: (
    path: string,
    diff: string,
    options?: { activate?: boolean },
  ) => void;
  onFork?: (entryId: string) => void;
  searchOpen: boolean;
  onCloseSearch: () => void;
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
        : (block?.message.id ?? index);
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
        "session.file.read",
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
  const voiceScope = useVoiceScopeConfig();
  const voicePlaybackEnabled = !!(
    voiceScope?.enabled && voiceScope?.tts?.enabled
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
      if (idx >= 0) {
        useAgentStore.setState((state) => {
          const target = state.views[session.id];
          if (!target) return state;
          return {
            views: {
              ...state.views,
              [session.id]: {
                ...target,
                messages: target.messages.slice(0, idx),
              },
            },
          };
        });
      }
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
    <div className="agent-transcript-wrap">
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
                        "session.history",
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
              {!session.messages.length && !running && (
                <div className="agent-empty">
                  <h3>从一个任务开始</h3>
                  <p>
                    {session.readOnly
                      ? "这份原生历史当前以只读方式打开。"
                      : "在下方输入任务。模型、权限和会话由当前代理管理。"}
                  </p>
                </div>
              )}
              {!session.historyAvailable &&
                session.imported &&
                !isPiHarness(session.harnessId) &&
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
      {userTurns.length >= 4 && (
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
      <Dialog
        open={!!file}
        onOpenChange={(open) => {
          if (!open) setFile(null);
        }}
      >
        <DialogContent className="max-w-3xl">
          <DialogTitle className="break-all text-xs">{file?.path}</DialogTitle>
          <DialogDescription>
            绑定工作区内的只读文件预览，最多显示 2000 行。
          </DialogDescription>
          <pre className="reader-scrollbar max-h-[65vh] overflow-auto whitespace-pre-wrap text-xs">
            {file?.content}
          </pre>
        </DialogContent>
      </Dialog>
    </div>
  );
}
