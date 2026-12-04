import { beforeEach, describe, expect, it } from "vitest";
import { ANY_SCOPE } from "../../src/practice/candidates.js";
import { rebuildToday, todayQueue, type RebuildDeps } from "../../src/background/queue.js";
import { getKv, openDb, putLibrary, setKv, type KernoDb, type LibraryEntry } from "../../src/store/db.js";
import type { DailyPlan, PlanVersion } from "../../src/practice/planToday.js";
import { cardIdFor } from "../../src/domain/paths.js";

let db: KernoDb;
let n = 0;
beforeEach(async () => {
  db = await openDb(`kerno-queue-${n++}`);
});

const entry = (problemId: number, dueAt: string | null): LibraryEntry => ({
  kind: "leetcode",
  lc: { problemId, slug: `p${problemId}` },
  cardId: cardIdFor(problemId, `p${problemId}`),
  path: `problems/${problemId}-p/meta.json`,
  blobSha: "a",
  title: `题 ${problemId}`,
  attrs: { 难度: ["Medium"] },
  tags: [],
  createdAt: null,
  updatedAt: null,
  lastCompletedAt: 100,
  schedule: {
    method: dueAt ? "interval" : null,
    state: dueAt ? "scheduled" : "waitingForFirstReview",
    stage: dueAt ? 1 : null,
    dueAt,
    lastCompletedAt: null,
    timezone: "UTC",
    policyVersion: "pol-x",
    projectionVersion: 1,
  },
});

const plan: DailyPlan = {
  schemaVersion: 1,
  planId: "plan-2026-11-29",
  revision: 1,
  versionRef: "plans/versions/plan-2026-11-29/1.json",
  date: "2026-11-29",
  timezone: "UTC",
  items: [
    {
      itemId: "plan-2026-11-29:review:lc-0001-p1",
      cardId: "lc-0001-p1",
      kind: "review",
      status: "pending",
      creditedBy: null,
    },
  ],
};

describe("todayQueue", () => {
  it("题库、计划、今天的事件三样都从本地取 —— 不读网络", async () => {
    await putLibrary(db, [entry(1, "2026-11-29")]);
    await setKv(db, "dailyPlan", plan);
    const r = await todayQueue({ db, today: "2026-11-29", cap: 20 });
    expect(r.kind).toBe("ready");
    if (r.kind !== "ready") return;
    expect(r.items.map((i) => i.title)).toEqual(["题 1"]);
  });

  it("来源标签读 journey 的 platformNames（spec 2026-12-03-kerno-generic-ui §5）；没有就缺省", async () => {
    await putLibrary(db, [entry(1, "2026-11-29")]);
    await setKv(db, "dailyPlan", plan);
    const src = async () => {
      const r = await todayQueue({ db, today: "2026-11-29", cap: 20 });
      return r.kind === "ready" ? r.items[0]!.attrs?.["来源"] : null;
    };
    expect(await src()).toEqual(["LeetCode"]);
    await setKv(db, "journey", { platformNames: { leetcode: "力扣" } });
    expect(await src()).toEqual(["力扣"]);
  });

  it("题库空 → libraryEmpty", async () => {
    expect((await todayQueue({ db, today: "2026-11-29", cap: 20 })).kind).toBe("libraryEmpty");
  });

  it("有题库没计划 → notPlanned", async () => {
    await putLibrary(db, [entry(1, "2026-11-29")]);
    expect((await todayQueue({ db, today: "2026-11-29", cap: 20 })).kind).toBe("notPlanned");
  });

  it("只取今天的事件 —— 用 byDay 索引，不把整张事件表读出来过滤", async () => {
    await putLibrary(db, [entry(1, "2026-11-29"), entry(2, "2026-12-05")]);
    await setKv(db, "dailyPlan", plan);
    await db.put("events", {
      eventId: "evt-2",
      type: "ReviewCompleted",
      occurredAt: 1,
      recordedAt: 1,
      cardId: "lc-0002-p2",
      problemId: 2,
      slug: "p2",
      submissionId: "2",
      source: "free",
      attemptId: null,
      originPlanId: null,
      creditedPlanItems: [],
      policyVersion: "pol-x",
      timezone: "UTC",
      activityDay: "2026-11-28",
      writerId: "w-1",
    });
    const r = await todayQueue({ db, today: "2026-11-29", cap: 20 });
    if (r.kind !== "ready") throw new Error("应当 ready");
    expect(r.items.map((i) => i.problemId)).toEqual([1]);
  });

  it("撤销过的完成不算 —— 不画 ✓、不占完成数（§7.1：有效、未撤销的）", async () => {
    await putLibrary(db, [entry(1, "2026-11-29")]);
    await setKv(db, "dailyPlan", plan);
    await db.put("events", {
      eventId: "evt-1",
      type: "ReviewCompleted",
      occurredAt: 1,
      recordedAt: 1,
      cardId: "lc-0001-p1",
      problemId: 1,
      slug: "p1",
      submissionId: "1",
      source: "free",
      attemptId: null,
      originPlanId: null,
      creditedPlanItems: [],
      policyVersion: "pol-x",
      timezone: "UTC",
      activityDay: "2026-11-29",
      writerId: "w-1",
    });
    const before = await todayQueue({ db, today: "2026-11-29", cap: 20 });
    expect(before.kind === "ready" && before.progress.completed).toBe(1);
    await setKv(db, "voidedEvents", ["evt-1"]);
    const r = await todayQueue({ db, today: "2026-11-29", cap: 20 });
    if (r.kind !== "ready") throw new Error("应当 ready");
    expect(r.progress.completed).toBe(0);
    expect(r.items[0]!.done).toBe(false);
  });
});

