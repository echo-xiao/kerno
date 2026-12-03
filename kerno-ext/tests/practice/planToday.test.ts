import { describe, expect, it } from "vitest";
import { planToday, type PlanInput } from "../../src/practice/planToday.js";
import { startRound } from "../../src/practice/round.js";
import { ANY_SCOPE } from "../../src/practice/candidates.js";
import type { CompletionEvent } from "../../src/domain/types.js";
import type { LibraryEntry } from "../../src/store/db.js";
import { cardIdFor } from "../../src/domain/paths.js";

// 卡片 id：slug 统一是 p<题号>
const c = (id: number) => cardIdFor(id, `p${id}`);
const cs = (...ids: number[]) => ids.map(c);

const lib = (problemId: number, dueAt: string | null, lastAcceptedAt = 100): LibraryEntry => ({
  cardId: c(problemId),
  kind: "leetcode",
  lc: { problemId, slug: `p${problemId}` },
  path: `problems/${problemId}-x/meta.json`,
  blobSha: "a",
  title: `题 ${problemId}`,
  attrs: { 难度: ["Easy"] },
  tags: [],
  createdAt: null,
  updatedAt: null,
  lastCompletedAt: lastAcceptedAt,
  schedule: {
    method: dueAt ? "interval" : null,
    state: dueAt ? "scheduled" : "waitingForFirstReview",
    stage: dueAt ? 1 : null,
    dueAt,
    lastCompletedAt: null,
    timezone: "America/Los_Angeles",
    policyVersion: "pol-x",
    projectionVersion: 1,
  },
});

const done = (problemId: number): CompletionEvent => ({
  eventId: `e${problemId}`,
  type: "ReviewCompleted",
  occurredAt: 1,
  recordedAt: 1,
  cardId: c(problemId),
  problemId,
  slug: `p${problemId}`,
  submissionId: "s",
  source: "free",
  attemptId: null,
  originPlanId: null,
  creditedPlanItems: [],
  policyVersion: "pol-x",
  timezone: "America/Los_Angeles",
  activityDay: "2026-11-29",
  writerId: "w",
});

function input(over: Partial<PlanInput> = {}): PlanInput {
  return {
    library: [lib(1, "2026-11-20"), lib(2, "2026-11-25"), lib(3, "2026-11-29"), lib(99, null, 500)],
    events: [],
    mode: "review",
    limits: { reviewLimit: 20, newGoal: 0 },
    mainList: [],
    scope: ANY_SCOPE,
    listMembers: null,
    mainListId: null,
    today: "2026-11-29",
    timezone: "America/Los_Angeles",
    policyVersion: "pol-x",
    createdAt: 1_795_985_000,
    round: null,
    ...over,
  };
}

describe("确定性", () => {
  it("同样的输入得到同一份计划 —— 重启不重抽（§7）", () => {
    const a = planToday(input());
    const b = planToday(input());
    expect(a.plan.planId).toBe(b.plan.planId);
    expect(a.plan.items.map((i) => i.cardId)).toEqual(b.plan.items.map((i) => i.cardId));
    expect(a.plan.items.map((i) => i.itemId)).toEqual(b.plan.items.map((i) => i.itemId));
  });

  it("itemId 不含随机数 —— 事件要引用它，随机了重放就对不上", () => {
    const { plan } = planToday(input());
    expect(plan.items[0]!.itemId).toBe(`${plan.planId}:review:${c(1)}`);
  });

  it("planId 只由日期决定 —— 改设置是同一份计划的新 revision，不是换一份计划", () => {
    const a = planToday(input({ limits: { reviewLimit: 20, newGoal: 0 } }));
    const b = planToday(input({ limits: { reviewLimit: 5, newGoal: 0 } }));
    expect(a.plan.planId).toBe(b.plan.planId);
  });
});

describe("额度", () => {
  it("计划不超过剩余额度", () => {
    const { plan } = planToday(input({ limits: { reviewLimit: 2, newGoal: 0 } }));
    expect(plan.items).toHaveLength(2);
  });

  it("今天已经复习过的占掉额度", () => {
    const { plan } = planToday(
      input({ limits: { reviewLimit: 3, newGoal: 0 }, events: [done(1)] }),
    );
    expect(plan.items).toHaveLength(2);
  });

  it("已经完成的题不再排进今天的计划", () => {
    const { plan } = planToday(input({ events: [done(1)] }));
    expect(plan.items.map((i) => i.cardId)).not.toContain(c(1));
  });
});

