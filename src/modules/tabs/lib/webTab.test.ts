import { hydrateTabs, serializeTabs } from "@/modules/spaces/lib/serialize";
import { describe, expect, it } from "vitest";
import { planWebTabOpen } from "./useTabs";

describe("web tab lifecycle", () => {
  it("plans, dedupes, serializes, and cold-hydrates WebTab", () => {
    let nextId = 10;
    const alloc = () => nextId++;
    const first = planWebTabOpen([], "127.0.0.1:3838", "default", alloc);
    expect(first).not.toBeNull();
    if (!first) return;
    expect(first.tabs).toHaveLength(1);
    expect(first.tabs[0]).toMatchObject({
      kind: "web",
      url: "http://127.0.0.1:3838/",
      title: "127.0.0.1:3838",
    });

    const deduped = planWebTabOpen(
      first.tabs,
      "http://127.0.0.1:3838",
      "default",
      alloc,
    );
    expect(deduped).not.toBeNull();
    if (!deduped) return;
    expect(deduped.tabId).toBe(first.tabId);
    expect(deduped.tabs).toHaveLength(1);

    const serialized = serializeTabs(first.tabs);
    expect(serialized).toEqual([
      {
        kind: "web",
        url: "http://127.0.0.1:3838/",
        title: "127.0.0.1:3838",
      },
    ]);

    const hydrated = hydrateTabs(serialized, "default", alloc);
    expect(hydrated).toHaveLength(1);
    expect(hydrated[0]).toMatchObject({
      kind: "web",
      cold: true,
      url: "http://127.0.0.1:3838/",
      title: "127.0.0.1:3838",
    });
  });
});