describe("rebuildToday", () => {
  const deps = (over: Partial<RebuildDeps> = {}): RebuildDeps => ({
    db,
    today: "2026-11-29",
    timezone: "UTC",
    policyVersion: "pol-x",
    limits: { reviewLimit: 1, newGoal: 0 },
    mode: "review",
    scope: ANY_SCOPE,
    listMembers: null,
    mainList: [],
    mainListId: null,
    now: () => 1_795_985_000,
    writerId: "w-1",
    newId: (p) => `${p}-1`,
    ...over,
  });

  const pending = (problemId: number) => ({
    itemId: `plan-2026-11-29:review:${cardIdFor(problemId, `p${problemId}`)}`,
    cardId: cardIdFor(problemId, `p${problemId}`),
    kind: "review" as const,
    status: "pending" as const,
    creditedBy: null,
  });

  it("调小上限：产生新 revision，并排进 outbox", async () => {
    await putLibrary(db, [entry(1, "2026-11-20"), entry(2, "2026-11-21")]);
    await setKv(db, "dailyPlan", { ...plan, items: [pending(1), pending(2)] });

    const next = await rebuildToday(deps());
    expect(next!.revision).toBe(2);
    expect(next!.items.map((i) => i.cardId)).toEqual(["lc-0001-p1"]);

    const [out] = await db.getAll("outbox");
    const op = out!.ops.find((o) => o.kind === "plan")!;
    // 重建**产生**新快照 —— 和抵扣不同，这次设置真的变了
    expect((op as { version: unknown }).version).not.toBeNull();
  });

  it("新计划写回本地", async () => {
    await putLibrary(db, [entry(1, "2026-11-20")]);
    await setKv(db, "dailyPlan", plan);
    await rebuildToday(deps());
    expect((await getKv<DailyPlan>(db, "dailyPlan"))!.revision).toBe(2);
  });

  it("上限调到比已完成数还低也不撤销完成项（§7.1）", async () => {
    await putLibrary(db, [entry(1, "2026-11-20")]);
    await setKv(db, "dailyPlan", {
      ...plan,
      items: [{ ...pending(1), status: "done" as const, creditedBy: "evt-1" }],
    });
    const next = await rebuildToday(deps({ limits: { reviewLimit: 0, newGoal: 0 } }));
    expect(next!.items.map((i) => i.status)).toEqual(["done"]);
  });

  it("没有今天的计划就没什么可重建 —— 返回 null，不新造一份", async () => {
    await putLibrary(db, [entry(1, "2026-11-20")]);
    expect(await rebuildToday(deps())).toBeNull();
    expect(await db.getAll("outbox")).toHaveLength(0);
  });

  it("本地计划是别的日子的也返回 null —— 那不是今天的计划", async () => {
    await putLibrary(db, [entry(1, "2026-11-20")]);
    await setKv(db, "dailyPlan", { ...plan, date: "2026-11-28", planId: "plan-2026-11-28" });
    expect(await rebuildToday(deps())).toBeNull();
  });
});

