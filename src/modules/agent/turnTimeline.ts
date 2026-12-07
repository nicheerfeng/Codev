import type { VcsTurnDiffSummary } from "@/modules/vcs/types";
import { splitInlineThinking } from "./inlineThinking";
import {
  agentPathKey,
  collectTurnFileChanges,
  describeToolCall,
  normalizeAgentPath,
  summarizeProcessBlock,
  type ToolCategory,
  type TurnFileChange,
} from "./toolFormat";
import type { AgentMessage } from "./types";

export type LiveTickerLine = {
  id: string;
  status: "running" | "done" | "error";
  verb: string;
  text: string;
};

export type TurnStep =
  | {
      kind: "thinking";
      id: string;
      text: string;
      streaming: boolean;
      createdAt?: number;
    }
  | {
      kind: "narrative";
      id: string;
      message: AgentMessage;
      text: string;
    }
  | {
      kind: "explore";
      id: string;
      messages: AgentMessage[];
    }
  | {
      kind: "tool";
      id: string;
      message: AgentMessage;
      recoveredAfterFailure?: boolean;
    }
  | {
      kind: "plan";
      id: string;
      message: AgentMessage;
    }
  | {
      kind: "notice";
      id: string;
      message: AgentMessage;
    };

export type TurnProcessBlock = {
  id: string;
  kind: "process";
  steps: TurnStep[];
  tickerItems: LiveTickerLine[];
  rawMessages: AgentMessage[];
  running: boolean;
  statusTitle: string;
  summaryText: string;
  stepCount: number;
  toolCount: number;
  startedAt?: number;
  finishedAt?: number;
  fileChanges: TurnFileChange[];
  finalMessageId?: string;
};

export type TranscriptBlock =
  | {
      id: string;
      kind: "message";
      message: AgentMessage;
      hideThinking?: boolean;
    }
  | TurnProcessBlock;

function hasVisibleText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /[^\s\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\uFFFD]/u.test(value)
  );
}

