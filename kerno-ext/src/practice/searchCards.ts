import { normalizeUrl } from "../domain/cardIdOf.js";
import type { LibraryEntry } from "../domain/libraryEntry.js";

/**
 * 「今天」搜索框先搜**本机所有卡**（spec 2026-12-03-kerno-generic-ui §4）：标题、标签、网址，不分大小写。
 * 纯函数、只看传进来的题库，零请求。
 *
 * - 标题：LeetCode 卡按行上显示的样子 `{题号}. {题名}` 比，敲题号也找得到自己那张卡。
 * - 网址：两边都按 normalizeUrl 归一化（和当前卡认网页同一个函数，§3.1）—— 贴一条带 utm_、#锚点的链接也对得上。
 *
 * 顺序：标题开头 > 标题包含 > 标签 > 网址；同一档按显示标题、再按 cardId —— 全序，同一个词每次一样。
 */
export function cardLabel(e: Pick<LibraryEntry, "cardId" | "title" | "lc">): string {
  const title = e.title || e.cardId;
  return e.lc ? `${e.lc.problemId}. ${title}` : title;
}

export function searchCards<E extends Pick<LibraryEntry, "cardId" | "title" | "lc" | "tags" | "source">>(
  library: readonly E[],
  query: string,
  limit = 20,
): E[] {
  const q = query.trim().toLowerCase();
  if (q === "") return [];
  const qUrl = looksLikeUrl(q) ? normalizeUrl(query.trim()).toLowerCase() : q;
  const rank = (e: E, label: string): number => {
    if (label.startsWith(q)) return 0;
    if (label.includes(q)) return 1;
    if (e.tags.some((t) => t.toLowerCase().includes(q))) return 2;
    if (e.source?.url && normalizeUrl(e.source.url).toLowerCase().includes(qUrl)) return 3;
    // 旧的 LeetCode 卡可能没存 source.url：网址这一档也认 slug（敲 slug，或贴题目页链接 /problems/<slug>/…）
    if (e.lc && (e.lc.slug.toLowerCase().includes(q) || lcProblemUrl(qUrl, e.lc.slug))) return 3;
    return -1;
  };
  return library
    .map((e) => {
      const label = cardLabel(e).toLowerCase();
      return { e, label, r: rank(e, label) };
    })
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || a.label.localeCompare(b.label) || (a.e.cardId < b.e.cardId ? -1 : 1))
    .slice(0, limit)
    .map((x) => x.e);
}

function lcProblemUrl(qUrl: string, slug: string): boolean {
  const i = qUrl.indexOf(`/problems/${slug.toLowerCase()}`);
  if (i < 0) return false;
  const next = qUrl[i + "/problems/".length + slug.length];
  // 后面紧跟 / ? 或到头：two-sum 不认 two-sum-ii 的链接
  return next === undefined || next === "/" || next === "?";
}

function looksLikeUrl(q: string): boolean {
  return /^https?:\/\//i.test(q);
}
