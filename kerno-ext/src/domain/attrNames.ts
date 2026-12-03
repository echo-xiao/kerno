/**
 * 内建属性名（spec 2026-12-03-kerno-core-generic §3）。只放这一处，别处一律 import。
 *
 * 它们就是 meta v4 `groups` 里的键名、`CardMeta.attrs` 的键名 —— 改了就读不到存量数据。
 */
export const DIFFICULTY_ATTR = "难度";
export const COMPANY_ATTR = "公司";
export const TECHNIQUE_ATTR = "题型";

/** 难度的存储值只有这三个（§3：笔记页挑「中等」也存 "Medium"，界面再本地化） */
export const DIFFICULTIES = ["Easy", "Medium", "Hard"] as const;