function singleLinePreview(text: string, max = 110): string {
  const clean = text.replace(/\s+/gu, " ").trim();
  if (!clean) return "";
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function isTool(message: AgentMessage): boolean {
  return message.kind === "toolCall" || message.kind === "toolResult";
}

function isVisibleMessage(message: AgentMessage): boolean {
  if (isTool(message) || message.kind === "plan" || message.kind === "notice") {
    return true;
  }
  if (message.role === "user") return true;
  const resolved = splitInlineThinking(
    message.text,
    message.thinking,
    message.streaming,
  );
  return (
    hasVisibleText(resolved.text) ||
    hasVisibleText(resolved.thinking) ||
    Boolean(message.images?.length)
  );
}

export function isActiveToolMessage(message: AgentMessage): boolean {
  return (
    isTool(message) &&
    (message.status === "running" ||
      message.status === "pending" ||
      message.status === "in_progress")
  );
}

function toolTickerStatus(message: AgentMessage): LiveTickerLine["status"] {
  const desc = describeToolCall(message);
  if (desc.isGrepEmpty) return "done";
  if (
    message.isError ||
    message.status === "error" ||
    message.status === "failed"
  ) {
    return "error";
  }
  if (isActiveToolMessage(message)) {
    return "running";
  }
  return "done";
}

function activeVerbForCategory(category: ToolCategory): string {
  switch (category) {
    case "read":
      return "正在读取";
    case "search":
      return "正在搜索";
    case "list":
      return "正在浏览目录";
    case "edit":
      return "正在修改";
    case "write":
      return "正在写入";
    case "command":
      return "正在运行命令";
    case "web":
      return "正在检索网络";
    case "subagent":
      return "子代理运行中";
    default:
      return "正在执行";
  }
}

function buildStepsAndTicker(
  processEntries: Array<
    | { kind: "raw"; message: AgentMessage }
    | { kind: "thinkingOnly"; message: AgentMessage; thinking: string }
  >,
): {
  steps: TurnStep[];
  tickerItems: LiveTickerLine[];
  rawMessages: AgentMessage[];
  toolCount: number;
  liveStepTitle: string;
  unresolvedErrorCount: number;
} {
  const steps: TurnStep[] = [];
  const tickerItems: LiveTickerLine[] = [];
  const rawMessages: AgentMessage[] = [];
  const failedCats = new Set<ToolCategory>();
  const failedNoticeIds = new Set<string>();
  let toolCount = 0;

  for (const entry of processEntries) {
    if (entry.kind === "thinkingOnly") {
      const m = entry.message;
      rawMessages.push(m);
      if (hasVisibleText(entry.thinking)) {
        const preview = singleLinePreview(entry.thinking, 110);
        steps.push({
          kind: "thinking",
          id: `think:${m.id}`,
          text: entry.thinking,
          streaming: m.streaming,
          createdAt: m.createdAt,
        });
        tickerItems.push({
          id: `think:${m.id}`,
          status: m.streaming ? "running" : "done",
          verb: "思考",
          text: preview,
        });
      }
      continue;
    }

    const m = entry.message;
    rawMessages.push(m);

    if (m.kind === "plan") {
      steps.push({ kind: "plan", id: `plan:${m.id}`, message: m });
      tickerItems.push({
        id: `plan:${m.id}`,
        status: "done",
        verb: "计划",
        text: "更新执行步骤",
      });
      continue;
    }

    if (m.kind === "notice") {
      steps.push({ kind: "notice", id: `notice:${m.id}`, message: m });
      if (m.isError) failedNoticeIds.add(m.id);
      const preview = singleLinePreview(m.text, 90);
      if (preview) {
        tickerItems.push({
          id: `notice:${m.id}`,
          status: m.isError ? "error" : "done",
          verb: "提示",
          text: preview,
        });
      }
      continue;
    }

    if (isTool(m)) {
      if (m.kind === "toolCall") toolCount += 1;
      const desc = describeToolCall(m);
      const isExplore =
        m.kind === "toolCall" &&
        (desc.category === "read" ||
          desc.category === "search" ||
          desc.category === "list");
      const status = toolTickerStatus(m);

      tickerItems.push({
        id: `tick:${m.id}`,
        status,
        verb: desc.badge,
        text: desc.target || desc.title,
      });

      const failed = status === "error";
      const succeeded = m.status === "completed";
      let recoveredAfterFailure = false;
      if (succeeded && failedCats.has(desc.category)) {
        recoveredAfterFailure = true;
        failedCats.delete(desc.category);
      } else if (failed) {
        failedCats.add(desc.category);
      }

      const lastStep = steps[steps.length - 1];
      if (isExplore) {
        if (lastStep?.kind === "explore") {
          lastStep.messages.push(m);
        } else {
          steps.push({
            kind: "explore",
            id: `exp:${m.id}`,
            messages: [m],
          });
        }
        continue;
      }

      steps.push({
        kind: "tool",
        id: m.id,
        message: m,
        recoveredAfterFailure,
      });
      continue;
    }

    // Intermediate assistant message (thinking + optional narrative prose)
    const resolved = splitInlineThinking(m.text, m.thinking, m.streaming);
    if (hasVisibleText(resolved.thinking)) {
      steps.push({
        kind: "thinking",
        id: `think:${m.id}`,
        text: resolved.thinking,
        streaming: m.streaming && !hasVisibleText(resolved.text),
        createdAt: m.createdAt,
      });
      tickerItems.push({
        id: `think:${m.id}`,
        status:
          m.streaming && !hasVisibleText(resolved.text) ? "running" : "done",
        verb: "思考",
        text: singleLinePreview(resolved.thinking, 110),
      });
    }
    if (hasVisibleText(resolved.text)) {
      steps.push({
        kind: "narrative",
        id: `narr:${m.id}`,
        message: m,
        text: resolved.text,
      });
      tickerItems.push({
        id: `narr:${m.id}`,
        status: m.streaming ? "running" : "done",
        verb: "说明",
        text: singleLinePreview(resolved.text, 110),
      });
    }
  }

  let liveStepTitle = "处理中";
  const runningTool = [...rawMessages].reverse().find(isActiveToolMessage);
  if (runningTool) {
    liveStepTitle = activeVerbForCategory(
      describeToolCall(runningTool).category,
    );
  } else {
    const latestTick = tickerItems[tickerItems.length - 1];
    if (latestTick?.verb === "思考") liveStepTitle = "正在思考";
    else if (latestTick?.verb === "说明") liveStepTitle = "正在组织输出";
  }

  return {
    steps,
    tickerItems,
    rawMessages,
    toolCount,
    liveStepTitle,
    unresolvedErrorCount: failedCats.size + failedNoticeIds.size,
  };
}

export function mergeTurnGitChanges(
  toolChanges: TurnFileChange[],
  turnGit?: VcsTurnDiffSummary | null,
  cwd = "",
): TurnFileChange[] {
  if (!turnGit?.changedFiles?.length) return toolChanges;
  const byKey = new Map<string, TurnFileChange>();
  for (const item of toolChanges) {
    byKey.set(agentPathKey(item.path, cwd), item);
  }
  const root = turnGit.worktreeRoot.replace(/\\/g, "/").replace(/\/+$/u, "");
  for (const gf of turnGit.changedFiles) {
    const absPath = normalizeAgentPath(
      root ? `${root}/${gf.path}` : gf.path,
      cwd,
    );
    const key = agentPathKey(absPath, cwd);
    const existing = byKey.get(key);
    const op: TurnFileChange["operation"] =
      gf.untracked || gf.status.includes("A") || gf.status.includes("?")
        ? "新增"
        : gf.status.includes("D")
          ? "删除"
          : "修改";
    const adds = gf.additions ?? 0;
    const dels = gf.deletions ?? 0;
    if (existing) {
      byKey.set(key, {
        ...existing,
        adds: adds > 0 || dels > 0 ? adds : existing.adds,
        dels: adds > 0 || dels > 0 ? dels : existing.dels,
      });
    } else {
      byKey.set(key, {
        path: absPath,
        operation: op,
        adds,
        dels,
        diffText: null,
      });
    }
  }
  return [...byKey.values()];
}

function isDeliverableAssistantMessage(message?: AgentMessage): boolean {
  if (!message || message.kind !== "message" || message.role !== "assistant") {
    return false;
  }
  if (message.streaming) return false;
  const resolved = splitInlineThinking(
    message.text,
    message.thinking,
    message.streaming,
  );
  return hasVisibleText(resolved.text) || Boolean(message.images?.length);
}

function turnAwaitingBackgroundTools(
  visible: AgentMessage[],
  isLiveTurn: boolean,
): AgentMessage[] {
  if (!isLiveTurn || visible.length < 2) return [];
  const last = visible[visible.length - 1];
  if (!isDeliverableAssistantMessage(last)) return [];
  return visible.slice(0, -1).filter(isActiveToolMessage);
}

/**
 * Returns active background tool calls when the current live turn already has
 * a non-streaming assistant reply delivered after those tools (e.g. agy waiting
 * on non-daemon background commands before closing `session/prompt`).
 */
export function findAwaitingBackgroundTools(
  messages: AgentMessage[],
  busy: boolean,
): AgentMessage[] {
  if (!busy) return [];
  const turn: AgentMessage[] = [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (!isVisibleMessage(m)) continue;
    if (m.kind === "message" && m.role === "user") break;
    turn.unshift(m);
  }
  return turnAwaitingBackgroundTools(turn, true);
}

/**
 * Turn 级信息流聚合（参考 CodexScope PiTimeline）：
 * 同一用户回合内的思考、工具调用与中间过渡说明统一收拢到一个过程流块；
 * 仅最后完成的正式答复独立展示。
 */
export function buildTranscriptBlocks(
  messages: AgentMessage[],
  running: boolean,
  cwd: string,
  turnGit?: VcsTurnDiffSummary | null,
): TranscriptBlock[] {
  const blocks: TranscriptBlock[] = [];
  let turn: AgentMessage[] = [];
  let turnStartedAt: number | undefined;

  const flushTurn = (isLiveTurn: boolean, isFinalTurn: boolean) => {
    const visible = turn.filter(isVisibleMessage);
    if (!visible.length) {
      turn = [];
      turnStartedAt = undefined;
      return;
    }

    const last = visible[visible.length - 1];
    const lastResolved =
      last?.kind === "message" && last.role === "assistant"
        ? splitInlineThinking(last.text, last.thinking, last.streaming)
        : null;
    const awaitingBackground =
      turnAwaitingBackgroundTools(visible, isLiveTurn).length > 0;
    const lastIsDeliverable =
      (!isLiveTurn || awaitingBackground) &&
      last?.kind === "message" &&
      last.role === "assistant" &&
      (hasVisibleText(lastResolved?.text) || Boolean(last.images?.length));

    const processSlice = lastIsDeliverable ? visible.slice(0, -1) : visible;
    const processEntries: Array<
      | { kind: "raw"; message: AgentMessage }
      | { kind: "thinkingOnly"; message: AgentMessage; thinking: string }
    > = processSlice.map((message) => ({ kind: "raw", message }));

    let hideFinalThinking = false;
    if (
      lastIsDeliverable &&
      lastResolved &&
      hasVisibleText(lastResolved.thinking)
    ) {
      processEntries.push({
        kind: "thinkingOnly",
        message: last,
        thinking: lastResolved.thinking,
      });
      hideFinalThinking = true;
    }

    if (processEntries.length > 0) {
      const {
        steps,
        tickerItems,
        rawMessages,
        toolCount,
        liveStepTitle,
        unresolvedErrorCount,
      } = buildStepsAndTicker(processEntries);
      const executionTimes = rawMessages
        .filter((m) => m.kind !== "notice")
        .map((m) => m.createdAt ?? 0)
        .filter((t) => t > 0);
      const times = executionTimes.length
        ? executionTimes
        : rawMessages.map((m) => m.createdAt ?? 0).filter((t) => t > 0);
      const startedAt =
        turnStartedAt ?? (times.length ? Math.min(...times) : undefined);
      const lastTime = times.length ? Math.max(...times) : undefined;
      const processLive = isLiveTurn;
      const finishedAt = processLive
        ? undefined
        : lastIsDeliverable && last.createdAt && last.createdAt > 0
          ? last.createdAt
          : lastTime;
      const toolChanges = collectTurnFileChanges(rawMessages, cwd);
      const fileChanges =
        isFinalTurn && !processLive
          ? mergeTurnGitChanges(toolChanges, turnGit, cwd)
          : toolChanges;
      const toolSummary = summarizeProcessBlock(rawMessages, false);
      const summaryParts: string[] = [];
      if (toolCount > 0) summaryParts.push(toolSummary);
      else if (steps.length > 0)
        summaryParts.push(`${steps.length} 个推理步骤`);
      if (fileChanges.length > 0) {
        summaryParts.push(`变更 ${fileChanges.length} 文件`);
      }

      blocks.push({
        id: `process:${rawMessages[0]?.id ?? steps[0]?.id ?? "turn"}`,
        kind: "process",
        steps,
        tickerItems,
        rawMessages,
        running: processLive,
        statusTitle: awaitingBackground
          ? "已回复 · 等待后台任务"
          : processLive
            ? liveStepTitle
            : unresolvedErrorCount > 0
              ? "已执行（含失败）"
              : "已完成",
        summaryText: summaryParts.join(" · ") || "执行完成",
        stepCount: Math.max(steps.length, tickerItems.length),
        toolCount,
        startedAt,
        finishedAt,
        fileChanges,
        finalMessageId: lastIsDeliverable ? last?.id : undefined,
      });
    }

    if (lastIsDeliverable && last) {
      blocks.push({
        id: last.id,
        kind: "message",
        message: last,
        hideThinking: hideFinalThinking,
      });
    }

    turn = [];
    turnStartedAt = undefined;
  };

  let lastUserTime: number | undefined;
  for (const m of messages) {
    if (!isVisibleMessage(m)) continue;
    if (m.kind === "message" && m.role === "user") {
      flushTurn(false, false);
      blocks.push({ id: m.id, kind: "message", message: m });
      turnStartedAt = m.createdAt && m.createdAt > 0 ? m.createdAt : undefined;
      lastUserTime = turnStartedAt;
    } else if (
      m.kind === "notice" &&
      (turn.length === 0 || isDeliverableAssistantMessage(turn[turn.length - 1]))
    ) {
      // 压缩等系统提示发生在轮次之外（可能隔日触发），不应拉长上一轮耗时或吞没终答。
      flushTurn(false, false);
      blocks.push({ id: m.id, kind: "message", message: m });
    } else {
      turn.push(m);
    }
  }
  flushTurn(running, true);

  // 会话运行中但尚未产生运行态过程块时，在当前末尾补齐顶部运行态占位，避免退化到底部。
  if (running && !blocks.some((b) => b.kind === "process" && b.running)) {
    blocks.push({
      id: "process:live-wait",
      kind: "process",
      steps: [],
      tickerItems: [
        {
          id: "live-wait",
          status: "running",
          verb: "准备",
          text: "等待模型开始思考或调用工具…",
        },
      ],
      rawMessages: [],
      running: true,
      statusTitle: "等待响应",
      summaryText: "建立上下文",
      stepCount: 0,
      toolCount: 0,
      startedAt: lastUserTime,
      fileChanges: [],
    });
  }

  return blocks;
}
