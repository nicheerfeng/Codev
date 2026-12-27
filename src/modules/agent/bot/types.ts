import type { LivingSpritePaletteId } from "@/shared/bot-orb";

export type BotRole = "chief" | "project";

export type BotAvatarKey =
  | "orbit"
  | "beacon"
  | "sprout"
  | "compass"
  | "crystal"
  | "shield";

export interface BotActorConfig {
  heartbeatIntervalMins?: number | null;
}

export interface BotBinding {
  id: string;
  role: BotRole;
  workspaceId: string;
  sessionId: string;
  displayName: string;
  customName: boolean;
  avatar: BotAvatarKey;
  homeDir: string;
  rotationEpoch: number;
  config: BotActorConfig;
  lastDigest?: string;
  boundAt: number;
  updatedAt: number;
}

export interface BotHostConfig {
  enabled: boolean;
  autoHandoff: boolean;
  handoffThresholdPercent: number;
  chiefSoulTemplate: string;
  projectSoulTemplate: string;
  runtimeProtocolNote: string;
  projectInitPrompt: string;
  projectDistillPrompt: string;
  chiefReflectPrompt: string;
  heartbeatPrompt: string;
}

export interface BotUiConfig {
  orbVisible: boolean;
  alwaysOnTop: boolean;
  appearanceId: string;
  spritePalette?: LivingSpritePaletteId;
  orbSize: number;
  petSize: number;
  idleOpacity: number;
  includeCodexPets: boolean;
}

export interface BotConfig extends BotHostConfig, BotUiConfig {}

export type BlackboardEntryKind = "milestone" | "blocker" | "decision" | "note";
export type BlackboardStatus = "active" | "flagged" | "resolved" | "purged";

export interface BlackboardEntry {
  id: string;
  authorBotId: string;
  authorName: string;
  workspaceId?: string;
  kind: BlackboardEntryKind;
  content: string;
  status: BlackboardStatus;
  flagReason?: string;
  resolvedBy?: string;
  createdAt: number;
  updatedAt: number;
}

export type InboxSeverity = "needs_you" | "fyi";
export type InboxKind =
  | "approval"
  | "decision"
  | "handoff"
  | "digest"
  | "transfer"
  | "mirror"
  | "growth";
export type InboxStatus = "open" | "answered" | "dismissed";

export interface InboxItem {
  id: string;
  botId: string;
  botName: string;
  sessionId?: string;
  requestId?: string;
  severity: InboxSeverity;
  kind: InboxKind;
  title: string;
  summary: string;
  options?: string[];
  status: InboxStatus;
  answer?: string;
  createdAt: number;
  resolvedAt?: number;
}

export type BotMailStatus =
  | "queued"
  | "delivering"
  | "accepted"
  | "replied"
  | "failed"
  | "timed_out"
  | "cancelled"
  | "unknown";

export interface BotFanOutTarget {
  mailId?: string;
  actorId: string;
  sessionId?: string;
  displayName?: string;
  avatar?: BotAvatarKey;
  status?: BotMailStatus;
  replyBody?: string | null;
  accepted: boolean;
  error?: string;
}

export interface BotFanOutRun {
  fanoutId: string;
  threadKey: string;
  text: string;
  targets: BotFanOutTarget[];
  createdAt: number;
}

export interface PendingBotAction {
  id: string;
  kind: "prompt" | "inbox_answer" | "board_post";
  payload: Record<string, unknown>;
  createdAt: number;
}

export type BotOrbMood = "idle" | "working" | "alert";

export interface BotFloatPosition {
  x: number;
  y: number;
}

export type BotWorkspaceTab = "chat" | "inbox" | "board";
