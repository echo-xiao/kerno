import { matchesScope, type Scope, type ScopeContext } from "./candidates.js";
import type { LibraryEntry } from "../store/db.js";

/** 「匹配 N 题」= 范围内的全部入库题数。筛错条件时这个数最能报警。 */
export function matchedCount(
  library: readonly LibraryEntry[],
  scope: Scope,
  ctx: ScopeContext,
): number {
  let n = 0;
  for (const e of library) if (matchesScope(e, scope, ctx)) n += 1;
  return n;
}

export type CountableDimension = "companies" | "techniques" | "lists";

/**
 * picker 里每个候选值旁边那个数：**选它会筛出多少题**。
 *
 * 口径和 matchedCount 一致（范围内的全部入库题），只是把这一维**整组替换**成
 * 只有被数的那个值 —— 同组是 OR，所以「已经选了滑动窗口」不该把「二叉树」的
 * 计数压成两者的交集。其余维度照常参与排除。
 *
 * 计数在这里算而不是在界面上现数：选之前就知道会筛出多大一片，
 * 比选完回去看一个总数再退回来改少一个来回。
 */
export function countsByValue(
  library: readonly LibraryEntry[],
  scope: Scope,
  ctx: ScopeContext,
  dimension: CountableDimension,
  values: readonly string[],
  membersOf: (listId: string) => ReadonlySet<number> | null,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const value of values) {
    const probe: Scope = { ...scope, [dimension]: [value] };
    // 题单维要换掉成员集，否则数的还是当前选中那几份题单的成员
    const probeCtx: ScopeContext =
      dimension === "lists" ? { ...ctx, listMembers: membersOf(value) } : ctx;
    out.set(value, matchedCount(library, probe, probeCtx));
  }
  return out;
}
