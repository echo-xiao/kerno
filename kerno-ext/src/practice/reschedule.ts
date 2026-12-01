import { activityDay, addDaysLocal } from "../domain/dates.js";
import type { CivilDate, Schedule, ScheduleRebased, UnixSeconds } from "../domain/types.js";

/**
 * 三颗药丸：当前档及其左右邻居。
 *
 * 稿子（`leet-jounry-ui.html` 的 `#nextup-ladder` 旁边）把规矩写死了：
 * 「单题改期：逃生口，不是必答题。只给三档（当前档 + 左右邻居）——『更早 / 照常 /
 * 更晚』两个方向已经覆盖，再多的选择不会让你决定得更好。**必须有预选项**：
 * 渲染成一排没有选中项的按钮，它就从『告诉你结果』变成『问你一个问题』，
 * 那就是我们不做的 Anki 打分条了。」
 *
 * 当前档在两端时窗口贴边（取前三 / 后三），**永远三颗** —— 两颗的时候那一排
 * 看起来像缺了点什么。梯子本身不足三档时有几档给几档，不编。
 */
export function nextupWindow(intervals: readonly number[], current: number): number[] {
  if (intervals.length <= 3) return [...intervals];
  let i = intervals.indexOf(current);
  if (i < 0) {
    // 规则改过，当前值已经不在梯子上了：取最近的那一档
    i = 0;
    intervals.forEach((d, k) => {
      if (Math.abs(d - current) < Math.abs(intervals[i]! - current)) i = k;
    });
  }
  const start = Math.max(0, Math.min(i - 1, intervals.length - 3));
  return intervals.slice(start, start + 3);
}

/**
 * 单题改期。
 *
 * **日期从今天算**（`今天 + N`）。另一种算法是「上次完成日 + N」，和梯子一致
 * （§5.2），但它会让点「照常」那一档完全没变化、点「更早」可能直接跳成今天到期 ——
 * 一个逃生口按钮点下去要么没反应、要么跳到今天，比口径不一致糟得多。
 *
 * **阶段不动**：改期是一次性偏移，不改变这道题在梯子上的位置。下次真的完成之后，
 * 它仍然从当前阶段推进一级。这和 §5.2 的「错过几天不重置阶段」是同一个道理 ——
 * 日期是日期，阶段是阶段。
 *
 * 事件里**不带 `problemId`**：纯函数不知道自己在给哪道题算，由调用方补上。
 */
export function reschedule(input: {
  schedule: Schedule;
  days: number;
  now: UnixSeconds;
  timezone: string;
  policyVersion: string;
  writerId: string;
  eventId: string;
}): { schedule: Schedule; event: Omit<ScheduleRebased, "problemId"> } {
  const today: CivilDate = activityDay(input.now, input.timezone);
  // 公历日加法。+N*86400 在换钟那天会差一小时，进而差一天（dates.test 有那条用例）
  const toDueAt = addDaysLocal(today, input.days);

  return {
    schedule: {
      ...input.schedule,
      // 待开始池里的题被改期之后就算排上了
      state: "scheduled",
      dueAt: toDueAt,
      timezone: input.timezone,
      policyVersion: input.policyVersion,
    },
    event: {
      eventId: input.eventId,
      type: "ScheduleRebased",
      reason: "manual",
      fromDueAt: input.schedule.dueAt,
      toDueAt,
      stage: input.schedule.stage,
      occurredAt: input.now,
      activityDay: today,
      policyVersion: input.policyVersion,
      timezone: input.timezone,
      writerId: input.writerId,
    },
  };
}