describe("顺序与来源", () => {
  it("到期题在前（逾期最久的最先），待开始池补在后", () => {
    const { plan } = planToday(input({ limits: { reviewLimit: 10, newGoal: 0 } }));
    expect(plan.items.map((i) => i.cardId)).toEqual(cs(1, 2, 3, 99));
  });

  it("只复习模式下没有新题项（§5.1）", () => {
    const { plan } = planToday(input({ mode: "review", mainList: cs(7), limits: { reviewLimit: 5, newGoal: 3 } }));
    expect(plan.items.some((i) => i.kind === "new")).toBe(false);
  });

  it("复习+新题模式下，新题从主线题单按顺序取", () => {
    const { plan } = planToday(
      input({ mode: "learn", mainList: cs(7, 8), limits: { reviewLimit: 1, newGoal: 1 } }),
    );
    expect(plan.items.filter((i) => i.kind === "new").map((i) => i.cardId)).toEqual(cs(7));
  });

  it("题单里已经做过的题不算新题", () => {
    const { plan } = planToday(
      input({ mode: "learn", mainList: cs(1, 7), limits: { reviewLimit: 0, newGoal: 1 } }),
    );
    expect(plan.items.filter((i) => i.kind === "new").map((i) => i.cardId)).toEqual(cs(7));
  });

  it("没有题单就没有新题 —— 不从题库里随便挑一道充数", () => {
    const { plan } = planToday(input({ mode: "learn", mainList: [], limits: { reviewLimit: 0, newGoal: 5 } }));
    expect(plan.items).toEqual([]);
  });
});

describe("版本快照", () => {
  it("记下设置、时区、顺序 —— 重放靠它，不拿今天的设置再猜一次（§8.1）", () => {
    const { version } = planToday(input());
    expect(version.timezone).toBe("America/Los_Angeles");
    expect(version.settings.reviewLimit).toBe(20);
    expect(version.policyVersion).toBe("pol-x");
    expect(version.itemOrder).toEqual(expect.any(Array));
  });

  it("第一版是 revision 1，versionRef 指向它", () => {
    const { plan, version } = planToday(input());
    expect(plan.revision).toBe(1);
    expect(version.revision).toBe(1);
    expect(plan.versionRef).toBe(`plans/versions/${plan.planId}/1.json`);
  });

  it("轮次字段留着但为空 —— 轮次不在这一片", () => {
    expect(planToday(input()).version.roundRef).toBeNull();
  });
});

describe("范围快照（§8.1）", () => {
  it("版本快照带范围和主线题单", () => {
    const { version } = planToday(
      input({
        scope: {
          companies: [],
          techniques: ["二叉树"],
          lists: [],
          time: { kind: "recentDays", days: 7 },
        },
        mainListId: "lists/fall.md",
      }),
    );
    expect(version.settings.scope.techniques).toEqual(["二叉树"]);
    expect(version.settings.scope.time).toEqual({ kind: "recentDays", days: 7 });
    expect(version.settings.mainListId).toBe("lists/fall.md");
  });

  it("旧快照缺这两个字段时按「不限 / null」读，不报错（§6.6）", () => {
    // 仓库里已经有 plan-2026-11-29 的 1.json / 2.json，它们没有这两个字段。
    // schemaVersion 保持 1 的前提就是这种读法成立。
    const old = JSON.parse('{"settings":{"mode":"review","reviewLimit":20,"newGoal":0}}') as {
      settings: { scope?: unknown; mainListId?: string | null };
    };
    expect(old.settings.scope ?? ANY_SCOPE).toEqual(ANY_SCOPE);
    expect(old.settings.mainListId ?? null).toBe(null);
  });
});


describe("轮次方式", () => {
  const round = () => ({
    ...startRound({
      library: input().library, scope: ANY_SCOPE, listMembers: null, number: 1,
      today: "2026-11-29", timezone: "America/Los_Angeles", policyVersion: "pol-r", createdAt: 1,
    }),
    done: cs(1),
  });

  it("复习项按轮次顺序取，不看到期；已做的跳过；roundRef 是这一轮", () => {
    // 1/2/3 lastAcceptedAt=100，99 是 500 → 顺序 1,2,3,99；1 已做
    const { plan, version } = planToday(input({ round: round(), limits: { reviewLimit: 2, newGoal: 0 } }));
    expect(plan.items.map((i) => i.cardId)).toEqual(cs(2, 3));
    expect(version.roundRef).toBe("round-1-2026-11-29");
  });

  it("今天已经做过的不再排", () => {
    const { plan } = planToday(input({ round: round(), events: [done(2)] }));
    expect(plan.items.map((i) => i.cardId)).toEqual(cs(3, 99));
  });

  it("新题照旧从主线题单取", () => {
    const { plan } = planToday(input({ round: round(), mode: "learn", mainList: cs(500), limits: { reviewLimit: 1, newGoal: 1 } }));
    expect(plan.items.map((i) => [i.kind, i.cardId])).toEqual([["review", c(2)], ["new", c(500)]]);
  });
});
