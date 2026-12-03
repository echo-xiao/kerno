import { cardIdFor } from "./paths.js";
import type { CardId } from "./types.js";

/**
 * LeetCode 题号 → cardId（spec any-content §4：只在三处还要从题号找卡片 ——
 * 采集、LeetCode 页面上的「笔记」、旧格式题单）。
 *
 * 依次查：题库（仓库里真实的文件夹名，最准）→ 调用方给的 slug（题单链接里的）→
 * 本机的 LeetCode 题目清单 → slugMap。都查不到 → null，调用方跳过这一项。
 * 纯函数、零请求。放在 domain：IndexedDB 升级（store/migrateV4）和后台都要用。
 */
export type CardIdOf = (problemId: number, slug?: string) => CardId | null;

export function makeCardIdOf(
  library: ReadonlyArray<{ problemId: number | null; cardId: CardId }>,
  catalog: ReadonlyArray<{ id: number; slug: string }>,
  slugMap: Record<string, number>,
): CardIdOf {
  const fromLibrary = new Map(library.flatMap((e) => (e.problemId === null ? [] : [[e.problemId, e.cardId] as const])));
  const fromCatalog = new Map(catalog.map((c) => [c.id, c.slug]));
  const fromSlugMap = new Map(Object.entries(slugMap).map(([slug, id]) => [id, slug]));
  return (problemId, slug) => {
    const known = fromLibrary.get(problemId);
    if (known) return known;
    const s = slug || fromCatalog.get(problemId) || fromSlugMap.get(problemId);
    return s ? cardIdFor(problemId, s) : null;
  };
}

/**
 * 网址查重先归一化（spec any-content §5）：域名小写、去掉 `#…`、`utm_*` 等追踪参数、结尾 `/`。
 * LeetCode 的题目页另由适配器按题认（.com / .cn、/description/ 都算同一题），不走这里。
 */
export function normalizeUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return url.trim();
  }
  u.hash = "";
  for (const k of [...u.searchParams.keys()]) {
    if (/^utm_/i.test(k) || k === "fbclid" || k === "gclid" || k === "ref") u.searchParams.delete(k);
  }
  u.hostname = u.hostname.toLowerCase();
  const s = u.toString();
  return s.endsWith("/") ? s.slice(0, -1) : s;
}

/** 清单里的一行指向什么：LeetCode 题（题号 / slug）、已有卡片（[[cardId]]）、任意网址 */
export interface ListRef {
  problemId?: number;
  slug?: string;
  cardId?: string;
  url?: string;
}

/**
 * 清单一行 → 本地的 cardId（spec any-content §8「做过 = 本地有卡片的 source.url 或 cardId 对得上」）。
 * 只查本地：题库、题目清单、slugMap。认不出 → null。
 */
export function makeListRefResolver(
  library: ReadonlyArray<{ problemId: number | null; cardId: CardId; slug: string; url?: string | null }>,
  catalog: ReadonlyArray<{ id: number; slug: string }>,
  slugMap: Record<string, number>,
): (ref: ListRef) => CardId | null {
  const ofProblem = makeCardIdOf(library, catalog, slugMap);
  const cards = new Set(library.map((e) => e.cardId));
  const bySlug = new Map(library.filter((e) => e.problemId !== null && e.slug).map((e) => [e.slug, e.cardId]));
  const idOfSlug = new Map(catalog.map((c) => [c.slug, c.id]));
  const byUrl = new Map(library.filter((e) => e.url).map((e) => [normalizeUrl(e.url!), e.cardId]));
  return (ref) => {
    if (ref.cardId) return cards.has(ref.cardId) ? ref.cardId : null;
    if (ref.problemId !== undefined) return ofProblem(ref.problemId, ref.slug);
    if (ref.slug) {
      const known = bySlug.get(ref.slug);
      if (known) return known;
      const id = idOfSlug.get(ref.slug) ?? slugMap[ref.slug];
      return id !== undefined ? cardIdFor(id, ref.slug) : null;
    }
    if (ref.url) return byUrl.get(normalizeUrl(ref.url)) ?? null;
    return null;
  };
}
