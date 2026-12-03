/**
 * leetcode.cn 全部题目清单（spec 2026-12-03 bilingual §3）：中英题名 + 中英标签名。
 * 100 道一页，约 46 页（4517 道，2026-12-03 实测）。多久拉、怎么分批由 background/cnCatalog.ts 管，这里只管一页。
 */
export const CN_ENDPOINT = "https://leetcode.cn/graphql/";
export const CN_PAGE_SIZE = 100;

export interface CnTag { slug: string; en: string; zh: string }
export interface CnItem { id: number; slug: string; en: string; zh: string; tags: CnTag[] }
export interface CnPage { items: CnItem[]; total: number; hasMore: boolean }

// 字段名以 Task 1 探针为准
const CN_QUERY = `query problemsetQuestionList($categorySlug: String, $limit: Int, $skip: Int, $filters: QuestionListFilterInput) {
  problemsetQuestionList(categorySlug: $categorySlug, limit: $limit, skip: $skip, filters: $filters) {
    hasMore total
    questions { frontendQuestionId title titleCn titleSlug topicTags { name nameTranslated slug } }
  }
}`;

const str = (v: unknown): string => (typeof v === "string" ? v : "");

export function parseCnPage(json: unknown): CnPage {
  const list = (json as { data?: { problemsetQuestionList?: unknown } } | null)?.data?.problemsetQuestionList as
    | { hasMore?: unknown; total?: unknown; questions?: unknown }
    | undefined;
  if (!list || !Array.isArray(list.questions)) throw new Error("leetcode.cn 题目清单的形状不对");
  const items: CnItem[] = [];
  for (const q of list.questions as Array<Record<string, unknown>>) {
    const rawId = q.frontendQuestionId;
    const id =
      typeof rawId === "string" && /^\d+$/.test(rawId) ? Number(rawId)
      : typeof rawId === "number" && Number.isInteger(rawId) ? rawId : 0;
    const slug = str(q.titleSlug);
    const en = str(q.title);
    if (id <= 0 || !slug || !en) continue;
    const tags = (Array.isArray(q.topicTags) ? q.topicTags : []) as Array<Record<string, unknown>>;
    items.push({
      id, slug, en, zh: str(q.titleCn) || en,
      tags: tags
        .filter((t) => str(t.slug) && str(t.name))
        .map((t) => ({ slug: str(t.slug), en: str(t.name), zh: str(t.nameTranslated) || str(t.name) })),
    });
  }
  return { items, total: typeof list.total === "number" ? list.total : items.length, hasMore: list.hasMore === true };
}

export async function fetchCnPage(skip: number, fetchImpl: typeof fetch = fetch): Promise<CnPage> {
  const res = await fetchImpl(CN_ENDPOINT, {
    method: "POST",
    credentials: "omit",
    headers: { "content-type": "application/json" },
    signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({ query: CN_QUERY, variables: { categorySlug: "", skip, limit: CN_PAGE_SIZE, filters: {} } }),
  });
  if (!res.ok) throw new Error(`leetcode.cn 题目清单 HTTP ${res.status}`);
  return parseCnPage(await res.json());
}
