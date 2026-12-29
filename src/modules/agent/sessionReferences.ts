import type {
  SessionReference,
  SessionSummary,
  Workspace,
} from "@/shared/host-rpc";

export function referenceTrigger(before: string) {
  // Keep email addresses, package names and pasted links untouched.
  const match = before.match(
    /(?:^|[\s\p{Script=Han}，。！？、（(：:])@([^@\s/\\]{0,80})$/u,
  );
  if (!match) return null;
  return {
    prefix: "@" as const,
    start: before.length - match[1].length - 1,
    end: before.length,
    query: match[1],
  };
}

export function referenceChoices(
  current: Pick<SessionSummary, "id" | "workspaceId">,
  sessions: Record<string, SessionSummary>,
  workspaces: Workspace[],
  selected: SessionReference[],
  query: string,
  all: boolean,
) {
  const names = new Map(workspaces.map((w) => [w.id, w.title || w.cwd]));
  const needle = query.toLowerCase();
  return Object.values(sessions)
    .filter(
      (s) =>
        s.id !== current.id &&
        !s.temporary &&
        !s.archived &&
        names.has(s.workspaceId) &&
        (all || s.workspaceId === current.workspaceId) &&
        !selected.some((r) => r.id === s.id) &&
        [s.title, s.harnessId, names.get(s.workspaceId), s.id].some((value) =>
          value?.toLowerCase().includes(needle),
        ),
    )
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 40)
    .map((s) => ({
      token: s.id,
      label: s.title || "未命名线程",
      source: s.harnessId.replace(/^acp:/, ""),
      description: [names.get(s.workspaceId), s.id.slice(-6)].join(" · "),
      group: "线程" as const,
    }));
}

export function mergeReferences(...groups: (SessionReference[] | undefined)[]) {
  const refs = new Map<string, SessionReference>();
  for (const group of groups)
    for (const ref of group ?? []) refs.set(ref.id, ref);
  return [...refs.values()];
}

// Only parse the complete host-formatted trailer. Pasted addresses don't grant access.
const UNIFIED_CODEV_TRAILER =
  /\r?\n\r?\n<codev\s+cli="[^"]*">\r?\n([\s\S]*?)\r?\n<\/codev>\s*$/;
const BROWSER_TRAILER =
  /\r?\n\r?\n<codev-browser>\r?\n([\s\S]*?)\r?\n<\/codev-browser>\s*$/;
const AGENT_TRAILER =
  /\r?\n\r?\n<codev-agent>\r?\n([\s\S]*?)\r?\n<\/codev-agent>\s*$/;
const WORKSPACE_SESSIONS_TRAILER =
  /\r?\n\r?\n<codev-workspace-sessions>\r?\n([\s\S]*?)\r?\n<\/codev-workspace-sessions>\s*$/;
const BOT_TURN_TRAILER =
  /\r?\n\r?\n<codev-bot-turn\b[^>]*>[\s\S]*?<\/codev-bot-turn>\s*$/;
const BOT_ENVELOPE_OPEN_RE = /\r?\n\r?\n<codev-bot\s+role="[^"]*"[^>]*>\r?\n/;
const BOT_ENVELOPE_CLOSE_RE = /<\/codev-bot>\s*$/;
const BOT_HANDOFF_REQUEST_RE =
  /^<codev-bot-handoff-request>\r?\n[\s\S]*?\r?\n<\/codev-bot-handoff-request>\s*$/;
const BOT_HANDOFF_REQUEST_TRAILER_RE =
  /\r?\n\r?\n<codev-bot-handoff-request>[\s\S]*?<\/codev-bot-handoff-request>\s*$/;

function stripTrailingBotEnvelope(raw: string): string | null {
  if (!BOT_ENVELOPE_CLOSE_RE.test(raw)) return null;
  const openMatches = [...raw.matchAll(new RegExp(BOT_ENVELOPE_OPEN_RE.source, "g"))];
  const lastOpen = openMatches[openMatches.length - 1];
  if (!lastOpen || lastOpen.index === undefined) return null;
  return raw.slice(0, lastOpen.index);
}

