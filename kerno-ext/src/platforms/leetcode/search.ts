// src/platforms/leetcode/search.ts
import type { CatalogItem } from "./lcCatalog.js";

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
