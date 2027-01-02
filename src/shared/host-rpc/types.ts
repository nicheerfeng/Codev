import type {
  Capabilities,
  ForgeInboxSnapshot,
  HarnessDescriptor,
  PendingRequest,
  SubagentMeta,
  TmpForkMeta,
  VcsSnapshot,
  Workspace as GeneratedWorkspace,
} from "./generated/contracts";
export type {
  BlackboardRow,
  BotActorConfig,
  BotActorRow,
  Capabilities,
  ForgeAuthStatus,
  ForgeCheckRun,
  ForgeComment,
  ForgeInboxSnapshot,
  ForgeIssue,
  ForgeLabel,
  ForgeNotification,
  ForgePrFile,
  ForgePullRequest,
  ForgeRepoOption,
  ForgeRepoRef,
  ForgeUploadedImage,
  FreedomInboxRow,
  HarnessDescriptor,
  HarnessRuntimeComponent,
  HarnessRuntimeStatus,
  HostErrorCode,
  HostErrorPayload,
  OrchestrationSettings,
  PendingRequest,
  RunOutcome,
  SubagentMeta,
  TmpForkMeta,
  VcsBranch,
  VcsCommit,
  VcsCommitDetail,
  VcsCommitFile,
  VcsConflictVersions,
  VcsCounts,
  VcsDiffPayload,
  VcsDoctorIssue,
  VcsDoctorReport,
  VcsEntry,
  VcsRefBadge,
  VcsRemoteInfo,
  VcsSnapshot,
  VcsStashEntry,
  VcsTurnDiffSummary,
  VcsTurnFileSummary,
  VcsWorktree,
} from "./generated/contracts";

export type ConnectionOptions = { endpoint: string; token: string };

export type Harness = Omit<HarnessDescriptor, "kind"> & {
  kind: "nativePi" | "acp";
};

export function isPiHarness(
  harnessOrId?: string | { id?: string; kind?: string } | null,
): boolean {
  if (!harnessOrId) return false;
  if (typeof harnessOrId === "object") {
    if (harnessOrId.kind) return harnessOrId.kind === "nativePi";
    return isPiHarness(harnessOrId.id);
  }
  return harnessOrId === "pi" || harnessOrId === "pi-rust";
}

export type Workspace = Omit<GeneratedWorkspace, "manual" | "kind"> & {
  manual?: boolean;
  kind?: "regular" | "chat";
};

export function isChatWorkspace(
  workspace?: Pick<Workspace, "kind"> | null,
): boolean {
  return workspace?.kind === "chat";
}

export type Model = {
  id: string;
  provider?: string;
  name?: string;
  contextWindow?: number;
  configId?: string;
  requiresReload?: boolean;
  input?: string[];
};

export type AgentImage = {
  type: "image";
  id?: string;
  data: string;
  mimeType: string;
  thumbnailData?: string;
  uri?: string;
  unavailable?: boolean;
};

export type AgentMessage = {
  id: string;
  kind: string;
  role: string;
  text: string;
  thinking: string;
  toolName: string;
  toolCallId: string;
  toolKind?: string;
  arguments: unknown;
  diff?: unknown;
  locations?: Array<{ path?: string; line?: number }>;
  isError?: boolean;
  status: string;
  images: AgentImage[];
  streaming: boolean;
  rawKind: string;
  createdAt?: number;
  sourceEventId?: string;
  optimisticId?: string;
};

export type ConfigChoice = {
  value: string;
  name?: string;
  label?: string;
  options?: ConfigChoice[];
};

export type ConfigOption = {
  id: string;
  name: string;
  category?: string;
  type?: string;
  currentValue: string;
  options: ConfigChoice[];
};

export type SessionSummary = {
  id: string;
  workspaceId: string;
  harnessId: string;
  title: string;
  updatedAt: number;
  archived: boolean;
  pinned: boolean;
  readOnly: boolean;
  imported: boolean;
  temporary?: boolean;
  subagent?: SubagentMeta | null;
  tmpFork?: TmpForkMeta | null;
  unreadMail?: number;
  instanceId: string | null;
  revision?: number;
  state: string;
  error?: string | null;
  pendingRequestCount?: number;
  preview?: string;
};