function stripTrailingBotInjectedBlocks(raw: string): { next: string; changed: boolean } {
  let current = raw;
  let changed = false;
  const strippedEnvelope = stripTrailingBotEnvelope(current);
  if (strippedEnvelope !== null) {
    current = strippedEnvelope;
    changed = true;
  }
  const turnMatch = current.match(BOT_TURN_TRAILER);
  if (turnMatch) {
    current = current.slice(0, turnMatch.index);
    changed = true;
  }
  const handoffTrailerMatch = current.match(BOT_HANDOFF_REQUEST_TRAILER_RE);
  if (handoffTrailerMatch) {
    current = current.slice(0, handoffTrailerMatch.index);
    changed = true;
  }
  return { next: current, changed };
}

/** Strips host-injected `<codev-bot>` / `<codev-bot-turn>` trailers from a message. */
export function stripBotInjectedTags(raw: string): string {
  let current = raw;
  let changed = true;
  while (changed) {
    const res = stripTrailingBotInjectedBlocks(current);
    current = res.next;
    changed = res.changed;
  }
  const trimmed = current.trim();
  if (BOT_HANDOFF_REQUEST_RE.test(trimmed)) {
    return "整理交接摘要";
  }
  return trimmed;
}
const RUN_TAG_PREFIX = /^<codev-run\s+seq="(\d+)"\s*\/>\r?\n/;
const CRON_TAG_PREFIX = /^<codev-cron\s+id="([^"]+)"\s+title="([^"]*)"\s*\/>\r?\n/;
const SUBAGENT_RESULT_RE =
  /^<codev-subagent-result\s+sessionId="([^"]+)"\s+name="([^"]+)"\s+runSeq="(\d+)"\s+outcome="([^"]+)">\r?\n([\s\S]*?)\r?\n<\/codev-subagent-result>\s*$/;
const MAIL_NOTICE_RE =
  /^<codev-mail\s+id="([^"]+)"\s+from="([^"]+)"\s+fromName="([^"]*)"\s+kind="([^"]+)"\s+hop="(\d+)">\r?\n([\s\S]*?)\r?\n<\/codev-mail>\s*$/;
const MAIL_WAKE_RE =
  /^<codev-mail-wake\s+kind="([^"]+)"\s+unread="(\d+)">\r?\n([\s\S]*?)\r?\n<\/codev-mail-wake>\s*$/;

export type ParsedCronNotice = {
  id: string;
  title: string;
};

export type ParsedSubagentResultNotice = {
  sessionId: string;
  name: string;
  runSeq: number;
  outcome: string;
  summary: string;
};

export type ParsedMailWake = {
  kind: string;
  unread: number;
  body: string;
};

export type ParsedMailNotice = {
  id: string;
  from: string;
  fromName: string;
  kind: string;
  hop: number;
  body: string;
};

export function mailKindLabel(kind: string): string {
  return kind === "ask"
    ? "跨会话提问"
    : kind === "reply"
      ? "回复"
      : kind === "unknown"
        ? "待确认"
        : "来信";
}

export function formatSpecialNoticePreview(parsed: {
  mailNotice: ParsedMailNotice | null;
  mailWake?: ParsedMailWake | null;
  subagentResult: ParsedSubagentResultNotice | null;
}): string {
  if (parsed.mailNotice) {
    return `来自 ${parsed.mailNotice.fromName} 的${mailKindLabel(parsed.mailNotice.kind)}`;
  }
  if (parsed.mailWake) {
    return `邮箱提醒：${parsed.mailWake.unread} 条未读`;
  }
  if (parsed.subagentResult) {
    const r = parsed.subagentResult;
    return `${r.name} #${r.runSeq} (${r.outcome})`;
  }
  return "";
}

