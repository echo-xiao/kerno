// src/platforms/leetcode/tab.ts
import { matchUrl } from "../registry.js";

/**
 * 当前标签页是不是一道 LeetCode 题目页。
 * 只认 leetcode.com 的 /problems/<slug>；提交列表、题单页都不算。
 */
export function slugFromUrl(url: string | undefined): string | null {
  const ref = matchUrl(url);
  return ref?.platform === "leetcode" ? ref.externalId : null;
}

/**
 * 从 slug 认出这是哪道题。
 *
 * **先问题库索引，再退回 slugMap。** 顺序反了就是真机上那个现象：打开 33 显示
 * 「还没写题解」，而仓库里那份 card.md 有 2103 字节 —— 因为 slugMap 是**采集**
 * 建的，只有被采到过提交的题才在里面；取不到时题号是 0，于是去读
 * `cards/lc-0000-…/card.md`，树里当然没有。而题库索引里 414 道全都有。
 *
 * 两边都没有时题号给 0：它既没入库也没被采到过（比如一道全新的题）。
 * 标题优先用题库里的 —— 那是 meta.json 里的中文名，比从页面标题切出来的准。
 */
export function resolveProblem(
  slug: string,
  library: ReadonlyArray<{ problemId: number; slug: string; title: string }>,
  slugMap: Record<string, number>,
  pageTitle?: string,
): { problemId: number; slug: string; title: string } {
  const entry = library.find((e) => e.slug === slug);
  if (entry) return { problemId: entry.problemId, slug, title: entry.title };
  return { problemId: slugMap[slug] ?? 0, slug, title: pageTitle ?? slug };
}
