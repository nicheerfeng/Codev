import { hydrateTabs, serializeTabs } from "@/modules/spaces/lib/serialize";
import { planWebTabOpen } from "@/modules/tabs/lib/useTabs";
import { describe, expect, it } from "vitest";
import { normalizeWebUrl, webHostLabel, webTabTitle } from "./url";

describe("web url helpers", () => {
  it("normalizes localhost and bare ports to http and domains to https", () => {
    expect(normalizeWebUrl("127.0.0.1:3838")).toBe("http://127.0.0.1:3838/");
    expect(normalizeWebUrl("localhost:8000/app")).toBe(
      "http://localhost:8000/app",
    );
    expect(normalizeWebUrl("192.168.1.20:3838")).toBe(
      "http://192.168.1.20:3838/",
    );
    expect(normalizeWebUrl("shiny.example.com/report")).toBe(
      "https://shiny.example.com/report",
    );
    expect(normalizeWebUrl("http://shiny.internal/")).toBe(
      "http://shiny.internal/",
    );
  });

  it("rejects empty strings and non-http schemes", () => {
    expect(normalizeWebUrl("")).toBeNull();
    expect(normalizeWebUrl("   ")).toBeNull();
    expect(normalizeWebUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeWebUrl("file:///C:/test.html")).toBeNull();
    expect(normalizeWebUrl("data:text/html,hi")).toBeNull();
  });

  it("derives readable tab titles and host labels", () => {
    expect(webTabTitle("http://127.0.0.1:3838/")).toBe("127.0.0.1:3838");
    expect(webTabTitle("https://shiny.example.com/app/")).toBe(
      "shiny.example.com/app",
    );
    expect(webHostLabel("http://127.0.0.1:3838/app")).toBe("127.0.0.1:3838");
  });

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
