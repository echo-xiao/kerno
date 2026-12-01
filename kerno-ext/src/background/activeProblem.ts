import type { Tab } from "../panel/view.js";

/**
 * 当前标签页是不是一道 LeetCode 题目页。
 * 只认 leetcode.com 的 /problems/<slug>；提交列表、题单页都不算。
 */
export function slugFromUrl(url: string | undefined): string | null {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.hostname !== "leetcode.com") return null;
  const parts = parsed.pathname.split("/").filter(Boolean);
  if (parts[0] !== "problems" || !parts[1]) return null;
  return parts[1];
}

/**
 * 面板该显示哪个 tab。优先级：手动选择 > 自动切换 > 默认今天。
 *
 * 设计稿说「面板自己会变，tab 只是手动兜底」，所以打开题目页会切到「本题」；
 * 但用户点过的那一下必须算数 —— 点了「设置」就是想待在设置里，
 * 哪怕人还停在题目页上。
 */
/**
 * 手动选过的 tab，**连同它是在哪道题上选的**。
 *
 * slug 为 null = 当时不在题目页上。
 */
export interface ManualTab {
  tab: Tab;
  slug: string | null;
}

/**
 * 把存下来的手动选择收口成现在的形状。
 *
 * 2026-12-01 之前 `manualTab` 存的是一个裸字符串（`"settings"`）。不收口的话：
 * `lastManual.tab` 是 `undefined`，而 `lastManual` 本身是真值 —— 于是在题目页上
 * `lastManual.slug === current.slug` 永远为假、永远返回 "problem"（**切不走**），
 * 离开题目页时又会把 `undefined` 当成 tab 返回。真机上报出来的就是这个：
 * 「在 LC 页面切不走，手动点过一次之后就好了」—— 点一次把它改写成了新形状。
 *
 * 旧值当成「不在题目页时做的选择」（slug 为 null），这是它当时的语义。
 */
export function normalizeManual(stored: unknown): ManualTab | null {
  if (typeof stored === "string") return { tab: stored as Tab, slug: null };
  if (stored && typeof stored === "object" && "tab" in stored) return stored as ManualTab;
  return null;
}

/**
 * 现在该显示哪个 tab。
 *
 * 三 tab 那份 spec 写的是「打开题目页自动切『本题』；**关掉**回到上次 tab」——
 * 也就是说手动选择是「不在题目页时的兜底」，不是永久覆盖。
 *
 * 原先第一行就是 `if (lastManual !== null) return lastManual`，于是手动点过任何
 * 一个 tab 之后，打开任何题目页都不再自动切过去 —— 真机上报出来的，而那时
 * 那句自动切换的代码永远执行不到。
 *
 * 现在按**上下文**判：手动选择只在它被做出的那个上下文里有效。在这道题上点了
 * 「设置」就留在设置；换一道题（或者从别处进到题目页）是新上下文，自动切回本题。
 */
export function tabFor(
  current: { slug: string | null; lastSlug: string | null },
  lastManual: ManualTab | null,
): Tab {
  // 在题目页：只有「在同一道题上做出的选择」才压得过自动切换
  if (current.slug !== null) {
    if (lastManual && lastManual.slug === current.slug) return lastManual.tab;
    return "problem";
  }
  // 不在题目页：**不主动切走**。
  //
  // 原来这里回「今天」，实际用起来是：在本题读题解 → 切到另一个标签页查点东西 →
  // 面板跳回今天 → 回来还得再点一次。自动切换只负责「进」，不负责「出」：
  // 只要我们还记得最后看过哪道题，就留在本题（它的题解也还显示着，见 state.ts）。
  if (lastManual) return lastManual.tab;
  return current.lastSlug !== null ? "problem" : "today";
}

/**
 * 从 slug 认出这是哪道题。
 *
 * **先问题库索引，再退回 slugMap。** 顺序反了就是真机上那个现象：打开 33 显示
 * 「还没写题解」，而仓库里那份 review.md 有 2103 字节 —— 因为 slugMap 是**采集**
 * 建的，只有被采到过提交的题才在里面；取不到时题号是 0，于是去读
 * `problems/0000-…/review.md`，树里当然没有。而题库索引里 414 道全都有。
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
