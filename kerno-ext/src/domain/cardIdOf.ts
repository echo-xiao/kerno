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
