import { describe, expect, it } from "vitest";
import { splitReferences } from "./sessionReferences";
import { parseSubagentToolCall } from "./subagentParser";

describe("parseSubagentToolCall", () => {
  it("parses quoted Windows codev.exe agent spawn command and JSON result", () => {
    const parsed = parseSubagentToolCall({
      toolName: "bash",
      arguments: {
        command:
          '"C:\\Users\\demo\\AppData\\Local\\Codev\\codev.exe" agent spawn --name scout --role researcher --harness pi-rust --prompt "scan repo"',
      },
      text: JSON.stringify({
        sessionId: "child-1",
        runSeq: 1,
        name: "scout",
        role: "researcher",
        harnessId: "pi-rust",
        state: "working",
      }),
    });
    expect(parsed).toMatchObject({
      op: "spawn",
      sessionId: "child-1",
      runSeq: 1,
      name: "scout",
      role: "researcher",
      harnessId: "pi-rust",
      state: "working",
    });
  });

  it("extracts single result from wait JSON output", () => {
    const parsed = parseSubagentToolCall({
      toolName: "bash",
      arguments: { command: 'codev agent wait scout --timeout 60000' },
      text: JSON.stringify({
        settled: true,
        results: [
          {
            sessionId: "child-2",
            name: "scout",
            runSeq: 2,
            completedSeq: 2,
            state: "idle",
            lastOutcome: "completed",
            summary: "Found 2 issues.",
          },
        ],
      }),
    });
    expect(parsed?.op).toBe("wait");
    expect(parsed?.sessionId).toBe("child-2");
    expect(parsed?.lastOutcome).toBe("completed");
    expect(parsed?.summary).toBe("Found 2 issues.");
  });

  it("handles streaming / non-JSON output gracefully", () => {
    const parsed = parseSubagentToolCall({
      toolName: "bash",
      arguments: { command: "codev agent send reviewer --message check" },
      text: "working...",
    });
    expect(parsed?.op).toBe("send");
    expect(parsed?.name).toBe("reviewer");
    expect(parsed?.sessionId).toBeUndefined();
  });

  it("parses rename command and JSON result", () => {
    const parsed = parseSubagentToolCall({
      toolName: "bash",
      arguments: {
        command: "codev agent rename scout --name scout_v2 --role reviewer",
      },
      text: JSON.stringify({
        sessionId: "child-3",
        oldName: "scout",
        name: "scout_v2",
        role: "reviewer",
        state: "idle",
        renamed: true,
      }),
    });
    expect(parsed).toMatchObject({
      op: "rename",
      sessionId: "child-3",
      name: "scout_v2",
      role: "reviewer",
      state: "idle",
    });
  });

  it("parses spawn --fork and -fork alias and forked JSON flag", () => {
    const withLongFlag = parseSubagentToolCall({
      toolName: "bash",
      arguments: {
        command: 'codev agent spawn --fork --name scout --prompt "branch analysis"',
      },
      text: JSON.stringify({
        sessionId: "child-4",
        runSeq: 1,
        name: "scout",
        harnessId: "pi-rust",
        state: "working",
        forked: true,
      }),
    });
    expect(withLongFlag?.op).toBe("spawn");
    expect(withLongFlag?.forked).toBe(true);

    const withShortFlag = parseSubagentToolCall({
      toolName: "bash",
      arguments: {
        command: 'codev agent spawn -fork --name scout2 --prompt "branch analysis"',
      },
      text: "working...",
    });
    expect(withShortFlag?.op).toBe("spawn");
    expect(withShortFlag?.forked).toBe(true);

    const plainSpawn = parseSubagentToolCall({
      toolName: "bash",
      arguments: {
        command: 'codev agent spawn --name plain --prompt "fresh task"',
      },
      text: "working...",
    });
    expect(plainSpawn?.forked).toBe(false);
  });

  it("returns null for regular shell commands", () => {
    expect(
      parseSubagentToolCall({
        toolName: "bash",
        arguments: { command: "git status" },
        text: "clean",
      }),
    ).toBeNull();
  });
});

describe("splitReferences orchestration blocks", () => {
  it("strips trailing <codev-agent> guidance block", () => {
    const raw =
      'Please analyze\n\n<codev-agent>\n命令入口："codev.exe" agent help\n</codev-agent>';
    const res = splitReferences(raw);
    expect(res.text).toBe("Please analyze");
    expect(res.orchestration).toBe(true);
  });

  it("strips trailing <codev-workspace-sessions> guidance block", () => {
    const raw =
      'Organize threads\n\n<codev-workspace-sessions>\n命令入口："codev.exe" session help\n</codev-workspace-sessions>';
    const res = splitReferences(raw);
    expect(res.text).toBe("Organize threads");
  });

  it("parses <codev-subagent-result> wakeup messages", () => {
    const raw =
      '<codev-subagent-result sessionId="c1" name="scout" runSeq="2" outcome="completed">\nDone!\n</codev-subagent-result>';
    const res = splitReferences(raw);
    expect(res.subagentResult).toEqual({
      sessionId: "c1",
      name: "scout",
      runSeq: 2,
      outcome: "completed",
      summary: "Done!",
    });
    expect(res.text).toBe("");
  });

  it("parses <codev-mail> incoming mailbox messages", () => {
    const raw =
      '<codev-mail id="m1" from="s1" fromName="scout" kind="ask" hop="1">\nNeed API schema\n</codev-mail>';
    const res = splitReferences(raw);
    expect(res.mailNotice).toEqual({
      id: "m1",
      from: "s1",
      fromName: "scout",
      kind: "ask",
      hop: 1,
      body: "Need API schema",
    });
    expect(res.text).toBe("");
  });

  it("parses <codev-mail> and <codev-subagent-result> followed by injected host trailers", () => {
    const mailRaw =
      '<codev-mail id="1104f697" from="bad18bfb" fromName="iris-ds" kind="send" hop="0">\n你好\n</codev-mail>\n\n<codev-agent>\n命令入口："codev.exe" agent help\n</codev-agent>\n\n<codev-workspace-sessions>\n命令入口："codev.exe" session help\n</codev-workspace-sessions>';
    const mailRes = splitReferences(mailRaw);
    expect(mailRes.orchestration).toBe(true);
    expect(mailRes.mailNotice).toEqual({
      id: "1104f697",
      from: "bad18bfb",
      fromName: "iris-ds",
      kind: "send",
      hop: 0,
      body: "你好",
    });
    expect(mailRes.text).toBe("");

    const wakeupRaw =
      '<codev-subagent-result sessionId="c1" name="scout" runSeq="1" outcome="completed">\nOK\n</codev-subagent-result>\n\n<codev-agent>\n命令入口："codev.exe" agent help\n</codev-agent>';
    const wakeupRes = splitReferences(wakeupRaw);
    expect(wakeupRes.orchestration).toBe(true);
    expect(wakeupRes.subagentResult?.name).toBe("scout");
    expect(wakeupRes.text).toBe("");
  });

  it("strips leading <codev-run> tag alongside trailing <codev-agent> block", () => {
    const raw =
      '<codev-run seq="2"/>\n你好\n\n<codev-agent>\n命令入口："codev.exe" agent help\n</codev-agent>';
    const res = splitReferences(raw);
    expect(res.text).toBe("你好");
    expect(res.runSeq).toBe(2);
    expect(res.orchestration).toBe(true);
  });
});
