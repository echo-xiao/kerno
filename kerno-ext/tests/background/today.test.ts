import { beforeEach, describe, expect, it } from "vitest";
import { addProblemToToday, addToToday, reorderToday } from "../../src/background/today.js";
import { getKv, openDb, putLibrary, setKv, type KernoDb, type LibraryEntry } from "../../src/store/db.js";
import { ANY_SCOPE } from "../../src/practice/candidates.js";
import type { DailyPlan } from "../../src/practice/planToday.js";
import type { VersionContext } from "../../src/practice/todayEdit.js";
import { cardIdFor } from "../../src/domain/paths.js";

let db: KernoDb;
let n = 0;
let seq = 0;
beforeEach(async () => { db = await openDb(`kerno-today-${n++}`); });

const ctx: VersionContext = {
  createdAt: 5, timezone: "UTC", policyVersion: "p", roundRef: null,
  settings: { mode: "review", reviewLimit: 20, newGoal: 0, scope: ANY_SCOPE, mainListId: null },
};
const deps = () => ({ db, today: "2026-12-02", ctx, now: () => 5, writerId: "w", newId: (p: string) => `${p}-${++seq}` });
const plan = (): DailyPlan => ({
  schemaVersion: 1, planId: "plan-2026-12-02", revision: 1, versionRef: "v1", date: "2026-12-02", timezone: "UTC",
  items: [
    { itemId: "plan-2026-12-02:review:lc-0001-p1", cardId: "lc-0001-p1", kind: "review", status: "pending", creditedBy: null },
    { itemId: "plan-2026-12-02:review:lc-0002-p2", cardId: "lc-0002-p2", kind: "review", status: "pending", creditedBy: null },
  ],
});
const lib = (problemId: number): LibraryEntry => ({
  kind: "leetcode", lc: { problemId, slug: `p${problemId}` }, cardId: cardIdFor(problemId, `p${problemId}`), path: `problems/${problemId}/meta.json`, blobSha: "a", title: `题${problemId}`,
  attrs: { 难度: ["Easy"] }, tags: [], createdAt: null, updatedAt: null, lastCompletedAt: 1,
  schedule: { method: "interval", state: "scheduled", stage: 1, dueAt: "2026-12-30", lastCompletedAt: null,
    timezone: "UTC", policyVersion: "p", projectionVersion: 1 },
});
const planOps = async () => (await db.getAll("outbox")).flatMap((e) => e.ops).filter((o) => o.kind === "plan");

describe("addToToday { cardId }", () => {
  it("本机有的卡 → 复习项（不只 LeetCode：网页 / 笔记卡也行）；LeetCode 形状、本机没有 → 新题", async () => {
    await setKv(db, "dailyPlan", plan());
    const web: LibraryEntry = { ...lib(0), kind: "web", lc: undefined, cardId: "web-20261203-0900-dp", source: { url: "https://zhihu.com/q/1", platform: "web" } };
    await putLibrary(db, [web]);
    expect(await addToToday(deps(), "web-20261203-0900-dp")).toEqual({ ok: true });
    expect(await addToToday(deps(), "lc-0008-p8")).toEqual({ ok: true });
    const p = (await getKv<DailyPlan>(db, "dailyPlan"))!;
    expect(p.items.slice(0, 2).map((i) => [i.cardId, i.kind])).toEqual([["lc-0008-p8", "new"], ["web-20261203-0900-dp", "review"]]);
  });

  it("本机没有、又不是 LeetCode 形状 → 拒绝，不写", async () => {
    await setKv(db, "dailyPlan", plan());
    expect((await addToToday(deps(), "note-20261203-0900-gone")).ok).toBe(false);
    expect(await planOps()).toHaveLength(0);
  });
});

describe("addProblemToToday（旧形状 { problemId, slug }）", () => {
  it("题库里有 → 复习项；没有 → 新题；写回本地 + 排一条带版本的 plan op", async () => {
    await setKv(db, "dailyPlan", plan());
    await putLibrary(db, [lib(7)]);
    expect(await addProblemToToday(deps(), 7)).toEqual({ ok: true });
    // 题库里没有的题：cardId 靠搜索结果带来的 slug 算
    expect(await addProblemToToday(deps(), 8, "p8")).toEqual({ ok: true });
    const p = (await getKv<DailyPlan>(db, "dailyPlan"))!;
    expect(p.items.slice(0, 2).map((i) => [i.cardId, i.kind])).toEqual([["lc-0008-p8", "new"], ["lc-0007-p7", "review"]]);
    const ops = await planOps();
    expect(ops).toHaveLength(1); // 同一份计划只排着最新那条（db 会折叠）
    expect(ops[0]).toMatchObject({ plan: { revision: 3 }, version: { revision: 3 } });
  });

  it("题库、slug、题目清单、slugMap 都认不出这道题 → 拒绝，不写", async () => {
    await setKv(db, "dailyPlan", plan());
    expect((await addProblemToToday(deps(), 9)).ok).toBe(false);
    expect(await planOps()).toHaveLength(0);
  });

  it("今天还没有计划 → 拒绝并说原因", async () => {
    expect(await addProblemToToday(deps(), 7)).toEqual({ ok: false, reason: "今天的计划还没排出来" });
    expect(await addToToday(deps(), "lc-0007-p7")).toEqual({ ok: false, reason: "今天的计划还没排出来" });
  });

  it("已经在今天里 → ok，什么都不写", async () => {
    await setKv(db, "dailyPlan", plan());
    expect(await addProblemToToday(deps(), 1, "p1")).toEqual({ ok: true });
    expect(await addToToday(deps(), "lc-0002-p2")).toEqual({ ok: true });
    expect(await planOps()).toHaveLength(0);
  });
});

describe("reorderToday", () => {
  it("按给的顺序写回 + 排 plan op", async () => {
    await setKv(db, "dailyPlan", plan());
    await reorderToday(deps(), ["lc-0002-p2", "lc-0001-p1"]);
    expect((await getKv<DailyPlan>(db, "dailyPlan"))!.items.map((i) => i.cardId)).toEqual(["lc-0002-p2", "lc-0001-p1"]);
    expect(await planOps()).toHaveLength(1);
  });

  it("计划是昨天的 → 什么都不动", async () => {
    await setKv(db, "dailyPlan", { ...plan(), date: "2026-12-01" });
    await reorderToday(deps(), ["lc-0002-p2", "lc-0001-p1"]);
    expect(await planOps()).toHaveLength(0);
  });
});
