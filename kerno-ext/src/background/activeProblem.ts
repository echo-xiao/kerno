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
export function tabFor(current: { slug: string | null }, lastManual: ManualTab | null): Tab {
  if (current.slug === null) return lastManual?.tab ?? "today";
  // 在题目页上：只有「在同一道题上做出的选择」才压得过自动切换
  if (lastManual && lastManual.slug === current.slug) return lastManual.tab;
  return "problem";
}

