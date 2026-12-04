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

/**
 * 一个难度值是哪一档：不分大小写、去首尾空白；认不出 → null。
 * 「今天完成」的页脚统计（practice/dailyList）和面板画难度格（panel/view）都用它 —— 同一个判断，数和画不会对不上。
 */
export function difficultyLevel(v: string | null | undefined): "easy" | "medium" | "hard" | null {
  const k = typeof v === "string" ? v.trim().toLowerCase() : "";
  return k === "easy" || k === "medium" || k === "hard" ? k : null;
}

/**
 * LeetCode 卡的难度只能换、不能清：只减不加会把 leetcode.difficulty 写成 null，
 * 而本机 allLibrary 又从 `lc:catalog`（本机题目清单）补回来，界面看不出仓库已经变了。
 * 笔记 / 网页卡的难度是自己的数据，能清。background/attrDraft 和 sync/commitPlan 共用这一条（放 domain，sync 不引 practice）。
 */
export const difficultyEditOk = (isLc: boolean, add: readonly string[]): boolean => !isLc || add.length > 0;
