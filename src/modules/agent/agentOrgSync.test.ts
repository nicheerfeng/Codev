import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentOrganization } from "./projectGroups";

const state = vi.hoisted(() => ({
  connected: true,
  remote: false,
  command: vi.fn(),
  readyListeners: new Set<() => void>(),
  eventListeners: new Map<string, Set<(payload: unknown) => void>>(),
}));

vi.mock("@/shared/host-rpc", () => ({
  HOST_OPS: {
    hostOrgGet: "host.org.get",
    hostOrgSet: "host.org.set",
  },
  isHostConnected: () => state.connected,
  agentClient: {
    request: (...args: unknown[]) => state.command(...args),
    onReady: (cb: () => void) => {
      state.readyListeners.add(cb);
      return () => {
        state.readyListeners.delete(cb);
      };
    },
  },
  onHostEvent: (event: string, cb: (payload: unknown) => void) => {
    let set = state.eventListeners.get(event);
    if (!set) {
      set = new Set();
      state.eventListeners.set(event, set);
    }
    set.add(cb);
    return () => {
      set?.delete(cb);
    };
  },
}));

vi.mock("@/shared/transport", () => ({
  isRemoteSession: () => state.remote,
}));

import { subscribeAgentOrganizationHostSync } from "./agentOrgSync";

async function flush() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("agentOrgSync", () => {
  beforeEach(() => {
    state.connected = true;
    state.remote = false;
    state.command.mockReset();
    state.readyListeners.clear();
    state.eventListeners.clear();
  });

  it("migrates non-empty desktop org to host when host is empty", async () => {
    state.command.mockResolvedValueOnce({ groups: [], projectGroups: {} });
    state.command.mockResolvedValueOnce({ ok: true });
    const local: AgentOrganization = {
      groups: [{ id: "g1", name: "Core" }],
      projectGroups: { ws1: "g1" },
    };
    const onApply = vi.fn();
    const unsub = subscribeAgentOrganizationHostSync(() => local, onApply);
    await flush();

    expect(state.command).toHaveBeenCalledWith("host.org.get", {
      scope: "agent",
    });
    expect(state.command).toHaveBeenCalledWith("host.org.set", {
      scope: "agent",
      organization: local,
    });
    expect(onApply).not.toHaveBeenCalled();
    unsub();
  });

  it("applies non-empty host org on remote session", async () => {
    state.remote = true;
    const hostOrg: AgentOrganization = {
      groups: [{ id: "g2", name: "Remote Group" }],
      projectGroups: { ws2: "g2" },
    };
    state.command.mockResolvedValueOnce(hostOrg);
    const local: AgentOrganization = { groups: [], projectGroups: {} };
    const onApply = vi.fn();
    const unsub = subscribeAgentOrganizationHostSync(() => local, onApply);
    await flush();

    expect(onApply).toHaveBeenCalledWith(hostOrg);
    expect(state.command).toHaveBeenCalledTimes(1);
    unsub();
  });

  it("clears stale remote local org when host org is empty", async () => {
    state.remote = true;
    state.command.mockResolvedValueOnce({ groups: [], projectGroups: {} });
    const staleLocal: AgentOrganization = {
      groups: [{ id: "old", name: "Old" }],
      projectGroups: { ws1: "old" },
    };
    const onApply = vi.fn();
    const unsub = subscribeAgentOrganizationHostSync(() => staleLocal, onApply);
    await flush();

    expect(onApply).toHaveBeenCalledWith({ groups: [], projectGroups: {} });
    expect(state.command).toHaveBeenCalledTimes(1);
    unsub();
  });

  it("applies matching host.org.changed events without echoing host.org.set", async () => {
    state.command.mockResolvedValueOnce({ groups: [], projectGroups: {} });
    let current: AgentOrganization = { groups: [], projectGroups: {} };
    const onApply = vi.fn((next: AgentOrganization) => {
      current = next;
    });
    const unsub = subscribeAgentOrganizationHostSync(() => current, onApply);
    await flush();
    state.command.mockClear();

    const listeners = state.eventListeners.get("host.org.changed");
    for (const cb of listeners ?? []) {
      cb({
        scope: "workspace",
        organization: { groups: [{ id: "w", name: "Ignore" }] },
      });
    }
    expect(onApply).not.toHaveBeenCalled();

    const pushed: AgentOrganization = {
      groups: [{ id: "g3", name: "Live" }],
      projectGroups: { ws3: "g3" },
    };
    for (const cb of listeners ?? []) {
      cb({ scope: "agent", organization: pushed });
    }
    expect(onApply).toHaveBeenCalledWith(pushed);
    expect(state.command).not.toHaveBeenCalled();
    unsub();
  });
});
