import type {
  AgentImage,
  ConnectionOptions,
  Harness,
  HostOperation,
  OrchestrationSettings,
  PiPathAttachment,
  SessionReference,
  SessionSummary,
  SessionView,
  Workspace,
} from "@/shared/host-rpc";

import type { QuoteSnippet } from "../ComposerQuoteBar";

export type Draft = {
  text: string;
  images: AgentImage[];
  files?: PiPathAttachment[];
  sessionRefs?: SessionReference[];
  browser?: import("@/shared/host-rpc").BrowserGrant;
  localCommand?: "compact" | "fork" | null;
};

export type AgentNoticeLevel = "info" | "warning" | "error";

export type AgentState = {
  connection: string;
  error: string;
  serverId: string | null;
  mobile: boolean;
  workspaces: Workspace[];
  sessions: Record<string, SessionSummary>;
  views: Record<string, SessionView>;
  harnesses: Harness[];
  selected: string | null;
  workspaceId: string | null;
  harnessId: string;
  slots: Array<string | null>;
  activeViewport: number;
  opened: string[];
  drafts: Record<string, Draft>;
  quotesBySession: Record<string, QuoteSnippet[]>;
  addQuote: (sessionId: string, text: string, entryId?: string) => void;
  removeQuote: (sessionId: string, quoteId: string) => void;
  clearQuotes: (sessionId: string) => void;
  openInSideSlot: (parentId: string, childView: SessionView) => void;
  sendRevisions: Record<string, number>;
  inflightPrompts: Record<string, number>;
  browserEnabled: boolean;
  setBrowserEnabled: (enabled: boolean) => void;
  orchestrationSettings: OrchestrationSettings;
  setOrchestrationSettings: (
    next: Partial<OrchestrationSettings>,
  ) => Promise<void>;
  promoteSubagent: (id: string) => Promise<void>;
  quickHarnesses: string[];
  projectHarnesses: Record<string, string[]>;
  unread: string[];
  needsAttentionCount: number;
  attentionPrefs: import("@/shared/host-rpc").AttentionPrefs;
  initDesktop: () => Promise<void>;
  connectRemote: (options: ConnectionOptions) => void;
  select: (id: string, viewport?: number) => Promise<void>;
  createSession: (workspaceId?: string, harnessId?: string) => Promise<void>;
  createChatSession: (harnessId?: string) => Promise<void>;
  setQuickHarnesses: (harnessIds: string[]) => Promise<void>;
  setProjectHarnesses: (
    workspaceId: string,
    harnessIds: string[],
  ) => Promise<void>;
  addWorkspace: (cwd: string) => Promise<Workspace>;
  setWorkspace: (id: string) => void;
  setHarness: (id: string) => void;
  setDraft: (id: string, draft: Partial<Draft>) => void;
  bumpSend: (id: string) => void;
  setSlots: (slots: Array<string | null>) => void;
  focusViewport: (index: number) => void;
  command: <T = unknown>(
    operation: HostOperation,
    payload?: unknown,
    id?: string,
  ) => Promise<T>;
  report: (error: unknown, level?: AgentNoticeLevel) => void;
};
