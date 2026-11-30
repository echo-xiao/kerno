import { beforeEach, describe, expect, it, vi } from "vitest";
import { ensureTodayPlan, syncLibrary, type LibraryDeps, type PlanDeps } from "../../src/background/library.js";
import { libraryCount, openDb, putLibrary, setKv, type KernoDb, type LibraryEntry } from "../../src/store/db.js";

const META = (problemId: number, dueAt: string | null) =>
  JSON.stringify({
    schemaVersion: 1,
    domain: "leetcode",
    problemId,
    slug: `p${problemId}`,
    title: `题 ${problemId}`,
    difficulty: "Easy",
    techniques: null,
    companies: null,
    firstAcceptedAt: 1,
    lastAcceptedAt: 100,
    promptOrigin: "leetcode-statement",
    solutions: [],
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

let db: KernoDb;
let n = 0;
let seq = 0;
beforeEach(async () => {
  db = await openDb(`kerno-bglib-${n++}`);
});

function deps(over: Partial<LibraryDeps> = {}): LibraryDeps {
  return {
    db,
    head: async () => "sha1",
    tree: async () => [
      { path: "problems/0001-p1/meta.json", sha: "m1" },
      { path: "problems/0002-p2/meta.json", sha: "m2" },
      { path: "journey.json", sha: "j" },
    ],
    readMetas: vi.fn(async (_sha: string, paths: string[]) =>
      Object.fromEntries(paths.map((p, i) => [p, META(i + 1, null)])),
    ),
    ...over,
  };
}

describe("syncLibrary", () => {
  it("第一次把题库灌进来", async () => {
    const r = await syncLibrary(deps());
    expect(r.read).toBe(2);
    expect(await libraryCount(db)).toBe(2);
  });

  it("第二次什么都不读 —— SHA 没变（这就是省掉 414 次请求的地方）", async () => {
    const d = deps();
    await syncLibrary(d);
    const again = await syncLibrary(d);
    expect(again.read).toBe(0);
    expect(again.skipped).toBe(2);
  });

  it("只有变了的那道题会被重读", async () => {
    const d = deps();
    await syncLibrary(d);
    const changed = deps({
      tree: async () => [
        { path: "problems/0001-p1/meta.json", sha: "m1" },
        { path: "problems/0002-p2/meta.json", sha: "CHANGED" },
      ],
      readMetas: d.readMetas,
    });
    const r = await syncLibrary(changed);
    expect(r.read).toBe(1);
  });

  it("读不回来的 meta 不写进索引 —— 宁可少一道题，不要一条空记录", async () => {
    const r = await syncLibrary(deps({ readMetas: async (_s, paths) => Object.fromEntries(paths.map((p) => [p, null])) }));
    expect(r.read).toBe(0);
    expect(await libraryCount(db)).toBe(0);
  });

  it("坏 JSON 跳过那一条，不让整批失败", async () => {
    const r = await syncLibrary(
      deps({
        readMetas: async (_s, paths) =>
          Object.fromEntries(paths.map((p, i) => [p, i === 0 ? "{坏的" : META(2, null)])),
      }),
    );
    expect(r.read).toBe(1);
    expect(r.broken).toEqual(["problems/0001-p1/meta.json"]);
  });
});

function planDeps(over: Partial<PlanDeps> = {}): PlanDeps {
  return {
    db,
    today: "2026-11-29",
    timezone: "UTC",
    policyVersion: "pol-x",
    limits: { reviewLimit: 20, newGoal: 0 },
    mode: "review",
    now: () => 1_795_985_000,
    writerId: "w-1",
    newId: (p) => `${p}-${++seq}`,
    ...over,
  };
}

const entry = (problemId: number, dueAt: string | null): LibraryEntry => ({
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
    stage: dueAt ? 1 : null,
    dueAt,
    lastCompletedAt: null,
    timezone: "UTC",
    policyVersion: "pol-x",
    projectionVersion: 1,
  },
});

describe("ensureTodayPlan", () => {
  it("当天没有计划就生成一份，并排进 outbox", async () => {
    await putLibrary(db, [entry(1, "2026-11-01")]);
    const plan = await ensureTodayPlan(planDeps());
    expect(plan!.items.map((i) => i.problemId)).toEqual([1]);
    expect(await db.getAll("outbox")).toHaveLength(1);
  });

  it("当天已有计划就直接返回，不重新抽题（§7：重启不重复抽题）", async () => {
    await putLibrary(db, [entry(1, "2026-11-01")]);
    const first = await ensureTodayPlan(planDeps());
    const again = await ensureTodayPlan(planDeps());
    expect(again!.revision).toBe(first!.revision);
    expect(await db.getAll("outbox")).toHaveLength(1);
  });

  it("索引是空的时候不生成计划 —— 空队列和「没题可做」是两个断言", async () => {
    expect(await ensureTodayPlan(planDeps())).toBeNull();
    expect(await db.getAll("outbox")).toHaveLength(0);
  });

  it("换一天会生成新的计划", async () => {
    await putLibrary(db, [entry(1, "2026-11-01")]);
    await ensureTodayPlan(planDeps());
    const tomorrow = await ensureTodayPlan(planDeps({ today: "2026-11-30" }));
    expect(tomorrow!.planId).toBe("plan-2026-11-30");
    expect(await db.getAll("outbox")).toHaveLength(2);
  });
});
