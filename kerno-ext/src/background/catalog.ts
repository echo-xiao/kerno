import { LC_KV } from "../platforms/leetcode/keys.js";
import { fetchCatalog, type CatalogItem, type ParsedCatalog } from "../platforms/leetcode/lcCatalog.js";
import { searchProblems } from "../platforms/leetcode/search.js";
import type { DailyPlan } from "../practice/planToday.js";
import type { StoredList } from "./library.js";
import { allLibrary, getKv, lcEntries, setKv, type KernoDb } from "../store/db.js";
import type { UnixSeconds } from "../domain/types.js";
import { lcCardIdOf } from "../platforms/leetcode/cardId.js";
import { difficultyOf } from "../practice/attrs.js";
import { t } from "../i18n/index.js";

/**
 * LeetCode 题目清单在**本机**（扩展的 IndexedDB），不进数据仓库。
 *
 * 闸（记忆 never-risk-rate-limits）：每 7 天最多拉一次；失败后 24 小时不再试；
 * 同一时刻只有一个请求在飞。搜索本身零请求。
 */
export const CATALOG_KEY = LC_KV.catalog;
export const SOLVED_COUNT_KEY = LC_KV.solvedCount;
export const CATALOG_FAILED_KEY = LC_KV.catalogFailedAt;
const WEEK = 7 * 86_400;
const DAY = 86_400;

interface StoredCatalog {
  fetchedAt: UnixSeconds;
  items: CatalogItem[];
}

let inflight: Promise<CatalogItem[] | null> | null = null;

/** 测试用：进程里连跑多个用例时清掉上一个留下的单飞 */
export function _resetCatalogInflight(): void {
  inflight = null;
}

export async function ensureCatalog(
  db: KernoDb,
  now: () => UnixSeconds,
  fetchImpl: () => Promise<ParsedCatalog> = () => fetchCatalog(),
  /** LeetCode 开关关着：只用已存的，不发请求 */
  offline = false,
): Promise<CatalogItem[] | null> {
  const stored = await getKv<StoredCatalog>(db, CATALOG_KEY);
  if (offline) return stored?.items ?? null;
  if (stored && now() - stored.fetchedAt < WEEK) return stored.items;
  const failedAt = await getKv<UnixSeconds>(db, CATALOG_FAILED_KEY);
  if (failedAt !== null && now() - failedAt < DAY) return stored?.items ?? null;

  inflight ??= (async () => {
    try {
      const { items, solvedCount } = await fetchImpl();
      await setKv(db, CATALOG_KEY, { fetchedAt: now(), items } satisfies StoredCatalog);
      // 同一个响应里的「已做题数」：设置页「回溯」下面「已迁移 x / 总数 道」的总数。不另发请求
      // 这次没带回来（null）就留着上次那个数，不盖成 null
      if (solvedCount !== null) await setKv(db, SOLVED_COUNT_KEY, solvedCount);
      await setKv(db, CATALOG_FAILED_KEY, null);
      return items;
    } catch (err) {
      console.log("[kerno] 题目清单没拉到（24 小时内不再试）:", String(err));
      await setKv(db, CATALOG_FAILED_KEY, now());
      return stored?.items ?? null;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/** 有 LeetCode 卡缺难度、本机还没有清单 → 该拉一次（只看本机，零请求） */
export async function needsDifficultyCatalog(db: KernoDb): Promise<boolean> {
  if (await getKv<StoredCatalog>(db, CATALOG_KEY)) return false;
  return (await db.getAll("library")).some((e) => e.lc !== undefined && difficultyOf(e) === null);
}

/** 已经存在本机的那份（不触发拉取）。新题的标题 / 难度回退用 */
export async function storedCatalog(db: KernoDb): Promise<CatalogItem[]> {
  return (await getKv<StoredCatalog>(db, CATALOG_KEY))?.items ?? [];
}

export interface SearchResult extends CatalogItem {
  /** 题库里有（做过）→ 加进来算复习；否则算新题 */
  solved: boolean;
  /** 已经在今天的队列里 */
  inToday: boolean;
}

export interface SearchResults {
  kind: "searchResults";
  q: string;
  results: SearchResult[];
  source: "catalog" | "local";
  note: string | null;
}

export async function searchFor(
  db: KernoDb,
  q: string,
  now: () => UnixSeconds,
  fetchImpl?: () => Promise<ParsedCatalog>,
  offline = false,
): Promise<SearchResults> {
  const library = await allLibrary(db);
  const solved = new Set(lcEntries(library).map((e) => e.lc.problemId));
  // 「已在今天」按 LeetCode 那一条规则比 cardId（spec 2026-12-03 §5）：改过 slug 的题也认得出
  const cardOf = lcCardIdOf(library);
  const plan = await getKv<DailyPlan>(db, "dailyPlan");
  const today = new Set((plan?.items ?? []).map((i) => i.cardId));

  const catalog = q.trim() === "" ? null : await ensureCatalog(db, now, fetchImpl, offline);
  // 没有清单：退回本机能找到的 —— 题库 + 题单。搜索框不能变成死的
  const items: CatalogItem[] =
    catalog ??
    [
      ...lcEntries(library).map((e) => ({
        id: e.lc.problemId, slug: e.lc.slug, title: e.title,
        difficulty: difficultyOf(e) as CatalogItem["difficulty"], paidOnly: false,
      })),
      ...((await getKv<StoredList[]>(db, "lists")) ?? []).flatMap((l) =>
        l.items.filter((i): i is typeof i & { problemId: number } => i.problemId !== undefined).map((i) => ({
          id: i.problemId, slug: i.slug ?? "", title: i.label ?? String(i.problemId),
          difficulty: (i.difficulty ?? null) as CatalogItem["difficulty"], paidOnly: false,
        })),
      ),
    ].filter((x, k, all) => all.findIndex((y) => y.id === x.id) === k);

  return {
    kind: "searchResults",
    q,
    results: searchProblems(items, q).map((i) => ({ ...i, solved: solved.has(i.id), inToday: today.has(cardOf(i.id, i.slug)) })),
    source: catalog ? "catalog" : "local",
    note: catalog || q.trim() === "" ? null : t("bg.catalogMissing"),
  };
}
