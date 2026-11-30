import { beforeEach, describe, expect, it } from "vitest";
import { todayQueue } from "../../src/background/queue.js";
import { openDb, putLibrary, setKv, type KernoDb, type LibraryEntry } from "../../src/store/db.js";
import type { DailyPlan } from "../../src/practice/planToday.js";

let db: KernoDb;
let n = 0;
beforeEach(async () => {
  db = await openDb(`kerno-queue-${n++}`);
});

const entry = (problemId: number, dueAt: string | null): LibraryEntry => ({
  problemId,
  path: `problems/${problemId}-p/meta.json`,
  blobSha: "a",
  slug: `p${problemId}`,
  title: `题 ${problemId}`,
  difficulty: "Medium",
  techniques: null,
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

const plan: DailyPlan = {
  schemaVersion: 1,
  planId: "plan-2026-11-29",
  revision: 1,
  versionRef: "plans/versions/plan-2026-11-29/1.json",
  date: "2026-11-29",
  timezone: "UTC",
  items: [
    {
      itemId: "plan-2026-11-29:review:1",
      problemId: 1,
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
});
