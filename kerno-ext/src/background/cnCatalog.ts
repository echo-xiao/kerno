import { CN_PAGE_SIZE, type CnItem, type CnPage } from "../platforms/leetcode/cnCatalog.js";
import { getKv, setKv, type KernoDb } from "../store/db.js";
import type { UnixSeconds } from "../domain/types.js";
import type { Lang } from "../i18n/index.js";

/**
 * leetcode.cn 题目清单在本机（spec 2026-12-03 bilingual §3）。
 * 闸：单飞；一次心跳 ≤ 5 页、页间 ≥ 3 秒；整份拉完 7 天内不再拉；出错停 24 小时、不重试。
 * 面板打开不触发 —— 只从心跳来。
 */
export const CN_CATALOG_KEY = "cnCatalog";
export const CN_PROGRESS_KEY = "cnCatalogProgress";
export const CN_FAILED_KEY = "cnCatalogFailedAt";
export const CN_PAGES_PER_TICK = 5;
export const CN_PAGE_GAP_MS = 3000;
const WEEK = 7 * 86_400;
const DAY = 86_400;
export const CN_MAX_PAGES = 60;

/** 只有定时心跳才碰 leetcode.cn；开面板、启动、联网等都不算 */
export function shouldTickCn(reason: string, capture: boolean, lcOn: boolean): boolean {
  return reason === "alarm" && capture && lcOn;
}

interface Stored { fetchedAt: UnixSeconds; items: CnItem[] }
interface Progress { skip: number; items: CnItem[] }

export interface CnDeps {
  db: KernoDb;
  now: () => UnixSeconds;
  fetchPage: (skip: number) => Promise<CnPage>;
  sleep: (ms: number) => Promise<void>;
}

let inflight: Promise<{ pages: number; done: boolean }> | null = null;

export function cnCatalogTick(deps: CnDeps): Promise<{ pages: number; done: boolean }> {
  inflight ??= run(deps).finally(() => { inflight = null; });
  return inflight;
}

async function run(deps: CnDeps): Promise<{ pages: number; done: boolean }> {
  const stored = await getKv<Stored>(deps.db, CN_CATALOG_KEY);
  if (stored && deps.now() - stored.fetchedAt < WEEK) return { pages: 0, done: true };
  const failedAt = await getKv<UnixSeconds>(deps.db, CN_FAILED_KEY);
  if (failedAt !== null && deps.now() - failedAt < DAY) return { pages: 0, done: false };

  const progress = (await getKv<Progress>(deps.db, CN_PROGRESS_KEY)) ?? { skip: 0, items: [] };
  let pages = 0;
  while (pages < CN_PAGES_PER_TICK) {
    if (pages > 0) await deps.sleep(CN_PAGE_GAP_MS);
    let page: CnPage;
    try {
      page = await deps.fetchPage(progress.skip);
      if (page.items.length === 0) throw new Error("页是空的");
      if (page.hasMore && progress.skip / CN_PAGE_SIZE + 1 >= CN_MAX_PAGES) {
        throw new Error("页数超出上限，服务端可能没按 skip 翻页");
      }
    } catch (err) {
      console.log("[kerno] leetcode.cn 题目清单没拉到（24 小时内不再试）:", String(err));
      await setKv(deps.db, CN_FAILED_KEY, deps.now());
      // 第一页就失败时没有进度可存；存空进度等价于从头来
      // 空页、超限说明数据不可信：从头来；其余错误留断点
      const bad = progress.skip === 0 || /页是空的|页数超出/.test(String(err));
      await setKv(deps.db, CN_PROGRESS_KEY, bad ? null : progress);
      return { pages, done: false };
    }
    pages += 1;
    progress.items.push(...page.items);
    progress.skip += CN_PAGE_SIZE;
    if (page.hasMore) await setKv(deps.db, CN_PROGRESS_KEY, progress);
    if (!page.hasMore) {
      if (progress.items.length < page.total * 0.9) {
        console.log(`[kerno] leetcode.cn 题目清单不全（${progress.items.length}/${page.total}），不存，24 小时后重来`);
        await setKv(deps.db, CN_FAILED_KEY, deps.now());
        await setKv(deps.db, CN_PROGRESS_KEY, null);
        return { pages, done: false };
      }
      await setKv(deps.db, CN_CATALOG_KEY, { fetchedAt: deps.now(), items: progress.items } satisfies Stored);
      await setKv(deps.db, CN_PROGRESS_KEY, null);
      await setKv(deps.db, CN_FAILED_KEY, null);
      return { pages, done: true };
    }
  }
  await setKv(deps.db, CN_PROGRESS_KEY, progress);
  return { pages, done: false };
}

export interface CnLookup {
  titleOf(problemId: number, lang: "zh" | "en"): string | null;
  topicsZhOf(problemId: number): string[];
  topicName(zh: string, lang: "zh" | "en"): string;
}

export async function cnLookup(db: KernoDb): Promise<CnLookup> {
  const items = (await getKv<Stored>(db, CN_CATALOG_KEY))?.items ?? [];
  const byId = new Map(items.map((i) => [i.id, i]));
  const zhToEn = new Map<string, string>();
  for (const i of items) for (const t of i.tags) zhToEn.set(t.zh, t.en);
  return {
    titleOf: (id, lang) => { const i = byId.get(id); return i ? (lang === "zh" ? i.zh : i.en) : null; },
    topicsZhOf: (id) => byId.get(id)?.tags.map((t) => t.zh) ?? [],
    topicName: (zh, lang) => (lang === "en" ? (zhToEn.get(zh) ?? zh) : zh),
  };
}

/** 测试用 */
export function _resetCnInflight(): void { inflight = null; }

/** 显示用题名：LeetCode 题按语言从 cn 清单取；取不到用 fallback（卡片 title / 英文清单 title） */
export function displayTitle(l: CnLookup, problemId: number | null, lang: Lang, fallback: string): string {
  return (problemId !== null && l.titleOf(problemId, lang)) || fallback;
}