export function splitReferences(raw: string) {
  let browser: string | null = null;
  let orchestration = false;
  let subagentResult: ParsedSubagentResultNotice | null = null;
  let mailNotice: ParsedMailNotice | null = null;
  let mailWake: ParsedMailWake | null = null;
  let cronNotice: ParsedCronNotice | null = null;
  let runSeq: number | null = null;

  // Strip host-injected trailing blocks BEFORE matching full-envelope notices,
  // because first-turn wakeups append <codev cli="..."> / legacy blocks after the notice.
  let changed = true;
  while (changed) {
    changed = false;
    const unifiedMatch = raw.match(UNIFIED_CODEV_TRAILER);
    if (unifiedMatch) {
      if (unifiedMatch[1].includes("- agent:")) {
        orchestration = true;
      }
      raw = raw.slice(0, unifiedMatch.index);
      changed = true;
    }
    const agentMatch = raw.match(AGENT_TRAILER);
    if (agentMatch) {
      orchestration = true;
      raw = raw.slice(0, agentMatch.index);
      changed = true;
    }
    const wsSessionsMatch = raw.match(WORKSPACE_SESSIONS_TRAILER);
    if (wsSessionsMatch) {
      raw = raw.slice(0, wsSessionsMatch.index);
      changed = true;
    }
    const browserMatch = raw.match(BROWSER_TRAILER);
    if (browserMatch) {
      browser = browserMatch[1].trim();
      raw = raw.slice(0, browserMatch.index);
      changed = true;
    }
    const botStripped = stripTrailingBotInjectedBlocks(raw);
    if (botStripped.changed) {
      raw = botStripped.next;
      changed = true;
    }
  }
  if (BOT_HANDOFF_REQUEST_RE.test(raw.trim())) {
    raw = "整理交接摘要";
  }

  const runMatch = raw.match(RUN_TAG_PREFIX);
  if (runMatch) {
    runSeq = Number(runMatch[1]);
    raw = raw.slice(runMatch[0].length);
  }
  const cronMatch = raw.match(CRON_TAG_PREFIX);
  if (cronMatch) {
    cronNotice = { id: cronMatch[1], title: cronMatch[2] };
    raw = raw.slice(cronMatch[0].length);
  }

  const resultMatch = raw.trim().match(SUBAGENT_RESULT_RE);
  if (resultMatch) {
    subagentResult = {
      sessionId: resultMatch[1],
      name: resultMatch[2],
      runSeq: Number(resultMatch[3]),
      outcome: resultMatch[4],
      summary: resultMatch[5].trim(),
    };
    return { text: "", refs: [] as SessionReference[], browser, orchestration, subagentResult, mailNotice, mailWake, cronNotice, runSeq };
  }

  const mailMatch = raw.trim().match(MAIL_NOTICE_RE);
  if (mailMatch) {
    mailNotice = {
      id: mailMatch[1],
      from: mailMatch[2],
      fromName: mailMatch[3] || mailMatch[2].slice(-6),
      kind: mailMatch[4],
      hop: Number(mailMatch[5]),
      body: mailMatch[6].trim(),
    };
    return { text: "", refs: [] as SessionReference[], browser, orchestration, subagentResult, mailNotice, mailWake, cronNotice, runSeq };
  }

  const wakeMatch = raw.trim().match(MAIL_WAKE_RE);
  if (wakeMatch) {
    mailWake = {
      kind: wakeMatch[1],
      unread: Number(wakeMatch[2]),
      body: wakeMatch[3].trim(),
    };
    return { text: "", refs: [] as SessionReference[], browser, orchestration, subagentResult, mailNotice, mailWake, cronNotice, runSeq };
  }
  const marker = "\n\n<codev-references>\n";
  const end = raw.trimEnd().replace(/\r\n/g, "\n");
  const at = end.lastIndexOf(marker);
  const refs: SessionReference[] = [];
  if (at < 0 || !end.endsWith("\n</codev-references>"))
    return { text: raw, refs, browser, orchestration, subagentResult, mailNotice, mailWake, cronNotice, runSeq };
  const lines = end.slice(at + marker.length).split("\n");
  if (!lines[lines.length - 2]?.startsWith("Read-only history. Use "))
    return { text: raw, refs, browser, orchestration, subagentResult, mailNotice, mailWake, cronNotice, runSeq };
  for (const line of lines.slice(0, -2)) {
    const match = line.match(/^\[([^\]]*)\]\(codev:\/\/session\/([\w:.-]+)\)$/);
    if (!match) return { text: raw, refs: [], browser, orchestration, subagentResult, mailNotice, mailWake, cronNotice, runSeq };
    refs.push({ title: match[1], id: match[2] });
  }
  return { text: end.slice(0, at), refs, browser, orchestration, subagentResult, mailNotice, mailWake, cronNotice, runSeq };
}
