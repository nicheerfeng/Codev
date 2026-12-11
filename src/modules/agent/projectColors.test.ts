import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { STORAGE_KEYS, removeKey } from "@/lib/clientStorage";
import {
  ROOT_COLORS,
  getOrderedDisplayRoots,
  rootColor,
} from "@/modules/explorer/lib/rootColors";
import {
  EMPTY_WORKSPACE_ORGANIZATION,
  type WorkspaceOrganization,
} from "@/modules/explorer/lib/workspaceOrganization";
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

  it("keeps collapsed live blue state prioritized over synced project folder color", () => {
    const css = readFileSync(
      resolve(process.cwd(), "src/modules/agent/agent.css"),
      "utf8",
    );
    const sidebar = readFileSync(
      resolve(process.cwd(), "src/modules/agent/AgentSidebar.tsx"),
      "utf8",
    );

    expect(css).toContain(
      '.agent-project-heading:not(.is-live)[data-has-project-color="true"] .agent-project-icon{color:color-mix(in srgb,var(--agent-project-color) 60%,transparent)}',
    );
    expect(sidebar).toContain("const syncedColor = !showActivity");
  });
});
