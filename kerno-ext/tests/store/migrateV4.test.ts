import { openDB } from "idb";
import { describe, expect, it } from "vitest";
import { allLibrary, getKv, lastAdvanceDay, openDb } from "../../src/store/db.js";
import { makeCardIdOf } from "../../src/domain/cardIdOf.js";
import { migratePlan, migrateRound, migrateSchedules } from "../../src/store/migrateV4.js";

let n = 0;

/** 照 v3 的样子建一个库（键是题号），塞一份真实形状的旧数据 */
async function v3(name: string): Promise<void> {
  const db = await openDB(name, 3, {
    upgrade(db) {
      const subs = db.createObjectStore("submissions", { keyPath: "submissionId" });
      subs.createIndex("byTime", "submittedAt");
      const events = db.createObjectStore("events", { keyPath: "eventId" });
      events.createIndex("byDay", "activityDay");
      db.createObjectStore("advances", { keyPath: "problemId" });
      db.createObjectStore("outbox", { keyPath: "opId" });
      db.createObjectStore("kv", { keyPath: "key" });
      const lib = db.createObjectStore("library", { keyPath: "problemId" });
      lib.createIndex("byPath", "path");
    },
  });
  const schedule = { method: null, state: "waitingForFirstReview", stage: null, dueAt: null, lastCompletedAt: null, timezone: null, policyVersion: null, projectionVersion: 1 };
  await db.put("library", { problemId: 22, path: "cards/lc-0022-generate-parentheses/meta.json", blobSha: "a", slug: "generate-parentheses", title: "括号生成", difficulty: "Medium", techniques: null, companies: null, lastAcceptedAt: 1, schedule });
  await db.put("library", { problemId: 1, path: "cards/lc-0001-two-sum/meta.json", blobSha: "b", slug: "two-sum", title: "两数之和", difficulty: "Easy", techniques: null, companies: null, lastAcceptedAt: 1, schedule });
  await db.put("advances", { problemId: 22, day: "2026-12-01" });
  await db.put("events", { eventId: "e1", type: "ReviewCompleted", problemId: 22, slug: "generate-parentheses", activityDay: "2026-12-01" });
  await db.put("outbox", {
    opId: "op1", writerId: "w", status: "pending", attempts: 0, nextAttemptAt: null, lastError: null, createdAt: 1, seq: 1,
    ops: [
      { kind: "recap", problemId: 22, slug: "generate-parentheses", text: "x", baseText: null, images: [] },
      { kind: "plan", plan: { planId: "plan-2026-12-02", revision: 2, date: "2026-12-02", items: [{ itemId: "plan-2026-12-02:review:22", problemId: 22, kind: "review", status: "pending", creditedBy: null }] }, version: null },
    ],
  });
  await db.put("kv", { key: "lcCatalog", value: { fetchedAt: 1, items: [{ id: 3, slug: "longest-substring" }] } });
  await db.put("kv", { key: "dailyPlan", value: {
    planId: "plan-2026-12-02", revision: 2, date: "2026-12-02",
    items: [
      { itemId: "plan-2026-12-02:review:22", problemId: 22, kind: "review", status: "pending", creditedBy: null },
      { itemId: "plan-2026-12-02:new:3", problemId: 3, kind: "new", status: "pending", creditedBy: null },
      { itemId: "plan-2026-12-02:new:9999", problemId: 9999, kind: "new", status: "pending", creditedBy: null },
    ],
    removed: [1],
  } });
  await db.put("kv", { key: "round", value: { roundId: "round-1-2026-12-01", order: [1, 22], done: [22], status: "active" } });
  await db.put("kv", { key: "schedules", value: { "22": { stage: 1, dueAt: "2026-12-05" } } });
  await db.put("kv", { key: "openedFrom", value: { planId: "plan-2026-12-02", date: "2026-12-02", problemId: 22 } });
  await db.put("kv", { key: "draft:22", value: { problemId: 22, text: "还在写" } });
  db.close();
}

describe("IndexedDB v3 → v4（题号 → cardId）", () => {
  it("题库、同日推进、事件、outbox、计划、轮次、下次缓存都换成 cardId；草稿原样在", async () => {
    const name = `kerno-mig-${n++}`;
    await v3(name);
    const db = await openDb(name);

    const lib = await allLibrary(db);
    expect(lib.map((e) => e.cardId).sort()).toEqual(["lc-0001-two-sum", "lc-0022-generate-parentheses"]);
    expect(await db.get("library", "lc-0022-generate-parentheses")).toMatchObject({ lc: { problemId: 22, slug: "generate-parentheses" }, title: "括号生成", attrs: { 难度: ["Medium"] } });
    expect(await lastAdvanceDay(db, "lc-0022-generate-parentheses")).toBe("2026-12-01");
    expect((await db.get("events", "e1"))?.cardId).toBe("lc-0022-generate-parentheses");

    const [entry] = await db.getAll("outbox");
    expect(entry!.ops[0]).toMatchObject({ kind: "recap", cardId: "lc-0022-generate-parentheses", problemId: 22 });
    const planOp = entry!.ops[1] as unknown as { plan: { items: Array<{ cardId: string }> } };
    expect(planOp.plan.items.map((i) => i.cardId)).toEqual(["lc-0022-generate-parentheses"]);

    const plan = await getKv<{ items: Array<{ cardId: string; itemId: string }>; removed: string[] }>(db, "dailyPlan");
    // 新题 3 从题目清单换算；9999 哪里都查不到 → 丢掉
    expect(plan!.items.map((i) => i.cardId)).toEqual(["lc-0022-generate-parentheses", "lc-0003-longest-substring"]);
    expect(plan!.items[0]!.itemId).toBe("plan-2026-12-02:review:22");
    expect(plan!.removed).toEqual(["lc-0001-two-sum"]);

    expect(await getKv(db, "round")).toMatchObject({
      order: ["lc-0001-two-sum", "lc-0022-generate-parentheses"],
      done: ["lc-0022-generate-parentheses"],
    });
    expect(await getKv(db, "schedules")).toEqual({ "lc-0022-generate-parentheses": { stage: 1, dueAt: "2026-12-05" } });
    expect(await getKv(db, "openedFrom")).toEqual({ planId: "plan-2026-12-02", date: "2026-12-02", cardId: "lc-0022-generate-parentheses" });
    // 草稿内容原样在；键由 v5 那一步换成按 cardId（migrateV5.test 测）
    expect(await getKv(db, "draft:lc-0022-generate-parentheses")).toEqual({ cardId: "lc-0022-generate-parentheses", text: "还在写" });
    db.close();
  });

  it("全新安装直接到最新版", async () => {
    const db = await openDb(`kerno-mig-${n++}`);
    expect(db.objectStoreNames.contains("library")).toBe(true);
    expect(await allLibrary(db)).toEqual([]);
    db.close();
  });

  it("幂等：已经是 cardId 的原样返回", () => {
    const idOf = makeCardIdOf([], [], {});
    const plan = { items: [{ itemId: "x", cardId: "n-1", kind: "review", status: "pending" }], removed: ["n-2"] };
    expect(migratePlan(plan, idOf)).toEqual(plan);
    const round = { order: ["n-1"], done: ["n-1"] };
    expect(migrateRound(round, idOf)).toEqual(round);
    expect(migrateSchedules({ "n-1": 1 }, idOf)).toEqual({ "n-1": 1 });
  });
});
