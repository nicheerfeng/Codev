import { readJson, STORAGE_KEYS, writeJson } from "@/lib/clientStorage";
import type { HostOperation } from "@/shared/host-rpc";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import Search01Icon from "@hugeicons/core-free-icons/Search01Icon";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { VoiceInputButton } from "@/modules/voice";
import { BrowserGrantButton, BrowserNotice, resolveBrowserGrantForSend, useThreadBrowser } from "./BrowserControls";
import { SessionReferences } from "./SessionReferenceChips";
import {
  formatSpecialNoticePreview,
  mergeReferences,
  referenceChoices,
  referenceTrigger,
  splitReferences,
} from "./sessionReferences";
import { SkillMentionInput } from "@/modules/agent/SkillMentionInput";
import { ZoomableImage } from "@/modules/reader";
import {
  base64ImageSrc,
  draftHasPayload,
  prepareAgentImageFromFile,
  splitUserAttachmentText,
  withAttachmentPrompt,
} from "./attachments";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { HugeiconsIcon } from "@hugeicons/react";
import ArrowUp01Icon from "@hugeicons/core-free-icons/ArrowUp01Icon";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import Delete02Icon from "@hugeicons/core-free-icons/Delete02Icon";
import PencilEdit01Icon from "@hugeicons/core-free-icons/PencilEdit01Icon";
import {
  notifyAgent,
  resolveAgentImageSupport,
  useAgentStore,
  type Draft,
} from "./store";
import { ContextViz } from "./ContextViz";
import { BranchDropdown } from "@/modules/vcs";
import { describeToolCall } from "./toolFormat";
import { findAwaitingBackgroundTools } from "./turnTimeline";
import {
  choices,
  isBusy,
  isChatWorkspace,
  isPiHarness,
  type AgentImage,
  type SessionView,
} from "./types";
import "./agent.css";
import { HOST_OPS } from "@/shared/host-rpc";

type Skill = {
  name: string;
  path: string;
  source?: string;
  description?: string;
};
export type ComposerBotOption = {
  id: string;
  label: string;
  description?: string;
  roleLabel: string;
};

type Invocation = {
  token: string;
  label: string;
  description?: string;
  group: "命令" | "技能" | "线程" | "Bot";
  source: string;
  local?: "compact" | "fork";
};
type InvocationTrigger = {
  prefix: "/" | "$" | "@";
  start: number;
  end: number;
  query: string;
};

function invocationTrigger(
  text: string,
  cursor: number,
): InvocationTrigger | null {
  const before = text.slice(0, cursor);
  const slash = before.match(/^\/([^\s/]*)$/u);
  if (slash) return { prefix: "/", start: 0, end: cursor, query: slash[1] };
  const dollar = before.match(/(?:^|\s)\$([^\s$]*)$/u);
  if (dollar)
    return {
      prefix: "$",
      start: cursor - dollar[1].length - 1,
      end: cursor,
      query: dollar[1],
    };
  return referenceTrigger(before);
}

const EMPTY: Draft = {
  text: "",
  sessionRefs: [],
  browser: undefined,
  images: [] as AgentImage[],
  files: [] as Array<{ kind: "file" | "dir"; path: string; name: string }>,
  localCommand: null,
};

