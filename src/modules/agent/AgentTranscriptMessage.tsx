import { memo, useEffect, useMemo, useState } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import ArrowTurnBackwardIcon from "@hugeicons/core-free-icons/ArrowTurnBackwardIcon";
import Copy01Icon from "@hugeicons/core-free-icons/Copy01Icon";
import File01Icon from "@hugeicons/core-free-icons/File01Icon";
import GitForkIcon from "@hugeicons/core-free-icons/GitForkIcon";
import Globe02Icon from "@hugeicons/core-free-icons/Globe02Icon";
import StopIcon from "@hugeicons/core-free-icons/StopIcon";
import Tick02Icon from "@hugeicons/core-free-icons/Tick02Icon";
import VolumeHighIcon from "@hugeicons/core-free-icons/VolumeHighIcon";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { ZoomableImage } from "@/modules/reader";
import {
  speakVoice,
  stopVoiceOutput,
  useVoiceOutput,
} from "@/modules/voice";
import { HOST_OPS } from "@/shared/host-rpc";
import { writeClipboardText } from "@/shared/ui-primitives";
import { toast } from "sonner";
import { AgentMarkdown } from "./AgentMarkdown";
import type { GenUiHostHandlers } from "./genui";
import {
  base64ImageSrc,
  createThumbnailBase64,
  splitUserAttachmentText,
} from "./attachments";
import { splitInlineThinking } from "./inlineThinking";
import { EditDiffView, PlanCard } from "./PlanAndRequest";
import { SessionReferences } from "./SessionReferenceChips";
import { mailKindLabel, splitReferences } from "./sessionReferences";
import { useAgentStore } from "./store";
import { SubagentInvocationCard } from "./SubagentInvocationCard";
import { parseSubagentRun } from "./subagentParser";
import { compactToolTitlePaths, describeToolCall } from "./toolFormat";
import type { AgentImage, AgentMessage } from "./types";

const MAX_CACHED_IMAGE_THUMBS = 120;
const sessionThumbCache = new Map<string, string>();
const sessionThumbInflight = new Map<string, Promise<string | null>>();


export function evictThumbCaches(sessionIds: string[]): void {
  if (!sessionIds.length) return;
  for (const id of sessionIds) {
    const prefix = `${id}:`;
    for (const key of sessionThumbCache.keys()) {
      if (key.startsWith(prefix)) sessionThumbCache.delete(key);
    }
    for (const key of sessionThumbInflight.keys()) {
      if (key.startsWith(prefix)) sessionThumbInflight.delete(key);
    }
  }
}

function rememberThumbCache(key: string, src: string): void {
  if (sessionThumbCache.size >= MAX_CACHED_IMAGE_THUMBS) {
    const oldest = sessionThumbCache.keys().next().value;
    if (oldest) sessionThumbCache.delete(oldest);
  }
  sessionThumbCache.set(key, src);
}

export async function fetchSessionImagePayload(
  sessionId: string,
  uri: string,
): Promise<{ data: string; mimeType: string } | null> {
  try {
    const res = await useAgentStore
      .getState()
      .command<{ data?: string; mimeType?: string }>(
        HOST_OPS.sessionImageRead,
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

export const Message = memo(function Message({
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
  onOpenFile,
  sessionReadOnly,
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
  onOpenFile?: (path: string) => void;
  sessionReadOnly?: boolean;
}) {
  const voice = useVoiceOutput();
  const genUiHost = useMemo<GenUiHostHandlers | undefined>(() => {
    if (message.role !== "assistant") return undefined;
    return {
      sessionId,
      onOpenFile,
      onToAssistant: (msg, context) => {
        if (!sessionId) {
          toast.info("当前视图无关联会话，无法发送交互指令");
          return;
        }
        const trimmed = msg.trim() || "请处理此交互操作";
        const text =
          context != null &&
          (typeof context !== "object" || Object.keys(context as object).length > 0)
            ? `${trimmed}\n\n\`\`\`json\n${JSON.stringify(context, null, 2)}\n\`\`\``
            : trimmed;
        const store = useAgentStore.getState();
        if (!sessionReadOnly && !sessionBusy) {
          void store
            .command(HOST_OPS.sessionPrompt, { text }, sessionId)
            .catch(store.report);
        } else {
          store.setDraft(sessionId, { text });
          toast.info(
            sessionReadOnly
              ? "只读会话：已将操作内容填入输入框"
              : "会话忙：已将操作内容填入输入框，完成后可发送",
          );
        }
      },
    };
  }, [message.role, sessionId, onOpenFile, sessionReadOnly, sessionBusy]);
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
  if (referenced?.mailWake) {
    const wake = referenced.mailWake;
    return (
      <div
        data-agent-message-id={message.id}
        className="my-1.5 rounded-md border border-sky-500/30 bg-sky-500/5 px-3 py-2 text-xs"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-600 dark:text-sky-400">
            邮箱提醒
          </span>
          <span className="text-[11px] text-muted-foreground">
            {wake.unread} 条未读
          </span>
        </div>
        {wake.body && (
          <p className="mt-1 whitespace-pre-wrap break-words text-[11px] text-muted-foreground">
            {wake.body}
          </p>
        )}
      </div>
    );
  }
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
  const inProgressEntry =
    message.streaming ||
    message.status === "streaming" ||
    message.status === "running" ||
    message.status === "pending";
  return (
    <article
      data-entry-id={
        canFork && message.sourceEventId && !inProgressEntry
          ? message.sourceEventId
          : undefined
      }
      className={`agent-message ${user ? "agent-user" : "agent-assistant"} ${message.status === "error" ? "agent-message-error" : ""}`}
    >
      {!hideThinking && resolved.thinking && (
        <details className="agent-thinking">
          <summary>{message.streaming ? "正在思考…" : "思考过程"}</summary>
          <div>
            <AgentMarkdown isAnimating={message.streaming} withImages>
              {resolved.thinking}
            </AgentMarkdown>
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
            <AgentMarkdown isAnimating={message.streaming} withImages genUiHost={genUiHost}>
              {resolved.text}
            </AgentMarkdown>
          )}
        </div>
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

