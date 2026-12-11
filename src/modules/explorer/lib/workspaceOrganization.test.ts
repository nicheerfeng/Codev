import { describe, expect, it } from "vitest";
import { reorderRoots } from "./reorderRoots";
import {
  assignRootToGroup,
  collapseAllWorkspaceGroups,
  computeFlatGapForGroupMove,
  createWorkspaceGroup,
  DEFAULT_WORKSPACE_GROUP_ID,
  DEFAULT_WORKSPACE_GROUP_NAME,
  dissolveWorkspaceGroup,
  EMPTY_WORKSPACE_ORGANIZATION,
  expandAllWorkspaceGroups,
  getRootGroupId,
  getVisibleWorkspaceGroups,
  migrateRenamedRootInOrganization,
  normalizeWorkspaceOrganization,
  removeRootFromOrganization,
  renameWorkspaceGroup,
  reorderWorkspaceGroups,
  setGroupCollapsed,
} from "./workspaceOrganization";

describe("工作区项目分类与跨分类拖拽排序", () => {
  it("无自定义分类时不渲染多余分类头，所有根目录默认归属既有默认分类", () => {
    expect(getVisibleWorkspaceGroups(EMPTY_WORKSPACE_ORGANIZATION)).toEqual([]);
    expect(
      getRootGroupId(EMPTY_WORKSPACE_ORGANIZATION, "D:/projects/epid_shell"),
    ).toBe(DEFAULT_WORKSPACE_GROUP_ID);
  });

  it("创建、重命名与解散分类时正确承接默认分类与既有根目录", () => {
    const { organization: withEpid, group: epid } = createWorkspaceGroup(
      EMPTY_WORKSPACE_ORGANIZATION,
      " 流行病学 ",
      "g-epid",
    );
    expect(epid).toEqual({ id: "g-epid", name: "流行病学" });
    expect(getVisibleWorkspaceGroups(withEpid)).toEqual([
      { id: DEFAULT_WORKSPACE_GROUP_ID, name: DEFAULT_WORKSPACE_GROUP_NAME },
      { id: "g-epid", name: "流行病学" },
    ]);

    // 未显式指派的新目录默认落入既有默认分类
    expect(getRootGroupId(withEpid, "D:/projects/new_folder")).toBe(
      DEFAULT_WORKSPACE_GROUP_ID,
    );

    const assigned = assignRootToGroup(
      withEpid,
      "D:/projects/epid_shell",
      "g-epid",
    );
    expect(getRootGroupId(assigned, "d:/projects/epid_shell/")).toBe("g-epid");

    const renamed = renameWorkspaceGroup(assigned, "g-epid", "Epid 工程");
    expect(renamed.groups).toEqual([{ id: "g-epid", name: "Epid 工程" }]);

    const dissolved = dissolveWorkspaceGroup(renamed, "g-epid");
    expect(dissolved.groups).toEqual([]);
    expect(dissolved.rootGroups).toEqual({});
    expect(getRootGroupId(dissolved, "D:/projects/epid_shell")).toBe(
      DEFAULT_WORKSPACE_GROUP_ID,
    );
  });

  it("规范化存储数据并清理失效分组与无效折叠记录", () => {
    const normalized = normalizeWorkspaceOrganization({
      groups: [
        { id: "g1", name: "  Epid  " },
        { id: "g1", name: "Duplicate" },
        { id: "", name: "BadEmptyId" },
        { id: "g2", name: "   " },
      ],
      rootGroups: {
        "D:\\projects\\epid_shell\\": "g1",
        "D:/projects/orphan": "missing-group",
      },
      collapsedGroups: ["", "g1", "missing-group", "g1"],
    });

    expect(normalized).toEqual({
      groups: [{ id: "g1", name: "Epid" }],
      rootGroups: { "d:/projects/epid_shell": "g1" },
      collapsedGroups: ["", "g1"],
    });
  });

  it("根目录重命名或移除时同步迁移或清理分类归属", () => {
    const base = normalizeWorkspaceOrganization({
      groups: [{ id: "g1", name: "Trade" }],
      rootGroups: { "D:/work/trade_a": "g1" },
      collapsedGroups: [],
    });

    const renamed = migrateRenamedRootInOrganization(
      base,
      "D:/work/trade_a",
      "D:/work/trade_b",
    );
    expect(getRootGroupId(renamed, "D:/work/trade_a")).toBe(
      DEFAULT_WORKSPACE_GROUP_ID,
    );
    expect(getRootGroupId(renamed, "D:/work/trade_b")).toBe("g1");

    const removed = removeRootFromOrganization(renamed, "D:/work/trade_b");
    expect(removed.rootGroups).toEqual({});
  });

  it("支持同分类拖拽排序并忽略相邻无变化落点", () => {
    const roots = ["D:/a", "D:/b", "D:/c", "D:/d"];
    const org = normalizeWorkspaceOrganization({
      groups: [{ id: "g1", name: "Group 1" }],
      rootGroups: {
        "D:/a": "g1",
        "D:/c": "g1",
        "D:/d": "g1",
      },
      collapsedGroups: [],
    });

    // g1 内的视觉列表是 [A, C, D]
    expect(computeFlatGapForGroupMove(roots, org, "D:/c", "g1", 1)).toBeNull();
    expect(computeFlatGapForGroupMove(roots, org, "D:/c", "g1", 2)).toBeNull();

    // 将 A 拖到 g1 末尾（C、D 之后）
    const gap = computeFlatGapForGroupMove(roots, org, "D:/a", "g1", 3);
    expect(gap).not.toBeNull();
    const nextRoots = reorderRoots(roots, "D:/a", gap ?? -1);
    expect(nextRoots.filter((r) => getRootGroupId(org, r) === "g1")).toEqual([
      "D:/c",
      "D:/d",
      "D:/a",
    ]);
    // 默认分类的 B 保持不受影响
    expect(
      nextRoots.filter(
        (r) => getRootGroupId(org, r) === DEFAULT_WORKSPACE_GROUP_ID,
      ),
    ).toEqual(["D:/b"]);
  });

  it("支持根目录跨分类拖拽到指定位置、末尾或空分类", () => {
    const roots = ["D:/a", "D:/b", "D:/c", "D:/d"];
    const org = normalizeWorkspaceOrganization({
      groups: [
        { id: "g1", name: "Epid" },
        { id: "g2", name: "Trade" },
        { id: "g3", name: "Empty" },
      ],
      rootGroups: {
        "D:/a": "g1",
        "D:/c": "g1",
        "D:/b": "g2",
        "D:/d": "g2",
      },
      collapsedGroups: ["g2", "g3"],
    });

    // 1. 把 g1 的 C 拖到 g2 的开头（B 之前）
    const gapToStart = computeFlatGapForGroupMove(roots, org, "D:/c", "g2", 0);
    expect(gapToStart).not.toBeNull();
    const afterMoveStartRoots = reorderRoots(roots, "D:/c", gapToStart ?? -1);
    const afterMoveStartOrg = assignRootToGroup(org, "D:/c", "g2", true);
    expect(
      afterMoveStartRoots.filter(
        (r) => getRootGroupId(afterMoveStartOrg, r) === "g2",
      ),
    ).toEqual(["D:/c", "D:/b", "D:/d"]);
    expect(afterMoveStartOrg.collapsedGroups).not.toContain("g2");

    // 2. 把 g1 的 A 拖到 g2 末尾（通过折叠态 MAX_SAFE_INTEGER 落点）
    const gapToEnd = computeFlatGapForGroupMove(
      afterMoveStartRoots,
      afterMoveStartOrg,
      "D:/a",
      "g2",
      Number.MAX_SAFE_INTEGER,
    );
    expect(gapToEnd).not.toBeNull();
    const afterMoveEndRoots = reorderRoots(
      afterMoveStartRoots,
      "D:/a",
      gapToEnd ?? -1,
    );
    const afterMoveEndOrg = assignRootToGroup(afterMoveStartOrg, "D:/a", "g2");
    expect(
      afterMoveEndRoots.filter(
        (r) => getRootGroupId(afterMoveEndOrg, r) === "g2",
      ),
    ).toEqual(["D:/c", "D:/b", "D:/d", "D:/a"]);

    // 3. 拖入空分类 g3 并自动展开 g3
    const gapToEmpty = computeFlatGapForGroupMove(
      afterMoveEndRoots,
      afterMoveEndOrg,
      "D:/b",
      "g3",
      0,
    );
    expect(gapToEmpty).toBeNull();
    const afterMoveEmptyOrg = assignRootToGroup(
      afterMoveEndOrg,
      "D:/b",
      "g3",
      true,
    );
    expect(getRootGroupId(afterMoveEmptyOrg, "D:/b")).toBe("g3");
    expect(afterMoveEmptyOrg.collapsedGroups).not.toContain("g3");
  });

  it("支持展开/折叠全部与单个分类状态切换", () => {
    const org = normalizeWorkspaceOrganization({
      groups: [{ id: "g1", name: "A" }],
      rootGroups: {},
      collapsedGroups: [],
    });
    const collapsed = collapseAllWorkspaceGroups(org);
    expect(collapsed.collapsedGroups).toEqual(["", "g1"]);
    const openedOne = setGroupCollapsed(collapsed, "g1", false);
    expect(openedOne.collapsedGroups).toEqual([""]);
    const expanded = expandAllWorkspaceGroups(openedOne);
    expect(expanded.collapsedGroups).toEqual([]);
  });

  it("支持拖拽调整项目分类顺序（含默认分类）并在新建或解散时保持一致", () => {
    const base = normalizeWorkspaceOrganization({
      groups: [
        { id: "g1", name: "流病" },
        { id: "g2", name: "交易" },
      ],
      rootGroups: {},
      collapsedGroups: [],
    });

    // 把“流病”拖到默认分类之前
    const movedUp = reorderWorkspaceGroups(base, "g1", 0);
    expect(getVisibleWorkspaceGroups(movedUp).map((g) => g.id)).toEqual([
      "g1",
      DEFAULT_WORKSPACE_GROUP_ID,
      "g2",
    ]);

    // 再把“默认分类”拖到最后
    const movedDefaultEnd = reorderWorkspaceGroups(
      movedUp,
      DEFAULT_WORKSPACE_GROUP_ID,
      3,
    );
    expect(getVisibleWorkspaceGroups(movedDefaultEnd).map((g) => g.id)).toEqual(
      ["g1", "g2", DEFAULT_WORKSPACE_GROUP_ID],
    );

    // 原位相邻落点不变更顺序
    expect(reorderWorkspaceGroups(movedDefaultEnd, "g2", 1)).toBe(
      movedDefaultEnd,
    );
    expect(reorderWorkspaceGroups(movedDefaultEnd, "g2", 2)).toBe(
      movedDefaultEnd,
    );

    // 新建分类追加到当前排序末尾
    const created = createWorkspaceGroup(movedDefaultEnd, "运维", "g3");
    expect(
      getVisibleWorkspaceGroups(created.organization).map((g) => g.id),
    ).toEqual(["g1", "g2", DEFAULT_WORKSPACE_GROUP_ID, "g3"]);

    // 解散分类后从顺序中清理；恢复为默认顺序时清理冗余 groupOrder
    const dissolvedG3 = dissolveWorkspaceGroup(created.organization, "g3");
    expect(
      getVisibleWorkspaceGroups(dissolvedG3).map((g) => g.id),
    ).toEqual(["g1", "g2", DEFAULT_WORKSPACE_GROUP_ID]);
    const restored = reorderWorkspaceGroups(
      dissolvedG3,
      DEFAULT_WORKSPACE_GROUP_ID,
      0,
    );
    expect(restored.groupOrder).toBeUndefined();
  });
});
