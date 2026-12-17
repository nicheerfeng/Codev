import { expect, it } from "vitest";
import { columnToIndex, previewCharLimit } from "./textPreview";

it("keeps the entire text row for ordinary, unknown and extensionless files", () => {
  for (const name of ["文档.TXT", "data.sql", "custom.abc123", "LICENSE"]) {
    expect(previewCharLimit(name)).toBe(0);
  }
  expect(previewCharLimit("events.JSONL")).toBe(240);
});

it("locates a match after Chinese and supplementary characters", () => {
  expect(columnToIndex("中🌍文", 3)).toBe(3);
});
