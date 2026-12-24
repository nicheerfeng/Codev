import type { BotOrbSkinId, CustomOrbSkinConfig } from "./skins";

export type { BotOrbSkinId, CustomOrbSkinConfig };

export type BotRole = "chief" | "project";

export type BotAvatarKey =
  | "orbit"
  | "beacon"
  | "sprout"
  | "compass"
  | "crystal"
  | "shield";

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
  lastDigest?: string;
  boundAt: number;
  updatedAt: number;
}

export interface BotConfig {
  enabled: boolean;
  orbVisible: boolean;
  orbSize: number;
  idleOpacity: number;
  skinId: BotOrbSkinId;
  customSkin: CustomOrbSkinConfig;
  chiefSoulTemplate: string;
  projectSoulTemplate: string;
  runtimeProtocolNote: string;
}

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
export type InboxKind = "approval" | "decision" | "handoff" | "digest";
export type InboxStatus = "open" | "answered" | "dismissed";

export interface InboxItem {
  id: string;
  botId: string;
  botName: string;
  sessionId?: string;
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

export interface BotFanOutReply {
  botId: string;
  botName: string;
  avatar: BotAvatarKey;
  status: "done" | "working";
  text: string;
  terminal: true;
  createdAt: number;
}

export interface BotThreadMessage {
  id: string;
  threadKey: string;
  role: "user" | "bot" | "fanout";
  text: string;
  mentions?: string[];
  replies?: BotFanOutReply[];
  senderBotId?: string;
  createdAt: number;
}

export type BotOrbMood = "idle" | "working" | "alert";

export interface BotOrbPosition {
  right: number;
  bottom: number;
}

export type BotWorkspaceTab = "chat" | "inbox" | "board";
