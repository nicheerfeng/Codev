import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  base64ImageSrc,
  prepareAgentImageFromBytes,
  splitUserAttachmentText,
  withAttachmentPrompt,
} from "./attachments";
import {
  closeImageLightbox,
  getImageLightbox,
  openImageLightbox,
  updateImageLightboxSrc,
} from "../reader/imageLightboxStore";
import {
  moveDisplayedItem,
  promoteLiveOrder,
} from "@/modules/agent/sidebarOrder";
import { AgentHostClient, onHostEvent } from "@/shared/host-rpc";
import { resolveContextPercent } from "./ContextViz";
import { splitInlineThinking } from "./inlineThinking";
import { parsePlanEntries } from "./PlanAndRequest";
import {
  MAX_WARM_BG_VIEWS,
  consumeFrameForTest,
  flushPendingDraftSave,
  mergeView,
  resolveAgentImageSupport,
  shareMessage,
  toSessionSummary,
  useAgentStore,
  withInflightPrompt,
} from "./store";
import {
  collectTurnFileChanges,
  describeToolCall,
  displayCommand,
  groupProcessSteps,
  summarizeProcessBlock,
} from "./toolFormat";
import {
  buildTranscriptBlocks,
  findAwaitingBackgroundTools,
} from "./turnTimeline";
import { formatTurnNavTime } from "./AgentTranscript";
import {
  getAgentReminderPreferences,
  setAgentReminderPreference,
} from "./reminders/preferences";
import {
  hasUnreadTask,
  resetUnreadTasks,
  unreadTaskCount,
} from "./reminders/unreadTasks";
import {
  resetAgentSurfaceForTest,
  setAgentSurfaceForTest,
} from "./reminders/visibility";
import type { AgentMessage, Frame, HostSnapshot, SessionView } from "./types";

function makeMessage(overrides: Partial<AgentMessage> = {}): AgentMessage {
  return {
    id: "m1",
    kind: "message",
    role: "assistant",
    text: "hi",
    thinking: "",
    toolName: "",
    toolCallId: "",
    arguments: null,
    status: "completed",
    images: [],
    streaming: false,
    rawKind: "message",
    ...overrides,
  };
}

function makeView(overrides: Partial<SessionView> = {}): SessionView {
  return {
    id: "s1",
    workspaceId: "w1",
    harnessId: "pi",
    title: "Demo",
    updatedAt: 1,
    archived: false,
    pinned: false,
    readOnly: false,
    imported: false,
    instanceId: "i1",
    revision: 1,
    state: "idle",
    capabilities: {
      supportsResume: true,
      supportsFork: true,
      supportsThinking: true,
      supportsPermission: false,
      supportsImages: true,
      supportsFileMentions: true,
      supportsQueue: true,
      supportsCompaction: true,
      supportsModelSelection: true,
      supportsSkills: true,
      supportsExtensionUi: true,
      supportsContextUsage: true,
      autoConnectOnCreate: false,
      supportsOfflineModelConfig: true,
      supportsWorkspaceSkills: false,
      supportsSlashSkillInvocation: true,
      supportsBackgroundSteerWait: false,
      supportsPartialFork: true,
      isDesktopOnlyManaged: false,
    },
    messages: [],
    models: [],
    model: null,
    thinkingLevels: [],
    thinkingLevel: "",
    configOptions: [],
    commands: [],
    pendingRequests: [],
    queue: [],
    context: {},
    historyLoaded: true,
    historyOffset: 0,
    historyAvailable: true,
    truncated: false,
    ...overrides,
  };
}

describe("agent Phase 1 store & transport contracts", () => {
  it("shareMessage detects structured diff, toolKind, isError, and sourceEventId updates", () => {
    const prev = makeMessage({ id: "t1", kind: "toolCall", toolName: "edit" });
    const same = shareMessage(prev, { ...prev });
    expect(same).toBe(prev);

    const withDiff = shareMessage(prev, {
      ...prev,
      diff: { patch: "@@ -1 +1 @@\n-a\n+b" },
      toolKind: "edit",
      isError: false,
    });
    expect(withDiff).not.toBe(prev);
    expect(withDiff.diff).toEqual({ patch: "@@ -1 +1 @@\n-a\n+b" });

    const withSource = shareMessage(prev, {
      ...prev,
      sourceEventId: "entry-9",
    });
    expect(withSource).not.toBe(prev);
    expect(withSource.sourceEventId).toBe("entry-9");
  });

  it("mergeView keeps newer local revision while filling missing messages", () => {
    const m1 = makeMessage({ id: "m1", text: "first" });
    const m2 = makeMessage({ id: "m2", text: "second" });
    const local = makeView({
      revision: 5,
      _messageOrder: ["m1", "m2"],
      messages: [m1],
    });
    const stale = makeView({ revision: 3, messages: [m1, m2] });
    const merged = mergeView(local, stale);
    expect(merged.revision).toBe(5);
    expect(merged.messages.map((m) => m.id)).toEqual(["m1", "m2"]);
  });

  it("bumpSend tracks prompt send revisions per session", () => {
    useAgentStore.setState({ sendRevisions: {} });
    expect(useAgentStore.getState().sendRevisions.s1 ?? 0).toBe(0);
    useAgentStore.getState().bumpSend("s1");
    expect(useAgentStore.getState().sendRevisions.s1).toBe(1);
    useAgentStore.getState().bumpSend("s1");
    expect(useAgentStore.getState().sendRevisions.s1).toBe(2);
  });

  it("consumeFrameForTest applies snapshot and session.patch cleanly", () => {
    consumeFrameForTest({
      type: "snapshot",
      snapshot: {
        protocolVersion: 1,
        serverId: "srv-1",
        sequence: 1,
        workspaces: [{ id: "w1", cwd: "/repo", title: "repo" }],
        sessions: [
          {
            id: "s1",
            workspaceId: "w1",
            harnessId: "pi",
            title: "Demo",
            updatedAt: 1,
            archived: false,
            pinned: false,
            readOnly: false,
            imported: false,
            instanceId: "i1",
            revision: 1,
            state: "working",
          },
        ],
        harnesses: [],
      },
    });
    const patchedView = makeView({
      revision: 2,
      state: "working",
      messages: [makeMessage()],
    });
    consumeFrameForTest({
      type: "event",
      event: {
        protocolVersion: 1,
        sequence: 2,
        kind: "session.patch",
        sessionId: "s1",
        instanceId: "i1",
        payload: {
          view: patchedView,
          messageOrder: ["m1"],
          messageUpserts: [makeMessage()],
        },
      },
    });
    expect(useAgentStore.getState().views.s1.messages[0]?.text).toBe("hi");
  });

  it("AgentHostClient uses host.resync on sequence gap without tearing down open socket", async () => {
    class MockWebSocket {
      static OPEN = 1;
      static CLOSING = 2;
      readyState = 1;
      sent: string[] = [];
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      closed = false;
      constructor(
        public url: string,
        public protocols?: string[],
      ) {
        lastSocket = this;
      }
      send(data: string) {
        this.sent.push(data);
      }
      close() {
        this.closed = true;
      }
    }
    let lastSocket: MockWebSocket | null = null;
    const origWs = globalThis.WebSocket;
    globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;
    try {
      const client = new AgentHostClient();
      const frames: string[] = [];
      let readyCount = 0;
      client.onReady(() => {
        readyCount += 1;
      });
      client.connect(
        { endpoint: "ws://127.0.0.1:9999/v1/ws", token: "tok" },
        (frame) => frames.push(frame.type),
        () => {},
      );
      expect(lastSocket).not.toBeNull();
      lastSocket!.onmessage?.({
        data: JSON.stringify({
          type: "snapshot",
          snapshot: {
            protocolVersion: 1,
            serverId: "srv",
            sequence: 1,
            workspaces: [],
            sessions: [],
            harnesses: [],
          },
        }),
      });
      expect(readyCount).toBe(1);
      // Simulate sequence gap (sequence 5 while expecting 2)
      lastSocket!.onmessage?.({
        data: JSON.stringify({
          type: "event",
          event: {
            protocolVersion: 1,
            sequence: 5,
            kind: "host.changed",
            payload: {},
          },
        }),
      });
      expect(lastSocket!.closed).toBe(false);
      expect(lastSocket!.sent.length).toBe(1);
      const req = JSON.parse(lastSocket!.sent[0]);
      expect(req.operation).toBe("host.resync");
      lastSocket!.onmessage?.({
        data: JSON.stringify({
          type: "response",
          requestId: req.requestId,
          ok: true,
          data: {
            protocolVersion: 1,
            serverId: "srv",
            sequence: 5,
            workspaces: [],
            sessions: [],
            harnesses: [],
          },
        }),
      });
      await new Promise((r) => setTimeout(r, 0));
      expect(frames).toContain("resync");
      expect(readyCount).toBe(2);
      expect(lastSocket!.closed).toBe(false);
      client.disconnect();
    } finally {
      globalThis.WebSocket = origWs;
    }
  });
});

