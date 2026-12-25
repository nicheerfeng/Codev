import { toast } from "sonner";
import type { StoreApi } from "zustand";
import { HOST_OPS, isBusy, type SessionSummary } from "@/shared/host-rpc";
import { playAgentSoundIfEnabled } from "../reminders/sound";
import { clearUnreadIds, markUnreadTask } from "../reminders/unreadTasks";
import { isSessionVisibleOnDesktop } from "../reminders/visibility";
import type { AgentNoticeLevel, AgentState } from "./types";

export function notifyAgent(message: string, level: AgentNoticeLevel = "info") {
  const text = message.trim();
  if (!text) return;
  if (level === "info") {
    toast.info(text, { duration: 3000 });
  } else if (level === "warning") {
    toast.warning(text, { duration: 4000 });
  } else {
    toast.error(text, { duration: 5000 });
  }
}

export function classifyAgentNotice(text: string): AgentNoticeLevel {
  if (
    /最多支持\s*\d+\s*个视口|视口已满|已自动新增视口|已复制|已归档|已恢复|分叉命令不接受参数/.test(
      text,
    )
  ) {
    return "info";
  }
  if (
    /请先选择|请先等待|只读|不支持|无法|尚未|未安装|未配置|不能为空|待确认|正在运行/.test(
      text,
    )
  ) {
    return "warning";
  }
  return "error";
}

export function markSessionsRead(
  store: Pick<StoreApi<AgentState>, "getState" | "setState">,
  sessionIds: string[],
) {
  const unique = Array.from(new Set(sessionIds.filter(Boolean)));
  if (unique.length === 0) return;
  clearUnreadIds(unique.map((id) => `agent:${id}`));
  const current = store.getState();
  if (!unique.some((id) => current.unread.includes(id))) return;
  const readSet = new Set(unique);
  store.setState((s) => ({
    unread: s.unread.filter((id) => !readSet.has(id)),
  }));
  if (current.connection === "connected") {
    void current
      .command(HOST_OPS.sessionMarkRead, { sessionIds: unique })
      .catch(() => {});
  }
}

export function handleSessionReminders(
  store: Pick<StoreApi<AgentState>, "getState" | "setState">,
  input: {
    previous?: SessionSummary;
    next: SessionSummary;
    prevPendingCount?: number;
    nextPendingCount?: number;
    pendingTitle?: string;
    lastAssistantText?: string;
    lastAssistantId?: string;
    allowVoiceSpeak?: boolean;
    reason?: string;
  },
) {
  const { previous, next, reason } = input;
  const state = store.getState();
  const prefsLevel = state.attentionPrefs?.level ?? "all";

  if (next.archived) {
    markSessionsRead(store, [next.id]);
    return;
  }

  // Subagent completions report back to their parent session; avoid desktop/TTS noise.
  if (next.subagent && !next.subagent.promoted) {
    return;
  }

  if (isBusy(next) && (!previous || !isBusy(previous))) {
    markSessionsRead(store, [next.id]);
  }

  const completedFromActive =
    reason !== "reset" &&
    reason !== "reconcile" &&
    !!previous &&
    isBusy(previous) &&
    previous.state !== "compacting" &&
    previous.state !== "stopping" &&
    ((next.state === "idle" && previous.state !== "starting") ||
      next.state === "crashed");

  if (completedFromActive) {
    const failed = next.state === "crashed" || !!next.error;
    const viewedNow =
      !state.mobile &&
      isSessionVisibleOnDesktop(next.id, state.selected, state.slots);

    if (!viewedNow) {
      markUnreadTask(`agent:${next.id}`);
      if (!state.unread.includes(next.id)) {
        store.setState((s) =>
          s.unread.includes(next.id)
            ? s
            : { unread: [...s.unread, next.id] },
        );
      }
      if (!state.mobile && prefsLevel !== "off" && (prefsLevel === "all" || failed)) {
        playAgentSoundIfEnabled(failed ? "attention" : "finished");
      }
    }

    if (prefsLevel !== "off" && (prefsLevel === "all" || failed)) {
      const workspaceTitle = state.workspaces.find(
        (w) => w.id === next.workspaceId,
      )?.title;
      void import("../notify")
        .then((m) =>
          m.notifyAgentTurnFinished({
            sessionTitle: next.title,
            workspaceTitle,
            failed,
            kind: failed ? "failed" : "finished",
            preview: input.lastAssistantText?.slice(0, 120),
            mobile: state.mobile,
          }),
        )
        .catch(() => undefined);
    }

    if (
      !state.mobile &&
      prefsLevel === "all" &&
      input.allowVoiceSpeak &&
      !next.error &&
      input.lastAssistantText &&
      input.lastAssistantId
    ) {
      void import("@/modules/voice")
        .then((module) =>
          module.speakFinalIfEnabled(
            input.lastAssistantText as string,
            `${state.serverId}:${next.id}:${input.lastAssistantId}`,
          ),
        )
        .catch((e) => console.warn("Agent 语音输出不可用", e));
    }
    return;
  }

  const enteredWaiting =
    reason !== "reset" &&
    (input.prevPendingCount ?? 0) === 0 &&
    (input.nextPendingCount ?? 0) > 0;
  if (enteredWaiting && prefsLevel !== "off") {
    const viewedNow =
      !state.mobile &&
      isSessionVisibleOnDesktop(next.id, state.selected, state.slots);
    if (!viewedNow && !state.mobile) {
      playAgentSoundIfEnabled("attention");
    }
    const workspaceTitle = state.workspaces.find(
      (w) => w.id === next.workspaceId,
    )?.title;
    void import("../notify")
      .then((m) =>
        m.notifyAgentTurnFinished({
          sessionTitle: next.title,
          workspaceTitle,
          kind: "waiting",
          preview: input.pendingTitle,
          mobile: state.mobile,
        }),
      )
      .catch(() => undefined);
  }
}
