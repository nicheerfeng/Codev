import { afterEach, describe, expect, it, vi } from "vitest";
import { clearMru, mruRank, mruSnapshot, recordUse } from "./mru";

function stubLocalStorage() {
  const backing = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => {
      backing.set(key, value);
    },
    removeItem: (key: string) => {
      backing.delete(key);
    },
  });
  return backing;
}

describe("mruRank", () => {
  it("returns the recorded timestamp for a known id", () => {
    expect(mruRank({ a: 5, b: 9 }, "b")).toBe(9);
  });

  it("returns 0 for an id not in the snapshot", () => {
    expect(mruRank({ a: 5 }, "missing")).toBe(0);
  });
});

describe("mru persistence", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("degrades gracefully when localStorage is unavailable", () => {
    expect(mruSnapshot()).toEqual({});
    expect(() => recordUse("some.command")).not.toThrow();
  });

  it("persists recorded command usage, clears snapshots, and caps history at 120 entries", () => {
    stubLocalStorage();
    let now = 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => ++now);

    for (let i = 0; i < 125; i += 1) {
      recordUse(`cmd.${i}`);
    }

    const snap = mruSnapshot();
    const keys = Object.keys(snap);
    expect(keys).toHaveLength(120);
    // The oldest 5 entries (cmd.0 .. cmd.4) should have been evicted.
    expect(snap["cmd.0"]).toBeUndefined();
    expect(snap["cmd.4"]).toBeUndefined();
    expect(snap["cmd.5"]).toBeGreaterThan(0);
    expect(snap["cmd.124"]).toBeGreaterThan(snap["cmd.5"]);

    clearMru();
    expect(mruSnapshot()).toEqual({});
  });
});