export function AgentComposer({
  session,
  compact = false,
  botMentions,
  onInterceptSend,
  placeholderOverride,
}: {
  session: SessionView;
  compact?: boolean;
  botMentions?: ComposerBotOption[];
  onInterceptSend?: (text: string) => Promise<boolean>;
  placeholderOverride?: string;
}) {
  const draft = useAgentStore((s) => s.drafts[session.id] ?? EMPTY);
  const connected = useAgentStore((s) => s.connection === "connected");
  const mobile = useAgentStore((s) => s.mobile);
  const browserTask = useThreadBrowser(session.id);
  const workspace = useAgentStore((s) =>
    s.workspaces.find((w) => w.id === session.workspaceId),
  );
  const cwd = workspace?.cwd ?? "";
  const chatMode = isChatWorkspace(workspace);
  const input = useRef<HTMLTextAreaElement>(null);
  const [modelOpen, setModelOpen] = useState(false);
  const [modelLoading, setModelLoading] = useState(false);
  const harnesses = useAgentStore((s) => s.harnesses);
  const harnessDisplayName =
    harnesses.find((h) => h.id === session.harnessId)?.displayName ??
    session.harnessId;
  const activeHarness = harnesses.find((h) => h.id === session.harnessId);
  const nativePi = isPiHarness(activeHarness ?? session.harnessId);
  const [filter, setFilter] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const waitingToSend = useAgentStore(
    (s) => (s.inflightPrompts[session.id] ?? 0) > 0,
  );
  const [ime, setIme] = useState(false);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [trigger, setTrigger] = useState<InvocationTrigger | null>(null);
  const pickingThread = trigger?.prefix === "@";
  const invocationOpen = trigger !== null && !pickingThread;
  const [allWorkspaces, setAllWorkspaces] = useState(false);
  const sessions = useAgentStore((s) => pickingThread ? s.sessions : null);
  const workspaces = useAgentStore((s) => pickingThread ? s.workspaces : null);
  const [menuIndex, setMenuIndex] = useState(0);
  const menu = useRef<HTMLDivElement>(null);
  const threadSearch = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!pickingThread) setAllWorkspaces(false);
    else if (!ime) threadSearch.current?.focus({ preventScroll: true });
  }, [pickingThread, ime]);
  useEffect(() => {
    menu.current?.querySelectorAll('[role="option"]')[menuIndex]?.scrollIntoView({ block: "nearest" });
  }, [menuIndex]);
  const [pasteNotice, setPasteNotice] = useState<string | null>(null);
  const historyIndex = useRef(-1);
  const historyDraft = useRef<typeof EMPTY | null>(null);

  useEffect(() => {
    setSkills([]);
    setSkillsLoading(false);
    if (
      !connected ||
      !session.workspaceId ||
      !session.capabilities.supportsWorkspaceSkills
    )
      return;
    let cancelled = false;
    setSkillsLoading(true);
    void useAgentStore
      .getState()
      .command<{ skills?: Skill[] }>(
        HOST_OPS.workspaceSkills,
        {
          workspaceId: session.workspaceId,
          harnessId: session.harnessId,
        },
        session.id,
      )
      .then((res) => {
        if (!cancelled && Array.isArray(res?.skills)) setSkills(res.skills);
      })
      .catch((error) => {
        if (!cancelled) useAgentStore.getState().report(error);
      })
      .finally(() => {
        if (!cancelled) setSkillsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    connected,
    session.id,
    session.instanceId,
    session.harnessId,
    session.workspaceId,
    session.capabilities.supportsWorkspaceSkills,
  ]);

  const readHistory = () => {
    const seen = new Set<string>();
    const merged: string[] = [];
    const push = (raw: unknown) => {
      if (typeof raw !== "string") return;
      const text = raw.trim();
      if (!text || seen.has(text)) return;
      seen.add(text);
      merged.push(text);
    };
    const saved = readJson<unknown>(
      `${STORAGE_KEYS.agentPromptHistoryPrefix}${session.id}`,
      [],
    );
    if (Array.isArray(saved)) {
      for (const item of saved) push(item);
    }
    for (let i = session.messages.length - 1; i >= 0; i -= 1) {
      const m = session.messages[i];
      if (m.role === "user") push(splitReferences(m.text).text);
    }
    return merged.slice(0, 50);
  };
  const recordPrompt = (text: string) => {
    const value = text.trim();
    if (!value) return;
    const next = [
      value,
      ...readHistory().filter((item) => item !== value),
    ].slice(0, 50);
    writeJson(`${STORAGE_KEYS.agentPromptHistoryPrefix}${session.id}`, next);
    historyIndex.current = -1;
    historyDraft.current = null;
  };
  const recall = (direction: -1 | 1) => {
    const prompts = readHistory();
    if (!prompts.length) return;
    const next = historyIndex.current + direction;
    if (next < -1 || next >= prompts.length) return;
    setTrigger(null);
    if (next === -1) {
      update(historyDraft.current ?? EMPTY);
      historyDraft.current = null;
    } else {
      if (historyIndex.current === -1)
        historyDraft.current = {
          text: draft.text,
          sessionRefs: draft.sessionRefs,
          browser: draft.browser,
          images: [...draft.images],
          files: [...(draft.files ?? [])],
          localCommand: draft.localCommand ?? null,
        };
      update({
        text: prompts[next],
        sessionRefs: [],
        browser: undefined,
        images: [],
        files: [],
        localCommand: null,
      });
    }
    historyIndex.current = next;
    requestAnimationFrame(() => {
      const node = input.current;
      if (!node) return;
      const position = direction === -1 ? node.value.length : 0;
      node.setSelectionRange(position, position);
    });
  };
  const busy = isBusy(session);
  const starting = session.state === "starting";
  const awaitingBackgroundTools = useMemo(
    () => findAwaitingBackgroundTools(session.messages, busy),
    [session.messages, busy],
  );
  const awaitingBackground = awaitingBackgroundTools.length > 0;
  const awaitingBackgroundTarget = useMemo(() => {
    if (!awaitingBackgroundTools.length) return "";
    const desc = describeToolCall(awaitingBackgroundTools[0]);
    return desc.target || desc.title;
  }, [awaitingBackgroundTools]);
  const liveSteerAwaitingBackground =
    busy &&
    awaitingBackground &&
    Boolean(session.capabilities.supportsBackgroundSteerWait);
  useEffect(() => {
    if (
      !(
        session.capabilities.supportsSkills ||
        session.capabilities.supportsOfflineModelConfig
      ) ||
      !invocationOpen ||
      !connected ||
      session.readOnly ||
      session.instanceId
    )
      return;
    const store = useAgentStore.getState();
    void store.command(HOST_OPS.sessionConnect, {}, session.id).catch(store.report);
  }, [
    session.capabilities.supportsSkills,
    session.capabilities.supportsOfflineModelConfig,
    invocationOpen,
    connected,
    session.id,
    session.readOnly,
    session.instanceId,
  ]);

  const modelOrThinkingDisabled =
    !connected ||
    starting ||
    session.readOnly ||
    (!nativePi &&
      !session.capabilities.supportsOfflineModelConfig &&
      !session.instanceId);
  const configDisabled =
    !connected || starting || session.readOnly || (!nativePi && !session.instanceId);
  const modelPending = nativePi && !session.readOnly && starting;
  const modelConfigurationError =
    session.modelCatalogError || session.modelSelectionError;
  const modelUnavailable =
    nativePi &&
    (modelPending || (!busy && Boolean(modelConfigurationError)));
  const modelName = session.model?.name || session.model?.id;
  const activeModelName = session.activeModel?.name || session.activeModel?.id;
  let modelLabel = modelName || "选择模型";
  if (nativePi && session.modelPending && modelName)
    modelLabel = busy ? `下一回合：${modelName}` : `${modelName} · 待应用`;
  if (modelConfigurationError)
    modelLabel = `${modelName || "选择模型"} · 配置失效`;
  if (modelPending)
    modelLabel = session.error
      ? `${modelName || "模型连接失败"} · 重试`
      : `${modelName || "模型"} · 加载中…`;
  if (modelLoading) modelLabel = `${modelName || "模型目录"} · 刷新中…`;
  const openModelPicker = (open: boolean) => {
    setModelOpen(open);
    if (!open || !nativePi) return;
    setModelLoading(true);
    setSendError(null);
    void useAgentStore
      .getState()
      .command<SessionView>(HOST_OPS.sessionModelsRefresh, {}, session.id)
      .catch((error) =>
        setSendError(error instanceof Error ? error.message : String(error)),
      )
      .finally(() => setModelLoading(false));
  };
  const deferHint = busy ? "（运行中修改将在下回合生效）" : "";
  const update = (patch: Partial<typeof draft>) =>
    useAgentStore.getState().setDraft(session.id, patch);
  const report = useAgentStore.getState().report;
  const action = (operation: HostOperation, payload: unknown = {}) =>
    useAgentStore
      .getState()
      .command(operation, payload, session.id)
      .catch(report);
  const nativeCommands = (session.commands ?? []).filter(
    (command) =>
      command.name &&
      !(
        session.capabilities.filtersSkillSlashCommands &&
        ["picot-config", "picot-custom-ui", "llama"].includes(command.name)
      ),
  );
  const entries: Invocation[] = nativeCommands.map((command) => {
    const name = command.name.replace(/^\//u, "");
    const skill =
      name.startsWith("$") ||
      command.source === "skill" ||
      name.startsWith("skill:");
    return {
      token: name.startsWith("$") ? name : `/${name}`,
      label: name.startsWith("$") ? name : `/${name}`,
      description: command.description || command.input?.hint,
      group: skill ? "技能" : "命令",
      source: harnessDisplayName,
    };
  });
  if (session.capabilities.supportsWorkspaceSkills) {
    const existing = new Set(entries.map((entry) => entry.token.toLowerCase()));
    for (const skill of skills) {
      const token = `/${skill.name}`;
      if (!existing.has(token.toLowerCase())) {
        entries.push({
          token,
          label: token,
          description: skill.description,
          group: "技能",
          source: skill.source || "Antigravity",
        });
        existing.add(token.toLowerCase());
      }
    }
  }
  if (nativePi) {
    if (session.capabilities.supportsCompaction)
      entries.push({
        token: "/compact",
        label: "/compact",
        description: "压缩上下文",
        group: "命令",
        source: "Codev",
        local: "compact",
      });
  }
  if (
    session.capabilities.supportsFork &&
    !entries.some((entry) => entry.token.toLowerCase() === "/fork")
  ) {
    entries.push({
      token: "/fork",
      label: "/fork",
      description: "分叉当前线程",
      group: "命令",
      source: "Codev",
      local: "fork",
    });
  }
  const botMatches: Invocation[] =
    pickingThread && botMentions?.length
      ? botMentions
          .filter((bot) =>
            `${bot.label} ${bot.description ?? ""} ${bot.roleLabel}`
              .toLowerCase()
              .includes(trigger.query.toLowerCase()),
          )
          .map((bot) => ({
            token: `@${bot.label}`,
            label: bot.label,
            description: bot.description,
            group: "Bot" as const,
            source: bot.roleLabel,
          }))
      : [];
  const matches: Invocation[] = pickingThread && sessions && workspaces
    ? [
        ...botMatches,
        ...referenceChoices(session, sessions, workspaces, draft.sessionRefs ?? [], trigger.query, allWorkspaces),
      ]
    : trigger
    ? entries
        .filter((entry) => trigger.prefix === "/" || entry.group === "技能")
        .filter((entry) =>
          `${entry.label} ${entry.description ?? ""} ${entry.source}`
            .toLowerCase()
            .includes(trigger.query.toLowerCase()),
        )
        .sort((a, b) => Number(a.group === "技能") - Number(b.group === "技能"))
    : [];
  const chooseInvocation = (entry: Invocation) => {
    if (!trigger || (entry.local && busy)) return;
    let before = draft.text.slice(0, trigger.start);
    const after = draft.text.slice(trigger.end);
    if (entry.group === "Bot") {
      const inserted = `@${entry.label} `;
      const text = `${before}${inserted}${after.replace(/^\s+/u, "")}`;
      update({ text });
      const caret = before.length + inserted.length;
      requestAnimationFrame(() => {
        input.current?.focus();
        input.current?.setSelectionRange(caret, caret);
      });
    } else if (entry.group === "线程") {
      if ((draft.sessionRefs?.length ?? 0) >= 8) {
        setSendError("每条消息最多引用 8 个线程");
        return;
      }
      update({
        text: before + after,
        sessionRefs: mergeReferences(draft.sessionRefs, [{ id: entry.token, title: entry.label }]),
      });
      requestAnimationFrame(() => {
        input.current?.focus();
        input.current?.setSelectionRange(before.length, before.length);
      });
    } else if (
      entry.group === "技能" &&
      session.capabilities.supportsSlashSkillInvocation !== false
    ) {
      const existing = before.match(/^(\/[^\s]+)\s*/u);
      if (
        existing &&
        entries.some(
          (item) => item.group === "技能" && item.token === existing[1],
        )
      )
        before = before.slice(existing[0].length);
      const body = `${before}${after}`.trimStart();
      update({ text: `${entry.token} ${body}`, localCommand: null });
      requestAnimationFrame(() => {
        input.current?.focus();
        input.current?.setSelectionRange(
          entry.token.length + 1,
          entry.token.length + 1,
        );
      });
    } else {
      const text = `${before}${entry.token} ${after.replace(/^\s+/u, "")}`;
      update({ text, localCommand: entry.local ?? null });
      const caret = before.length + entry.token.length + 1;
      requestAnimationFrame(() => {
        input.current?.focus();
        input.current?.setSelectionRange(caret, caret);
      });
    }
    setTrigger(null);
  };
  const handleMenuKey = (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (!trigger || ime || e.nativeEvent.isComposing) return false;
    if (e.key === "Backspace" && e.currentTarget === threadSearch.current && !trigger.query) {
      update({ text: draft.text.slice(0, trigger.start) + draft.text.slice(trigger.end) });
      setTrigger(null);
      requestAnimationFrame(() => {
        input.current?.focus();
        input.current?.setSelectionRange(trigger.start, trigger.start);
      });
    } else if (e.key === "Escape") {
      setTrigger(null);
      input.current?.focus();
    } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && matches.length) {
      const direction = e.key === "ArrowDown" ? 1 : -1;
      setMenuIndex((index) => (index + direction + matches.length) % matches.length);
    } else if ((e.key === "Enter" || e.key === "Tab") && matches.length) {
      chooseInvocation(matches[menuIndex % matches.length]);
    } else if (!pickingThread || e.key !== "Enter") {
      return false;
    }
    e.preventDefault();
    e.stopPropagation();
    return true;
  };
  const addImages = async (files: File[]) => {
    try {
      const images = await Promise.all(files.map(prepareAgentImageFromFile));
      const current = useAgentStore.getState().drafts[session.id] ?? EMPTY;
      if (current.images.length + images.length > 4)
        throw new Error("每条消息最多 4 张图片");
      if (
        [...current.images, ...images].reduce(
          (sum, image) => sum + image.data.length,
          0,
        ) >
        12 * 1024 * 1024
      )
        throw new Error("图片合计过大，请减少图片后发送");
      update({ images: [...current.images, ...images] });
    } catch (error) {
      report(error);
    }
  };
  const send = async (steer = false) => {
    if (
      sending ||
      useAgentStore.getState().inflightPrompts[session.id] ||
      !connected ||
      session.readOnly ||
      modelUnavailable ||
      (!draftHasPayload(draft) && !draft.sessionRefs?.length)
    )
      return;
    setSendError(null);
    const original = {
      text: draft.text,
      images: [...draft.images],
      files: [...(draft.files ?? [])],
    };
    const localMatch = draft.text
      .trim()
      .match(/^\/(compact|fork)(?:\s+([\s\S]*))?$/u);
    const nativeCollision =
      localMatch &&
      nativeCommands.some(
        (command) => command.name.replace(/^\//u, "") === localMatch[1],
      );
    const localSupported =
      localMatch?.[1] === "compact"
        ? session.capabilities.supportsCompaction
        : session.capabilities.supportsFork;
    const localAllowed = localMatch?.[1] === "compact" ? nativePi : true;
    const local =
      localAllowed &&
      localSupported &&
      localMatch &&
      (draft.localCommand === localMatch[1] ||
        (!draft.localCommand && !nativeCollision))
        ? localMatch[1]
        : null;
    if (local) {
      if (busy) {
        report(new Error("当前会话正在运行，请稍后执行命令"));
        return;
      }
      if (original.images.length || original.files.length || draft.sessionRefs?.length || draft.browser) {
        report(new Error("请先移除附件再执行会话命令"));
        return;
      }
      // 压缩由主机异步执行，不占用普通消息的发送锁。
      if (local === "fork") setSending(true);
      try {
        if (local === "compact") {
          recordPrompt(original.text);
          if (
            useAgentStore.getState().drafts[session.id]?.text === original.text
          )
            update({ ...EMPTY, localCommand: null });
          setTrigger(null);
          input.current?.focus();
          await useAgentStore
            .getState()
            .command(
              HOST_OPS.sessionCompact,
              { instructions: localMatch?.[2] ?? "" },
              session.id,
            );
        } else {
          if (localMatch?.[2]?.trim()) {
            notifyAgent("分叉命令不接受参数", "info");
            return;
          }
          const state = useAgentStore.getState();
          const wasBusy = isBusy(session);
          const view = await state.command<SessionView>(
            HOST_OPS.sessionFork,
            {},
            session.id,
          );
          useAgentStore.setState((current) => ({
            sessions: { ...current.sessions, [view.id]: view },
            views: { ...current.views, [view.id]: view },
          }));
          notifyAgent(
            wasBusy
              ? `已从最近完成的回复分叉：${view.title}`
              : `已分叉：${view.title}`,
            "info",
          );
          recordPrompt(original.text);
          if (
            useAgentStore.getState().drafts[session.id]?.text === original.text
          )
            update({ ...EMPTY, localCommand: null });
          setTrigger(null);
        }
      } catch (error) {
        report(error);
      } finally {
        if (local === "fork") setSending(false);
      }
      return;
    }
    const finalText = withAttachmentPrompt(original.text, original.files);
    if (
      onInterceptSend &&
      !original.images.length &&
      !original.files.length &&
      !draft.sessionRefs?.length
    ) {
      setSending(true);
      try {
        if (await onInterceptSend(finalText)) {
          recordPrompt(original.text);
          setTrigger(null);
          setPasteNotice(null);
          if (useAgentStore.getState().drafts[session.id] === draft)
            update({ ...EMPTY, localCommand: null });
          input.current?.focus();
          return;
        }
      } catch (error) {
        setSendError(error instanceof Error ? error.message : String(error));
        return;
      } finally {
        setSending(false);
      }
    }
    setSending(true);
    const steerNow =
      busy && !starting && (steer || liveSteerAwaitingBackground);
    const browserGrant = resolveBrowserGrantForSend(draft.browser, browserTask);
    try {
      await useAgentStore.getState().command(
        HOST_OPS.sessionPrompt,
        {
          text: finalText,
          ...(browserGrant ? { browser: browserGrant } : {}),
          ...(draft.sessionRefs?.length ? { sessionRefs: draft.sessionRefs } : {}),
          images: original.images,
          queue: busy && (!steerNow || nativePi),
          steer: steerNow,
        },
        session.id,
      );
      recordPrompt(original.text);
      setTrigger(null);
      setPasteNotice(null);
      if (useAgentStore.getState().drafts[session.id] === draft)
        update({ ...EMPTY, localCommand: null });
      else if (draft.browser && useAgentStore.getState().drafts[session.id]?.browser === draft.browser)
        update({ browser: undefined });
      input.current?.focus();
    } catch (error) {
      setSendError(error instanceof Error ? error.message : String(error));
    } finally {
      setSending(false);
    }
  };
  const notice = sendError ?? session.error;
  const sendLabel = modelUnavailable
    ? modelPending
      ? session.error
        ? "请先重试模型连接"
        : "正在加载模型…"
      : "请先选择可用模型"
    : busy && !starting && !liveSteerAwaitingBackground
      ? "加入发送队列"
      : "发送";
  return (
    <footer className={compact ? "agent-composer-wrap agent-composer-compact" : "agent-composer-wrap"}>
      {notice && (
        <div
          data-testid="agent-composer-notice"
          role="status"
          className="relative mx-auto mb-2 w-full max-w-[768px] px-7 text-center text-xs leading-5 text-muted-foreground"
        >
          <div className="reader-scrollbar max-h-20 overflow-y-auto whitespace-pre-line [overflow-wrap:anywhere]">
            {notice}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="absolute top-0 right-0 text-muted-foreground hover:text-foreground"
            aria-label="关闭提示"
            title="关闭提示"
            onClick={() => {
              if (sendError) setSendError(null);
              else void action("session.error.clear");
            }}
          >
            <HugeiconsIcon icon={Cancel01Icon} size={12} />
          </Button>
        </div>
      )}
      {!notice && modelConfigurationError && (
        <div
          role="status"
          className="mx-auto mb-2 max-w-[768px] px-4 text-center text-xs text-destructive"
        >
          {modelConfigurationError}
        </div>
      )}
      {waitingToSend && (
        <div className="agent-compacting" role="status">
          <span className="agent-state-dot is-working" />
          等待会话接收消息…
        </div>
      )}
      {session.state === "compacting" && (
        <div className="agent-compacting" role="status">
          <span className="agent-state-dot is-working" />
          正在压缩上下文…
        </div>
      )}
      {!session.error &&
        session.state !== "compacting" &&
        awaitingBackground && (
          <div
            data-testid="agent-composer-background-wait"
            role="status"
            className="mx-auto mb-2 flex w-full max-w-[768px] items-center justify-center gap-1.5 px-4 text-center text-xs leading-5 text-muted-foreground"
          >
            <span className="agent-state-dot is-working shrink-0" />
            <span className="truncate">
              模型已回复，正在等待后台任务完成
              {awaitingBackgroundTarget
                ? `（${awaitingBackgroundTarget}）`
                : ""}
              ；可直接发送新消息，或点停止结束后台任务
            </span>
          </div>
        )}
      {!!session.queue.length && (
        <div className="agent-queue-card" data-testid="agent-queue-card">
          <div className="agent-queue-head">
            <span>
              {session.queuePaused ? "发送已暂停" : "待发送"} ·{" "}
              {session.queue.length}
            </span>
            <div className="agent-queue-head-actions">
              {!busy && (
                <button
                  type="button"
                  className="agent-queue-head-btn"
                  onClick={() => void action("session.queue.flush")}
                >
                  继续发送
                </button>
              )}
              <button
                type="button"
                className="agent-queue-head-btn"
                onClick={() => void action("session.queue.clear")}
              >
                清空
              </button>
            </div>
          </div>
          {session.queue.map((item, idx) => {
            const firstImage = item.images?.[0];
            const firstImagePayload =
              firstImage?.thumbnailData || firstImage?.data;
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
                    <span className="agent-queue-badge">插队</span>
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
                    title="插队优先发送"
                    aria-label="插队优先发送"
                    disabled={
                      session.state === "stopping" ||
                      Boolean(item.steer && idx === 0 && !busy)
                    }
                    onClick={() =>
                      void action("session.queue.steer", {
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
                          const { body, attachments } = splitUserAttachmentText(parsed.text);
                          const current =
                            useAgentStore.getState().drafts[session.id] ??
                            EMPTY;
                          update({
                            text: [current.text, body]
                              .filter(Boolean)
                              .join("\n"),
                            sessionRefs: mergeReferences(current.sessionRefs, parsed.refs),
                            files: [...(current.files ?? []), ...attachments],
                            images: [...current.images, ...entry.images],
                          });
                          input.current?.focus();
                        })
                        .catch(report);
                    }}
                  >
                    <HugeiconsIcon icon={PencilEdit01Icon} size={13} />
                  </button>
                  <button
                    type="button"
                    title="删除待发送消息"
                    aria-label="删除待发送消息"
                    onClick={() =>
                      void action("session.queue.remove", {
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
      )}
      {(() => {
        if (!session.statuses) return null;
        const items = Object.entries(session.statuses)
          .filter(
            ([key, val]) =>
              key !== "turnGit" &&
              typeof val === "string" &&
              val.trim().length > 0,
          )
          .map(([, val]) =>
            String(val)
              .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "")
              .replace(/\s+/g, " ")
              .trim(),
          )
          .filter(Boolean);
        if (!items.length) return null;
        const joined = items.join(" · ");
        return (
          <div
            className="mx-auto mb-1.5 max-w-[768px] truncate px-2 text-center text-[11px] text-muted-foreground/85 select-none"
            title={joined}
          >
            {joined}
          </div>
        );
      })()}
      <div className="agent-composer" data-agent-composer={session.id}>
        {!!draft.images.length && (
          <div className="agent-images">
            {draft.images.map((image, index) => {
              const thumbPayload = image.thumbnailData || image.data;
              const thumbSrc = base64ImageSrc(thumbPayload, image.mimeType);
              const fullSrc = image.data
                ? base64ImageSrc(image.data, image.mimeType)
                : "";
              return (
                <div
                  key={
                    image.id ?? `${image.mimeType}:${thumbPayload.slice(-24)}`
                  }
                >
                  <ZoomableImage
                    src={thumbSrc}
                    resolveFullSrc={
                      fullSrc && fullSrc !== thumbSrc
                        ? async () => fullSrc
                        : undefined
                    }
                    alt={`待发送图片 ${index + 1}`}
                  />
                  <button
                    type="button"
                    aria-label={`移除图片 ${index + 1}`}
                    onClick={() =>
                      update({
                        images: draft.images.filter((_, i) => i !== index),
                      })
                    }
                  >
                    <HugeiconsIcon
                      icon={Cancel01Icon}
                      size={10}
                      strokeWidth={2.2}
                    />
                  </button>
                </div>
              );
            })}
          </div>
        )}
        {!mobile && <BrowserNotice task={browserTask} sessionId={session.id} grant={draft.browser} />}
        {!!draft.sessionRefs?.length && (
          <SessionReferences
            items={draft.sessionRefs}
            remove={(id) => update({ sessionRefs: draft.sessionRefs?.filter((r) => r.id !== id) })}
          />
        )}
        {!!draft.files?.length && (
          <div className="agent-draft-files">
            {draft.files.map((item) => (
              <span
                key={item.path}
                className="agent-draft-file-chip"
                title={item.path}
              >
                <span className="opacity-65">
                  {item.kind === "dir" ? "目录" : "文件"}
                </span>
                <span className="max-w-44 truncate">{item.name}</span>
                <button
                  type="button"
                  aria-label={`移除 ${item.name}`}
                  onClick={() =>
                    update({
                      files: (draft.files ?? []).filter(
                        (f) => f.path !== item.path,
                      ),
                    })
                  }
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
        {pasteNotice && (
          <div className="flex items-center justify-between px-3 pt-1.5 text-[10px] text-muted-foreground">
            <span>{pasteNotice}</span>
            <button type="button" onClick={() => setPasteNotice(null)}>
              ×
            </button>
          </div>
        )}
        <SkillMentionInput
          textareaRef={input}
          composerKey={session.id}
          skills={[]}
          aria-label="给当前代理发送任务"
          placeholder={
            placeholderOverride ??
            (session.readOnly
              ? "这份原生历史当前只读"
              : session.instanceId
                ? "输入任务，@ 引用线程，/ 查看命令与技能…"
                : "输入任务，@ 引用线程，发送时连接代理…")
          }
          className="agent-prompt reader-scrollbar rounded-none border-0! bg-transparent! px-3 py-3 text-[13px]! shadow-none! outline-none! ring-0! focus-visible:border-0! focus-visible:ring-0! [field-sizing:fixed]"
          value={draft.text}
          disabled={session.readOnly || !connected}
          onChange={(e) => {
            const text = e.target.value;
            historyIndex.current = -1;
            historyDraft.current = null;
            const localCommand =
              draft.localCommand &&
              new RegExp(`^/${draft.localCommand}(?:\\s|$)`).test(text)
                ? draft.localCommand
                : null;
            update({ text, localCommand });
            setTrigger(
              invocationTrigger(text, e.target.selectionStart ?? text.length),
            );
            setMenuIndex(0);
          }}
          onSelect={(event) => {
            if (trigger && event.currentTarget.selectionStart !== trigger.end) setTrigger(null);
          }}
          onCompositionStart={() => setIme(true)}
          onCompositionEnd={() => setIme(false)}
          onKeyDown={(e) => {
            const inHistoryRecall = historyIndex.current >= 0;
            const node = e.currentTarget;
            const atStart =
              node.selectionStart === 0 && node.selectionEnd === 0;
            const atEnd =
              node.selectionStart === node.value.length &&
              node.selectionEnd === node.value.length;
            if (
              (e.key === "ArrowUp" || e.key === "ArrowDown") &&
              !e.shiftKey &&
              !e.altKey &&
              !e.ctrlKey &&
              !e.metaKey &&
              !ime &&
              !e.nativeEvent.isComposing &&
              ((inHistoryRecall &&
                ((e.key === "ArrowUp" && atStart) ||
                  (e.key === "ArrowDown" && atEnd))) ||
                (!trigger &&
                  ((e.key === "ArrowUp" && atStart) ||
                    (e.key === "ArrowDown" && atEnd))))
            ) {
              e.preventDefault();
              recall(e.key === "ArrowUp" ? 1 : -1);
              return;
            }
            if (handleMenuKey(e)) return;
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !ime &&
              !e.nativeEvent.isComposing &&
              !mobile
            ) {
              e.preventDefault();
              void send(e.ctrlKey || e.metaKey);
            }
          }}
          onPaste={(e) => {
            const txt = e.clipboardData.getData("text");
            if (txt.length > 8000) {
              setPasteNotice(`已粘贴长文本（${txt.length} 字符）`);
            }
            const images = Array.from(e.clipboardData.files).filter((f) =>
              f.type.startsWith("image/"),
            );
            if (!images.length || session.readOnly) return;
            e.preventDefault();
            void resolveAgentImageSupport(session.id)
              .then((supported) => {
                if (supported) return addImages(images);
                notifyAgent("当前代理或模型不支持图片", "info");
              })
              .catch(report);
          }}
        />
        {trigger && (
          <div
            data-web-overlay="true"
            className="agent-invocation-menu flex flex-col"
            ref={menu}
          >
            {pickingThread && (
              <div className="mb-1 flex shrink-0 items-center gap-3 border-b border-border/70 px-1.5 pt-1 pb-2">
                <label className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-border bg-background/60 px-2 text-muted-foreground focus-within:border-ring">
                  <HugeiconsIcon icon={Search01Icon} size={14} className="shrink-0" />
                  <input
                    ref={threadSearch}
                    type="search"
                    aria-label="搜索引用线程"
                    placeholder="搜索线程关键词"
                    className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
                    value={trigger.query}
                    onChange={(e) => {
                      setTrigger({ ...trigger, query: e.target.value });
                      setMenuIndex(0);
                    }}
                    onKeyDown={handleMenuKey}
                  />
                </label>
                <label
                  className="flex shrink-0 cursor-pointer items-center gap-2 pr-1 text-[11px] text-muted-foreground"
                  title="开启后搜索全部工作区，关闭后仅搜索当前工作区"
                >
                  <Switch
                    size="sm"
                    aria-label="全局搜索"
                    checked={allWorkspaces}
                    onCheckedChange={(checked) => {
                      setAllWorkspaces(checked);
                      setMenuIndex(0);
                      threadSearch.current?.focus();
                    }}
                  />
                  {allWorkspaces ? "全部工作区" : "当前工作区"}
                </label>
              </div>
            )}
            <div
              className="reader-scrollbar min-h-0 overflow-y-auto"
              role="listbox"
              aria-label={pickingThread ? "引用线程" : trigger.prefix === "$" ? "技能" : "命令与技能"}
            >
              {!pickingThread && (session.state === "starting" || skillsLoading) ? (
                <div className="agent-invocation-empty">正在加载…</div>
              ) : !pickingThread && !session.instanceId ? (
                <div className="agent-invocation-empty">代理未连接</div>
              ) : matches.length === 0 ? (
                <div className="agent-invocation-empty">
                  没有匹配的{pickingThread ? "线程" : trigger.prefix === "$" ? "技能" : "命令或技能"}
                </div>
              ) : (
                matches.map((entry, index) => (
                  <button
                    key={`${entry.source}:${entry.token}`}
                    type="button"
                    role="option"
                    aria-selected={index === menuIndex % matches.length}
                    disabled={!!entry.local && busy}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setMenuIndex(index)}
                    onClick={() => chooseInvocation(entry)}
                  >
                    <span className="agent-invocation-name max-w-[55%] truncate" title={entry.label}>
                      {entry.group === "Bot" ? `@${entry.label}` : entry.label}
                    </span>
                    <span className="agent-invocation-description">
                      {entry.description}
                    </span>
                    <span className="agent-invocation-source">
                      {entry.local
                        ? "Codev"
                        : entry.group === "Bot"
                          ? `Bot · ${entry.source}`
                          : entry.group === "技能"
                            ? `${entry.source} · 技能`
                            : entry.source}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        )}
        <div className="agent-composer-controls">
          {(nativePi || session.capabilities.supportsModelSelection) && (
            <Popover open={modelOpen} onOpenChange={openModelPicker}>
              <PopoverTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={
                    nativePi
                      ? !connected ||
                        starting ||
                        modelLoading ||
                        session.readOnly
                      : modelOrThinkingDisabled
                  }
                  className="agent-model-trigger"
                  title={
                    (session.model
                      ? `${session.model.provider ?? ""} / ${session.model.id}`
                      : "选择当前代理的模型") + deferHint
                  }
                >
                  {modelLabel}
                </Button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-80 max-w-[90vw] p-2">
                {nativePi && (
                  <div className="mb-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span>
                      {busy && activeModelName
                        ? `本轮使用：${activeModelName}`
                        : "最新模型目录"}
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={modelLoading}
                      onClick={() => openModelPicker(true)}
                    >
                      {modelLoading ? "刷新中…" : "刷新列表"}
                    </Button>
                  </div>
                )}
                {modelConfigurationError && (
                  <p role="status" className="mb-2 text-xs text-destructive">
                    {modelConfigurationError}
                  </p>
                )}
                {nativePi && !session.instanceId && session.error && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="mb-2"
                    onClick={() => void action("session.connect")}
                  >
                    重新连接当前会话
                  </Button>
                )}
                <Input
                  autoFocus
                  placeholder="搜索当前代理模型"
                  aria-label="搜索当前代理模型"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  className="mb-2 h-8 text-xs!"
                />
                {nativePi && !session.models.length && (
                  <p className="p-2 text-xs text-muted-foreground">
                    没有可用模型，请检查 Pi 的共享模型和登录配置。
                  </p>
                )}
                <div className="reader-scrollbar max-h-64 overflow-y-auto">
                  {session.models
                    .filter((m) =>
                      `${m.provider ?? ""} ${m.name ?? ""} ${m.id}`
                        .toLowerCase()
                        .includes(filter.toLowerCase()),
                    )
                    .map((model) => (
                      <button
                        key={`${model.provider}:${model.id}`}
                        className="agent-model-option"
                        type="button"
                        disabled={
                          modelLoading || Boolean(session.modelCatalogError)
                        }
                        aria-current={
                          model.id === session.model?.id &&
                          model.provider === session.model?.provider
                        }
                        onClick={() => {
                          setModelOpen(false);
                          void action("session.model", {
                            provider: model.provider,
                            modelId: model.id,
                          });
                        }}
                      >
                        <span>{model.name || model.id}</span>
                        <small>
                          {model.provider ? `${model.provider} / ` : ""}
                          {model.id}
                          {model.requiresReload ? " · 使用前加载新配置" : ""}
                        </small>
                      </button>
                    ))}
                </div>
              </PopoverContent>
            </Popover>
          )}
          {(session.capabilities.supportsThinking ||
            modelPending ||
            (nativePi && session.modelPending)) && (
            <Select
              disabled={modelOrThinkingDisabled}
              value={session.thinkingLevel || undefined}
              onValueChange={(level) =>
                void action("session.thinking", { level })
              }
            >
              <SelectTrigger
                size="sm"
                className="agent-composer-select"
                aria-label="思考等级"
                title={`思考等级${deferHint}`}
              >
                <SelectValue
                  placeholder={modelPending ? "思考等级加载中…" : "思考等级"}
                >
                  {modelPending && session.thinkingLevel
                    ? session.thinkingLevel
                    : undefined}
                </SelectValue>
              </SelectTrigger>
              <SelectContent position="popper" align="start">
                {session.thinkingLevels.map((level) => (
                  <SelectItem key={level} value={level}>
                    {level}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {session.configOptions
            .filter(
              (o) =>
                o.category !== "model" &&
                o.category !== "thought_level" &&
                o.category !== "thinking" &&
                !o.id.includes("thinking") &&
                o.id !== "model" &&
                !(
                  session.capabilities.hidesModeConfigOption &&
                  (o.id === "collaboration_mode" || o.id === "fast-mode")
                ),
            )
            .map((option) => {
              const optionChoices = choices(option);
              if (option.type === "boolean") {
                const checked = option.currentValue === "true";
                return (
                  <label
                    key={option.id}
                    className="agent-setting-pill cursor-pointer"
                    title={`${option.name}${deferHint}`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={configDisabled}
                      onChange={(e) =>
                        void action("session.config", {
                          configId: option.id,
                          value: e.target.checked ? "true" : "false",
                        })
                      }
                    />
                    <span className="agent-setting-pill-label">
                      {option.name}
                    </span>
                  </label>
                );
              }
              const selectableChoices = optionChoices.filter(
                (choice) => choice.value,
              );
              if (!selectableChoices.length) return null;
              return (
                <Select
                  key={option.id}
                  disabled={configDisabled}
                  value={option.currentValue || undefined}
                  onValueChange={(value) =>
                    void action("session.config", {
                      configId: option.id,
                      value,
                    })
                  }
                >
                  <SelectTrigger
                    size="sm"
                    className="agent-composer-select"
                    aria-label={option.name}
                    title={`${option.name}${deferHint}`}
                  >
                    <SelectValue placeholder={option.name} />
                  </SelectTrigger>
                  <SelectContent position="popper" align="start">
                    {selectableChoices.map((choice) => (
                      <SelectItem key={choice.value} value={choice.value}>
                        {choice.name || choice.label || choice.value}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              );
            })}
          {!mobile && <BrowserGrantButton sessionId={session.id} grant={draft.browser} task={browserTask} disabled={busy || !connected || session.readOnly} />}
          {!mobile && (
            <VoiceInputButton
              disabled={!connected || session.readOnly}
              onText={(text) => {
                const current =
                  useAgentStore.getState().drafts[session.id]?.text ?? "";
                update({
                  text: `${current}${current && !/\s$/.test(current) ? " " : ""}${text}`,
                });
                input.current?.focus();
              }}
            />
          )}
          <span className="flex-1" />
          <ContextViz
            session={session}
            onCompact={() => void action("session.compact")}
          />
          {busy && !starting && (
            <Button
              size="icon-sm"
              variant="secondary"
              className="rounded-full agent-stop-pulse"
              title={
                awaitingBackground ? "停止后台任务并结束回合" : "停止当前任务"
              }
              aria-label={
                awaitingBackground ? "停止后台任务并结束回合" : "停止当前任务"
              }
              disabled={!connected || session.state === "stopping"}
              onClick={() => void action("session.cancel")}
            >
              <span className="size-2.5 rounded-xs bg-current" />
            </Button>
          )}
          {(!busy || starting || session.capabilities.supportsQueue) && (
            <Button
              size="icon-sm"
              className="rounded-full"
              title={sendLabel}
              aria-label={sendLabel}
              disabled={
                sending ||
                waitingToSend ||
                !connected ||
                session.readOnly ||
                modelUnavailable ||
                (!draftHasPayload(draft) && !draft.sessionRefs?.length)
              }
              onClick={() => void send(false)}
            >
              <HugeiconsIcon icon={ArrowUp01Icon} size={16} />
            </Button>
          )}
        </div>
      </div>
      {!chatMode && !compact && (
        <BranchDropdown
          cwd={cwd}
          harnessId={session.harnessId}
          disabled={session.readOnly}
        />
      )}
    </footer>
  );
}
