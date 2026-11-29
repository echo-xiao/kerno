import type { CivilDate, CompletionEvent } from "../domain/types.js";

export interface Limits {
  reviewLimit: number;
  newGoal: number;
}

export interface Used {
  review: number;
  new: number;
}

/**
 * 当天用掉多少额度（§7.1）。
 *
 * 两条容易写错的地方：
 * - 数的是**去重题数**，不是事件数。同一道题当天交三次 AC 只占一个名额。
 * - 按 `activityDay` 分日，不按 `occurredAt`。23:55 开始、次日 00:05 AC 的那次，
 *   消耗的是次日的额度（§7.2）。
 * 自由练习一样算 —— 额度限制的是系统推荐多少，不是用户能做多少。
 */
export function usedOn(events: readonly CompletionEvent[], day: CivilDate): Used {
  const review = new Set<number>();
  const fresh = new Set<number>();
  for (const e of events) {
    if (e.activityDay !== day) continue;
    (e.type === "NewProblemSolved" ? fresh : review).add(e.problemId);
  }
  return { review: review.size, new: fresh.size };
}

/**
 * 还能推荐多少。
 *
 * 夹到 0 而不是负数：用户把上限调到已完成量以下时，§7.1 要的是「停止新增推荐」，
 * 不是「撤销已经完成的」。两种额度各算各的，新题做超了不占复习的名额。
 */
export function remainingFor(limits: Limits, used: Used): Used {
  return {
    review: Math.max(0, limits.reviewLimit - used.review),
    new: Math.max(0, limits.newGoal - used.new),
  };
}

/**
 * 还能**补**几道。
 *
 * 已经保留下来的未完成推荐占名额（§7.1 的例子：上限 20、已复习 5、换标签后
 * 最多保留或安排 15 道，不能再补 20）。
 */
export function roomFor(remaining: number, reservedCount: number): number {
  return Math.max(0, remaining - reservedCount);
}
