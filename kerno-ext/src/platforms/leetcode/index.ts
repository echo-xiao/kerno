// src/platforms/leetcode/index.ts
import type { PlatformAdapter, SourceRef } from "../types.js";
import { lcCardIdFor, lcCardIdOf, resolveProblem } from "./cardId.js";
import { LC_JOBS } from "./jobs.js";
import { LC_KEY, LC_PREFIX } from "./keys.js";
import { lcSearch } from "./search.js";
import { lcEnabled } from "./switch.js";

/** LeetCode 适配器。心跳里的四件活见 jobs.ts（spec 2026-12-03-kerno-adapters-pipeline §6） */
export const leetcode: PlatformAdapter = {
  platform: "leetcode",
  displayName: "LeetCode",
  kvPrefix: LC_PREFIX,
  enabled: lcEnabled,

  match(url: string): SourceRef | null {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return null;
    }
    if (parsed.hostname !== "leetcode.com") return null;
    const parts = parsed.pathname.split("/").filter(Boolean);
    if (parts[0] !== "problems" || !parts[1]) return null;
    return { platform: "leetcode", externalId: parts[1], url };
  },

  /** LeetCode 的域名都归它：不是题目页的（题单、提交、个人页）= 无卡，不落给 web */
  owns(url) {
    try {
      const host = new URL(url).hostname;
      return host === "leetcode.com" || host.endsWith(".leetcode.com");
    } catch {
      return false;
    }
  },

  cardIdFor: lcCardIdFor,

  detectTab(tab) {
    return leetcode.match(tab.url);
  },

  /**
   * 题页 → 卡，和子项目 3 之前 background 的 currentProblem 逐字一样：题号先问题库、再 slugMap，
   * 都没有给 0（cardIdFor 那条会回 null，这里不能 —— 面板照旧显示这道题的空题解卡）；
   * 标题优先题库，其次页面标题「 - 」前面那段
   */
  tabCard(ref, tab, ctx) {
    const slug = ref.externalId;
    const lc = ctx.library.flatMap((e) => (e.lc ? [{ ...e.lc, title: e.title ?? e.lc.slug }] : []));
    const slugMap = (ctx.kv(LC_KEY.slugMap) as Record<string, number> | undefined) ?? {};
    const found = resolveProblem(slug, lc, slugMap, tab.title ? tab.title.split(" - ")[0] : undefined);
    return {
      cardId: lcCardIdOf(ctx.library)(found.problemId, slug),
      title: found.title,
      url: `https://leetcode.com/problems/${slug}/`,
      lc: { problemId: found.problemId, slug },
    };
  },

  /** tabCard 只用 slugMap（题库由调用方给）；lcCardIdFor 的清单兜底认标签页时用不到 */
  tabKeys: [LC_KEY.slugMap],

  // 刚交过题：人在等它被记下来，不受 60 秒间隔限制（retry / connect 是通用的，在 tickGate 里）
  urgentReasons: ["lcSubmissionObserved"],

  jobs: LC_JOBS,

  /** 本机题目清单里搜，零请求（search.ts）。只读清单这一个键 */
  search: lcSearch,
  searchKeys: [LC_KEY.catalog],
};
