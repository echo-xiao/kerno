import { isOnOrBefore } from "../domain/dates.js";
import type { CivilDate } from "../domain/types.js";
import type { LibraryEntry } from "../store/db.js";

/** 复习范围（§7）。2B-1 永远传「不限」；2B-3 把真正的筛选填进 matchesScope。 */
export interface Scope {
  companies: string[];
  techniques: string[];
  lists: string[];
  time: "all";
}

export const ANY_SCOPE: Scope = { companies: [], techniques: [], lists: [], time: "all" };

/**
 * 这道题在不在当前范围内。
 *
 * 现在恒真 —— 范围筛选是 2B-3 的事（公司/标签/题单同组 OR、不同组与时间 AND）。
 * 写成一个有名字的函数而不是一行注释：未实现的东西要有位置，调用点也不用改。
 */
export function matchesScope(_entry: LibraryEntry, _scope: Scope): boolean {
  return true;
}

/**
 * 已到期的题，逾期最久的在前（§7）。
 *
 * 并列时按题号升序 —— 排序必须是**全序**。留下并列，`Array.sort` 的结果就可能
 * 随输入顺序变化，而 §7 要求「前后台重启不重复抽题」：顺序不稳，重启就会抽出
 * 另一份队列。
 */
export function dueFirst(library: readonly LibraryEntry[], today: CivilDate): LibraryEntry[] {
  return library
    .filter((e) => {
      const due = e.schedule.dueAt;
      // scheduled 但没有 dueAt 是坏投影（第一片的 classify 把它判为待分类）。
      // 这里不猜一个日期，直接不进候选。
      return due !== null && isOnOrBefore(due, today);
    })
    .sort((a, b) => {
      const d = (a.schedule.dueAt as string).localeCompare(b.schedule.dueAt as string);
      return d !== 0 ? d : a.problemId - b.problemId;
    });
}

/**
 * 待开始池（§7.4）：做过但从没被排过的题。
 *
 * 按最近实际 AC 时间降序、题号升序。从没 AC 过的排最后 —— 它们最不像「刚学过、
 * 该趁热复习」的那一类。
 */
export function waitingPool(library: readonly LibraryEntry[]): LibraryEntry[] {
  return library
    .filter((e) => e.schedule.state === "waitingForFirstReview")
    .sort((a, b) => {
      const at = a.lastAcceptedAt ?? -1;
      const bt = b.lastAcceptedAt ?? -1;
      return bt !== at ? bt - at : a.problemId - b.problemId;
    });
}

/** 复习候选：到期题在前，待开始池补在后。两段不混排（§7、§7.4）。 */
export function reviewCandidates(
  library: readonly LibraryEntry[],
  today: CivilDate,
  scope: Scope,
): LibraryEntry[] {
  const inScope = library.filter((e) => matchesScope(e, scope));
  return [...dueFirst(inScope, today), ...waitingPool(inScope)];
}
