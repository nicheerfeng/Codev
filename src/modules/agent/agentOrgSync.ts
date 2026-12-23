import {
  agentClient,
  HOST_OPS,
  isHostConnected,
  onHostEvent,
} from "@/shared/host-rpc";
import { isRemoteSession } from "@/shared/transport";
import {
  type AgentOrganization,
  normalizeAgentOrganization,
} from "./projectGroups";

export function isAgentOrgEmpty(org: AgentOrganization): boolean {
  return (
    org.groups.length === 0 && Object.keys(org.projectGroups).length === 0
  );
}

export function pushAgentOrganization(org: AgentOrganization): void {
  if (!isHostConnected()) return;
  void agentClient
    .request(HOST_OPS.hostOrgSet, {
      scope: "agent",
      organization: org,
    })
    .catch(() => {});
}

export function subscribeAgentOrganizationHostSync(
  getLocal: () => AgentOrganization,
  onApply: (next: AgentOrganization) => void,
): () => void {
  let alive = true;
  const pull = async () => {
    if (!alive || !isHostConnected()) return;
    try {
      const raw = await agentClient.request<unknown>(HOST_OPS.hostOrgGet, {
        scope: "agent",
      });
      if (!alive) return;
      const hostOrg = normalizeAgentOrganization(raw);
      const localOrg = getLocal();
      if (!isAgentOrgEmpty(hostOrg)) {
        if (JSON.stringify(hostOrg) !== JSON.stringify(localOrg)) {
          onApply(hostOrg);
        }
        return;
      }
      if (!isRemoteSession() && !isAgentOrgEmpty(localOrg)) {
        pushAgentOrganization(localOrg);
        return;
      }
      if (isRemoteSession() && !isAgentOrgEmpty(localOrg)) {
        onApply(hostOrg);
      }
    } catch {
      // Ignore transient host errors; keep current local snapshot.
    }
  };
  const offEvent = onHostEvent("host.org.changed", (event) => {
    if (!alive || event.scope !== "agent") return;
    const next = normalizeAgentOrganization(event.organization);
    if (JSON.stringify(next) !== JSON.stringify(getLocal())) {
      onApply(next);
    }
  });
  const offReady = agentClient.onReady(() => {
    void pull();
  });
  if (isHostConnected()) {
    void pull();
  }
  return () => {
    alive = false;
    offEvent();
    offReady();
  };
}
