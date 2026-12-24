import { expect, it } from "vitest";
import {
  mergeReferences,
  referenceChoices,
  referenceTrigger,
  splitReferences,
} from "./sessionReferences";

it("recognizes @ after Chinese text without capturing email or paths", () => {
  expect(referenceTrigger("参考@设计")?.query).toBe("设计");
  expect(referenceTrigger("test@example.org")).toBeNull();
  expect(referenceTrigger("@scope/path")).toBeNull();
});

it("filters by workspace and keeps distinct threads with identical titles", () => {
  const base = {
    title: "方案",
    workspaceId: "one",
    harnessId: "pi",
    archived: false,
    pinned: false,
    readOnly: false,
    imported: false,
    instanceId: null,
    state: "idle",
    updatedAt: 1,
  };
  const sessions = {
    a: { ...base, id: "a" },
    b: { ...base, id: "b" },
    c: { ...base, id: "c", workspaceId: "two" },
    d: { ...base, id: "d", temporary: true },
  };
  const roots = ["one", "two"].map((id) => ({ id, title: id, cwd: id }));
  const candidates = (all: boolean) =>
    referenceChoices(sessions.a, sessions, roots, [], "方案", all).map(
      (s) => s.token,
    );
  expect(candidates(false)).toEqual(["b"]);
  expect(candidates(true)).toEqual(["b", "c"]);
  expect(mergeReferences([sessions.a], [sessions.a, sessions.b])).toHaveLength(
    2,
  );
});

it("round trips reference links without displaying the host path", () => {
  const input =
    "请核对\n\n<codev-references>\n[方案](codev://session/acp:codex-001)\nRead-only history. Use command\n</codev-references>";
  expect(splitReferences(input)).toEqual({
    text: "请核对",
    refs: [{ title: "方案", id: "acp:codex-001" }],
    browser: null,
    orchestration: false,
    subagentResult: null,
    mailNotice: null,
    cronNotice: null,
    runSeq: null,
  });
  const browser =
    "\n\n<codev-browser>\n仅在用户要求网页操作时使用。\n命令入口：\"codev.exe\" web tabs\n</codev-browser>";
  expect(splitReferences(input + browser)).toEqual({
    text: "请核对",
    refs: [{ title: "方案", id: "acp:codex-001" }],
    browser: "仅在用户要求网页操作时使用。\n命令入口：\"codev.exe\" web tabs",
    orchestration: false,
    subagentResult: null,
    mailNotice: null,
    cronNotice: null,
    runSeq: null,
  });
  expect(splitReferences("浏览" + browser)).toEqual({
    text: "浏览",
    refs: [],
    browser: "仅在用户要求网页操作时使用。\n命令入口：\"codev.exe\" web tabs",
    orchestration: false,
    subagentResult: null,
    mailNotice: null,
    cronNotice: null,
    runSeq: null,
  });
  expect(splitReferences("codev://session/123").refs).toEqual([]);
});

it("strips leading <codev-run seq=\"N\"/> prefix and preserves runSeq metadata", () => {
  expect(splitReferences('<codev-run seq="1"/>\n你好')).toEqual({
    text: "你好",
    refs: [],
    browser: null,
    orchestration: false,
    subagentResult: null,
    mailNotice: null,
    cronNotice: null,
    runSeq: 1,
  });
  expect(
    splitReferences(
      '<codev-run seq="2"/>\r\n你好\n\n<codev-agent>\n命令入口："codev.exe" agent help\n</codev-agent>\n\n<codev-workspace-sessions>\n命令入口："codev.exe" session help\n</codev-workspace-sessions>',
    ),
  ).toEqual({
    text: "你好",
    refs: [],
    browser: null,
    orchestration: true,
    subagentResult: null,
    mailNotice: null,
    cronNotice: null,
    runSeq: 2,
  });
});

it("strips unified <codev cli=\"...\"> block and parses <codev-cron/> prefix", () => {
  const raw =
    '<codev-cron id="cron_1234" title="日报提醒"/>\n整理今日进展\n\n<codev cli="C:/codev.exe">\n- agent: 子代理\n- cron: 定时任务\n</codev>';
  expect(splitReferences(raw)).toEqual({
    text: "整理今日进展",
    refs: [],
    browser: null,
    orchestration: true,
    subagentResult: null,
    mailNotice: null,
    cronNotice: { id: "cron_1234", title: "日报提醒" },
    runSeq: null,
  });
});

it("strips trailing <codev-bot> (including legacy nested protocol tag) and <codev-bot-turn>", () => {
  const legacyNested =
    '@teague-life-dev-bot 你知道自己是谁吗\n\n<codev-bot-turn reply-to="human" peer-cascade="false" terminal="true">请直接回答</codev-bot-turn>\n\n<codev-bot role="project" actor="bot:ws" epoch="2">\n身份：teague-life-dev-bot\n<codev-bot protocol="v1">\n- Zero-Wake\n</codev-bot>\n\n### SOUL.md\n# SOUL\n\n### MEMORY.md\n# MEMORY\n</codev-bot>';
  expect(splitReferences(legacyNested).text).toBe("@teague-life-dev-bot 你知道自己是谁吗");

  const modern =
    '@teague-life-dev-bot 汇报进展\n\n<codev-bot-turn reply-to="human" peer-cascade="false" terminal="true">请直接回答</codev-bot-turn>\n\n<codev-bot role="project" actor="bot:ws" epoch="3">\n<codev-bot-protocol version="1">\n- Zero-Wake\n</codev-bot-protocol>\n</codev-bot>';
  expect(splitReferences(modern).text).toBe("@teague-life-dev-bot 汇报进展");

  expect(splitReferences("说明一下 <codev-bot> 标签的含义").text).toBe(
    "说明一下 <codev-bot> 标签的含义",
  );
});
