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

// 从 slug 认题号（resolveProblem）搬到了 cardId.ts：leetcode/index.ts 的 tabCard 要用，而这里 import 了 registry ——
// 留在这里就成了 index → tab → registry → index 的环（registry 求值时 leetcode 还没定义）
export { resolveProblem } from "./cardId.js";
