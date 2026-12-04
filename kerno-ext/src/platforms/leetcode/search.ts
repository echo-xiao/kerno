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
 * （记忆 never-risk-rate-limits）。清单缺了 / 过期了由 background 按 ensureCatalog 那道闸在后面拉
 * （index.ts searchProblems），这里不等它。
 * 本机还没有清单 → `stored: false`，退回题单里有题号的那几行（搬家前 searchCatalog 的兜底）。
 * cardId 走 lcCardIdOf 那一条规则（改过 slug 的题也对得上本机那张卡），后台按它和本机卡去重。
 */
export async function lcSearch(q: string, ctx: LocalCtx, limit = 20): Promise<{ hits: SearchHit[]; stored: boolean }> {
  const stored = ctx.kv(LC_KEY.catalog) as { items?: CatalogItem[] } | undefined;
  const items: CatalogItem[] = stored?.items ?? listItems(ctx.lists ?? []);
  const cardOf = lcCardIdOf(ctx.library);
  const own = new Map(ctx.library.flatMap((e) => (e.lc ? [[e.lc.problemId, e.cardId] as const] : [])));
  const hits = searchProblems(items, q, limit).map((i) => ({
    ref: { platform: "leetcode", externalId: i.slug, url: i.slug ? `https://leetcode.com/problems/${i.slug}/` : "" },
    title: `${i.id}. ${i.title}`,
    // 题单里只写了题号、没有链接（没有 slug）的新题：算不出卡名 → null（后台不列，加不进今天）
    cardId: i.slug ? cardOf(i.id, i.slug) : (own.get(i.id) ?? null),
    difficulty: i.difficulty,
    paidOnly: i.paidOnly,
  }));
  return { hits, stored: stored?.items !== undefined };
}

/** 题单里有题号的行，按题号去重（同 searchCatalog 搬家前）。标题 / 难度是用户自己写的那几列，只为显示 */
function listItems(lists: NonNullable<LocalCtx["lists"]>): CatalogItem[] {
  const seen = new Set<number>();
  const out: CatalogItem[] = [];
  for (const l of lists) {
    for (const i of l.items) {
      if (i.problemId === undefined || seen.has(i.problemId)) continue;
      seen.add(i.problemId);
      out.push({
        id: i.problemId,
        slug: i.slug ?? "",
        title: i.label ?? String(i.problemId),
        difficulty: (i.difficulty ?? null) as CatalogItem["difficulty"],
        paidOnly: false,
      });
    }
  }
  return out;
}
