import { describe, expect, it } from "vitest";
import { rebuild } from "../../src/practice/rebuild.js";
import { ANY_SCOPE } from "../../src/practice/candidates.js";
import { itemIdFor, planIdFor, type DailyPlan, type PlanInput, type PlanItem } from "../../src/practice/planToday.js";
import type { LibraryEntry } from "../../src/store/db.js";
import type { CompletionEvent } from "../../src/domain/types.js";

const TODAY = "2026-11-29";
const PLAN_ID = planIdFor(TODAY);

const lib = (problemId: number, dueAt: string | null = "2026-11-01"): LibraryEntry => ({
  problemId,
  path: `problems/${problemId}-x/meta.json`,
  blobSha: "a",
  slug: `p${problemId}`,
  title: `题 ${problemId}`,
  difficulty: "Easy",
  techniques: null,
  companies: null,
  lastAcceptedAt: 100,
  schedule: {
    method: dueAt ? "interval" : null,
    state: dueAt ? "scheduled" : "waitingForFirstReview",
    stage: 1,
    dueAt,
    lastCompletedAt: null,
    timezone: "UTC",
    policyVersion: "pol-x",
    projectionVersion: 1,
  },
});

const item = (problemId: number, status: PlanItem["status"]): PlanItem => ({
  itemId: itemIdFor(PLAN_ID, "review", problemId),
  problemId,
  kind: "review",
  status,
  creditedBy: status === "done" ? `e${problemId}` : null,
});

/** 计划项的 done 是事件的投影，不是另一套事实 —— 所以夹具里得有事件。 */
const doneEvent = (problemId: number): CompletionEvent => ({
  eventId: `e${problemId}`,
  type: "ReviewCompleted",
  occurredAt: 1,
  recordedAt: 1,
  problemId,
  slug: "x",
  submissionId: "s",
  source: "queue",
  attemptId: null,
  originPlanId: null,
  creditedPlanItems: [itemIdFor(PLAN_ID, "review", problemId)],
  policyVersion: "pol-x",
  timezone: "UTC",
  activityDay: TODAY,
  writerId: "w",
});

const planWith = (items: PlanItem[], revision = 1): DailyPlan => ({
  schemaVersion: 1,
  planId: PLAN_ID,
  revision,
  versionRef: `plans/versions/${PLAN_ID}/${revision}.json`,
  date: TODAY,
  timezone: "UTC",
  items,
});

function input(over: Partial<PlanInput> = {}): PlanInput {
  return {
    library: Array.from({ length: 30 }, (_, i) => lib(i + 1)),
    events: [],
    mode: "review",
    limits: { reviewLimit: 20, newGoal: 0 },
    mainList: [],
    scope: ANY_SCOPE,
    listMembers: null,
    mainListId: null,
    today: TODAY,
    timezone: "UTC",
    policyVersion: "pol-x",
    createdAt: 1_795_985_000,
    ...over,
  };
}

describe("保完成", () => {
  it("完成项一个不动（§7：完成历史保留）", () => {
    const cur = planWith([item(1, "done"), item(2, "pending")]);
    const { plan } = rebuild(
      cur,
      input({ limits: { reviewLimit: 1, newGoal: 0 }, events: [doneEvent(1)] }),
    );
    expect(plan.items.find((i) => i.problemId === 1)!.status).toBe("done");
  });

  it("已完成的数量超过新上限时，不撤销任何完成", () => {
    const cur = planWith([item(1, "done"), item(2, "done")]);
    const { plan, dropped } = rebuild(
      cur,
      input({ limits: { reviewLimit: 1, newGoal: 0 }, events: [doneEvent(1), doneEvent(2)] }),
    );
    expect(plan.items.filter((i) => i.status === "done")).toHaveLength(2);
    expect(dropped).toEqual([]);
  });

  it("完成项保留着是谁抵扣的", () => {
    const cur = planWith([item(1, "done")]);
    const { plan } = rebuild(cur, input());
    expect(plan.items[0]!.creditedBy).toBe("e1");
  });
});

