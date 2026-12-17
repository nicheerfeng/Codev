import { expect, it } from "vitest";
import { dirty, tabLabel, type Tab, updateTabs } from "./remoteTabs";

const draft = {
  id: 1,
  path: "D:/a/README.md",
  kind: "text",
  doc: {
    path: "D:/a/README.md",
    content: "old",
    mtime: 1,
    size: 3,
    etag: "v1",
    binary: false,
  },
  preview: true,
  draft: "unsaved",
} satisfies Tab;

it("reuses the existing draft for a Windows grep hit and opens the source line", () => {
  const second = { ...draft, id: 2, path: "D:/b/README.md" };
  const target = { lineNumber: 8, byteOffset: 140 };
  const next = updateTabs(
    { tabs: [draft, second], active: 2 },
    {
      type: "open",
      tab: {
        id: 3,
        path: "d:\\a\\README.md",
        kind: "loading",
        draft: "",
        target,
      },
    },
  );
  expect(next.active).toBe(1);
  expect(next.tabs.map((t) => tabLabel(t.path, next.tabs))).toEqual([
    "a/README.md",
    "b/README.md",
  ]);
  expect(next.tabs[0]).toMatchObject({
    preview: false,
    draft: "unsaved",
    target,
  });
  expect(next.tabs[1]).toBe(second);
});

it("keeps edits made during save and ignores late replies after close and reopen", () => {
  const saved = updateTabs(
    { tabs: [{ ...draft, draft: "newer" }], active: 1 },
    {
      type: "patch",
      id: 1,
      patch: { doc: { ...draft.doc, content: "unsaved", etag: "v2" } },
    },
  );
  expect(dirty(saved.tabs[0])).toBe(true);
  const closed = updateTabs(saved, { type: "close", id: 1 });
  const reopened = updateTabs(closed, {
    type: "open",
    tab: { ...draft, id: 2 },
  });
  expect(
    updateTabs(reopened, { type: "patch", id: 1, patch: { draft: "late" } }),
  ).toBe(reopened);
});