describe("agent Phase 2 semantic formatting & inline thinking", () => {
  it("normalizes tool calls, grep exit-1 empty matches, and shell prefixes", () => {
    expect(
      displayCommand(`powershell.exe -NoProfile -Command "pnpm cargo test"`),
    ).toBe("pnpm cargo test");
    const grepFail = makeMessage({
      id: "g1",
      kind: "toolCall",
      toolName: "bash",
      arguments: { command: "rg needle src/" },
      status: "error",
      isError: true,
      text: "Command exited with code 1",
    });
    const desc = describeToolCall(grepFail);
    expect(desc.category).toBe("command");
    expect(desc.isGrepEmpty).toBe(true);
    expect(desc.commandText).toBe("rg needle src/");

    const editTool = makeMessage({
      id: "e1",
      kind: "toolCall",
      toolName: "edit",
      arguments: { path: "src/app.ts" },
      diff: { oldText: "a\nb", newText: "a\nc\nd" },
      status: "completed",
    });
    const editDesc = describeToolCall(editTool);
    expect(editDesc.category).toBe("edit");
    expect(editDesc.diff?.adds).toBe(2);
    expect(editDesc.diff?.dels).toBe(1);

    const changes = collectTurnFileChanges([editTool], "/repo");
    expect(changes).toHaveLength(1);
    expect(changes[0].operation).toBe("修改");
    expect(changes[0].path).toBe("/repo/src/app.ts");
  });

  it("deduplicates Windows leading-slash drive paths and extracts diffs from ACP tool arguments", () => {
    const t1 = makeMessage({
      id: "w1",
      kind: "toolCall",
      toolName: "replace_file_content",
      arguments: {
        TargetFile: "d:/repo/src/a.ts",
        TargetContent: "line1\nline2",
        ReplacementContent: "line1\nline2b\nline3",
      },
      status: "completed",
    });
    const t2 = makeMessage({
      id: "w2",
      kind: "toolCall",
      toolName: "multi_replace_file_content",
      arguments: {
        TargetFile: "/d:/repo/src/a.ts",
        ReplacementChunks: [
          { TargetContent: "foo\nbar", ReplacementContent: "foo\nbaz" },
        ],
      },
      status: "completed",
    });
    const changes = collectTurnFileChanges([t1, t2], "d:/repo");
    expect(changes).toHaveLength(1);
    expect(changes[0].path).toBe("d:/repo/src/a.ts");
    expect(changes[0].adds).toBe(3);
    expect(changes[0].dels).toBe(2);
    expect(changes[0].diffText).toContain("+line2b");
    expect(changes[0].diffText).toContain("+baz");
  });

  it("compacts Antigravity ACP file paths and formats line ranges cleanly", () => {
    const agyRead = makeMessage({
      id: "agy-r1",
      kind: "toolCall",
      toolName: "File C:/Users/79988/Desktop/iris-analysis-report/commands.rs",
      toolKind: "read",
      arguments: {
        Path: "C:\\Users\\79988\\Desktop\\iris-analysis-report\\commands.rs",
        StartLine: 1670,
        EndLine: 1795,
      },
      status: "completed",
    });
    const agyReadDesc = describeToolCall(agyRead);
    expect(agyReadDesc.category).toBe("read");
    expect(agyReadDesc.target).toBe("commands.rs #L1670-1795");
    expect(agyReadDesc.title).toBe("读取 commands.rs #L1670-1795");
    expect(agyReadDesc.title).not.toContain("79988");

    const agySearch = makeMessage({
      id: "agy-s1",
      kind: "toolCall",
      toolName: "Search /Users/alice/repo/src",
      toolKind: "search",
      arguments: {
        Query: "applyComposerHeight",
        SearchPath: "d:\\software\\codev-dev\\src\\modules",
      },
      status: "completed",
    });
    const agySearchDesc = describeToolCall(agySearch);
    expect(agySearchDesc.category).toBe("search");
    expect(agySearchDesc.target).toBe('"applyComposerHeight" · modules');
  });

  it("groups explore steps and marks failure recovery", () => {
    const msgs = [
      makeMessage({
        id: "t1",
        kind: "toolCall",
        toolName: "read",
        arguments: { path: "a.ts" },
        status: "completed",
      }),
      makeMessage({
        id: "t2",
        kind: "toolCall",
        toolName: "grep",
        arguments: { pattern: "foo" },
        status: "completed",
      }),
      makeMessage({
        id: "t3",
        kind: "toolCall",
        toolName: "bash",
        arguments: { command: "pnpm build" },
        status: "error",
        isError: true,
      }),
      makeMessage({
        id: "t4",
        kind: "toolCall",
        toolName: "bash",
        arguments: { command: "pnpm check-types" },
        status: "completed",
      }),
    ];
    const groups = groupProcessSteps(msgs);
    expect(groups).toHaveLength(3);
    expect(groups[0].kind).toBe("explore");
    expect(groups[2].kind === "single" && groups[2].recoveredAfterFailure).toBe(
      true,
    );
    expect(summarizeProcessBlock(msgs, false)).toContain(
      "读取 1 · 搜索 1 · 命令 2",
    );
  });

  it("splits leading <think> tags and parses plan entries", () => {
    const split = splitInlineThinking(
      "<think>step 1</think>\nFinal answer",
      "",
      false,
    );
    expect(split.thinking).toBe("step 1");
    expect(split.text).toBe("Final answer");

    const plan = parsePlanEntries(
      JSON.stringify([{ content: "Step A", status: "completed" }]),
    );
    expect(plan?.[0].content).toBe("Step A");
  });
});

