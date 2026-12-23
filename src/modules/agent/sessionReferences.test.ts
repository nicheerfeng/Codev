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
    runSeq: null,
  });
  expect(splitReferences("浏览" + browser)).toEqual({
    text: "浏览",
    refs: [],
    browser: "仅在用户要求网页操作时使用。\n命令入口：\"codev.exe\" web tabs",
    orchestration: false,
    subagentResult: null,
    mailNotice: null,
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
    runSeq: 2,
  });
});
