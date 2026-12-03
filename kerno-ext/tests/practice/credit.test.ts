import { describe, expect, it } from "vitest";
import { creditCompletion } from "../../src/practice/credit.js";
import { itemIdFor, planIdFor, type DailyPlan, type PlanItem } from "../../src/practice/planToday.js";
import type { CompletionEvent } from "../../src/domain/types.js";
import { cardIdFor } from "../../src/domain/paths.js";

const planWith = (problemIds: number[], date = "2026-11-29"): DailyPlan => {
  const planId = planIdFor(date);
  const items: PlanItem[] = problemIds.map((problemId) => ({
    itemId: itemIdFor(planId, "review", cardIdFor(problemId, "x")),
    cardId: cardIdFor(problemId, "x"),
    kind: "review",
    status: "pending",
    creditedBy: null,
  }));
  return {
    schemaVersion: 1,
    planId,
    revision: 1,
    versionRef: `plans/versions/${planId}/1.json`,
    date,
    timezone: "America/Los_Angeles",
    items,
  };
};

// cardId 默认跟着 over 里的题号 / slug 算，测试只写 problemId 就够
const ev = (over: Partial<CompletionEvent> = {}): CompletionEvent => ({
  cardId: cardIdFor(over.problemId ?? 1, over.slug ?? "x"),
  eventId: "e",
  type: "ReviewCompleted",
  occurredAt: 1,
  recordedAt: 1,
  problemId: 1,
  slug: "x",
  submissionId: "s",
  source: "free",
  attemptId: null,
  originPlanId: null,
  creditedPlanItems: [],
  policyVersion: "pol-x",
  timezone: "America/Los_Angeles",
  activityDay: "2026-11-29",
  writerId: "w",
  ...over,
});

describe("抵扣当天的计划项", () => {
  it("把那一项标成完成，并记下是谁抵扣的", () => {
    const r = creditCompletion({ today: planWith([1]), origin: null }, ev({ problemId: 1 }));
    expect(r.today!.items[0]!.status).toBe("done");
    expect(r.today!.items[0]!.creditedBy).toBe("e");
    expect(r.creditedItemIds).toEqual([itemIdFor(planIdFor("2026-11-29"), "review", cardIdFor(1, "x"))]);
  });

  it("没有匹配的计划项也是真实的自由复习 —— 不为了匹配硬塞一项（§6.2）", () => {
    const r = creditCompletion({ today: planWith([2]), origin: null }, ev({ problemId: 1 }));
    expect(r.creditedItemIds).toEqual([]);
    expect(r.today!.items).toHaveLength(1);
    expect(r.today!.items[0]!.status).toBe("pending");
  });

  it("当天根本没有计划时不报错，也不凭空造一份", () => {
    const r = creditCompletion({ today: null, origin: null }, ev());
    expect(r.today).toBeNull();
    expect(r.creditedItemIds).toEqual([]);
  });
});

describe("跨午夜（§7.2）", () => {
  it("昨天的计划项标成完成并记来源，次日的那一项也标上", () => {
    const origin = planWith([1], "2026-11-16");
    const today = planWith([1], "2026-11-17");
    const r = creditCompletion({ today, origin }, ev({ problemId: 1, activityDay: "2026-11-17" }));
    expect(r.origin!.items[0]!.status).toBe("done");
    expect(r.origin!.items[0]!.creditedBy).toBe("e");
    expect(r.today!.items[0]!.status).toBe("done");
    expect(r.creditedItemIds).toHaveLength(2);
  });

  it("只有当天计划有这道题时，不去动昨天的", () => {
    const origin = planWith([9], "2026-11-16");
    const today = planWith([1], "2026-11-17");
    const r = creditCompletion({ today, origin }, ev({ problemId: 1, activityDay: "2026-11-17" }));
    expect(r.origin!.items[0]!.status).toBe("pending");
    expect(r.creditedItemIds).toHaveLength(1);
  });
});

describe("幂等", () => {
  it("同一事件重复抵扣没有额外效果", () => {
    const plan = planWith([1]);
    const once = creditCompletion({ today: plan, origin: null }, ev({ problemId: 1 }));
    const twice = creditCompletion({ today: once.today, origin: null }, ev({ problemId: 1 }));
    expect(twice.creditedItemIds).toEqual([]);
    expect(twice.today!.items[0]!.creditedBy).toBe("e");
  });

  it("另一条事件不会抢走已经被抵扣的项", () => {
    const plan = planWith([1]);
    const once = creditCompletion({ today: plan, origin: null }, ev({ eventId: "a", problemId: 1 }));
    const other = creditCompletion({ today: once.today, origin: null }, ev({ eventId: "b", problemId: 1 }));
    expect(other.today!.items[0]!.creditedBy).toBe("a");
    expect(other.creditedItemIds).toEqual([]);
  });
});
