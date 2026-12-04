// src/platforms/leetcode/search.ts
import type { CatalogItem } from "./lcCatalog.js";
import type { LocalCtx, SearchHit } from "../types.js";
import { lcCardIdOf } from "./cardId.js";
import { LC_KEY } from "./keys.js";

/**
 * 在本机清单里搜（「今天」搜索框）。**纯本地**，打字不发请求。
 *
 * 顺序：题号精确 > 题号前缀 > 标题 / slug 包含；同一档按题号升序 —— 全序，
 * 同一个词每次搜出来的顺序一样。
 */
export function searchProblems(
  items: readonly CatalogItem[],
  query: string,
  limit = 20,
): CatalogItem[] {
  // 「1004.」「#1」这种从页面上抄来的写法也认
  const q = query.trim().replace(/^#/, "").replace(/\.$/, "").trim().toLowerCase();
  if (q === "") return [];
  const rank = (i: CatalogItem): number => {
    const id = String(i.id);
    if (id === q) return 0;
    if (/^\d+$/.test(q) && id.startsWith(q)) return 1;
    if (i.title.toLowerCase().includes(q) || i.slug.includes(q)) return 2;
    return -1;
  };
  return items
    .map((i) => ({ i, r: rank(i) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || a.i.id - b.i.id)
    .slice(0, limit)
    .map((x) => x.i);
}

/**
 * 适配器的 `search`（spec 2026-12-03-kerno-generic-ui §4）：在**本机已存的**题目清单（`lc:catalog`）里搜。
 *
 * 不调 ensureCatalog、不拉清单、不发任何请求 —— 打字就来一次，联网等于让用户被 LeetCode 限流封号
 * （记忆 never-risk-rate-limits）。清单只由心跳里那个有闸的 job 拉。本机还没有清单 → null。
 * cardId 走 lcCardIdOf 那一条规则（改过 slug 的题也对得上本机那张卡），后台按它和本机卡去重。
 */
export async function lcSearch(q: string, ctx: LocalCtx, limit = 20): Promise<SearchHit[] | null> {
  const stored = ctx.kv(LC_KEY.catalog) as { items?: CatalogItem[] } | undefined;
  if (!stored?.items) return null;
  const cardOf = lcCardIdOf(ctx.library);
  return searchProblems(stored.items, q, limit).map((i) => ({
    ref: { platform: "leetcode", externalId: i.slug, url: `https://leetcode.com/problems/${i.slug}/` },
    title: `${i.id}. ${i.title}`,
    cardId: cardOf(i.id, i.slug),
    difficulty: i.difficulty,
    paidOnly: i.paidOnly,
  }));
}
