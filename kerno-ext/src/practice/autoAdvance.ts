import type { CivilDate, Schedule } from "../domain/types.js";
import { dueAfter, nextStage } from "./policy.js";

/**
 * 普通内容（笔记 / 网页）到期自动往前走（spec any-content §6，2026-12-02 用户定）。纯函数。
 *
 * 到期后**真的排进过「今天」**（shownDays 里有 ≥ dueAt 的一天）、而且那一天已经过去（< today）
 * 还没改它 → 升一级，从那一天起排下一次。被每日上限挡掉的（没排进去）不升级，顺延。
 *
 * 和 spec 的一处出入：spec 写「从 dueAt 起排下一次」。被上限挡了几天才排进去时，从 dueAt 起排
 * 会让下一次一出来就又过期、越堆越多；所以从**真正排进去的那一天**起排。当天就排进去时两者一样。
 *
 * 不写 meta：调用方在本地算、本地用；下一次因别的原因写这份 meta 时整份写实。
 * 从 meta 里的 schedule（base）开始推，不从上一次推算的结果推 —— 推几遍结果都一样。
 */
export function projectAutoAdvance(
  base: Schedule,
  shownDays: readonly CivilDate[],
  today: CivilDate,
  intervals: number[],
): Schedule {
  if (base.state !== "scheduled" || base.dueAt === null || intervals.length === 0) return base;
  let s = base;
  for (const day of [...new Set(shownDays)].sort()) {
    if (day >= today) break; // 当天还没过完：还有机会改它
    if (s.dueAt === null || day < s.dueAt) continue;
    const stage = nextStage(s.stage ?? 0, intervals);
    s = { ...s, stage, dueAt: dueAfter(day, stage, intervals) };
  }
  return s;
}
