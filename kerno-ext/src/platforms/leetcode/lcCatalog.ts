/**
 * LeetCode 全部题目清单（「今天」搜索加题用）。
 *
 * **一个请求拿全**：REST 的 `api/problems/all/` 一次回所有题（约 3500 道）的题号、
 * 标题、slug、难度。逐题查 GraphQL 是几千个请求 —— 不做（记忆 never-risk-rate-limits）。
 * 多久拉一次、失败后多久再试，由 `platforms/leetcode/catalog.ts` 管，这里只管拉和解析。
 */
export const CATALOG_URL = "https://leetcode.com/api/problems/all/";

export interface CatalogItem {
  /** 前端题号（页面上看到的那个），不是内部 question_id */
  id: number;
  slug: string;
  title: string;
  difficulty: "Easy" | "Medium" | "Hard" | null;
  paidOnly: boolean;
}

const LEVEL: Record<number, CatalogItem["difficulty"]> = { 1: "Easy", 2: "Medium", 3: "Hard" };

export interface ParsedCatalog {
  items: CatalogItem[];
  /** 账号做过的题数（同一个响应里的 num_solved）。没有 = null */
  solvedCount: number | null;
}

/** 缺字段的行跳过；整体形状不对就抛 —— 写一份空清单会让搜索「什么都搜不到」而且一周不再拉。 */
export function parseCatalog(json: unknown): ParsedCatalog {
  const pairs = (json as { stat_status_pairs?: unknown } | null)?.stat_status_pairs;
  if (!Array.isArray(pairs)) throw new Error("题目清单的形状不对：没有 stat_status_pairs");
  const out: CatalogItem[] = [];
  for (const p of pairs) {
    const stat = (p as { stat?: Record<string, unknown> } | null)?.stat;
    const id = stat?.frontend_question_id;
    const slug = stat?.question__title_slug;
    const title = stat?.question__title;
    if (typeof id !== "number" || typeof slug !== "string" || typeof title !== "string") continue;
    const level = (p as { difficulty?: { level?: unknown } }).difficulty?.level;
    out.push({
      id,
      slug,
      title,
      difficulty: typeof level === "number" ? (LEVEL[level] ?? null) : null,
      paidOnly: (p as { paid_only?: unknown }).paid_only === true,
    });
  }
  const solved = (json as { num_solved?: unknown }).num_solved;
  return { items: out.sort((a, b) => a.id - b.id), solvedCount: typeof solved === "number" ? solved : null };
}

export async function fetchCatalog(fetchImpl: typeof fetch = fetch): Promise<ParsedCatalog> {
  const res = await fetchImpl(CATALOG_URL, { credentials: "include" });
  if (!res.ok) throw new Error(`题目清单 HTTP ${res.status}`);
  return parseCatalog(await res.json());
}
