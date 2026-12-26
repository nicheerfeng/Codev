import { describe, expect, it } from "vitest";
import { filterSettingsItems, type SettingsSearchItem } from "./SettingsShell";

const ITEMS: SettingsSearchItem[] = [
  {
    id: "appearance",
    label: "Appearance",
    group: "General",
    keywords: "theme zoom",
  },
  { id: "editor", label: "Editor", group: "General", keywords: "font wrap" },
  {
    id: "database",
    label: "Data inspector",
    group: "Advanced",
    keywords: "sql",
  },
  { id: "remote", label: "远程连接", group: "连接", keywords: "tailscale" },
];

describe("settings search", () => {
  it("returns nothing for empty or whitespace queries", () => {
    expect(filterSettingsItems(ITEMS, "")).toEqual([]);
    expect(filterSettingsItems(ITEMS, "   ")).toEqual([]);
  });

  it("matches label, group, keywords and is case-insensitive", () => {
    expect(filterSettingsItems(ITEMS, "THEME").map((i) => i.id)).toEqual([
      "appearance",
    ]);
    expect(filterSettingsItems(ITEMS, "advanced").map((i) => i.id)).toEqual([
      "database",
    ]);
    expect(filterSettingsItems(ITEMS, "tailscale").map((i) => i.id)).toEqual([
      "remote",
    ]);
    expect(filterSettingsItems(ITEMS, "连接").map((i) => i.id)).toEqual([
      "remote",
    ]);
  });

  it("respects the result limit and ignores misses", () => {
    expect(filterSettingsItems(ITEMS, "e", 1)).toHaveLength(1);
    expect(filterSettingsItems(ITEMS, "no-such-setting")).toEqual([]);
  });
});
