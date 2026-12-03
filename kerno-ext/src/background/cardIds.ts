import type { CardId } from "../domain/types.js";
import type { KernoDb } from "../store/db.js";
import { lcCardIdOfProblem, lcCardIdResolver, lcListRefResolver, type ListRefOf } from "../platforms/leetcode/resolvers.js";
import type { CardIdOf } from "../domain/cardIdOf.js";
import { lcHost } from "./sourceHost.js";

/**
 * 通用壳（spec 2026-12-03-kerno-adapters-pipeline §8）：按题号 / slug 找卡的规则和要读的 LeetCode kv
 * 都在 platforms/leetcode/resolvers.ts；这里只把 db 包成 host，给 background 里原来的调用方用。零请求。
 */
export type { CardIdOf } from "../domain/cardIdOf.js";
export type { ListRefOf } from "../platforms/leetcode/resolvers.js";

/** 题号 → cardId 的换算器，数据全取本地（题库、题目清单、slugMap） */
export async function cardIdResolver(d: KernoDb): Promise<CardIdOf> {
  return lcCardIdResolver(lcHost(d));
}

/** 一道 LeetCode 题的卡片：题库里有就用真实文件夹名，没有（还没入库的题）按题号 + slug 算 */
export async function cardIdOfProblem(d: KernoDb, problemId: number, slug: string): Promise<CardId> {
  return lcCardIdOfProblem(lcHost(d), problemId, slug);
}

/**
 * 面板显示着的那张卡。2026-12-03 之前存下的 lastProblem 没有 cardId，按 LeetCode 题号 + slug 现算（纯本地）。
 * 两样都没有（不该出现：readShown 只放行带 cardId 的新形状和带 lc 的旧形状）→ null
 */
export async function shownCardId(
  d: KernoDb,
  shown: { cardId?: CardId; lc?: { problemId: number; slug: string } },
): Promise<CardId | null> {
  if (shown.cardId !== undefined) return shown.cardId;
  return shown.lc ? cardIdOfProblem(d, shown.lc.problemId, shown.lc.slug) : null;
}

/** 清单一行 → cardId（题号 / slug / [[cardId]] / 网址），数据全取本地 */
export async function listRefResolver(d: KernoDb): Promise<ListRefOf> {
  return lcListRefResolver(lcHost(d));
}
