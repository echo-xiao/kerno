import { beforeEach, describe, expect, it } from "vitest";
import { undoCompletion, type UndoDeps } from "../../src/background/undo.js";
import { recentNotice } from "../../src/background/notice.js";
import { replaySchedule } from "../../src/practice/voidCompletion.js";
import {
  allLibrary,
  getKv,
  lastAdvanceDay,
  openDb,
  putLibrary,
  setKv,
  validEventsOn,
  type KernoDb,
  type LibraryEntry,
} from "../../src/store/db.js";
import { defaultPolicyParams } from "../../src/practice/policy.js";
import type { CompletionEvent, OutboxOp } from "../../src/domain/types.js";
import type { DailyPlan } from "../../src/practice/planToday.js";

const POLICY = { schemaVersion: 1 as const, policyVersion: "pol-x", createdAt: 1, ...defaultPolicyParams("UTC") };
const at = (day: string, hour = 10): number => Date.parse(`${day}T${String(hour).padStart(2, "0")}:00:00Z`) / 1000;
const TODAY = "2026-12-01";

let db: KernoDb;
let n = 0;
beforeEach(async () => {
  db = await openDb(`kerno-undo-${n++}`);
  await setKv(db, "policy", POLICY);
});

function done(eventId: string, day: string, over: Partial<CompletionEvent> = {}): CompletionEvent {
  return {
    eventId,
    type: "ReviewCompleted",
    occurredAt: at(day),
    recordedAt: at(day),
    problemId: 33,
    slug: "p33",
    submissionId: `s-${eventId}`,
    source: "queue",
    attemptId: null,
    originPlanId: "plan-2026-12-01",
    creditedPlanItems: ["plan-2026-12-01:review:33"],
    policyVersion: "pol-x",
    timezone: "UTC",
    activityDay: day,
    writerId: "w-1",
    ...over,
  };
}

const POL = { intervals: POLICY.intervals, timezone: "UTC", policyVersion: "pol-x" };

function entryFor(events: CompletionEvent[]): LibraryEntry {
  return {
    problemId: 33,
    path: "problems/0033-p33/meta.json",
    blobSha: "b",
    slug: "p33",
    title: "题 33",
    difficulty: "Medium",
    techniques: null,
    companies: null,
    lastAcceptedAt: null,
    schedule: replaySchedule(events, POL),
  };
}

const plan = (): DailyPlan => ({
  schemaVersion: 1,
  planId: "plan-2026-12-01",
  revision: 2,
  versionRef: "plans/versions/plan-2026-12-01/2.json",
  date: TODAY,
  timezone: "UTC",
  items: [
    { itemId: "plan-2026-12-01:review:33", problemId: 33, kind: "review", status: "done", creditedBy: "e1" },
    { itemId: "plan-2026-12-01:review:7", problemId: 7, kind: "review", status: "pending", creditedBy: null },
  ],
});

async function seed(events: CompletionEvent[]): Promise<void> {
  for (const e of events) await db.put("events", e);
  const last = events[events.length - 1];
  if (last) await db.put("advances", { problemId: 33, day: last.activityDay });
  await putLibrary(db, [entryFor(events)]);
  await setKv(db, "dailyPlan", plan());
}

function deps(over: Partial<UndoDeps> = {}): UndoDeps {
  let seq = 0;
  return {
    db,
    now: () => at(TODAY, 12),
    writerId: "w-1",
    newId: (p) => `${p}-${++seq}`,
    ...over,
  };
}

const EARLIER = done("e0", "2026-11-20", { creditedPlanItems: [], source: "free", originPlanId: null });
const TODAYS = done("e1", TODAY);

