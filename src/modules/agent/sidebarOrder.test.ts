import { describe, expect, it } from "vitest";
import {
  anchorDraggedSession,
  moveDisplayedItem,
  promoteLiveOrder,
  pruneExpiredSessionAnchors,
  sortSessionsNaturally,
} from "./sidebarOrder";

describe("侧栏自然时间排序与拖拽微调", () => {
  it("默认按置顶优先 + 最后交互时间倒序排列，不锁定旧顺序", () => {
    const items = [
      { id: "old", pinned: false, updatedAt: 100 },
      { id: "newest", pinned: false, updatedAt: 300 },
      { id: "mid", pinned: false, updatedAt: 200 },
      { id: "pinned-old", pinned: true, updatedAt: 50 },
    ];
    expect(sortSessionsNaturally(items, {}).map((item) => item.id)).toEqual([
      "pinned-old",
      "newest",
      "mid",
      "old",
    ]);
  });

  it("拖拽仅对目标线程生成时间锚点，新会话和有新交互的线程自然回到前面", () => {
    const base = [
      { id: "s1", pinned: false, updatedAt: 300 },
      { id: "s2", pinned: false, updatedAt: 200 },
      { id: "s3", pinned: false, updatedAt: 100 },
    ];
    const anchors = anchorDraggedSession(base, {}, "s3", 1);
    expect(
      sortSessionsNaturally(base, anchors).map((item) => item.id),
    ).toEqual(["s1", "s3", "s2"]);

    // 另一线程获得新交互，自然浮到最前而不被旧列表锁住
    const withFresh = [
      { id: "s1", pinned: false, updatedAt: 300 },
      { id: "s2", pinned: false, updatedAt: 400 },
      { id: "s3", pinned: false, updatedAt: 100 },
    ];
    expect(
      sortSessionsNaturally(withFresh, anchors).map((item) => item.id),
    ).toEqual(["s2", "s1", "s3"]);

    // 被拖拽线程本身产生新交互后，旧锚点自动过期失效
    const updatedMap = {
      s1: { updatedAt: 300 },
      s2: { updatedAt: 200 },
      s3: { updatedAt: 500 },
    };
    const pruned = pruneExpiredSessionAnchors(updatedMap, anchors);
    expect(pruned["s3"]).toBeUndefined();
    expect(
      sortSessionsNaturally(
        [
          { id: "s1", pinned: false, updatedAt: 300 },
          { id: "s2", pinned: false, updatedAt: 200 },
          { id: "s3", pinned: false, updatedAt: 500 },
        ],
        pruned,
      ).map((item) => item.id),
    ).toEqual(["s3", "s1", "s2"]);
  });
});

describe("侧栏工作区排序辅助", () => {
  it("开始运行时写入最前，结束后保持该位置", () => {
    const saved = ["a", "b", "c", "d", "e", "running", "waiting"];
    const promoted = promoteLiveOrder(saved, ["running", "waiting"]);
    expect(promoted.slice(0, 5)).toEqual(["running", "waiting", "a", "b", "c"]);
    expect(promoteLiveOrder(promoted, [])).toEqual(promoted);
  });
  it("拖拽只移动目标项，不把临时上浮顺序写回", () => {
    const base = ["a", "b", "c", "running", "hidden"];
    const visible = ["running", "a", "b", "c"];
    expect(moveDisplayedItem(base, visible, "c", 2)).toEqual([
      "a",
      "c",
      "b",
      "running",
      "hidden",
    ]);
    expect(moveDisplayedItem(base, visible, "a", 4)).toEqual([
      "b",
      "c",
      "a",
      "running",
      "hidden",
    ]);
  });
  it("原位释放不修改保存顺序", () => {
    const base = ["a", "b", "running"];
    expect(moveDisplayedItem(base, ["running", "a", "b"], "running", 1)).toBe(
      base,
    );
  });
});