describe("agent Phase 3 attachment & sidebar order contracts", () => {
  it("roundtrips attached file chips cleanly through prompt serialization", () => {
    const prompt = withAttachmentPrompt("请检查这两个文件", [
      { kind: "file", path: "/repo/src/a.ts", name: "a.ts" },
      { kind: "dir", path: "/repo/docs", name: "docs" },
    ]);
    const parsed = splitUserAttachmentText(prompt);
    expect(parsed.body).toBe("请检查这两个文件");
    expect(parsed.attachments).toHaveLength(2);
    expect(parsed.attachments[0]).toMatchObject({
      kind: "file",
      path: "/repo/src/a.ts",
    });
    expect(parsed.attachments[1]).toMatchObject({
      kind: "dir",
      path: "/repo/docs",
    });
  });

  it("promotes live sessions and reorders displayed items deterministically", () => {
    expect(promoteLiveOrder(["a", "b", "c"], ["c"])).toEqual(["c", "a", "b"]);
    expect(moveDisplayedItem(["a", "b", "c"], ["a", "b", "c"], "c", 0)).toEqual(
      ["c", "a", "b"],
    );
  });
});

describe("agent Turn timeline aggregation & compact ticker", () => {
  it("folds intermediate thinking, tools, and narratives into one Turn process while keeping final answer standalone", () => {
    const msgs: AgentMessage[] = [
      makeMessage({
        id: "u1",
        role: "user",
        text: "统计并导出",
        createdAt: 1000,
      }),
      makeMessage({
        id: "a1",
        role: "assistant",
        thinking: "先查看表结构",
        text: "接下来精确统计。",
        createdAt: 1500,
      }),
      makeMessage({
        id: "t1",
        kind: "toolCall",
        toolName: "bash",
        arguments: { command: "python stats.py" },
        status: "completed",
        createdAt: 2000,
      }),
      makeMessage({
        id: "a2",
        role: "assistant",
        thinking: "读结果",
        text: "统计已写好。",
        createdAt: 3000,
      }),
      makeMessage({
        id: "t2",
        kind: "toolCall",
        toolName: "edit",
        arguments: { path: "export.py" },
        diff: { oldText: "a", newText: "b" },
        status: "completed",
        createdAt: 4000,
      }),
      makeMessage({
        id: "a3",
        role: "assistant",
        thinking: "验证最终交付",
        text: "已导出完成，共 26,758 条。",
        createdAt: 5000,
      }),
    ];

    const blocks = buildTranscriptBlocks(msgs, false, "/repo");
    expect(blocks.map((b) => b.kind)).toEqual([
      "message",
      "process",
      "message",
    ]);

    const proc = blocks[1];
    expect(proc.kind).toBe("process");
    if (proc.kind === "process") {
      expect(proc.running).toBe(false);
      expect(proc.toolCount).toBe(2);
      expect(proc.stepCount).toBe(7);
      expect(proc.fileChanges).toHaveLength(1);
      expect(proc.fileChanges[0].path).toBe("/repo/export.py");
      expect(proc.tickerItems.map((t) => t.verb)).toEqual([
        "思考",
        "说明",
        "命令",
        "思考",
        "说明",
        "修改",
        "思考",
      ]);
      expect(proc.summaryText).toContain("修改 1 · 命令 1");
      expect(proc.summaryText).toContain("变更 1 文件");
    }

    const finalBlock = blocks[2];
    expect(finalBlock.kind).toBe("message");
    if (finalBlock.kind === "message") {
      expect(finalBlock.message.id).toBe("a3");
      expect(finalBlock.hideThinking).toBe(true);
    }
  });

  it("shows immediate live wait ticker right after user prompt while running", () => {
    const blocks = buildTranscriptBlocks(
      [
        makeMessage({
          id: "u1",
          role: "user",
          text: "开始分析",
          createdAt: 2000,
        }),
      ],
      true,
      "/repo",
    );
    expect(blocks).toHaveLength(2);
    expect(blocks[1]).toMatchObject({
      kind: "process",
      running: true,
      statusTitle: "等待响应",
    });
  });

  it("omits process block for pure Q&A without thinking or tools", () => {
    const blocks = buildTranscriptBlocks(
      [
        makeMessage({ id: "u1", role: "user", text: "你好" }),
        makeMessage({
          id: "a1",
          role: "assistant",
          text: "你好，有什么可以帮您？",
        }),
      ],
      false,
      "/repo",
    );
    expect(blocks.map((b) => b.kind)).toEqual(["message", "message"]);
  });

  it("resolveContextPercent computes percentage from used/size when percent is omitted", () => {
    expect(resolveContextPercent(undefined)).toBeNull();
    expect(resolveContextPercent({ percent: 42.5 })).toBe(42.5);
    expect(resolveContextPercent({ used: 0, size: 1048576 })).toBe(0);
    const pct = resolveContextPercent({ used: 524288, size: 1048576 });
    expect(pct).toBeCloseTo(50, 5);
  });

  it("distinguishes recovered intermediate failures from unresolved failures and merges turnGit stats", () => {
    const recoveredTurn: AgentMessage[] = [
      makeMessage({ id: "u1", role: "user", text: "跑测", createdAt: 1000 }),
      makeMessage({
        id: "t1",
        kind: "toolCall",
        toolName: "bash",
        arguments: { command: "pnpm test" },
        status: "error",
        isError: true,
        createdAt: 1200,
      }),
      makeMessage({
        id: "t2",
        kind: "toolCall",
        toolName: "replace_file_content",
        arguments: {
          TargetFile: "/d:/repo/src/a.ts",
          TargetContent: "x",
          ReplacementContent: "y\nz",
        },
        status: "completed",
        createdAt: 1500,
      }),
      makeMessage({
        id: "t3",
        kind: "toolCall",
        toolName: "bash",
        arguments: { command: "pnpm test" },
        status: "completed",
        createdAt: 2200,
      }),
      makeMessage({
        id: "a1",
        role: "assistant",
        text: "已修复通过",
        createdAt: 2500,
      }),
    ];
    const blocks = buildTranscriptBlocks(recoveredTurn, false, "d:/repo", {
      turnId: "turn-1",
      worktreeRoot: "d:/repo",
      branch: "main",
      baseHeadOid: "abc",
      headOid: "abc",
      newCommits: 0,
      dirtyBefore: 0,
      dirtyAfter: 2,
      changedFiles: [
        {
          path: "src/a.ts",
          status: " M",
          staged: false,
          untracked: false,
          additions: 4,
          deletions: 1,
        },
        {
          path: "src/generated.txt",
          status: "??",
          staged: false,
          untracked: true,
          additions: 10,
          deletions: 0,
        },
      ],
    });
    const proc = blocks[1];
    expect(proc.kind).toBe("process");
    if (proc.kind === "process") {
      expect(proc.statusTitle).toBe("已完成");
      expect(proc.fileChanges).toHaveLength(2);
      expect(proc.fileChanges[0]).toMatchObject({
        path: "d:/repo/src/a.ts",
        adds: 4,
        dels: 1,
      });
      expect(proc.fileChanges[1]).toMatchObject({
        path: "d:/repo/src/generated.txt",
        adds: 10,
        dels: 0,
        operation: "新增",
      });
    }
  });

  it("removes sidebar running count badge and avoids locking transcript scroll or wrapping section with ContextMenuTrigger", () => {
    const sidebarSource = readFileSync(
      resolve(__dirname, "AgentSidebar.tsx"),
      "utf8",
    );
    expect(sidebarSource).not.toContain("agent-ws-running");
    expect(sidebarSource).not.toContain("个任务运行中");
    expect(sidebarSource).toContain(
      "const liveSession = views[session.id] ?? session",
    );

    const transcriptSource = readFileSync(
      resolve(__dirname, "AgentTranscript.tsx"),
      "utf8",
    );
    expect(transcriptSource).toContain("detachFollowing(event.currentTarget)");
    expect(transcriptSource).not.toMatch(
      /<ContextMenuTrigger[^>]*>\s*<section/,
    );
    expect(transcriptSource).toContain('role="log"');
  });

  it("keeps live process block running when assistant streams intermediate text/code during an active turn", () => {
    const msgs: AgentMessage[] = [
      makeMessage({
        id: "u1",
        role: "user",
        text: "评估下路径",
        createdAt: 1000,
      }),
      makeMessage({
        id: "t1",
        kind: "toolCall",
        toolName: "read",
        arguments: { path: "a.ts" },
        status: "completed",
        createdAt: 1200,
      }),
      makeMessage({
        id: "a1",
        role: "assistant",
        streaming: true,
        text: "```python\nimport os\nprint(os.path.exists('x'))\n```",
        createdAt: 1500,
      }),
    ];

    const liveBlocks = buildTranscriptBlocks(msgs, true, "/repo");
    expect(liveBlocks.map((b) => b.kind)).toEqual(["message", "process"]);
    const liveProc = liveBlocks[1];
    expect(liveProc.kind).toBe("process");
    if (liveProc.kind === "process") {
      expect(liveProc.running).toBe(true);
    }

    const finishedBlocks = buildTranscriptBlocks(
      msgs.map((m) => (m.id === "a1" ? { ...m, streaming: false } : m)),
      false,
      "/repo",
    );
    expect(finishedBlocks.map((b) => b.kind)).toEqual([
      "message",
      "process",
      "message",
    ]);
  });

  it("does not let later compaction notice inflate previous turn duration or swallow final reply", () => {
    const tUser = Date.parse("2026-11-28T10:33:29.529Z");
    const tTool = Date.parse("2026-11-28T10:58:56.904Z");
    const tReply = Date.parse("2026-11-28T10:58:56.965Z");
    const tCompactionDaysLater = Date.parse("2026-11-30T02:23:56.229Z");

    const blocks = buildTranscriptBlocks(
      [
        makeMessage({
          id: "u1",
          role: "user",
          text: "继续调研",
          createdAt: tUser,
        }),
        makeMessage({
          id: "t1",
          kind: "toolCall",
          toolName: "write",
          arguments: { path: "SQL_ARCHITECTURE_UPGRADE_PLAN.md" },
          status: "completed",
          createdAt: tTool,
        }),
        makeMessage({
          id: "a1",
          role: "assistant",
          text: "已完成架构方案。",
          createdAt: tReply,
        }),
        makeMessage({
          id: "c1",
          kind: "notice",
          role: "system",
          text: "此处已由 Pi 压缩上下文",
          createdAt: tCompactionDaysLater,
        }),
      ],
      false,
      "/repo",
    );

    expect(blocks.map((b) => b.kind)).toEqual([
      "message",
      "process",
      "message",
      "message",
    ]);
    const proc = blocks[1];
    expect(proc.kind).toBe("process");
    if (proc.kind === "process") {
      expect(proc.startedAt).toBe(tUser);
      expect(proc.finishedAt).toBe(tReply);
    }
    const finalReply = blocks[2];
    expect(finalReply.kind).toBe("message");
    if (finalReply.kind === "message") {
      expect(finalReply.message.id).toBe("a1");
    }
    const notice = blocks[3];
    expect(notice.kind).toBe("message");
    if (notice.kind === "message") {
      expect(notice.message.kind).toBe("notice");
    }
  });

  it("renders a permanent chat section between projects and archive and centers sidebar header action icons", () => {
    const sidebarSource = readFileSync(
      resolve(__dirname, "AgentSidebar.tsx"),
      "utf8",
    );
    const cssSource = readFileSync(resolve(__dirname, "agent.css"), "utf8");
    const paneSource = readFileSync(
      resolve(__dirname, "AgentPane.tsx"),
      "utf8",
    );
    const composerSource = readFileSync(
      resolve(__dirname, "AgentComposer.tsx"),
      "utf8",
    );
    const transcriptSource = readFileSync(
      resolve(__dirname, "AgentTranscript.tsx"),
      "utf8",
    );

    const projectSectionIdx = sidebarSource.indexOf('{ id: "", name: "项目" }');
    const chatSectionIdx = sidebarSource.indexOf("data-agent-chat-section=");
    const archiveSectionIdx = sidebarSource.indexOf("<ArchivedSessionsSection");
    expect(projectSectionIdx).toBeGreaterThan(-1);
    expect(chatSectionIdx).toBeGreaterThan(projectSectionIdx);
    expect(archiveSectionIdx).toBeGreaterThan(chatSectionIdx);
    const chatSectionSource = sidebarSource.slice(
      chatSectionIdx,
      archiveSectionIdx,
    );
    expect(chatSectionSource).toContain("agent-chat-heading");
    expect(chatSectionSource).toContain("agent-project-actions");
    expect(chatSectionSource).toContain("quickHarnesses.map");
    expect(chatSectionSource).toContain("startChatSession(id)");
    expect(chatSectionSource).toContain(
      `aria-label={\`使用 ${"$"}{harness.displayName} 新建聊天\`}`,
    );
    expect(chatSectionSource).not.toContain("PlusSignIcon");
    expect(sidebarSource).toContain("!isChatWorkspace(workspace)");
    expect(cssSource).toContain(
      ".agent-sidebar-root>button:not(.agent-group-toggle){display:inline-flex;align-items:center;justify-content:center",
    );
    expect(cssSource).toContain(
      ".agent-chat-heading:hover .agent-project-actions,.agent-chat-heading:focus-within .agent-project-actions{opacity:1;visibility:visible}",
    );
    expect(cssSource).toContain(
      ".agent-project-heading>.agent-project-actions,.agent-chat-heading>.agent-project-actions{position:absolute;",
    );
    expect(cssSource).toContain(
      ".agent-project-heading:hover>.agent-project-actions,.agent-project-heading:focus-within>.agent-project-actions,.agent-chat-heading:hover>.agent-project-actions,.agent-chat-heading:focus-within>.agent-project-actions{opacity:1;visibility:visible;pointer-events:auto}",
    );

    expect(paneSource).toContain('activeChatMode ? "聊天" : activeWorkspace?.title');
    expect(paneSource).toContain("`${titleName} (聊天)`");
    expect(composerSource).toContain("{!chatMode && (");
    expect(transcriptSource).toContain("usePreferencesStore((s) => s.gitUiEnabled) && !chatMode");
  });

  it("toggles project collapse/expand when clicking the project title button as well as the chevron", () => {
    const sidebarSource = readFileSync(
      resolve(__dirname, "AgentSidebar.tsx"),
      "utf8",
    );
    expect(sidebarSource).toContain("const toggleWorkspace = (");
    expect(sidebarSource).toContain("toggleWorkspace(workspace.id, isOpen)");
    expect(sidebarSource).toContain(
      "toggleWorkspace(workspace.id, isOpen, true)",
    );
  });

  it("surfaces delivered non-streaming reply and background wait status when agy holds prompt open for an active background command", () => {
    const bgTool = makeMessage({
      id: "t1",
      kind: "toolCall",
      toolName: "run_command",
      arguments: { CommandLine: "pnpm tauri dev" },
      status: "in_progress",
      createdAt: 2000,
    });
    const streamingMsgs: AgentMessage[] = [
      makeMessage({ id: "u1", role: "user", text: "启动调试窗口", createdAt: 1000 }),
      bgTool,
      makeMessage({
        id: "a1",
        role: "assistant",
        text: "正在启动",
        streaming: true,
        status: "streaming",
        createdAt: 3000,
      }),
    ];
    expect(findAwaitingBackgroundTools(streamingMsgs, true)).toEqual([]);

    const settledMsgs: AgentMessage[] = [
      streamingMsgs[0],
      bgTool,
      makeMessage({
        id: "a1",
        role: "assistant",
        text: "已启动便携调试窗口，请确认。",
        streaming: false,
        status: "completed",
        createdAt: 3500,
      }),
    ];
    expect(findAwaitingBackgroundTools(settledMsgs, true).map((m) => m.id)).toEqual(["t1"]);
    expect(findAwaitingBackgroundTools(settledMsgs, false)).toEqual([]);

    const blocks = buildTranscriptBlocks(settledMsgs, true, "d:/repo");
    expect(blocks.map((b) => b.kind)).toEqual(["message", "process", "message"]);
    expect(blocks[1]).toMatchObject({
      kind: "process",
      running: true,
      statusTitle: "已回复 · 等待后台任务",
    });
    expect(blocks[2]).toMatchObject({
      kind: "message",
      message: { id: "a1", text: "已启动便携调试窗口，请确认。" },
    });
  });

  it("normalizes image payloads, preserves uri, and safely upgrades lightbox src", async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
    const prepared = await prepareAgentImageFromBytes(pngBytes, "image/png", {
      uri: "C:/tmp/demo.png",
    });
    expect(prepared.mimeType).toBe("image/png");
    expect(prepared.uri).toBe("C:/tmp/demo.png");
    expect(prepared.id).toBeTruthy();
    expect(base64ImageSrc("UklGRgAA", "image/png")).toBe(
      "data:image/webp;base64,UklGRgAA",
    );
    expect(base64ImageSrc("/9j/AAAA", "image/png")).toBe(
      "data:image/jpeg;base64,/9j/AAAA",
    );

    const transcriptSource = readFileSync(
      resolve(__dirname, "AgentTranscript.tsx"),
      "utf8",
    );
    expect(transcriptSource).toContain('"session.image.read"');
    expect(transcriptSource).toContain("resolveFullSrc");

    openImageLightbox("thumb://1", "preview");
    updateImageLightboxSrc("thumb://other", "full://stale");
    expect(getImageLightbox()?.src).toBe("thumb://1");
    updateImageLightboxSrc("thumb://1", "full://1");
    expect(getImageLightbox()?.src).toBe("full://1");
    closeImageLightbox();
  });

  it("keeps viewport running/waiting state synced across summary/host.changed, inflight prompts, and active CSS", async () => {
    const baseSummary = {
      id: "vp-sync-1",
      workspaceId: "w1",
      harnessId: "pi",
      title: "Viewport Sync",
      updatedAt: 1,
      archived: false,
      pinned: false,
      readOnly: false,
      imported: false,
      instanceId: "inst-1",
      revision: 1,
      state: "idle" as const,
    };
    consumeFrameForTest({
      type: "snapshot",
      snapshot: {
        protocolVersion: 1,
        serverId: "srv-vp",
        sequence: 1,
        workspaces: [{ id: "w1", cwd: "/repo", title: "repo" }],
        sessions: [baseSummary],
        harnesses: [],
      },
    });
    consumeFrameForTest({
      type: "event",
      event: {
        protocolVersion: 1,
        sequence: 2,
        kind: "session.patch",
        sessionId: "vp-sync-1",
        instanceId: "inst-1",
        payload: {
          view: makeView({
            ...baseSummary,
            revision: 2,
            state: "waiting",
            pendingRequests: [
              {
                id: "req-1",
                kind: "approval",
                title: "Allow tool",
                message: "Allow tool?",
                options: [],
                defaultValue: "",
              },
            ],
          }),
          messageOrder: [],
          messageUpserts: [],
        },
      },
    });
    consumeFrameForTest({
      type: "event",
      event: {
        protocolVersion: 1,
        sequence: 3,
        kind: "session.summary",
        sessionId: "vp-sync-1",
        instanceId: "inst-1",
        payload: {
          ...baseSummary,
          revision: 3,
          state: "working",
        },
      },
    });
    expect(useAgentStore.getState().views["vp-sync-1"]?.state).toBe("working");
    expect(useAgentStore.getState().views["vp-sync-1"]?.revision).toBe(3);
    expect(useAgentStore.getState().views["vp-sync-1"]?.pendingRequests).toEqual(
      [],
    );

    consumeFrameForTest({
      type: "event",
      event: {
        protocolVersion: 1,
        sequence: 4,
        kind: "session.summary",
        sessionId: "vp-sync-1",
        instanceId: "inst-1",
        payload: {
          ...baseSummary,
          revision: 1,
          state: "idle",
        },
      },
    });
    expect(useAgentStore.getState().views["vp-sync-1"]?.state).toBe("working");
    expect(useAgentStore.getState().sessions["vp-sync-1"]?.state).toBe(
      "working",
    );

    consumeFrameForTest({
      type: "event",
      event: {
        protocolVersion: 1,
        sequence: 5,
        kind: "host.changed",
        payload: {
          workspaces: [{ id: "w1", cwd: "/repo", title: "repo" }],
          sessions: [{ ...baseSummary, revision: 4, state: "idle" }],
          harnesses: [],
        },
      },
    });
    expect(useAgentStore.getState().views["vp-sync-1"]?.state).toBe("idle");
    expect(useAgentStore.getState().views["vp-sync-1"]?.revision).toBe(4);

    let release!: () => void;
    const inflight = withInflightPrompt(
      "vp-sync-1",
      "session.prompt",
      () =>
        new Promise<void>((resolvePromise) => {
          release = resolvePromise;
        }),
    );
    expect(useAgentStore.getState().inflightPrompts["vp-sync-1"]).toBe(1);
    release();
    await inflight;
    expect(useAgentStore.getState().inflightPrompts["vp-sync-1"]).toBeUndefined();

    const cssSource = readFileSync(resolve(__dirname, "agent.css"), "utf8");
    expect(cssSource).toContain(
      ".agent-viewport-heading.is-active .agent-viewport-title:not(.is-running):not(.is-waiting)>.agent-viewport-pill",
    );
    expect(cssSource).toContain(
      ".agent-viewport-heading .agent-viewport-title.is-running>.agent-viewport-pill",
    );
    expect(cssSource).toContain(
      ".agent-viewport-heading .agent-viewport-title.is-waiting>.agent-viewport-pill",
    );

    const paneSource = readFileSync(resolve(__dirname, "AgentPane.tsx"), "utf8");
    expect(paneSource).toContain("state.inflightPrompts[id]");
  });

  it("recalls last user message in-place without calling session.fork", () => {
    const transcriptSource = readFileSync(
      resolve(__dirname, "AgentTranscript.tsx"),
      "utf8",
    );
    const editFnStart = transcriptSource.indexOf(
      "const handleEditToComposer =",
    );
    const editFnEnd = transcriptSource.indexOf(
      "const query = filter.trim()",
      editFnStart,
    );
    const editFnBlock = transcriptSource.slice(editFnStart, editFnEnd);
    expect(editFnBlock).toContain("store.setDraft(session.id");
    expect(editFnBlock).not.toContain("session.fork");
    expect(editFnBlock).not.toContain("editLast");
    expect(transcriptSource).not.toContain("编辑上一条并从该位置分叉");
  });

  it("renders all loaded turn numbers in a compact scroll-following rail without auto-loading JSONL", () => {
    const cssSource = readFileSync(resolve(__dirname, "agent.css"), "utf8");
    expect(cssSource).toContain("grid-template:auto minmax(0,1fr) / 36px minmax(0,1fr)");
    expect(cssSource).toContain("font-size:8.5px");
    const transcriptSource = readFileSync(
      resolve(__dirname, "AgentTranscript.tsx"),
      "utf8",
    );
    expect(transcriptSource).toContain("userTurns.map");
    expect(transcriptSource).not.toContain("userTurns.slice(-12)");
    expect(transcriptSource).not.toContain("<TurnNavRail");
  });

  it("places turn fork action on assistant replies rather than user inputs", () => {
    const transcriptSource = readFileSync(
      resolve(__dirname, "AgentTranscript.tsx"),
      "utf8",
    );
    const msgIdx = transcriptSource.indexOf("message={block.message}");
    const msgBlock = transcriptSource.slice(msgIdx, msgIdx + 700);
    expect(msgBlock).toContain('block.message.role === "assistant"');
    expect(msgBlock).toContain('block.message.role === "user"');
    const canForkSection = msgBlock.slice(
      msgBlock.indexOf("canFork={"),
      msgBlock.indexOf("canEdit={"),
    );
    expect(canForkSection).toContain('block.message.role === "assistant"');
    expect(canForkSection).not.toContain('block.message.role === "user"');
  });

  it("syncs remote pairing/device state via host.devices.changed and general/remote tab check", () => {
    const received: Array<{
      devices: Array<{ id: string; name: string }>;
      pending: Array<{ id: string; name: string }>;
      hasActiveChallenge?: boolean;
    }> = [];
    const off = onHostEvent("host.devices.changed", (payload) => {
      received.push(payload);
    });
    consumeFrameForTest({
      type: "event",
      event: {
        protocolVersion: 1,
        sequence: 9,
        kind: "host.devices.changed",
        payload: {
          devices: [
            { id: "dev-1", name: "我的手机", pairedAt: 1000, revoked: false },
          ],
          pending: [],
          remoteWriteDevices: [],
          hasActiveChallenge: false,
        },
      },
    });
    off();
    expect(received[0]?.devices[0]?.name).toBe("我的手机");
    expect(received[0]?.hasActiveChallenge).toBe(false);

    const settingsSource = readFileSync(
      resolve(__dirname, "AgentSettings.tsx"),
      "utf8",
    );
    expect(settingsSource).toContain(
      'const inRemoteTab = open && panel === "general" && generalTab === "remote"',
    );
    expect(settingsSource).toContain('onHostEvent("host.devices.changed"');
    expect(settingsSource).not.toContain('panel !== "remote"');
  });

  it("evicts excess inactive idle views while keeping active, slot, busy, and waiting sessions", () => {
    const mkView = (
      id: string,
      overrides: Partial<SessionView> = {},
    ): SessionView => ({
      ...makeView({ id }),
      messages: [makeMessage({ id: `${id}-msg`, text: "payload" })],
      ...overrides,
    });
    const baseSessions = [
      "s-slot",
      "s-busy",
      "s-wait",
      "s-bg-1",
      "s-bg-2",
      "s-bg-3",
      "s-bg-4",
    ];
    consumeFrameForTest({
      type: "snapshot",
      snapshot: {
        protocolVersion: 1,
        serverId: "evict-srv",
        sequence: 1,
        workspaces: [{ id: "ws1", cwd: "/repo", title: "Repo" }],
        harnesses: [],
        sessions: baseSessions.map((id) => toSessionSummary(mkView(id))),
      },
    });
    useAgentStore.setState({
      slots: ["s-slot"],
      selected: "s-slot",
      opened: ["s-slot", "s-bg-1", "s-bg-2", "s-bg-3"],
      views: {},
    });

    const evicted: string[] = [];
    const off = onHostEvent("views.evicted", ({ sessionIds }) => {
      evicted.push(...sessionIds);
    });

    consumeFrameForTest({
      type: "event",
      event: {
        protocolVersion: 1,
        sequence: 2,
        kind: "session.patch",
        sessionId: "s-slot",
        payload: {
          view: mkView("s-slot"),
          messageUpserts: [makeMessage({ id: "slot-msg", text: "slot" })],
          messageOrder: ["slot-msg"],
        },
      },
    });
    consumeFrameForTest({
      type: "event",
      event: {
        protocolVersion: 1,
        sequence: 3,
        kind: "session.patch",
        sessionId: "s-busy",
        payload: {
          view: mkView("s-busy", { state: "working" }),
          messageUpserts: [makeMessage({ id: "busy-msg", text: "busy" })],
          messageOrder: ["busy-msg"],
        },
      },
    });
    consumeFrameForTest({
      type: "event",
      event: {
        protocolVersion: 1,
        sequence: 4,
        kind: "session.patch",
        sessionId: "s-wait",
        payload: {
          view: mkView("s-wait", {
            state: "waiting",
            pendingRequests: [
              {
                id: "req-1",
                kind: "approval",
                title: "Approve",
                message: "Proceed?",
                options: ["allow"],
                defaultValue: "allow",
              },
            ],
          }),
          messageUpserts: [makeMessage({ id: "wait-msg", text: "wait" })],
          messageOrder: ["wait-msg"],
        },
      },
    });

    for (const bgId of ["s-bg-1", "s-bg-2", "s-bg-3", "s-bg-4"]) {
      consumeFrameForTest({
        type: "event",
        event: {
          protocolVersion: 1,
          sequence: 5,
          kind: "session.patch",
          sessionId: bgId,
          payload: {
            view: mkView(bgId, { state: "idle" }),
            messageUpserts: [makeMessage({ id: `${bgId}-m`, text: bgId })],
            messageOrder: [`${bgId}-m`],
          },
        },
      });
    }

    useAgentStore.getState().setSlots(["s-slot"]);
    off();

    const state = useAgentStore.getState();
    expect(MAX_WARM_BG_VIEWS).toBe(2);
    expect(state.views["s-slot"]).toBeDefined();
    expect(state.views["s-busy"]).toBeDefined();
    expect(state.views["s-wait"]).toBeDefined();
    expect(state.views["s-bg-3"]).toBeDefined();
    expect(state.views["s-bg-4"]).toBeDefined();
    expect(state.views["s-bg-1"]).toBeUndefined();
    expect(state.views["s-bg-2"]).toBeUndefined();
    expect(evicted).toContain("s-bg-1");
    expect(evicted).toContain("s-bg-2");
    expect(state.opened).toEqual(["s-slot"]);
    expect("messages" in state.sessions["s-bg-1"]).toBe(false);
    expect("messages" in state.sessions["s-slot"]).toBe(false);
  });

  it("virtualizes transcript message blocks and cleans caches on view eviction", () => {
    const transcriptSource = readFileSync(
      resolve(__dirname, "AgentTranscript.tsx"),
      "utf8",
    );
    expect(transcriptSource).toContain('from "@tanstack/react-virtual"');
    expect(transcriptSource).toContain("useVirtualizer(");
    expect(transcriptSource).toContain("virtualRows.map(");
    expect(transcriptSource).toContain("virtualizer.measureElement");
    expect(transcriptSource).toContain("MAX_SCROLL_MEMORY = 40");
    expect(transcriptSource).toContain('onHostEvent("views.evicted"');
  });

  it("delegates ACP auto-connect to host and drives offline model/thinking controls from capabilities", () => {
    const storeSource = readFileSync(resolve(__dirname, "store.ts"), "utf8");
    const composerSource = readFileSync(
      resolve(__dirname, "AgentComposer.tsx"),
      "utf8",
    );
    expect(storeSource).not.toContain("connectNewAcpSession(");
    expect(storeSource).not.toContain("temporarySessions");
    expect(storeSource).toContain("autoConnect: true");
    expect(composerSource).toContain(
      "session.capabilities.supportsOfflineModelConfig",
    );
    expect(composerSource).toContain(
      "session.capabilities.supportsWorkspaceSkills",
    );
    expect(composerSource).toContain("modelOrThinkingDisabled");
  });

  it("formats left timeline nav timestamps and keeps user/final message actions visible when idle", () => {
    const now = new Date(2026, 11, 4, 15, 30).getTime();
    const sameDay = new Date(2026, 11, 4, 9, 5).getTime();
    const sameYear = new Date(2026, 10, 28, 18, 42).getTime();
    const prevYear = new Date(2025, 11, 31, 23, 59).getTime();

    expect(formatTurnNavTime(undefined, now)).toBe("");
    expect(formatTurnNavTime(0, now)).toBe("");
    expect(formatTurnNavTime(sameDay, now)).toBe("09:05");
    expect(formatTurnNavTime(sameYear, now)).toBe("11-28 18:42");
    expect(formatTurnNavTime(prevYear, now)).toBe("2025-12-31 23:59");

    const transcriptSource = readFileSync(
      resolve(__dirname, "AgentTranscript.tsx"),
      "utf8",
    );
    expect(transcriptSource).toContain("time: formatTurnNavTime(m.createdAt)");
    expect(transcriptSource).toContain("{turn.time && (");
    expect(transcriptSource).toContain("flex-col items-start");
    expect(transcriptSource).toContain(
      "const activelyStreaming = !user && message.streaming && Boolean(sessionBusy);",
    );
    expect(transcriptSource).toContain("{!activelyStreaming && (resolved.text || clock) && (");
    expect(transcriptSource).toContain(
      '{clock && <span className="agent-msg-time">{clock}</span>}',
    );
    expect(transcriptSource).not.toContain("{clock && !user &&");
  });

  it("enables whole-session native fork for acp:antigravity while hiding per-message entry fork", () => {
    const sidebarSource = readFileSync(
      resolve(__dirname, "AgentSidebar.tsx"),
      "utf8",
    );
    expect(sidebarSource).toContain(
      "harnesses.find((h) => h.id === session.harnessId)?.capabilities",
    );

    const composerSource = readFileSync(
      resolve(__dirname, "AgentComposer.tsx"),
      "utf8",
    );
    expect(composerSource).toContain("session.capabilities.supportsFork &&");
    expect(composerSource).toContain(
      'const localAllowed = localMatch?.[1] === "compact" ? nativePi : true;',
    );

    const transcriptSource = readFileSync(
      resolve(__dirname, "AgentTranscript.tsx"),
      "utf8",
    );
    expect(transcriptSource).toContain(
      "session.capabilities.supportsPartialFork !== false",
    );
    expect(transcriptSource).toContain("const canForkMessage =");
  });

  it("marks selected session unread when unfocused or Dock hidden, and clears when foreground returns", () => {
    resetUnreadTasks();
    resetAgentSurfaceForTest();

    const makeReminderView = (id: string, state: string): SessionView =>
      makeView({ id, workspaceId: "ws-1", title: id, state });

    // Seed two sessions: s1 is selected, s2 is in background
    consumeFrameForTest({
      type: "snapshot",
      snapshot: {
        protocolVersion: 1,
        serverId: "srv-1",
        sequence: 1,
        workspaces: [
          {
            id: "ws-1",
            cwd: "D:/repo",
            title: "repo",
            manual: false,
          },
        ],
        sessions: [
          toSessionSummary(makeReminderView("s1", "working")),
          toSessionSummary(makeReminderView("s2", "working")),
        ],
        harnesses: [],
      },
    });
    useAgentStore.setState({ selected: "s1", slots: ["s1"], unread: [] });

    // 1) Window unfocused while Agent panel is visible: finishing selected s1 MUST record unread
    setAgentSurfaceForTest({ windowFocused: false, agentPanelVisible: true });
    consumeFrameForTest({
      type: "event",
      event: {
        protocolVersion: 1,
        sequence: 2,
        kind: "session.patch",
        payload: {
          view: { ...makeReminderView("s1", "idle"), revision: 2 },
          messageUpserts: [],
          messageOrder: [],
        },
      },
    });
    expect(useAgentStore.getState().unread).toContain("s1");
    expect(hasUnreadTask("agent:s1")).toBe(true);

    // Regaining focus clears visible selected s1
    setAgentSurfaceForTest({ windowFocused: true, agentPanelVisible: true });
    expect(useAgentStore.getState().unread).not.toContain("s1");
    expect(hasUnreadTask("agent:s1")).toBe(false);

    // 2) Window focused, but Dock is on Terminal / collapsed (agentPanelVisible: false)
    consumeFrameForTest({
      type: "event",
      event: {
        protocolVersion: 1,
        sequence: 3,
        kind: "session.summary",
        payload: { ...makeReminderView("s1", "working"), revision: 3 },
      },
    });
    setAgentSurfaceForTest({ windowFocused: true, agentPanelVisible: false });
    consumeFrameForTest({
      type: "event",
      event: {
        protocolVersion: 1,
        sequence: 4,
        kind: "session.summary",
        payload: { ...makeReminderView("s1", "idle"), revision: 4 },
      },
    });
    expect(useAgentStore.getState().unread).toContain("s1");
    expect(hasUnreadTask("agent:s1")).toBe(true);

    // 3) Background s2 finishes too -> total unread is 2
    consumeFrameForTest({
      type: "event",
      event: {
        protocolVersion: 1,
        sequence: 5,
        kind: "session.summary",
        payload: { ...makeReminderView("s2", "idle"), revision: 2 },
      },
    });
    expect(unreadTaskCount()).toBe(2);

    // Switching back to Agent Dock clears visible s1 only, keeping background s2 unread
    setAgentSurfaceForTest({ windowFocused: true, agentPanelVisible: true });
    expect(useAgentStore.getState().unread).toEqual(["s2"]);
    expect(hasUnreadTask("agent:s1")).toBe(false);
    expect(hasUnreadTask("agent:s2")).toBe(true);

    // 4) Starting a new turn in background s2 clears stale unread
    consumeFrameForTest({
      type: "event",
      event: {
        protocolVersion: 1,
        sequence: 6,
        kind: "session.summary",
        payload: { ...makeReminderView("s2", "working"), revision: 3 },
      },
    });
    expect(useAgentStore.getState().unread).toEqual([]);
    expect(unreadTaskCount()).toBe(0);

    // 5) Truly foregrounded turn completion on selected session does NOT mark unread
    consumeFrameForTest({
      type: "event",
      event: {
        protocolVersion: 1,
        sequence: 7,
        kind: "session.summary",
        payload: { ...makeReminderView("s1", "working"), revision: 5 },
      },
    });
    consumeFrameForTest({
      type: "event",
      event: {
        protocolVersion: 1,
        sequence: 8,
        kind: "session.summary",
        payload: { ...makeReminderView("s1", "idle"), revision: 6 },
      },
    });
    expect(useAgentStore.getState().unread).toEqual([]);
    expect(unreadTaskCount()).toBe(0);
  });

  it("integrates all three Agent reminder toggles (default on) and removes taskbar-unread from system plugins", () => {
    expect(getAgentReminderPreferences()).toEqual({
      badge: true,
      sound: true,
      notify: true,
    });
    setAgentReminderPreference("sound", false);
    expect(getAgentReminderPreferences().sound).toBe(false);
    setAgentReminderPreference("sound", true);

    const pluginsSectionSource = readFileSync(
      resolve(__dirname, "../../settings/sections/PluginsSection.tsx"),
      "utf8",
    );
    expect(pluginsSectionSource).not.toContain("TASKBAR_UNREAD_PLUGIN_ID");
    expect(pluginsSectionSource).not.toContain("Taskbar unread badge");

    const settingsSource = readFileSync(
      resolve(__dirname, "AgentSettings.tsx"),
      "utf8",
    );
    expect(settingsSource).toContain("agent-badge-switch");
    expect(settingsSource).toContain("agent-sound-switch");
    expect(settingsSource).toContain("agent-notify-switch");

    const paneSource = readFileSync(
      resolve(__dirname, "AgentPane.tsx"),
      "utf8",
    );
    expect(paneSource).not.toContain("VolumeHighIcon");
    expect(paneSource).not.toContain("VolumeMute02Icon");
  });

  it("re-syncs snapshot and updates status when reconnecting on an open WebSocket (HMR recovery)", async () => {
    const sockets: FakeSocket[] = [];
    class FakeSocket {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      readyState = FakeSocket.OPEN;
      sent: string[] = [];
      onmessage: ((event: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(public url: string, public protocols?: string[]) {
        sockets.push(this);
      }
      send(data: string) {
        this.sent.push(data);
      }
      close() {
        this.readyState = FakeSocket.CLOSED;
        this.onclose?.();
      }
    }

    vi.stubGlobal("WebSocket", FakeSocket);
    try {
      const client = new AgentHostClient();
      const firstFrames: Frame[] = [];
      const firstStatuses: string[] = [];
      client.connect(
        { endpoint: "ws://127.0.0.1:4200", token: "tok-1" },
        (frame) => firstFrames.push(frame),
        (state) => firstStatuses.push(state),
      );
      expect(sockets).toHaveLength(1);

      const snapshot: HostSnapshot = {
        protocolVersion: 1,
        serverId: "srv-hmr",
        sequence: 1,
        workspaces: [],
        sessions: [],
        harnesses: [],
      };
      sockets[0].onmessage?.({
        data: JSON.stringify({ type: "snapshot", snapshot }),
      });
      expect(firstFrames).toHaveLength(1);
      expect(firstStatuses).toContain("connected");

      // Simulate store HMR reload calling connect() with new callbacks while socket stays OPEN
      const secondFrames: Frame[] = [];
      const secondStatuses: string[] = [];
      let readyCount = 0;
      client.onReady(() => {
        readyCount += 1;
      });
      client.connect(
        { endpoint: "ws://127.0.0.1:4200", token: "tok-1" },
        (frame) => secondFrames.push(frame),
        (state) => secondStatuses.push(state),
      );

      // Should reuse existing WebSocket and send host.resync
      expect(sockets).toHaveLength(1);
      expect(sockets[0].sent).toHaveLength(1);
      const resyncCmd = JSON.parse(sockets[0].sent[0]) as {
        requestId: string;
        operation: string;
      };
      expect(resyncCmd.operation).toBe("host.resync");

      sockets[0].onmessage?.({
        data: JSON.stringify({
          type: "response",
          requestId: resyncCmd.requestId,
          ok: true,
          data: { ...snapshot, sequence: 2 },
        }),
      });
      await vi.waitFor(() => {
        expect(secondFrames.map((f) => f.type)).toEqual(["resync"]);
        expect(secondStatuses[secondStatuses.length - 1]).toBe("connected");
        expect(readyCount).toBe(1);
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("derives cold-start image support from host-declared capabilities and model input without harness guessing", async () => {
    const agyCold = makeView({
      id: "agy-cold",
      harnessId: "acp:antigravity",
      instanceId: null,
      state: "stopped",
      capabilities: {
        ...makeView().capabilities,
        supportsImages: true,
      },
    });
    const codexStarting = makeView({
      id: "codex-starting",
      harnessId: "acp:codex",
      instanceId: "inst-1",
      state: "starting",
      capabilities: {
        ...makeView().capabilities,
        supportsImages: true,
      },
    });
    const piTextOnly = makeView({
      id: "pi-text-only",
      harnessId: "pi",
      instanceId: null,
      state: "stopped",
      model: { id: "text-only", input: ["text"] },
      capabilities: {
        ...makeView().capabilities,
        supportsImages: false,
      },
    });
    const agyConnectedUnsupported = makeView({
      id: "agy-no-img",
      harnessId: "acp:antigravity",
      instanceId: "inst-2",
      state: "idle",
      capabilities: {
        ...makeView().capabilities,
        supportsImages: false,
      },
    });
    const agyReadOnly = makeView({
      id: "agy-ro",
      harnessId: "acp:antigravity",
      readOnly: true,
      instanceId: null,
      state: "stopped",
    });

    useAgentStore.setState({
      views: {
        "agy-cold": agyCold,
        "codex-starting": codexStarting,
        "pi-text-only": piTextOnly,
        "agy-no-img": agyConnectedUnsupported,
        "agy-ro": agyReadOnly,
      },
    });

    await expect(resolveAgentImageSupport("agy-cold")).resolves.toBe(true);
    await expect(resolveAgentImageSupport("codex-starting")).resolves.toBe(true);
    await expect(resolveAgentImageSupport("pi-text-only")).resolves.toBe(false);
    await expect(resolveAgentImageSupport("agy-no-img")).resolves.toBe(false);
    await expect(resolveAgentImageSupport("agy-ro")).resolves.toBe(false);

    const composerSource = readFileSync(
      resolve(__dirname, "AgentComposer.tsx"),
      "utf8",
    );
    expect(composerSource).not.toContain(
      "(!session.capabilities.supportsImages && !piRust)",
    );
    expect(composerSource).toContain("if (!images.length || session.readOnly) return;");
  });

  it("debounces draft persistence and strips binary image blobs from localStorage", () => {
    const storeMap = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storeMap.set(k, v);
      },
      removeItem: (k: string) => {
        storeMap.delete(k);
      },
    });
    try {
      useAgentStore.setState({ drafts: {} });
      useAgentStore.getState().setDraft("s-draft", {
        text: "hello",
        images: [{ type: "image", data: "base64blob", mimeType: "image/png" }],
        files: [{ kind: "file", path: "README.md", name: "README.md" }],
      });
      expect(useAgentStore.getState().drafts["s-draft"]?.images).toHaveLength(1);
      // Not flushed synchronously on keystroke
      expect(storeMap.get("codev.agent.drafts")).toBeUndefined();

      flushPendingDraftSave();
      const persisted = JSON.parse(storeMap.get("codev.agent.drafts") ?? "{}");
      expect(persisted["s-draft"]).toEqual({
        text: "hello",
        images: [],
        files: [{ kind: "file", path: "README.md", name: "README.md" }],
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