// 2B-3 的真仓库验收查出来的缺口：选了主线题单，今天面板一点不变。
// 这条断言钉的是**整条路**：改设置 → rebuildToday → 计划里真的多出新题。
// 之前新题那条路的测试全部直接调 planToday（它支持新题），而用户改设置时
// 走的只有 rebuild —— 那一层从来没人从新题的角度看过。
describe("选了主线题单之后，今天的计划里要出现新题", () => {
  const planOnlyReview: DailyPlan = {
    schemaVersion: 1,
    planId: "plan-2026-11-29",
    revision: 1,
    versionRef: "plans/versions/plan-2026-11-29/1.json",
    date: "2026-11-29",
    timezone: "UTC",
    items: [
      {
        itemId: "plan-2026-11-29:review:lc-0001-p1",
        cardId: "lc-0001-p1",
        kind: "review",
        status: "pending",
        creditedBy: null,
      },
    ],
  };

  const deps = (over: Partial<RebuildDeps> = {}): RebuildDeps => ({
    db,
    today: "2026-11-29",
    timezone: "UTC",
    policyVersion: "pol-x",
    limits: { reviewLimit: 20, newGoal: 3 },
    mode: "learn",
    scope: ANY_SCOPE,
    listMembers: null,
    mainList: ["lc-0001-p1", "lc-1929-concatenation-of-array", "lc-0014-longest-common-prefix", "lc-0912-sort-an-array"],
    mainListId: "lists/neetcode-250.md",
    now: () => 1_795_985_000,
    writerId: "w-1",
    newId: (p) => `${p}-1`,
    ...over,
  });

  it("mode=learn + 有主线题单 → 计划里有 kind:new 的项，顺序照题单", async () => {
    // 题库里有 1 和 2 —— 在题库里就是做过了，1 要被跳过（§5.1：取尚未做过的）
    await putLibrary(db, [entry(1, "2026-11-01"), entry(2, "2026-11-01")]);
    await setKv(db, "dailyPlan", planOnlyReview);

    const plan = await rebuildToday(deps());

    expect(plan!.items.filter((i) => i.kind === "new").map((i) => i.cardId)).toEqual([
      "lc-1929-concatenation-of-array", "lc-0014-longest-common-prefix", "lc-0912-sort-an-array",
    ]);
    expect(plan!.revision).toBe(2);
  });

  it("新题也写进这一版的快照里 —— 重放时要能看出当时排了哪些", async () => {
    await putLibrary(db, [entry(1, "2026-11-01")]);
    await setKv(db, "dailyPlan", planOnlyReview);

    await rebuildToday(deps());

    const [entryOut] = await db.getAll("outbox");
    const op = entryOut!.ops.find((o) => o.kind === "plan");
    const version = (op as unknown as { version: PlanVersion | null }).version!;
    expect(version.settings.mainListId).toBe("lists/neetcode-250.md");
    expect(version.itemOrder.filter((id) => id.includes(":new:"))).toHaveLength(3);
  });
});
