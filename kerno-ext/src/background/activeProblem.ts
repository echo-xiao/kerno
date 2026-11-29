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
export function tabFor(current: { slug: string | null }, lastManual: Tab | null): Tab {
  if (lastManual !== null) return lastManual;
  if (current.slug !== null) return "problem";
  return "today";
}
