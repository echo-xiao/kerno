// tests/background/intake.test.ts
//
// 核心收件（spec 2026-12-03-kerno-adapters-pipeline §5）。整条采集的产出由 captureGolden 快照锁着；
// 这里只测收件自己的几条规矩：认不出卡、空批、只归档、kvAfter 和 commit 同一个事务、事件键的顺序。
import { beforeEach, describe, expect, it } from "vitest";
import { intake, type IntakeDeps } from "../../src/background/intake.js";
import { getKv, openDb, setKv, type KernoDb } from "../../src/store/db.js";
import { defaultPolicyParams } from "../../src/practice/policy.js";
import type { IntakeCompletion } from "../../src/domain/intake.js";
import type { CapturedOp, CardMeta, SubmissionRecord } from "../../src/domain/types.js";

const NOW = Math.floor(Date.UTC(2026, 10, 29, 10, 0) / 1000);
const POLICY = { schemaVersion: 1 as const, policyVersion: "pol-i", createdAt: 1, ...defaultPolicyParams("UTC") };

let db: KernoDb;
let n = 0;
let ids = 0;
beforeEach(async () => {
  db = await openDb(`kerno-intake-${n++}`);
  ids = 0;
});

const deps = (over: Partial<IntakeDeps> = {}): IntakeDeps => ({
  now: () => NOW,
  newId: (p) => `${p}-${++ids}`,
  writerId: "w",
  classify: { policy: POLICY, captureEpochStartedAt: NOW - 86_400 * 30, round: null },
  ...over,
});

const rec = (id: string, over: Partial<SubmissionRecord> = {}): SubmissionRecord => ({
  submissionId: id,
  problemId: 1,
  slug: "two-sum",
  lang: "python3",
  status: "Accepted",
  accepted: true,
  submittedAt: NOW - 60,
  capturedAt: NOW,
  ...over,
});

const lcCompletion = (r: SubmissionRecord, over: Partial<IntakeCompletion> = {}): IntakeCompletion => ({
  cardId: r.problemId === null ? null : `lc-${String(r.problemId).padStart(4, "0")}-${r.slug}`,
  externalId: r.submissionId,
  at: r.submittedAt,
  accepted: r.accepted,
  meta: null,
  ...(r.problemId !== null ? { eventFields: { problemId: r.problemId, slug: r.slug, submissionId: r.submissionId } } : {}),
  record: r,
  ...over,
});

const seed = { cardId: "lc-0001-two-sum" } as unknown as CardMeta;

describe("收件", () => {
  it("认不出卡（cardId null）→ 待分类、照样归档；事件 id 照样取一个（后面的 id 不错位）", async () => {
    const r = await intake(db, "lc:", deps(), {
      platform: "leetcode",
      completions: [lcCompletion(rec("1", { problemId: null, accepted: false })), lcCompletion(rec("2"))],
    });
    expect(r).toEqual({ opId: "op-3", completions: 1, unclassified: 1 });
    const [entry] = await db.getAll("outbox");
    const ops = entry!.ops as CapturedOp[];
    expect(ops[0]).toEqual({ kind: "captured", record: rec("1", { problemId: null, accepted: false }), event: null, schedule: null, code: null, metaSeed: null });
    expect(ops[1]!.event!.eventId).toBe("evt-2");
    expect(await db.count("submissions")).toBe(2);
  });

  it("完成事件的键顺序和拆分前一样：来源字段紧跟 cardId；不给 eventFields 的记 externalId", async () => {
    await intake(db, "lc:", deps(), {
      platform: "leetcode",
      completions: [lcCompletion(rec("1"), { seed }), lcCompletion(rec("2", { problemId: 2, slug: "x" }), { eventFields: undefined })],
    });
    const [entry] = await db.getAll("outbox");
    const [a, b] = entry!.ops as CapturedOp[];
    expect(Object.keys(a!.event!)).toEqual([
      "eventId", "type", "occurredAt", "recordedAt", "cardId", "problemId", "slug", "submissionId",
      "source", "attemptId", "originPlanId", "creditedPlanItems", "policyVersion", "timezone", "activityDay", "writerId",
    ]);
    expect(a!.metaSeed).toEqual(seed);
    expect(b!.event).toMatchObject({ cardId: "lc-0002-x", externalId: "2" });
    expect(b!.event).not.toHaveProperty("problemId");
  });

  it("空批（没 completion、没 op）：不排队、不取 id，kvAfter 照样加前缀写下", async () => {
    const r = await intake(db, "lc:", deps(), { platform: "leetcode", completions: [], ops: [], kvAfter: { coverage: { x: 1 } } });
    expect(r).toEqual({ opId: null, completions: 0, unclassified: 0 });
    expect(ids).toBe(0);
    expect(await db.getAll("outbox")).toEqual([]);
    expect(await getKv(db, "lc:coverage")).toEqual({ x: 1 });
    expect(await getKv(db, "schedules")).toBeNull();
  });

  it("只归档：不分类、不产生事件、不写 schedules；给了种子就带上", async () => {
    const r = await intake(db, "lc:", deps({ classify: undefined }), {
      platform: "leetcode",
      archiveOnly: true,
      completions: [lcCompletion(rec("1"), { seed }), lcCompletion(rec("2", { accepted: false }))],
      ops: [{ kind: "coverage", coverage: null as never }],
      kvAfter: { coverage: { y: 2 } },
    });
    expect(r).toEqual({ opId: "op-1", completions: 0, unclassified: 0 });
    const [entry] = await db.getAll("outbox");
    expect(entry!.ops.map((o) => o.kind)).toEqual(["captured", "captured", "coverage"]);
    expect((entry!.ops[0] as CapturedOp).metaSeed).toEqual(seed);
    expect((entry!.ops[0] as CapturedOp).event).toBeNull();
    expect(await db.count("events")).toBe(0);
    expect(await getKv(db, "schedules")).toBeNull();
    expect(await getKv(db, "lc:coverage")).toEqual({ y: 2 });
  });

  it("要分类的批没给 policy → 抛错，什么都不写", async () => {
    await expect(intake(db, "lc:", deps({ classify: undefined }), { platform: "leetcode", completions: [lcCompletion(rec("1"))] })).rejects.toThrow(/policy/);
    expect(await db.getAll("outbox")).toEqual([]);
  });

  it("kvAfter 和 commit 同一个事务：commit 落不了盘，kvAfter 也不落", async () => {
    await setKv(db, "lc:slugMap", { old: 1 });
    const broken = { ...rec("1"), submissionId: undefined } as unknown as SubmissionRecord; // submissions 的键缺了 → put 抛错
    await expect(
      intake(db, "lc:", deps(), { platform: "leetcode", completions: [lcCompletion(broken)], kvAfter: { slugMap: { new: 2 } } }),
    ).rejects.toThrow();
    expect(await getKv(db, "lc:slugMap")).toEqual({ old: 1 });
    expect(await getKv(db, "schedules")).toBeNull();
    expect(await db.getAll("outbox")).toEqual([]);
  });
});
