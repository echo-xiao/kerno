// src/platforms/leetcode/catalog.ts
import { LC_KEY } from "./keys.js";
import { fetchCatalog, type CatalogItem, type ParsedCatalog } from "./lcCatalog.js";
import { searchProblems } from "./search.js";
import type { DailyPlan } from "../../practice/planToday.js";
import { BudgetExceeded, type SourceHost } from "../host.js";
import { lcEntries } from "../../domain/libraryEntry.js";
import type { UnixSeconds } from "../../domain/types.js";
import { lcCardIdOf } from "./cardId.js";
import { difficultyOf } from "../../practice/attrs.js";

/**
 * LeetCode 题目清单在**本机**（扩展的 IndexedDB），不进数据仓库。
 *
 * 闸（记忆 never-risk-rate-limits）：每 7 天最多拉一次；失败后 24 小时不再试；
 * 同一时刻只有一个请求在飞。搜索本身零请求。
 * 键：`lc:catalog`、`lc:solvedCount`、`lc:catalogFailedAt`（LC_KEY.*，host.kv 加前缀）。
 */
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
  host: SourceHost,
  fetchImpl: () => Promise<ParsedCatalog> = () => fetchCatalog(),
  /** LeetCode 开关关着：只用已存的，不发请求 */
  offline = false,
): Promise<CatalogItem[] | null> {
  const stored = await host.kv.get<StoredCatalog>(LC_KEY.catalog);
  if (offline) return stored?.items ?? null;
  if (stored && host.now() - stored.fetchedAt < WEEK) return stored.items;
  const failedAt = await host.kv.get<UnixSeconds>(LC_KEY.catalogFailedAt);
  if (failedAt !== null && host.now() - failedAt < DAY) return stored?.items ?? null;

  inflight ??= (async () => {
    try {
      const { items, solvedCount } = await fetchImpl();
      await host.kv.put(LC_KEY.catalog, { fetchedAt: host.now(), items } satisfies StoredCatalog);
      // 同一个响应里的「已做题数」：设置页「回溯」下面「已迁移 x / 总数 道」的总数。不另发请求
      // 这次没带回来（null）就留着上次那个数，不盖成 null
      if (solvedCount !== null) await host.kv.put(LC_KEY.solvedCount, solvedCount);
      await host.kv.put(LC_KEY.catalogFailedAt, null);
      return items;
    } catch (err) {
      // 超预算是调度器的闸（host.ts）：穿出去停掉这一轮；不是「拉失败」，不记 24 小时停
      if (err instanceof BudgetExceeded) throw err;
      console.log("[kerno] 题目清单没拉到（24 小时内不再试）:", String(err));
      await host.kv.put(LC_KEY.catalogFailedAt, host.now());
      return stored?.items ?? null;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/**
 * 有 LeetCode 卡缺难度、本机还没有清单 → 该拉一次（只看本机，零请求）。
 * 题库经 host.library()（= allLibrary）读：走到这一行时本机没有清单，allLibrary 补难度无从补起，
 * 读到的就是原始条目（搬家前这里直接 getAll("library")）。
 */
export async function needsDifficultyCatalog(host: SourceHost): Promise<boolean> {
  if (await host.kv.get<StoredCatalog>(LC_KEY.catalog)) return false;
  return (await host.library()).some((e) => e.lc !== undefined && difficultyOf(e) === null);
}

/** 已经存在本机的那份（不触发拉取）。新题的标题 / 难度回退用 */
export async function storedCatalog(host: SourceHost): Promise<CatalogItem[]> {
  return (await host.kv.get<StoredCatalog>(LC_KEY.catalog))?.items ?? [];
}

export interface SearchResult extends CatalogItem {
  /** 题库里有（做过）→ 加进来算复习；否则算新题 */
  solved: boolean;
  /** 已经在今天的队列里 */
  inToday: boolean;
}

/** 题单里搜索要用的那几个字段（核心 kv `lists` 存的是 background/library.ts 的 StoredList；platforms 不 import 它） */
interface ListRows {
  items: Array<{ problemId?: number; slug?: string; label?: string; difficulty?: string }>;
}

/**
 * 「今天」搜索框：在题目清单里搜（没有就先按 ensureCatalog 的闸拉一次），标出做过的、已在今天的。
 * 给面板的那句提示（清单没拉到）是界面文案，由 background/search.ts 按 `source` 配（platforms 不 import i18n）。
 */
export async function searchCatalog(
  host: SourceHost,
  q: string,
  fetchImpl?: () => Promise<ParsedCatalog>,
  offline = false,
): Promise<{ results: SearchResult[]; source: "catalog" | "local" }> {
  const library = await host.library();
  const solved = new Set(lcEntries(library).map((e) => e.lc.problemId));
  // 「已在今天」按 LeetCode 那一条规则比 cardId（spec 2026-12-03 §5）：改过 slug 的题也认得出
  const cardOf = lcCardIdOf(library);
  const plan = await host.coreKv.get<DailyPlan>("dailyPlan");
  const today = new Set((plan?.items ?? []).map((i) => i.cardId));

  const catalog = q.trim() === "" ? null : await ensureCatalog(host, fetchImpl, offline);
  // 没有清单：退回本机能找到的 —— 题库 + 题单。搜索框不能变成死的
  const items: CatalogItem[] =
    catalog ??
    [
      ...lcEntries(library).map((e) => ({
        id: e.lc.problemId, slug: e.lc.slug, title: e.title,
        difficulty: difficultyOf(e) as CatalogItem["difficulty"], paidOnly: false,
      })),
      ...((await host.coreKv.get<ListRows[]>("lists")) ?? []).flatMap((l) =>
        l.items.filter((i): i is typeof i & { problemId: number } => i.problemId !== undefined).map((i) => ({
          id: i.problemId, slug: i.slug ?? "", title: i.label ?? String(i.problemId),
          difficulty: (i.difficulty ?? null) as CatalogItem["difficulty"], paidOnly: false,
        })),
      ),
    ].filter((x, k, all) => all.findIndex((y) => y.id === x.id) === k);

  return {
    results: searchProblems(items, q).map((i) => ({ ...i, solved: solved.has(i.id), inToday: today.has(cardOf(i.id, i.slug)) })),
    source: catalog ? "catalog" : "local",
  };
}