export type SessionView = SessionSummary & {
  nativeSessionId?: string | null;
  nativeSessionPath?: string | null;
  _messageOrder?: string[];
  capabilities: Capabilities;
  messages: AgentMessage[];
  models: Model[];
  model: Model | null;
  activeModel?: Model | null;
  modelPending?: boolean;
  modelCatalogVersion?: number;
  modelCatalogError?: string | null;
  modelSelectionError?: string | null;
  thinkingLevels: string[];
  thinkingLevel: string;
  configOptions: ConfigOption[];
  commands: Array<{
    name: string;
    description?: string;
    source?: string;
    input?: { hint?: string } | null;
  }>;
  pendingRequests: PendingRequest[];
  queuePaused?: boolean;
  queue: Array<{
    id?: string;
    index?: number;
    text: string;
    imageCount?: number;
    sessionRefs?: import("./generated/contracts").SessionReference[];
    images?: AgentImage[];
    steer?: boolean;
    origin?: string;
    originLabel?: string;
  }>;
  context: {
    tokens?: number;
    window?: number;
    percent?: number;
    used?: number;
    size?: number;
    [key: string]: unknown;
  };
  statuses?: Record<string, unknown> & {
    compaction?: {
      outcome: "running" | "completed" | "failed" | "aborted";
      startedAt?: number;
      tokensBefore?: number;
      estimatedTokensAfter?: number;
      error?: string;
    };
  };
  historyLoaded: boolean;
  historyOffset: number;
  historyAvailable: boolean;
  truncated: boolean;
};

export type PiRustStatus = {
  state: "unsupported" | "notInstalled" | "installing" | "ready" | "broken";
  version: string;
  installEnabled: boolean;
  progress?: {
    stage:
      | "starting"
      | "connecting"
      | "downloading"
      | "verifying"
      | "extracting"
      | "probing"
      | "publishing"
      | "cleaning";
    receivedBytes: number;
    totalBytes: number;
  } | null;
  uninstallEnabled?: boolean;
  error?: string | null;
};

export type PairedDevices = {
  devices: Array<{
    id: string;
    name: string;
    pairedAt: number;
    revoked: boolean;
  }>;
  remoteReadOnlyDevices?: string[];
  pending: Array<{ id: string; name: string; expiresAt: number }>;
  hasActiveChallenge?: boolean;
};

export type ForgeTarget =
  | string
  | {
      root?: string;
      repoFullName?: string;
      host?: string;
    };

export type ParsedVcsError = {
  code: string | null;
  message: string;
};

export function parseVcsError(error: unknown): ParsedVcsError {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const match = raw.match(/^\[vcs:([A-Za-z0-9_]+)\]\s*(.*)$/s);
  if (!match) return { code: null, message: raw };
  return { code: match[1] ?? null, message: match[2] ?? raw };
}

export function normalizeVcsPath(path: string): string {
  const forward = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return /^[A-Za-z]:\//.test(forward) ? forward.toLowerCase() : forward;
}

export type HostSnapshot = {
  protocolVersion: number;
  serverId: string;
  sequence: number;
  workspaces: Workspace[];
  sessions: SessionSummary[];
  harnesses: Harness[];
  vcsSnapshots?: VcsSnapshot[];
  forgeInboxes?: ForgeInboxSnapshot[];
  unreadSessionIds?: string[];
  needsAttentionCount?: number;
  attentionPrefs?: import("./generated/contracts").AttentionPrefs;
};

export type HostEvent = {
  protocolVersion: number;
  sequence: number;
  kind: string;
  sessionId?: string;
  instanceId?: string;
  payload: unknown;
};

export type Frame =
  | { type: "snapshot" | "resync"; snapshot: HostSnapshot }
  | { type: "event"; event: HostEvent }
  | {
      type: "replay_ready";
      protocolVersion: number;
      serverId: string;
      sequence: number;
    }
  | { type: "resync_required"; sequence: number };

export const isBusy = (session?: SessionSummary) =>
  !!session &&
  ["starting", "working", "stopping", "compacting"].includes(session.state);

export const statusLabel = (state?: string) =>
  ({
    starting: "连接中",
    working: "运行中",
    stopping: "停止中",
    compacting: "压缩中",
    idle: "就绪",
    stopped: "未连接",
    crashed: "连接中断",
    suspended: "已挂起",
  })[state ?? ""] ?? "未连接";

export const choices = (option: ConfigOption) =>
  option.options.flatMap((o) => o.options ?? [o]);
