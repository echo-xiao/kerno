import { beforeEach, describe, expect, it } from "vitest";
import {
  commitCapture,
  dueOutbox,
  getKv,
  knownSubmissionIds,
  lastAdvanceDay,
  libraryCount,
  openDb,
  patchOutbox,
  putLibrary,
  setKv,
  type KernoDb,
  type OutboxEntry,
} from "../../src/store/db.js";
import type { CompletionEvent, SubmissionRecord } from "../../src/domain/types.js";
import { cardIdFor } from "../../src/domain/paths.js";

const TS = 1_800_000_000;

function record(id: string, over: Partial<SubmissionRecord> = {}): SubmissionRecord {
  return {
    submissionId: id,
    problemId: 1,
    slug: "two-sum",
    lang: "python3",
    status: "Accepted",
    accepted: true,
    submittedAt: TS,
    capturedAt: TS,
    ...over,
  };
}

function event(id: string): CompletionEvent {
  return {
    eventId: id,
    type: "ReviewCompleted",
    occurredAt: TS,
    recordedAt: TS,
    cardId: cardIdFor(1, "two-sum"),
    problemId: 1,
    slug: "two-sum",
    submissionId: "s1",
    source: "free",
    attemptId: null,
    originPlanId: null,
    creditedPlanItems: [],
    policyVersion: "pol-x",
    timezone: "UTC",
    activityDay: "2027-01-15",
    writerId: "w-1",
  };
}

function entry(opId: string, over: Partial<OutboxEntry> = {}): OutboxEntry {
  return {
    opId,
    writerId: "w-1",
    ops: [],
    status: "pending",
    attempts: 0,
    nextAttemptAt: null,
    lastError: null,
    createdAt: TS,
    seq: 1,
    ...over,
  };
}

let db: KernoDb;
let n = 0;

beforeEach(async () => {
  db = await openDb(`kerno-test-${n++}`);
});

describe("commitCapture", () => {
  it("一次写进归档、事件、推进日和 outbox", async () => {
    await commitCapture(db, {
      records: [record("s1")],
      events: [event("evt-1")],
      advances: [{ cardId: cardIdFor(1, "two-sum"), day: "2027-01-15" }],
      entry: entry("op-1"),
    });
    expect(await knownSubmissionIds(db)).toEqual(new Set(["s1"]));
    expect(await lastAdvanceDay(db, cardIdFor(1, "two-sum"))).toBe("2027-01-15");
    expect(await dueOutbox(db, TS)).toHaveLength(1);
  });

  it("中途失败不留半条 —— 这就是「同一个事务」要保的东西", async () => {
    const poison = { ...entry("op-2"), ops: [{ kind: "captured", boom: () => 1 } as never] };
    await expect(
      commitCapture(db, { records: [record("s9")], events: [], advances: [], entry: poison }),
    ).rejects.toThrow();
    expect(await knownSubmissionIds(db)).toEqual(new Set());
  });

  it("题库条目（library）也在同一个事务里：outbox 写不进去，题库一条都不落", async () => {
    const lib = { cardId: "n-x", kind: "note", path: "cards/n-x/meta.json", blobSha: "", title: "x", attrs: {}, tags: [], schedule: {} } as never;
    const poison = { ...entry("op-3"), ops: [{ kind: "recap", boom: () => 1 } as never] };
    await expect(commitCapture(db, { records: [], events: [], advances: [], entry: poison, library: [lib] })).rejects.toThrow();
    expect(await libraryCount(db)).toBe(0);
    await commitCapture(db, { records: [], events: [], advances: [], entry: entry("op-4"), library: [lib] });
    expect(await libraryCount(db)).toBe(1);
  });

    it("重复提交 ID 只留一条", async () => {
    await commitCapture(db, { records: [record("s1")], events: [], advances: [], entry: entry("op-1") });
    await commitCapture(db, { records: [record("s1")], events: [], advances: [], entry: entry("op-2") });
    expect((await knownSubmissionIds(db)).size).toBe(1);
  });
});

describe("耐久", () => {
  it("重开数据库，待同步的队列还在", async () => {
    await commitCapture(db, { records: [record("s1")], events: [], advances: [], entry: entry("op-1") });
    db.close();
    const again = await openDb(`kerno-test-${n - 1}`);
    expect(await dueOutbox(again, TS)).toHaveLength(1);
  });

  it("重启后把卡在 sending 的任务当作要恢复的", async () => {
    await commitCapture(db, {
      records: [],
      events: [],
      advances: [],
      entry: entry("op-1", { status: "sending" }),
    });
    expect((await dueOutbox(db, TS)).map((e) => e.opId)).toEqual(["op-1"]);
  });

  it("retryWait 要等到时间才领", async () => {
    await commitCapture(db, {
      records: [],
      events: [],
      advances: [],
      entry: entry("op-1", { status: "retryWait", nextAttemptAt: TS + 100 }),
    });
    expect(await dueOutbox(db, TS)).toHaveLength(0);
    expect(await dueOutbox(db, TS + 100)).toHaveLength(1);
  });

  it("authRequired 和 conflict 不自动领 —— 要人来决定", async () => {
    await commitCapture(db, {
      records: [],
      events: [],
      advances: [],
      entry: entry("op-1", { status: "authRequired" }),
    });
    await commitCapture(db, {
      records: [],
      events: [],
      advances: [],
      entry: entry("op-2", { status: "conflict" }),
    });
    expect(await dueOutbox(db, TS + 10_000)).toHaveLength(0);
  });

  it("synced 的不再出现", async () => {
    await commitCapture(db, { records: [], events: [], advances: [], entry: entry("op-1") });
    await patchOutbox(db, "op-1", { status: "synced" });
    expect(await dueOutbox(db, TS)).toHaveLength(0);
  });
});

