import type { Capabilities, SubagentMeta } from "./generated/contracts";
export type {
  Capabilities,
  HarnessRuntimeComponent,
  HarnessRuntimeStatus,
  HostErrorCode,
  HostErrorPayload,
  OrchestrationSettings,
  RunOutcome,
  SubagentMeta,
} from "./generated/contracts";

export type ConnectionOptions = { endpoint: string; token: string };

export type Harness = {
  id: string;
  displayName: string;
  kind: "nativePi" | "acp";
  command: string;
  args: string[];
  installed: boolean;
  capabilities: Capabilities;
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

export type Workspace = {
  id: string;
  cwd: string;
  title: string;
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
};

export type PendingRequest = {
  id: string;
  kind: string;
  title: string;
  message: string;
  options: Array<string | { optionId: string; name: string; kind?: string }>;
  defaultValue: string;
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
  unreadMail?: number;
  instanceId: string | null;
  revision?: number;
  state: string;
  error?: string | null;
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

export type VcsCounts = {
  staged: number;
  modified: number;
  untracked: number;
  conflicted: number;
};

export type VcsEntry = {
  path: string;
  indexStatus: string;
  worktreeStatus: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  conflicted: boolean;
  renameFrom?: string;
};

export type VcsRemoteInfo = {
  name: string;
  fetchUrl: string;
  pushUrl: string;
};

export type VcsSnapshot = {
  snapshotId: number;
  worktreeRoot: string;
  commonGitDir: string;
  isWorktree: boolean;
  repoName: string;
  repoState:
    | "Normal"
    | "Merging"
    | "Rebasing"
    | "CherryPicking"
    | "Reverting"
    | "Detached"
    | "Empty"
    | string;
  headOid: string;
  branch: string;
  detached: boolean;
  empty: boolean;
  upstream?: string;
  ahead: number;
  behind: number;
  counts: VcsCounts;
  entries: VcsEntry[];
  remotes: VcsRemoteInfo[];
  authorConfigured: boolean;
  truncated: boolean;
};

export type VcsBranch = {
  name: string;
  fullName: string;
  remote?: string;
  isCurrent: boolean;
  isRemote: boolean;
  upstream?: string;
  ahead: number;
  behind: number;
  commitOid: string;
  subject: string;
  worktreePath?: string;
};

export type VcsWorktree = {
  path: string;
  headOid: string;
  branch?: string;
  isMain: boolean;
  isLocked: boolean;
  lockReason?: string;
  prunable: boolean;
  sessionIds: string[];
};

export type VcsRefBadge = {
  label: string;
  kind: "head" | "local" | "remote" | "tag" | string;
};

export type VcsCommit = {
  hash: string;
  shortHash: string;
  parents: string[];
  subject: string;
  body: string;
  author: string;
  email: string;
  timestamp: number;
  dateDisplay: string;
  refs: VcsRefBadge[];
};

export type VcsCommitFile = {
  path: string;
  status: string;
  oldPath?: string;
  additions: number;
  deletions: number;
};

export type VcsCommitDetail = {
  commit: VcsCommit;
  files: VcsCommitFile[];
};

export type VcsStashEntry = {
  index: number;
  refName: string;
  message: string;
  branch?: string;
  dateDisplay: string;
};

export type VcsDiffPayload = {
  path: string;
  originalLabel: string;
  modifiedLabel: string;
  original: string;
  modified: string;
  unified: string;
  truncated: boolean;
  binary: boolean;
};

export type VcsConflictVersions = {
  path: string;
  base: string;
  ours: string;
  theirs: string;
  working: string;
  oursLabel: string;
  theirsLabel: string;
};

export type VcsDoctorIssue = {
  id: string;
  severity: "error" | "warning" | "info" | string;
  title: string;
  detail: string;
  fixable: boolean;
};

export type VcsDoctorReport = {
  gitInstalled: boolean;
  gitVersion?: string;
  gitPath?: string;
  isRepo: boolean;
  userName?: string;
  userEmail?: string;
  defaultBranch?: string;
  autocrlf?: string;
  pullRebase?: string;
  fetchPrune?: string;
  credentialHelper?: string;
  ghInstalled: boolean;
  ghAuthenticated: boolean;
  issues: VcsDoctorIssue[];
};

export type VcsTurnFileSummary = {
  path: string;
  status: string;
  staged: boolean;
  untracked: boolean;
  additions?: number;
  deletions?: number;
};

export type VcsTurnDiffSummary = {
  turnId: string;
  worktreeRoot: string;
  branch: string;
  baseHeadOid: string;
  headOid: string;
  changedFiles: VcsTurnFileSummary[];
  newCommits: number;
  dirtyBefore: number;
  dirtyAfter: number;
};

export type ForgeRepoRef = {
  provider: string;
  host: string;
  owner: string;
  repo: string;
  fullName: string;
};

export type ForgeRepoOption = {
  fullName: string;
  owner: string;
  repo: string;
  host: string;
  private: boolean;
  openIssuesCount: number;
  updatedAt: string;
  localRoot?: string;
};

export type ForgeTarget =
  | string
  | {
      root?: string;
      repoFullName?: string;
      host?: string;
    };

export type ForgeAuthStatus = {
  source: "pat" | "gh" | "none" | string;
  authenticated: boolean;
  login?: string;
  hasSavedPat: boolean;
  ghInstalled: boolean;
  imageRepo?: string;
};

export type ForgeUploadedImage = {
  url: string;
  repoFullName: string;
  branch: string;
  path: string;
  usedFallbackRepo: boolean;
};

export type ForgeLabel = {
  name: string;
  color: string;
};

export type ForgeNotification = {
  id: string;
  reason: string;
  unread: boolean;
  subjectType: string;
  title: string;
  number?: number;
  repoFullName: string;
  htmlUrl: string;
  updatedAt: string;
};

export type ForgeIssue = {
  id: number;
  number: number;
  title: string;
  state: string;
  body: string;
  author: string;
  labels: ForgeLabel[];
  commentsCount: number;
  updatedAt: string;
  htmlUrl: string;
  isAssignedToMe: boolean;
};

export type ForgeComment = {
  id: number;
  author: string;
  body: string;
  createdAt: string;
  htmlUrl: string;
};

export type ForgeCheckRun = {
  id: number;
  name: string;
  status: string;
  conclusion?: string;
  htmlUrl: string;
};

export type ForgePullRequest = {
  id: number;
  number: number;
  title: string;
  state: string;
  draft: boolean;
  body: string;
  author: string;
  headRef: string;
  baseRef: string;
  headSha: string;
  updatedAt: string;
  htmlUrl: string;
  checksStatus: "success" | "failure" | "pending" | "neutral" | string;
};

export type ForgePrFile = {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
};

export type ForgeInboxSnapshot = {
  repo?: ForgeRepoRef;
  auth: ForgeAuthStatus;
  notifications: ForgeNotification[];
  issues: ForgeIssue[];
  pulls: ForgePullRequest[];
  unreadCount: number;
  lastSyncedAt: number;
  error?: string;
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
  | { type: "event"; event: HostEvent };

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
