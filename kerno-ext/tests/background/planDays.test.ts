import { beforeEach, describe, expect, it, vi } from "vitest";
import { projectNoteSchedules, syncPlanDays, PLAN_DAYS_KEY } from "../../src/background/planDays.js";
import { allLibrary, getKv, openDb, putLibrary, setKv, type KernoDb, type LibraryEntry } from "../../src/store/db.js";
import { defaultPolicyParams } from "../../src/practice/policy.js";

let db: KernoDb;
let n = 0;
const note: LibraryEntry = {
  cardId: "n-1", problemId: null, platform: "note", url: null, cardSha: "c1",
  path: "cards/n-1/meta.json", blobSha: "m", slug: "", title: "t", difficulty: null,
  techniques: null, companies: null, lastAcceptedAt: null,
  schedule: { method: "interval", state: "scheduled", stage: 1, dueAt: "2026-12-05", lastCompletedAt: 1, timezone: "UTC", policyVersion: "p", projectionVersion: 1 },
};
const plan = (date: string, ids: string[]) => JSON.stringify({ planId: `plan-${date}`, date, items: ids.map((cardId) => ({ cardId, kind: "review", status: "pending" })) });

beforeEach(async () => {
  db = await openDb(`kerno-plandays-${n++}`);
  await setKv(db, "policy", { schemaVersion: 1, policyVersion: "p", createdAt: 1, ...defaultPolicyParams("UTC") });
  await setKv(db, "reviewPlatforms", ["leetcode", "note"]);
  await putLibrary(db, [note]);
});

describe("已推的日计划（spec any-content §6）", () => {
  it("按 sha 增量读、一次一批；只看最近 120 天；读不回来留旧的", async () => {
    const tree = [
      { path: "plans/daily/2026-12-05.json", sha: "a" },
      { path: "plans/daily/2026-01-01.json", sha: "old" },
      { path: "cards/n-1/card.md", sha: "c1" },
    ];
    const readMetas = vi.fn(async (_h: string, paths: string[]) => Object.fromEntries(paths.map((p) => [p, plan("2026-12-05", ["n-1"])])));
    const days = await syncPlanDays({ db, head: "h", tree, readMetas, today: "2026-12-06" });
    expect(readMetas).toHaveBeenCalledTimes(1);
    expect(readMetas.mock.calls[0]![1]).toEqual(["plans/daily/2026-12-05.json"]);
    expect(days.get("n-1")).toEqual(["2026-12-05"]);
    // 再同步一次，sha 没变：0 个请求
    await syncPlanDays({ db, head: "h", tree, readMetas, today: "2026-12-06" });
    expect(readMetas).toHaveBeenCalledTimes(1);
    // sha 变了但读不回来：保留上一次
    await syncPlanDays({ db, head: "h2", tree: [{ path: "plans/daily/2026-12-05.json", sha: "b" }], readMetas: async () => ({}), today: "2026-12-06" });
    expect(Object.values((await getKv<Record<string, { cardIds: string[] }>>(db, PLAN_DAYS_KEY))!)[0]!.cardIds).toEqual(["n-1"]);
  });

  it("推算写进本地题库：schedule 升一级，metaSchedule 留着 meta 那份；再推一遍结果一样", async () => {
    const days = new Map([["n-1", ["2026-12-05"]]]);
    await projectNoteSchedules(db, { today: "2026-12-06", days });
    const [e] = await allLibrary(db);
    expect(e!.schedule).toMatchObject({ stage: 2 });
    expect(e!.metaSchedule).toMatchObject({ stage: 1, dueAt: "2026-12-05" });
    await projectNoteSchedules(db, { today: "2026-12-06", days });
    expect((await allLibrary(db))[0]!.schedule).toMatchObject({ stage: 2 });
  });

  it("来源没勾 / card.md 有没记过的修改 → 不推", async () => {
    const days = new Map([["n-1", ["2026-12-05"]]]);
    await projectNoteSchedules(db, { today: "2026-12-06", days, tree: [{ path: "cards/n-1/card.md", sha: "c2" }] });
    expect((await allLibrary(db))[0]!.schedule).toMatchObject({ stage: 1 });
    await setKv(db, "reviewPlatforms", ["leetcode"]);
    await projectNoteSchedules(db, { today: "2026-12-06", days });
    expect((await allLibrary(db))[0]!.schedule).toMatchObject({ stage: 1 });
  });
});