it("v2 → v3 升级不丢数据（companies 是纯新增字段，不重建 store）", async () => {
  const name = `kerno-v3-${Math.random()}`;
  const db2 = await openDb(name);
  await setKv(db2, "lastSyncedAt", 123);
  await putLibrary(db2, [
    {
      cardId: cardIdFor(1, "x"),
      kind: "leetcode",
      lc: { problemId: 1, slug: "x" },
      path: "cards/lc-0001-x/meta.json",
      blobSha: "a",
      title: "X",
      attrs: { 难度: ["Easy"] },
      tags: [],
      createdAt: null,
      updatedAt: null,
      lastCompletedAt: 100,
      schedule: {
        method: null,
        state: "waitingForFirstReview",
        stage: null,
        dueAt: null,
        lastCompletedAt: null,
        timezone: null,
        policyVersion: null,
        projectionVersion: 1,
      },
    },
  ]);
  db2.close();

  const db3 = await openDb(name);
  expect(await getKv<number>(db3, "lastSyncedAt")).toBe(123);
  expect(await libraryCount(db3)).toBe(1);
});

describe("outbox 的顺序（createdAt 是秒，同一秒会失序）", () => {
  const entryAt = (createdAt: number, opId: string): Omit<OutboxEntry, "seq"> => ({
    opId,
    writerId: "w-1",
    ops: [{ kind: "coverage", coverage: { account: "echo" } as never }],
    status: "pending",
    attempts: 0,
    nextAttemptAt: null,
    lastError: null,
    createdAt,
  });
  const put = (db: KernoDb, entry: Omit<OutboxEntry, "seq">) =>
    commitCapture(db, { records: [], events: [], advances: [], entry });

  it("同一秒排的三条，按 seq 升序取出", async () => {
    const db = await openDb("kerno-seq-1");
    for (const id of ["c", "a", "b"]) await put(db, entryAt(100, id));
    const due = await dueOutbox(db, 1000);
    // 排队顺序，不是 opId 的字典序 —— 实测失序时就是后者
    expect(due.map((e) => e.opId)).toEqual(["c", "a", "b"]);
    expect(due.map((e) => e.seq)).toEqual([1, 2, 3]);
  });

  it("createdAt 不同时仍然按 createdAt 排 —— seq 只做兜底", async () => {
    const db = await openDb("kerno-seq-2");
    await put(db, entryAt(200, "late"));
    await put(db, entryAt(100, "early"));
    expect((await dueOutbox(db, 1000)).map((e) => e.opId)).toEqual(["early", "late"]);
  });

  it("旧条目没有 seq，按 0 读 —— 它们都早于这次改动", async () => {
    const db = await openDb("kerno-seq-3");
    await db.put("outbox", entryAt(100, "old") as OutboxEntry); // 绕过 commitCapture，模拟旧数据
    await put(db, entryAt(100, "new"));
    expect((await dueOutbox(db, 1000)).map((e) => e.opId)).toEqual(["old", "new"]);
  });

  it("seq 每排一条加一，不重复", async () => {
    const db = await openDb("kerno-seq-4");
    for (const id of ["a", "b", "c", "d"]) await put(db, entryAt(100, id));
    expect(new Set((await dueOutbox(db, 1000)).map((e) => e.seq)).size).toBe(4);
  });
});

describe("折叠同一天的待推计划（§10.2：少撞一次车）", () => {
  const planEntry = (
    opId: string,
    revision: number,
    planId = "plan-2026-12-01",
  ): Omit<OutboxEntry, "seq"> => ({
    opId,
    writerId: "w-1",
    ops: [
      {
        kind: "plan",
        plan: { planId, revision, date: "2026-12-01" },
        version: { planId, revision },
      },
    ],
    status: "pending",
    attempts: 0,
    nextAttemptAt: null,
    lastError: null,
    createdAt: 100,
  });
  const put = (db: KernoDb, entry: Omit<OutboxEntry, "seq">) =>
    commitCapture(db, { records: [], events: [], advances: [], entry });

  it("后一条取代前一条 —— 连点四下设置只推最后那一版", async () => {
    const db = await openDb("kerno-fold-1");
    await put(db, planEntry("op-1", 7));
    await put(db, planEntry("op-2", 8));
    expect((await db.getAll("outbox")).map((e) => e.opId)).toEqual(["op-2"]);
  });

  it("已经在 sending 的不折叠 —— 它可能已经推到一半", async () => {
    const db = await openDb("kerno-fold-2");
    await put(db, planEntry("op-1", 7));
    await patchOutbox(db, "op-1", { status: "sending" });
    await put(db, planEntry("op-2", 8));
    expect((await db.getAll("outbox")).map((e) => e.opId).sort()).toEqual(["op-1", "op-2"]);
  });

  it("跨天不互相折叠", async () => {
    const db = await openDb("kerno-fold-3");
    await put(db, planEntry("op-1", 7, "plan-2026-11-30"));
    await put(db, planEntry("op-2", 1, "plan-2026-12-01"));
    expect((await db.getAll("outbox")).map((e) => e.opId).sort()).toEqual(["op-1", "op-2"]);
  });

  it("带归档或 coverage 的条目一律不折叠 —— 那里面不只是计划", async () => {
    const db = await openDb("kerno-fold-4");
    const one = planEntry("op-1", 7);
    await put(db, {
      ...one,
      ops: [{ kind: "coverage", coverage: {} as never }, ...one.ops],
    });
    await put(db, planEntry("op-2", 8));
    expect((await db.getAll("outbox")).map((e) => e.opId).sort()).toEqual(["op-1", "op-2"]);
  });
});
