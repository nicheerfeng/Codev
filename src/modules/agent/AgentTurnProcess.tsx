import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import File01Icon from "@hugeicons/core-free-icons/File01Icon";
import PencilEdit01Icon from "@hugeicons/core-free-icons/PencilEdit01Icon";
import { AgentMarkdown } from "./AgentMarkdown";
import { Message } from "./AgentTranscriptMessage";
import { PlanCard } from "./PlanAndRequest";
import { SubagentInvocationCard } from "./SubagentInvocationCard";
import { parseSubagentRun } from "./subagentParser";
import { describeToolCall } from "./toolFormat";
import type { TurnProcessBlock, TurnStep } from "./turnTimeline";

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
          <AgentMarkdown isAnimating={step.streaming} withImages>
            {step.text}
          </AgentMarkdown>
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
        <AgentMarkdown isAnimating={step.message.streaming} withImages>
          {step.text}
        </AgentMarkdown>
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