describe("撤销落盘：事件 + 重算的投影 + 计划项，同一条 outbox", () => {
  it("排一条 void op，带重算后的投影和引用原事件的 CompletionVoided", async () => {
    await seed([EARLIER, TODAYS]);
    expect(await undoCompletion(deps(), 33, "e1")).toEqual({ ok: true });

    const [entry] = await db.getAll("outbox");
    const voidOp = entry!.ops.find((o) => o.kind === "void") as Extract<OutboxOp, { kind: "void" }>;
    expect(voidOp).toMatchObject({ problemId: 33, slug: "p33" });
    expect(voidOp.event).toMatchObject({ type: "CompletionVoided", voidsEventId: "e1", problemId: 33 });
    expect(voidOp.schedule).toEqual(replaySchedule([EARLIER], POL));
  });

  it("被它抵扣的计划项翻回 pending，计划进同一条 outbox（✓ 变回原来的符号）", async () => {
    await seed([EARLIER, TODAYS]);
    await undoCompletion(deps(), 33, "e1");
    const [entry] = await db.getAll("outbox");
    expect(entry!.ops.map((o) => o.kind).sort()).toEqual(["plan", "void"]);
    const local = await getKv<DailyPlan>(db, "dailyPlan");
    expect(local!.items[0]).toMatchObject({ status: "pending", creditedBy: null });
    expect(local!.items[1]).toEqual(plan().items[1]); // 别的项不动
  });

  it("跨午夜那一发两项同标 → 撤销时两份计划都翻回去，进同一条 outbox", async () => {
    await seed([EARLIER, TODAYS]);
    const prev: DailyPlan = {
      ...plan(),
      planId: "plan-2026-11-30",
      date: "2026-11-30",
      versionRef: "plans/versions/plan-2026-11-30/1.json",
      items: [{ itemId: "plan-2026-11-30:review:33", problemId: 33, kind: "review", status: "done", creditedBy: "e1" }],
    };
    await setKv(db, "previousDailyPlan", prev);
    await undoCompletion(deps(), 33, "e1");
    const [entry] = await db.getAll("outbox");
    const plans = entry!.ops.filter((o) => o.kind === "plan") as Array<Extract<OutboxOp, { kind: "plan" }>>;
    expect(plans.map((o) => o.plan.date).sort()).toEqual(["2026-11-30", TODAY]);
    expect((await getKv<DailyPlan>(db, "previousDailyPlan"))!.items[0]).toMatchObject({ status: "pending", creditedBy: null });
  });

  it("没抵扣过计划项（自由完成）→ 不排计划", async () => {
    await seed([EARLIER, { ...TODAYS, creditedPlanItems: [] }]);
    await setKv(db, "dailyPlan", { ...plan(), items: [plan().items[1]] });
    await undoCompletion(deps(), 33, "e1");
    const [entry] = await db.getAll("outbox");
    expect(entry!.ops.map((o) => o.kind)).toEqual(["void"]);
  });

  it("原事件留在本地（不删历史），但不再算进当天的有效完成 —— 额度跟着回退", async () => {
    await seed([EARLIER, TODAYS]);
    expect(await validEventsOn(db, TODAY)).toHaveLength(1);
    await undoCompletion(deps(), 33, "e1");
    expect(await db.get("events", "e1")).toBeDefined();
    expect(await validEventsOn(db, TODAY)).toHaveLength(0);
  });

  it("本地索引当场写回重算的投影（面板不等 commit 落地）", async () => {
    await seed([EARLIER, TODAYS]);
    await undoCompletion(deps(), 33, "e1");
    const [e] = await allLibrary(db);
    expect(e!.schedule).toEqual(replaySchedule([EARLIER], POL));
  });

  it("同日去重的记账跟着回退：今天的推进撤了，今天再 AC 一次要能推进", async () => {
    await seed([EARLIER, TODAYS]);
    await undoCompletion(deps(), 33, "e1");
    expect(await lastAdvanceDay(db, 33)).toBe("2026-11-20");
  });

  it("撤掉唯一一次 → 推进记账清掉", async () => {
    await seed([TODAYS]);
    await undoCompletion(deps(), 33, "e1");
    expect(await lastAdvanceDay(db, 33)).toBeNull();
  });

  it("重复撤销同一条 → 第二次没有任何效果（幂等），并明确说", async () => {
    await seed([EARLIER, TODAYS]);
    await undoCompletion(deps(), 33, "e1");
    const second = await undoCompletion(deps(), 33, "e1");
    expect(second).toMatchObject({ ok: false });
    expect(await db.getAll("outbox")).toHaveLength(1);
  });

  it("撤一条不存在的 → { ok: false, reason }，面板上有一句，不排队", async () => {
    await seed([TODAYS]);
    const r = await undoCompletion(deps(), 33, "nope");
    expect(r).toMatchObject({ ok: false, reason: expect.any(String) });
    expect(await db.getAll("outbox")).toHaveLength(0);
    expect((await recentNotice(db, at(TODAY, 12)))?.bad).toBe(true);
  });

  it("本机历史重放不出当前投影 → 不撤，不排队", async () => {
    await seed([TODAYS]);
    await putLibrary(db, [{ ...entryFor([TODAYS]), schedule: { ...entryFor([TODAYS]).schedule, stage: 4 } }]);
    expect(await undoCompletion(deps(), 33, "e1")).toMatchObject({ ok: false });
    expect(await db.getAll("outbox")).toHaveLength(0);
  });

  it("还没连上仓库（没有规则）→ 明确说，不排队", async () => {
    await seed([TODAYS]);
    await setKv(db, "policy", null);
    expect(await undoCompletion(deps(), 33, "e1")).toMatchObject({ ok: false });
  });
});
