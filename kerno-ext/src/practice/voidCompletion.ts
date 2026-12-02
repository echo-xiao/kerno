import { activityDay } from "../domain/dates.js";
import { scheduleAfter, stageAfter } from "./classify.js";
import type { CompletionEvent, Schedule, UnixSeconds, VoidedEvent } from "../domain/types.js";

export type { VoidedEvent } from "../domain/types.js";

export interface ReplayPolicy {
  intervals: number[];
  timezone: string;
  policyVersion: string;
}

/** 一次有效完成都没有时的样子 —— 和 pipeline 的 seedMeta 是同一个形状。 */
const WAITING: Schedule = {
  method: null,
  state: "waitingForFirstReview",
  stage: null,
  dueAt: null,
  lastCompletedAt: null,
  timezone: null,
  policyVersion: null,
  projectionVersion: 1,
};

/**
 * 从完成历史重算一道题的投影（§8：`schedule` 是读投影，日志才是事实）。
 *
 * 推进规则**不另写一份**：每一步都走 classify 用的 `stageAfter` / `scheduleAfter`。
 * 同日去重照 `oneAdvancePerLocalDay`：和上一次推进同一个 activityDay 的那条不再推进。
 *
 * 起点是「待开始」：一道题的第一条 ReviewCompleted 按待开始池的规矩到阶段 1
 * （迁移进来的题就是从这里起步的）；NewProblemSolved 从「仓库里没有」起步到阶段 0。
 */
export function replaySchedule(events: readonly CompletionEvent[], policy: ReplayPolicy): Schedule {
  const ordered = [...events].sort(
    (a, b) => a.occurredAt - b.occurredAt || a.eventId.localeCompare(b.eventId),
  );
  let schedule = WAITING;
  let lastDay: string | null = null;
  for (const e of ordered) {
    if (e.activityDay === lastDay) continue;
    const prev = e.type === "NewProblemSolved" ? null : schedule;
    schedule = scheduleAfter(stageAfter(prev, policy.intervals), e.activityDay, e.occurredAt, policy);
    lastDay = e.activityDay;
  }
  return schedule;
}

export type VoidResult =
  | { ok: true; event: VoidedEvent; schedule: Schedule }
  | {
      ok: false;
      /**
       * - notFound：本机没有这条完成
       * - alreadyVoided：撤过了（幂等：第二次没有任何效果）
       * - historyIncomplete：本机的完成历史重放不出当前投影 —— 有别处记的完成，
       *   或者本机重装过。拿残缺的历史重算会把阶段打回去，所以不撤
       * - policyChanged：剩下的完成是在另一套规则下记的，当前梯子替它重算就是
       *   §8.1 说的「用当前参数静默替代」
       */
      reason: "notFound" | "alreadyVoided" | "historyIncomplete" | "policyChanged";
    };

/**
 * 撤销一次误记的完成（§6.3、数据流 §5.3 b）。
 *
 * **不是把阶段减一**，是拿剩下的有效完成重算 —— 「同一天完成两次只推进一次」时，
 * 减一会把阶段弄错。
 */
export function voidCompletion(input: {
  /** 这道题的完成事件（多给别的题也没关系，这里按题号筛） */
  events: readonly CompletionEvent[];
  /** 已经被撤销过的 eventId */
  voided: readonly string[];
  targetEventId: string;
  /** 这道题现在的投影。用来核对本机历史是不是全的 */
  current: Schedule;
  ids: { eventId: string; now: UnixSeconds; writerId: string };
  intervals: number[];
  timezone: string;
  policyVersion: string;
}): VoidResult {
  if (input.voided.includes(input.targetEventId)) return { ok: false, reason: "alreadyVoided" };
  const target = input.events.find((e) => e.eventId === input.targetEventId);
  if (!target) return { ok: false, reason: "notFound" };

  const voided = new Set(input.voided);
  const valid = input.events.filter(
    (e) => e.problemId === target.problemId && !voided.has(e.eventId),
  );
  const remaining = valid.filter((e) => e.eventId !== target.eventId);
  const policy = { intervals: input.intervals, timezone: input.timezone, policyVersion: input.policyVersion };

  if (remaining.some((e) => e.policyVersion !== input.policyVersion)) {
    return { ok: false, reason: "policyChanged" };
  }

  // 核对：本机的有效历史（含要撤的那条）必须重放得出当前投影。dueAt 不比 ——
  // 改期只挪日期不动阶段（reschedule.ts），它不说明历史缺了什么。
  const replayed = replaySchedule(valid, policy);
  if (
    replayed.state !== input.current.state ||
    replayed.stage !== input.current.stage ||
    replayed.lastCompletedAt !== input.current.lastCompletedAt
  ) {
    return { ok: false, reason: "historyIncomplete" };
  }

  return {
    ok: true,
    event: {
      eventId: input.ids.eventId,
      type: "CompletionVoided",
      voidsEventId: target.eventId,
      problemId: target.problemId,
      occurredAt: input.ids.now,
      activityDay: activityDay(input.ids.now, input.timezone),
      writerId: input.ids.writerId,
    },
    schedule: replaySchedule(remaining, policy),
  };
}
