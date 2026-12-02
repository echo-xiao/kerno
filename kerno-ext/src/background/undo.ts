import { putNotice } from "./notice.js";
import { PREVIOUS_PLAN_KEY } from "./pipeline.js";
import { voidCompletion, type VoidResult } from "../practice/voidCompletion.js";
import { allLibrary, commitVoid, getKv, voidedIds, type KernoDb } from "../store/db.js";
import type { DailyPlan } from "../practice/planToday.js";
import type { OutboxOp, Policy, UnixSeconds } from "../domain/types.js";

export interface UndoDeps {
  db: KernoDb;
  now: () => UnixSeconds;
  writerId: string;
  newId: (prefix: string) => string;
}

export type UndoResult = { ok: true } | { ok: false; reason: string };

const REASONS: Record<Extract<VoidResult, { ok: false }>["reason"], string> = {
  notFound: "本机没有这条完成记录，没什么可撤的",
  alreadyVoided: "这次完成已经撤销过了",
  historyIncomplete:
    "这道题有本机没见过的完成记录（别的设备记的，或者本机重装过）—— 拿本机这几条重算会把阶段算错，所以没撤",
  policyChanged:
    "这道题之前的完成是在另一套复习规则下记的 —— 不拿现在的梯子替它重算（§8.1），所以没撤",
};

/**
 * 撤销一次误记的完成（§6.3、数据流 §5.3 b）：
 * 追加 CompletionVoided → 按剩下的有效完成重算投影 → 被它抵扣的计划项翻回 pending →
 * 一条 outbox（= 同一个 commit）。
 *
 * 每条失败路径都出声：console 一行 + 面板一句（这个项目在静默失败上栽过四次）。
 */
export async function undoCompletion(
  deps: UndoDeps,
  problemId: number,
  eventId: string,
): Promise<UndoResult> {
  const { db } = deps;
  const refuse = async (reason: string): Promise<UndoResult> => {
    console.log(`[kerno] 撤销没做成（${problemId} / ${eventId}）：${reason}`);
    await putNotice(db, `撤销没做成：${reason}`, true, deps.now());
    return { ok: false, reason };
  };

  const policy = await getKv<Policy>(db, "policy");
  if (!policy) return refuse("还没连上数据仓库，没有规则就重算不了阶段");
  const entry = (await allLibrary(db)).find((e) => e.problemId === problemId);
  if (!entry) return refuse(`题库索引里找不到 ${problemId} 这道题`);

  const events = (await db.getAll("events")).filter((e) => e.problemId === problemId);
  const voided = await voidedIds(db);
  const result = voidCompletion({
    events,
    voided: [...voided],
    targetEventId: eventId,
    current: entry.schedule,
    ids: { eventId: deps.newId("evt"), now: deps.now(), writerId: deps.writerId },
    intervals: policy.intervals,
    timezone: policy.timezone,
    policyVersion: policy.policyVersion,
  });
  if (!result.ok) return refuse(REASONS[result.reason]);

  const ops: OutboxOp[] = [
    { kind: "void", problemId, slug: entry.slug, schedule: result.schedule, event: result.event },
  ];
  const kv: Record<string, unknown> = {};

  // 计划项覆盖关系跟着回退：被这条事件抵扣的项翻回 pending（「✓ 变回原来的符号」）。
  // 和抵扣同一条路（version: null，只覆盖日计划文件），进同一条 outbox。
  // 两份都看：跨午夜那一发会同时标在当天和前一天那份上（§7.2）。
  for (const key of ["dailyPlan", PREVIOUS_PLAN_KEY]) {
    const plan = await getKv<DailyPlan>(db, key);
    if (!plan || !plan.items.some((i) => i.creditedBy === eventId)) continue;
    const reverted: DailyPlan = {
      ...plan,
      items: plan.items.map((i) =>
        i.creditedBy === eventId ? { ...i, status: "pending" as const, creditedBy: null } : i,
      ),
    };
    ops.push({ kind: "plan", plan: reverted, version: null });
    kv[key] = reverted;
  }

  // 渲染缓存（「下次 12-02」）。一次有效完成都不剩时删掉，不留一个假的日期。
  const schedules =
    (await getKv<Record<number, { stage: number; dueAt: string | null }>>(db, "schedules")) ?? {};
  const nextSchedules = { ...schedules };
  if (result.schedule.state === "waitingForFirstReview") delete nextSchedules[problemId];
  else nextSchedules[problemId] = { stage: result.schedule.stage ?? 0, dueAt: result.schedule.dueAt };
  kv.schedules = nextSchedules;

  // 同日去重的记账：剩下的有效完成里最后那次推进的日子。不回退的话，
  // 撤掉今天这次之后今天再 AC 一次会被当成「今天已经推进过」。
  const remaining = events
    .filter((e) => e.eventId !== eventId && !voided.has(e.eventId))
    .sort((a, b) => a.occurredAt - b.occurredAt);
  const advanceDay = remaining[remaining.length - 1]?.activityDay ?? null;

  await commitVoid(db, {
    voidsEventId: eventId,
    problemId,
    advanceDay,
    library: { ...entry, schedule: result.schedule },
    kv,
    entry: {
      opId: deps.newId("op"),
      writerId: deps.writerId,
      ops,
      status: "pending",
      attempts: 0,
      nextAttemptAt: null,
      lastError: null,
      createdAt: deps.now(),
    },
  });
  console.log(
    `[kerno] 撤销 -> ${problemId} ${eventId}：阶段 ${entry.schedule.stage ?? "待开始"} → ${result.schedule.stage ?? "待开始"}`,
  );
  return { ok: true };
}