describe("收缩", () => {
  it("移出的是队尾未开始项，而且不记为完成或失败", () => {
    const cur = planWith([item(1, "done"), item(2, "pending"), item(3, "pending")]);
    const { plan, dropped } = rebuild(
      cur,
      input({ limits: { reviewLimit: 2, newGoal: 0 }, events: [doneEvent(1)] }),
    );
    expect(dropped).toEqual([itemIdFor(PLAN_ID, "review", 3)]);
    expect(plan.items.map((i) => i.problemId)).toEqual([1, 2]);
    expect(plan.items.some((i) => i.status === "done" && i.problemId === 3)).toBe(false);
  });
});

describe("补足", () => {
  it("保留的未完成项占名额：上限 20、已完成 5、保留 3 → 一共 20 项", () => {
    const cur = planWith([
      ...[1, 2, 3, 4, 5].map((n) => item(n, "done")),
      ...[6, 7, 8].map((n) => item(n, "pending")),
    ]);
    const { plan } = rebuild(
      cur,
      input({ limits: { reviewLimit: 20, newGoal: 0 }, events: [1, 2, 3, 4, 5].map(doneEvent) }),
    );
    expect(plan.items.filter((i) => i.status === "pending")).toHaveLength(15);
    expect(plan.items).toHaveLength(20);
  });

  it("补进来的题不会和已有项重复", () => {
    const cur = planWith([item(1, "pending")]);
    const { plan } = rebuild(cur, input({ limits: { reviewLimit: 5, newGoal: 0 } }));
    expect(new Set(plan.items.map((i) => i.problemId)).size).toBe(plan.items.length);
  });
});

describe("版本", () => {
  it("每次重建都产生新的 revision，planId 不变", () => {
    const cur = planWith([item(1, "pending")], 3);
    const { plan, version } = rebuild(cur, input());
    expect(plan.planId).toBe(cur.planId);
    expect(plan.revision).toBe(4);
    expect(version.revision).toBe(4);
    expect(plan.versionRef).toBe(`plans/versions/${PLAN_ID}/4.json`);
  });

  it("新快照记的是新设置", () => {
    const { version } = rebuild(planWith([]), input({ limits: { reviewLimit: 7, newGoal: 0 } }));
    expect(version.settings.reviewLimit).toBe(7);
  });
});

describe("范围快照与换范围（§8.1、§7.1）", () => {
  it("换范围产生新 revision，已完成项一个不动，保留的未完成项占名额", () => {
    // §7.1 的原例：上限 20、已复习 5 题 → 换标签后最多 15 道未完成，不能再补 20
    const items = [
      ...Array.from({ length: 5 }, (_, i) => item(i + 1, "done")),
      ...Array.from({ length: 15 }, (_, i) => item(i + 100, "pending")),
    ];
    const { plan, version } = rebuild(
      planWith(items),
      input({
        events: Array.from({ length: 5 }, (_, i) => doneEvent(i + 1)),
        limits: { reviewLimit: 20, newGoal: 0 },
        scope: { ...ANY_SCOPE, techniques: ["二叉树"] },
      }),
    );

    expect(plan.revision).toBe(2);
    expect(plan.versionRef).toBe(`plans/versions/${PLAN_ID}/2.json`);
    expect(plan.items.filter((i) => i.status === "done")).toHaveLength(5);
    expect(plan.items).toHaveLength(20); // 剩余额度 15、已保留 15 → 一道都不补
    expect(version.settings.scope.techniques).toEqual(["二叉树"]);
  });

  it("保留的未完成项不因为出了新范围而被移出", () => {
    // 42 没有标签，新范围只要「二叉树」—— 它仍然留在计划里。
    // 候选集是用来**补**人的，不是用来裁已经排进去的（§7：筛选只改变候选集）。
    const { plan } = rebuild(
      planWith([item(42, "pending")]),
      input({ library: [lib(42)], scope: { ...ANY_SCOPE, techniques: ["二叉树"] } }),
    );
    expect(plan.items.map((i) => i.problemId)).toContain(42);
  });

  it("版本快照带主线题单", () => {
    const { version } = rebuild(planWith([item(1, "pending")]), input({ mainListId: "lists/fall.md" }));
    expect(version.settings.mainListId).toBe("lists/fall.md");
  });

  it("时间维度也进快照 —— 重放历史用这一份，不拿今天的筛选再猜", () => {
    const { version } = rebuild(
      planWith([item(1, "pending")]),
      input({ scope: { ...ANY_SCOPE, time: { kind: "recentDays", days: 7 } } }),
    );
    expect(version.settings.scope.time).toEqual({ kind: "recentDays", days: 7 });
  });
});
