import { beforeEach, describe, expect, it, vi } from "vitest";
import { STORAGE_KEYS, removeKey } from "@/lib/clientStorage";
import {
  EMPTY_WORKSPACE_ORGANIZATION,
  getOrderedDisplayRoots,
  ROOT_COLORS,
  rootColor,
  type WorkspaceOrganization,
} from "@/shared/workspace-org";
import {
  isAgentProjectColorSyncEnabled,
  matchAgentProjectColors,
  setAgentProjectColorSyncEnabled,
  subscribeAgentProjectColorSync,
} from "./projectColors";
import type { Workspace } from "./types";

describe("agent project color sync", () => {
  beforeEach(() => {
    removeKey(STORAGE_KEYS.agentProjectColorSync);
  });

  it("matches only workspaces with exact folder name equality and follows grouped display order", () => {
    const roots = [
      "D:/code/alpha",
      "D:/code/beta",
      "D:/code/gamma",
      "D:/code/Delta",
    ];
    const organization: WorkspaceOrganization = {
      groups: [{ id: "g1", name: "组一" }],
      rootGroups: {
        "d:/code/gamma": "g1",
      },
      collapsedGroups: [],
    };
    const ordered = getOrderedDisplayRoots(roots, organization);
    expect(ordered).toEqual([
      "D:/code/alpha",
      "D:/code/beta",
      "D:/code/Delta",
      "D:/code/gamma",
    ]);

    const workspaces: Workspace[] = [
      { id: "ws-chat", cwd: "D:/code/alpha", title: "alpha", kind: "chat" },
      { id: "ws-alpha", cwd: "D:/other/alpha", title: "alpha" },
      { id: "ws-beta-part", cwd: "D:/code/beta", title: "beta-2" },
      { id: "ws-delta-case", cwd: "D:/code/Delta", title: "delta" },
      { id: "ws-gamma", cwd: "D:/code/gamma", title: "gamma" },
    ];

    const { colors, matchedCount } = matchAgentProjectColors(
      workspaces,
      roots,
      organization,
    );

    expect(matchedCount).toBe(2);
    expect(colors).toEqual({
      "ws-alpha": rootColor("D:/code/alpha", ordered),
      "ws-gamma": rootColor("D:/code/gamma", ordered),
    });
    expect(colors["ws-alpha"]).toBe(ROOT_COLORS[0]);
    expect(colors["ws-gamma"]).toBe(ROOT_COLORS[3]);
    expect(colors["ws-chat"]).toBeUndefined();
    expect(colors["ws-beta-part"]).toBeUndefined();
    expect(colors["ws-delta-case"]).toBeUndefined();
  });

  it("prefers matching cwd when multiple explorer roots share the same folder name", () => {
    const roots = ["D:/work/a/app", "D:/work/b/app"];
    const workspaces: Workspace[] = [
      { id: "ws-b", cwd: "D:\\work\\b\\app\\", title: "app" },
    ];

    const { colors, matchedCount } = matchAgentProjectColors(
      workspaces,
      roots,
      EMPTY_WORKSPACE_ORGANIZATION,
    );

    expect(matchedCount).toBe(1);
    expect(colors["ws-b"]).toBe(ROOT_COLORS[1]);
  });

  it("defaults to enabled and notifies subscribers on toggle", () => {
    const listener = vi.fn();
    const unsub = subscribeAgentProjectColorSync(listener);

    expect(isAgentProjectColorSyncEnabled()).toBe(true);
    setAgentProjectColorSyncEnabled(false);
    expect(isAgentProjectColorSyncEnabled()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);

    setAgentProjectColorSyncEnabled(true);
    expect(isAgentProjectColorSyncEnabled()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(2);
    unsub();
  });
});
