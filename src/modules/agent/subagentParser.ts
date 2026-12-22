import type {
  AgentMessage,
  RunOutcome,
  SubagentAccessMode,
} from "@/shared/host-rpc";

export type SubagentOp =
  | "spawn"
  | "wait"
  | "send"
  | "rename"
  | "stop"
  | "list"
  | "read"
  | "archive"
  | "models";

export type ParsedSubagentResultRow = {
  sessionId?: string;
  name?: string;
  runSeq?: number;
  completedSeq?: number;
  state?: string;
  lastOutcome?: RunOutcome | null;
  summary?: string;
};

export type ParsedSubagentCall = {
  op: SubagentOp;
  command: string;
  sessionId?: string;
  runSeq?: number;
  name?: string;
  role?: string | null;
  harnessId?: string;
  model?: string | null;
  accessMode?: SubagentAccessMode;
  state?: string;
  lastOutcome?: RunOutcome | null;
  summary?: string;
  results?: ParsedSubagentResultRow[];
};

const AGENT_CMD_RE =
  /(?:^|[\s"'\\/])(?:codev(?:-server)?(?:\.exe)?)["']?\s+agent\s+(spawn|wait|send|rename|stop|list|read|archive|models)(?:\s|$)/i;

function readStringArg(args: unknown, keys: string[]): string | undefined {
  if (!args || typeof args !== "object") return undefined;
  const obj = args as Record<string, unknown>;
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string" && val.trim()) return val;
  }
  return undefined;
}

function extractFlag(cmd: string, flag: string): string | undefined {
  const re = new RegExp(`(?:^|\\s)${flag}\\s+(?:"([^"]+)"|'([^']+)'|(\\S+))`);
  const m = cmd.match(re);
  return m ? (m[1] ?? m[2] ?? m[3]) : undefined;
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function isSubagentCommandText(command?: string): boolean {
  return !!command && AGENT_CMD_RE.test(command);
}

export function parseSubagentToolCall(
  message: Pick<AgentMessage, "toolName" | "arguments" | "text">,
): ParsedSubagentCall | null {
  const command =
    readStringArg(message.arguments, [
      "command",
      "cmd",
      "CommandLine",
      "commandLine",
    ]) ?? (typeof message.arguments === "string" ? message.arguments : "");
  const match = command.match(AGENT_CMD_RE);
  if (!match) return null;
  const op = match[1].toLowerCase() as SubagentOp;

  const out: ParsedSubagentCall = {
    op,
    command,
    name: extractFlag(command, "--name"),
    role: extractFlag(command, "--role") ?? null,
    harnessId: extractFlag(command, "--harness"),
    model: extractFlag(command, "--model") ?? null,
  };
  const accessFlag = extractFlag(command, "--access");
  if (accessFlag === "read_only" || accessFlag === "workspace_write") {
    out.accessMode = accessFlag;
  }
  if (!out.name && (op === "send" || op === "rename" || op === "stop" || op === "read" || op === "archive")) {
    const afterOp = command.slice((match.index ?? 0) + match[0].length).trim();
    const firstToken = afterOp.split(/\s+/)[0]?.replace(/^["']|["']$/g, "");
    if (firstToken && !firstToken.startsWith("-")) {
      out.name = firstToken;
    }
  }

  const json = message.text ? parseJsonObject(message.text) : null;
  if (json) {
    if (typeof json.sessionId === "string") out.sessionId = json.sessionId;
    if (typeof json.runSeq === "number") out.runSeq = json.runSeq;
    if (typeof json.name === "string") out.name = json.name;
    if (typeof json.role === "string" || json.role === null)
      out.role = json.role as string | null;
    if (typeof json.harnessId === "string") out.harnessId = json.harnessId;
    if (typeof json.model === "string" || json.model === null)
      out.model = json.model as string | null;
    if (json.accessMode === "read_only" || json.accessMode === "workspace_write") {
      out.accessMode = json.accessMode;
    }
    if (typeof json.state === "string") out.state = json.state;
    if (typeof json.lastOutcome === "string") {
      out.lastOutcome = json.lastOutcome as RunOutcome;
    }
    if (typeof json.summary === "string") out.summary = json.summary;
    if (Array.isArray(json.results)) {
      out.results = json.results
        .filter((r): r is Record<string, unknown> => !!r && typeof r === "object")
        .map((r) => ({
          sessionId: typeof r.sessionId === "string" ? r.sessionId : undefined,
          name: typeof r.name === "string" ? r.name : undefined,
          runSeq: typeof r.runSeq === "number" ? r.runSeq : undefined,
          completedSeq:
            typeof r.completedSeq === "number" ? r.completedSeq : undefined,
          state: typeof r.state === "string" ? r.state : undefined,
          lastOutcome:
            typeof r.lastOutcome === "string"
              ? (r.lastOutcome as RunOutcome)
              : null,
          summary: typeof r.summary === "string" ? r.summary : undefined,
        }));
      if (!out.sessionId && out.results.length === 1) {
        const only = out.results[0];
        out.sessionId = only.sessionId;
        out.name = out.name ?? only.name;
        out.runSeq = out.runSeq ?? only.runSeq;
        out.state = out.state ?? only.state;
        out.lastOutcome = out.lastOutcome ?? only.lastOutcome;
        out.summary = out.summary ?? only.summary;
      }
    }
  }
  return out;
}
