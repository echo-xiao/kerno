// src/platforms/leetcode/catalog.ts
import { LC_KEY } from "./keys.js";
import { fetchCatalog, type CatalogItem, type ParsedCatalog } from "./lcCatalog.js";
import { BudgetExceeded, type SourceHost } from "../host.js";
import type { UnixSeconds } from "../../domain/types.js";
import { difficultyOf } from "../../practice/attrs.js";

/**
 * LeetCode 题目清单在**本机**（扩展的 IndexedDB），不进数据仓库。
 *
 * 闸（记忆 never-risk-rate-limits）：每 7 天最多拉一次；失败后 24 小时不再试；
 * 同一时刻只有一个请求在飞。两处调它：心跳里那个 job（缺难度时），和搜索框（index.ts searchProblems：
 * 不等它，LeetCode 关着不调 —— 和子项目 3 之前搜索调它的条件一样）。lcSearch 自己只读已存的。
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
): Promise<CatalogItem[] | null> {
  const stored = await host.kv.get<StoredCatalog>(LC_KEY.catalog);
  if (stored && host.now() - stored.fetchedAt < WEEK) return stored.items;
  const failedAt = await host.kv.get<UnixSeconds>(LC_KEY.catalogFailedAt);
  if (failedAt !== null && host.now() - failedAt < DAY) return stored?.items ?? null;

  inflight ??= (async () => {
    try {
      // 上面两次读是在单飞之外 await 的：读完之后、走到这里之前，前一次可能刚拉完（或刚记下失败）
      // 并清掉了单飞 —— 照着手里那份旧判断再开一次就是两次请求。进了单飞再读一遍本机，闸照旧
      const fresh = await host.kv.get<StoredCatalog>(LC_KEY.catalog);
      if (fresh && host.now() - fresh.fetchedAt < WEEK) return fresh.items;
      const failed = await host.kv.get<UnixSeconds>(LC_KEY.catalogFailedAt);
      if (failed !== null && host.now() - failed < DAY) return fresh?.items ?? null;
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
        return fresh?.items ?? null;
      }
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
