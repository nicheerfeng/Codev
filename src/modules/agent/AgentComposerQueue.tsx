import type { RefObject } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import ArrowUp01Icon from "@hugeicons/core-free-icons/ArrowUp01Icon";
import Delete02Icon from "@hugeicons/core-free-icons/Delete02Icon";
import PencilEdit01Icon from "@hugeicons/core-free-icons/PencilEdit01Icon";
import { HOST_OPS, type HostOperation } from "@/shared/host-rpc";
import {
  base64ImageSrc,
  EMPTY_DRAFT,
  splitUserAttachmentText,
} from "./attachments";
import {
  formatSpecialNoticePreview,
  mergeReferences,
  splitReferences,
} from "./sessionReferences";
import { useAgentStore, type Draft } from "./store";
import type { AgentImage, SessionView } from "./types";

export interface AgentComposerQueueProps {
  session: SessionView;
  busy: boolean;
  busySendMode?: "queue" | "steer";
  onBusySendModeChange?: (mode: "queue" | "steer") => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onAction: (operation: HostOperation, payload?: unknown) => Promise<unknown>;
  onUpdateDraft: (patch: Partial<Draft>) => void;
  onReport: (error: unknown) => void;
}

export function AgentComposerQueue({
  session,
  busy,
  busySendMode,
  onBusySendModeChange,
  inputRef,
  onAction,
  onUpdateDraft,
  onReport,
}: AgentComposerQueueProps) {
  if (!session.queue.length) return null;

  const supportsLiveSteer = Boolean(session.capabilities.supportsLiveSteer);

  return (
    <div className="agent-queue-card" data-testid="agent-queue-card">
      <div className="agent-queue-head">
        <span>
          {session.queuePaused ? "发送已暂停" : "待发送"} ·{" "}
          {session.queue.length}
        </span>
        <div className="agent-queue-head-actions">
          {busy && supportsLiveSteer && onBusySendModeChange && (
            <button
              type="button"
              className="agent-queue-head-btn"
              title="切换运行中默认发送方式"
              onClick={() =>
                onBusySendModeChange(
                  busySendMode === "steer" ? "queue" : "steer",
                )
              }
            >
              {busySendMode === "steer" ? "默认：插队" : "默认：排队"}
            </button>
          )}
          {!busy && (
            <button
              type="button"
              className="agent-queue-head-btn"
              onClick={() => void onAction(HOST_OPS.sessionQueueFlush)}
            >
              继续发送
            </button>
          )}
          <button
            type="button"
            className="agent-queue-head-btn"
            onClick={() => void onAction(HOST_OPS.sessionQueueClear)}
          >
            清空
          </button>
        </div>
      </div>
      {session.queue.map((item, idx) => {
        const firstImage = item.images?.[0];
        const firstImagePayload =
          firstImage?.thumbnailData || firstImage?.data;
        const steerTitle =
          busy && supportsLiveSteer
            ? "立即插入当前轮次（插队）"
            : "移到队首优先发送";
        return (
          <div
            className="agent-queue-row"
            key={item.id || `${idx}:${item.text.slice(0, 80)}`}
          >
            {firstImagePayload && firstImage?.mimeType && (
              <img
                className="agent-queue-thumb"
                src={base64ImageSrc(firstImagePayload, firstImage.mimeType)}
                alt="待发送图片"
              />
            )}
            <div className="agent-queue-text">
              {item.steer && (
                <span className="agent-queue-badge">
                  {supportsLiveSteer ? "插队" : "优先"}
                </span>
              )}
              <span>
                {item.sessionRefs?.map((r) => `@${r.title} `)}
                {(() => {
                  const parsed = splitReferences(item.text);
                  return (
                    formatSpecialNoticePreview(parsed) ||
                    parsed.text ||
                    (item.imageCount ? `图片附件 (${item.imageCount})` : "")
                  );
                })()}
              </span>
            </div>
            <div className="agent-queue-actions">
              <button
                type="button"
                title={steerTitle}
                aria-label={steerTitle}
                disabled={
                  session.state === "stopping" ||
                  Boolean(item.steer && idx === 0 && !busy)
                }
                onClick={() =>
                  void onAction(HOST_OPS.sessionQueueSteer, {
                    id: item.id,
                    index: idx,
                  })
                }
              >
                <HugeiconsIcon icon={ArrowUp01Icon} size={13} />
              </button>
              <button
                type="button"
                title="退回输入框编辑"
                aria-label="退回输入框编辑"
                onClick={() => {
                  const state = useAgentStore.getState();
                  void state
                    .command<{ text: string; images: AgentImage[] }>(
                      HOST_OPS.sessionQueueTake,
                      { id: item.id, index: idx },
                      session.id,
                    )
                    .then((entry) => {
                      const parsed = splitReferences(entry.text);
                      const { body, attachments } = splitUserAttachmentText(
                        parsed.text,
                      );
                      const current =
                        useAgentStore.getState().drafts[session.id] ??
                        EMPTY_DRAFT;
                      onUpdateDraft({
                        text: [current.text, body].filter(Boolean).join("\n"),
                        sessionRefs: mergeReferences(
                          current.sessionRefs,
                          parsed.refs,
                        ),
                        files: [...(current.files ?? []), ...attachments],
                        images: [...current.images, ...entry.images],
                      });
                      inputRef.current?.focus();
                    })
                    .catch(onReport);
                }}
              >
                <HugeiconsIcon icon={PencilEdit01Icon} size={13} />
              </button>
              <button
                type="button"
                title="删除待发送消息"
                aria-label="删除待发送消息"
                onClick={() =>
                  void onAction(HOST_OPS.sessionQueueRemove, {
                    id: item.id,
                    index: idx,
                  })
                }
              >
                <HugeiconsIcon icon={Delete02Icon} size={13} />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
