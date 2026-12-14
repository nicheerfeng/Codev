import { describe, expect, it } from "vitest";
import {
  markdownToNotePad,
  moveItem,
  moveNote,
  normalizeNotePad,
  notepadToMarkdown,
  parsePastedTodoLines,
} from "./model";

describe("notepad model", () => {
  it("seeds a locked tmp project and drops broken rows", () => {
    const pad = normalizeNotePad({
      inbox: [{ id: "a", text: "one", done: true }, { text: "bad" }, null],
      projects: [
        { id: "p", name: "Codev", items: [{ id: "b", text: "two" }] },
        { name: "missing-id" },
      ],
    });
    expect(pad.projects[0]).toMatchObject({
      id: "tmp",
      name: "tmp",
      locked: true,
      items: [{ id: "a", text: "one", done: true }],
    });
    expect(pad.projects[1]).toMatchObject({
      id: "p",
      name: "Codev",
      items: [{ id: "b", text: "two", done: false }],
    });
  });
  it("reorders without mutating the original list", () => {
    const list = ["a", "b", "c"];
    expect(moveItem(list, 0, 2)).toEqual(["b", "c", "a"]);
    expect(list).toEqual(["a", "b", "c"]);
  });
  it("moves a note between tmp and a project", () => {
    const pad = normalizeNotePad({
      inbox: [{ id: "a", text: "one" }],
      projects: [{ id: "p", name: "Codev", items: [{ id: "b", text: "two" }] }],
    });
    const moved = moveNote(pad, "tmp", 0, "p", 1);
    expect(moved.projects[0]?.items).toEqual([]);
    expect(moved.projects[1]?.items.map((item) => item.id)).toEqual(["b", "a"]);
  });
  it("drops onto an empty project and back to tmp", () => {
    const pad = normalizeNotePad({
      inbox: [{ id: "a", text: "one" }],
      projects: [{ id: "p", name: "Codev", items: [] }],
    });
    const into = moveNote(pad, "tmp", 0, "p", 0);
    expect(into.projects[0]?.items).toEqual([]);
    expect(into.projects[1]?.items.map((item) => item.id)).toEqual(["a"]);
    const back = moveNote(into, "p", 0, "tmp", 0);
    expect(back.projects[0]?.items.map((item) => item.id)).toEqual(["a"]);
    expect(back.projects[1]?.items).toEqual([]);
  });

  it("keeps plain multiline prose and mixed documents unsplit on paste", () => {
    const prose = [
      "提示词优化的若干方向：",
      "# 从基础上定义问题：",
      "前后冲突、重复、冗余、注意力分散不均匀",
      "",
      "# 从业务认知中做定义：",
      "客户需求，问题出现的概率，工时消耗；",
    ].join("\n");
    expect(parsePastedTodoLines(prose)).toEqual([]);

    const mixedDoc = ["调研总结：", "- 方向一", "- 方向二", "结论段落"].join(
      "\n",
    );
    expect(parsePastedTodoLines(mixedDoc)).toEqual([]);
  });

  it("splits explicit multi-line checklists while preserving indented details", () => {
    const checklist = [
      "- [ ] 修复记事本换行",
      "  保留多行正文和缩进",
      "- [x] 补充回归单测",
      "* 验证构建通过",
    ].join("\n");
    expect(parsePastedTodoLines(checklist)).toEqual([
      { done: false, text: "修复记事本换行\n保留多行正文和缩进" },
      { done: true, text: "补充回归单测" },
      { done: false, text: "验证构建通过" },
    ]);

    const indentedChecklist = ["  - [ ] first", "  - [x] second"].join("\n");
    expect(parsePastedTodoLines(indentedChecklist)).toEqual([
      { done: false, text: "first" },
      { done: true, text: "second" },
    ]);
  });

  it("round-trips multiline notes with nested headings and bullets through markdown", () => {
    const multilineText = [
      "提示词优化的若干方向：",
      "# 从基础上定义问题：",
      "前后冲突、重复、冗余",
      "",
      "- 子要点一",
      "- [ ] 子清单二",
    ].join("\n");
    const pad = normalizeNotePad({
      inbox: [{ id: "n1", text: multilineText, done: false }],
      projects: [],
    });

    const md = notepadToMarkdown(pad);
    const roundTripped = markdownToNotePad(md, pad);
    const tmpItems = roundTripped.projects[0]?.items.filter(
      (i) => !i.deletedAt,
    );
    expect(tmpItems).toHaveLength(1);
    expect(tmpItems?.[0]?.id).toBe("n1");
    expect(tmpItems?.[0]?.text).toBe(multilineText);
  });
});
