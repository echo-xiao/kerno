import { describe, expect, it } from "vitest";
import { addToPlan, removeFromPlan, reorderPlan, type VersionContext } from "../../src/practice/todayEdit.js";
import { ANY_SCOPE } from "../../src/practice/candidates.js";
import type { DailyPlan, PlanItem } from "../../src/practice/planToday.js";
import { cardIdFor } from "../../src/domain/paths.js";

// 测试里用题号造卡片 id（slug 固定为 x）
const cid = (problemId: number): string => cardIdFor(problemId, "x");
const cids = (ids: number[]): string[] => ids.map(cid);

const item = (problemId: number, status: PlanItem["status"] = "pending", kind: PlanItem["kind"] = "review"): PlanItem => ({
  itemId: `plan-2026-12-02:${kind}:${cid(problemId)}`, cardId: cid(problemId), kind, status,
  creditedBy: status === "done" ? `e${problemId}` : null,
});
const plan = (items: PlanItem[]): DailyPlan => ({
  schemaVersion: 1, planId: "plan-2026-12-02", revision: 3,
  versionRef: "plans/versions/plan-2026-12-02/3.json", date: "2026-12-02", timezone: "UTC", items,
});
const ctx: VersionContext = {
  createdAt: 99, timezone: "UTC", policyVersion: "pol-x", roundRef: null,
  settings: { mode: "review", reviewLimit: 20, newGoal: 0, scope: ANY_SCOPE, mainListId: null },
};

describe("addToPlan", () => {
  it("放在未完成的最前；标 added；manualOrder；新 revision + 版本快照", () => {
    const r = addToPlan(plan([item(1, "done"), item(2), item(3)]), { cardId: cid(7), kind: "new" }, ctx)!;
    expect(r.plan.items.map((i) => i.cardId)).toEqual(cids([7, 2, 3, 1]));
    expect(r.plan.items[0]).toEqual({
      itemId: `plan-2026-12-02:new:${cid(7)}`, cardId: cid(7), kind: "new", status: "pending", creditedBy: null, added: true,
    });
    expect(r.plan).toMatchObject({ manualOrder: true, revision: 4, versionRef: "plans/versions/plan-2026-12-02/4.json" });
    expect(r.version).toMatchObject({ revision: 4, createdAt: 99, itemOrder: r.plan.items.map((i) => i.itemId) });
  });

  it("已经在今天里（不管做没做）→ null，什么都不改", () => {
    expect(addToPlan(plan([item(2)]), { cardId: cid(2), kind: "review" }, ctx)).toBeNull();
    expect(addToPlan(plan([item(2, "done")]), { cardId: cid(2), kind: "review" }, ctx)).toBeNull();
  });
});

describe("reorderPlan", () => {
  it("未完成按给的顺序，已完成留在后面不动；manualOrder；新 revision", () => {
    const r = reorderPlan(plan([item(1, "done"), item(2), item(3), item(4)]), cids([4, 2, 3]), ctx)!;
    expect(r.plan.items.map((i) => i.cardId)).toEqual(cids([4, 2, 3, 1]));
    expect(r.plan).toMatchObject({ manualOrder: true, revision: 4 });
  });

  it("给的顺序漏了某项 / 多了不认识的 → 漏的接在后面，不认识的忽略", () => {
    const r = reorderPlan(plan([item(2), item(3), item(4)]), cids([4, 99]), ctx)!;
    expect(r.plan.items.map((i) => i.cardId)).toEqual(cids([4, 2, 3]));
  });

  it("顺序没变 → null（不白出一个 revision）", () => {
    expect(reorderPlan(plan([item(2), item(3)]), cids([2, 3]), ctx)).toBeNull();
  });
});

describe("removeFromPlan", () => {
  it("移出没做的：新 revision、记进 removed、其余顺序不变", () => {
    const r = removeFromPlan(plan([item(1), item(2), item(3, "done")]), cid(2), ctx)!;
    expect(r.plan.items.map((i) => i.cardId)).toEqual(cids([1, 3]));
    expect(r.plan).toMatchObject({ revision: 4, removed: [cid(2)] });
    expect(r.version.itemOrder).toEqual(r.plan.items.map((i) => i.itemId));
  });
  it("做完的、不在今天的 → null", () => {
    expect(removeFromPlan(plan([item(1, "done")]), cid(1), ctx)).toBeNull();
    expect(removeFromPlan(plan([item(1)]), cid(9), ctx)).toBeNull();
  });
  it("移出后又加回来：不再算移出的", () => {
    const r = removeFromPlan(plan([item(1), item(2)]), cid(2), ctx)!;
    const back = addToPlan(r.plan, { cardId: cid(2), kind: "review" }, ctx)!;
    expect(back.plan.removed).toBeUndefined();
    expect(back.plan.items[0]!.cardId).toBe(cid(2));
  });
});
