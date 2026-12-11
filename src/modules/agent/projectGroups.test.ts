import { describe, expect, it } from "vitest";
import {
  assignAgentProjectGroup,
  dissolveAgentGroup,
  getVisibleAgentGroups,
  moveAgentWorkspaceAcrossGroups,
  normalizeAgentOrganization,
  reorderAgentGroups,
  upsertAgentGroup,
} from "./projectGroups";

describe("Agent 项目分类拖拽排序", () => {
  it("无自定义排序时默认“项目”组置顶，其余组按创建顺序展示", () => {
    const org = normalizeAgentOrganization({
      groups: [
        { id: "g1", name: "流病" },
        { id: "g2", name: "交易" },
      ],
      projectGroups: { ws1: "g1" },
    });
    expect(org.groupOrder).toBeUndefined();
    expect(getVisibleAgentGroups(org).map((g) => g.id)).toEqual([
      "",
      "g1",
      "g2",
    ]);
  });

  it("支持自定义组与“项目”组之间自由拖拽换位，并兼容新增/解散组", () => {
    const base = normalizeAgentOrganization({
      groups: [
        { id: "g1", name: "流病" },
        { id: "g2", name: "交易" },
      ],
      projectGroups: { ws1: "g1" },
    });

    const moved = reorderAgentGroups(base, "g1", 0);
    expect(getVisibleAgentGroups(moved).map((g) => g.id)).toEqual([
      "g1",
      "",
      "g2",
    ]);

    const movedEnd = reorderAgentGroups(moved, "", 3);
    expect(getVisibleAgentGroups(movedEnd).map((g) => g.id)).toEqual([
      "g1",
      "g2",
      "",
    ]);

    // 相邻无变化落点返回原引用
    expect(reorderAgentGroups(movedEnd, "g2", 1)).toBe(movedEnd);
    expect(reorderAgentGroups(movedEnd, "g2", 2)).toBe(movedEnd);

    // 新增组追加到末尾，重命名保持顺序，解散后同步清理
    const added = upsertAgentGroup(movedEnd, { id: "g3", name: "运维" });
    expect(getVisibleAgentGroups(added).map((g) => g.id)).toEqual([
      "g1",
      "g2",
      "",
      "g3",
    ]);

    const renamed = upsertAgentGroup(added, { id: "g3", name: "字典运维" });
    expect(
      getVisibleAgentGroups(renamed).find((g) => g.id === "g3")?.name,
    ).toBe("字典运维");

    const dissolved = dissolveAgentGroup(renamed, "g1");
    expect(getVisibleAgentGroups(dissolved).map((g) => g.id)).toEqual([
      "g2",
      "",
      "g3",
    ]);
    expect(dissolved.projectGroups).toEqual({});
  });

  it("支持项目在“项目”组与自定义组之间双向拖拽及空组/折叠组落点", () => {
    const base = normalizeAgentOrganization({
      groups: [
        { id: "g1", name: "流病" },
        { id: "g2", name: "交易" },
      ],
      projectGroups: { ws2: "g1", ws3: "g1" },
    });
    const order = ["ws1", "ws2", "ws3", "ws4"];

    // 1) 从默认“项目”组拖入自定义组 g1，插到 ws2 与 ws3 之间
    const toGroup = moveAgentWorkspaceAcrossGroups({
      organization: base,
      wsOrder: order,
      orderedWorkspaceIds: order,
      sourceId: "ws1",
      targetGroupId: "g1",
      gap: 1,
    });
    expect(toGroup.changed).toBe(true);
    expect(toGroup.organization.projectGroups.ws1).toBe("g1");
    expect(toGroup.wsOrder).toEqual(["ws2", "ws1", "ws3", "ws4"]);

    // 2) 从自定义组 g1 拖入空组 g2
    const toEmptyGroup = moveAgentWorkspaceAcrossGroups({
      organization: toGroup.organization,
      wsOrder: toGroup.wsOrder,
      orderedWorkspaceIds: toGroup.wsOrder,
      sourceId: "ws1",
      targetGroupId: "g2",
      gap: Number.MAX_SAFE_INTEGER,
    });
    expect(toEmptyGroup.changed).toBe(true);
    expect(toEmptyGroup.organization.projectGroups.ws1).toBe("g2");

    // 3) 从自定义组 g2 拖回默认“项目”组开头（gap = 0，排在 ws4 前）
    const backToDefault = moveAgentWorkspaceAcrossGroups({
      organization: toEmptyGroup.organization,
      wsOrder: toEmptyGroup.wsOrder,
      orderedWorkspaceIds: toEmptyGroup.wsOrder,
      sourceId: "ws1",
      targetGroupId: "",
      gap: 0,
    });
    expect(backToDefault.changed).toBe(true);
    expect("ws1" in backToDefault.organization.projectGroups).toBe(false);
    expect(
      backToDefault.wsOrder.filter(
        (id) => !backToDefault.organization.projectGroups[id],
      ),
    ).toEqual(["ws1", "ws4"]);

    // 4) 同组相邻无变化落点返回 changed: false
    const noop = moveAgentWorkspaceAcrossGroups({
      organization: backToDefault.organization,
      wsOrder: backToDefault.wsOrder,
      orderedWorkspaceIds: backToDefault.wsOrder,
      sourceId: "ws2",
      targetGroupId: "g1",
      gap: 0,
    });
    expect(noop.changed).toBe(false);

    // 5) assignAgentProjectGroup 清理默认组键值
    const assigned = assignAgentProjectGroup(base, "ws2", "");
    expect("ws2" in assigned.projectGroups).toBe(false);
    expect(assignAgentProjectGroup(assigned, "ws2", "")).toBe(assigned);
  });
});
