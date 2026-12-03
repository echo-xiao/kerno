import { tagsOf, withAncestors } from "./tags.js";
import { matchesScope, type Scope, type ScopeContext } from "./candidates.js";
import type { LibraryEntry } from "../store/db.js";
import { difficultyOf } from "./attrs.js";
import { COMPANY_ATTR } from "../domain/attrNames.js";
import type { CardId } from "../domain/types.js";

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

export type CountableDimension = "companies" | "techniques" | "lists" | "difficulties";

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
  membersOf: (listId: string) => ReadonlySet<CardId> | null,
): Map<string, number> {
  const out = new Map<string, number>(values.map((v) => [v, 0]));

  // 题单维只能逐份算：每份题单有自己的成员集，没法在一遍扫描里同时代入。
  // 题单的数量是个位数，所以这条路便宜。
  if (dimension === "lists") {
    for (const value of values) {
      const probe: Scope = { ...scope, lists: [value] };
      out.set(value, matchedCount(library, probe, { ...ctx, listMembers: membersOf(value) }));
    }
    return out;
  }

  // 公司和标签：**反过来数**。
  //
  // 原先是「对每个候选值扫一遍全库」，即 O(值 × 题)。公司回填跑完之后候选值从 0
  // 变成 274 个，于是每算一次就是 274 × 414 = 113,436 次 matchesScope ——
  // 而这发生在**每一次 panelState()**。真机上的表现就是「切 tab 有点卡」，
  // 而且时间点和回填跑完完全对得上。
  //
  // 现在扫一遍全库，给每道题身上的每个值 ++：O(题 × 每题的值数) ≈ 414 × 15 ≈ 6k。
  // 口径不变：本维整组换成「不限」（同组是 OR，所以不能让已选值互相排除），
  // 其余维度照常参与排除 —— 这正是逐值版本在做的事，只是循环反过来了。
  const base: Scope = { ...scope, [dimension]: [] };
  for (const e of library) {
    if (!matchesScope(e, base, ctx)) continue;
    const owned =
      dimension === "techniques"
        ? withAncestors(tagsOf(e))
        : dimension === "difficulties"
          ? [difficultyOf(e)].filter((d): d is string => d !== null)
          : (e.attrs[COMPANY_ATTR] ?? []);
    for (const v of owned) {
      const seen = out.get(v);
      if (seen !== undefined) out.set(v, seen + 1);
    }
  }
  return out;
}
