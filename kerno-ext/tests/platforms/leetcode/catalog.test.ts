import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ensureCatalog as ensure,
  needsDifficultyCatalog as needs,
  _resetCatalogInflight,
} from "../../../src/platforms/leetcode/catalog.js";
import { BudgetExceeded } from "../../../src/platforms/host.js";
import { LC_KEY, LC_KV } from "../../../src/platforms/leetcode/keys.js";
import { lcHost } from "../../../src/background/sourceHost.js";
import type { ParsedCatalog } from "../../../src/platforms/leetcode/lcCatalog.js";
import { getKv, openDb, putLibrary, setKv, type KernoDb, type LibraryEntry } from "../../../src/store/db.js";
import type { CatalogItem } from "../../../src/platforms/leetcode/lcCatalog.js";
import { cardIdFor } from "../../../src/domain/paths.js";

let db: KernoDb;
let n = 0;
beforeEach(async () => {
  db = await openDb(`kerno-catalog-${n++}`);
  _resetCatalogInflight();
});

// 搬家前这两个吃 db（+ now）；现在吃 host。测试里包一层，断言一个字不改
const ensureCatalog = (d: KernoDb, now: () => number, f?: () => Promise<ParsedCatalog>) =>
  ensure(lcHost(d, { now }), f);
const needsDifficultyCatalog = (d: KernoDb) => needs(lcHost(d));

const DAY = 86_400;
const NOW = 1_800_000_000;
const items: CatalogItem[] = [
  { id: 1, slug: "two-sum", title: "Two Sum", difficulty: "Easy", paidOnly: false },
  { id: 1004, slug: "max-consecutive-ones-iii", title: "Max Consecutive Ones III", difficulty: "Medium", paidOnly: false },
];
const fetcher = () => vi.fn(async () => ({ items, solvedCount: 414 as number | null }));

describe("ensureCatalog（每 7 天最多一次，失败 24 小时不再试，单飞）", () => {
  it("没有 → 拉一次存下", async () => {
    const f = fetcher();
    expect(await ensureCatalog(db, () => NOW, f)).toHaveLength(2);
    expect(f).toHaveBeenCalledOnce();
    expect(await getKv(db, LC_KV.catalog)).toEqual({ fetchedAt: NOW, items });
    // 同一个请求带回来的「已做题数」存下，设置页「回溯」下面「已迁移 x / 总数 道」用
    expect(await getKv(db, "lc:solvedCount")).toBe(414);
  });

  it("这次没带回已做题数（null）→ 不把上次那个数盖成 null", async () => {
    await setKv(db, "lc:solvedCount", 400);
    await ensureCatalog(db, () => NOW, vi.fn(async () => ({ items, solvedCount: null })));
    expect(await getKv(db, "lc:solvedCount")).toBe(400);
  });

  it("7 天内 → 不拉，用本机那份；超过 7 天 → 再拉", async () => {
    await setKv(db, LC_KV.catalog, { fetchedAt: NOW - 6 * DAY, items });
    const f = fetcher();
    await ensureCatalog(db, () => NOW, f);
    expect(f).not.toHaveBeenCalled();
    await setKv(db, LC_KV.catalog, { fetchedAt: NOW - 8 * DAY, items });
    await ensureCatalog(db, () => NOW, f);
    expect(f).toHaveBeenCalledOnce();
  });

  it("失败 → 记下；24 小时内不再试，旧清单照用", async () => {
    await setKv(db, LC_KV.catalog, { fetchedAt: NOW - 8 * DAY, items });
    const bad = vi.fn(async () => { throw new Error("429"); });
    expect(await ensureCatalog(db, () => NOW, bad)).toEqual(items);
    expect(await ensureCatalog(db, () => NOW + 3600, bad)).toEqual(items);
    expect(bad).toHaveBeenCalledOnce();
    await ensureCatalog(db, () => NOW + DAY + 1, bad);
    expect(bad).toHaveBeenCalledTimes(2);
  });

  // 超预算是调度器的闸（platforms/host.ts）：要穿出去停掉这一轮，不能当成「拉失败」记下 24 小时不试
  it("BudgetExceeded → 原样抛出，不记 catalogFailedAt", async () => {
    const over = vi.fn(async (): Promise<ParsedCatalog> => { throw new BudgetExceeded("leetcode.catalog", 1); });
    await expect(ensureCatalog(db, () => NOW, over)).rejects.toBeInstanceOf(BudgetExceeded);
    expect(await getKv(db, LC_KV.catalogFailedAt)).toBeNull();
  });

  // Task 9：第二个调用读完「没有清单」、还没读到 failedAt 时，第一个那次拉完、单飞清掉了 ——
  // 它若照着手里那份旧判断再开一次，就是两次请求。单飞里重读一遍本机，新鲜 / 24 小时停就不拉
  it("单飞清掉之后才进来的那个：重读本机，清单已新鲜 → 不再拉第二次", async () => {
    const kv = new Map<string, unknown>();
    let releaseB!: () => void;
    const holdB = new Promise<void>((r) => (releaseB = r));
    let finishA!: (v: ParsedCatalog) => void;
    const first = new Promise<ParsedCatalog>((r) => (finishA = r));
    const f = vi.fn((): Promise<ParsedCatalog> => (f.mock.calls.length === 1 ? first : Promise.resolve({ items, solvedCount: null })));
    let held = false;
    const host = {
      now: () => NOW,
      kv: {
        get: async (k: string) => {
          // 第一个已经在拉（f 调过了）：第二个读 failedAt 时停住，等第一个拉完、单飞清掉
          if (k === LC_KEY.catalogFailedAt && f.mock.calls.length > 0 && !held) {
            held = true;
            await holdB;
          }
          return kv.get(k) ?? null;
        },
        put: async (k: string, v: unknown) => void kv.set(k, v),
      },
    } as unknown as Parameters<typeof ensure>[0];
    const a = ensure(host, f);
    await vi.waitFor(() => expect(f).toHaveBeenCalledOnce());
    const b = ensure(host, f);
    await vi.waitFor(() => expect(held).toBe(true));
    finishA({ items, solvedCount: null });
    expect(await a).toEqual(items);
    releaseB();
    expect(await b).toEqual(items);
    expect(f).toHaveBeenCalledOnce();
  });

  it("单飞里重读：别处刚记下失败（24 小时停）→ 不拉，回旧清单", async () => {
    const kv = new Map<string, unknown>([[LC_KEY.catalog, { fetchedAt: NOW - 8 * DAY, items }]]);
    const host = {
      now: () => NOW,
      kv: {
        get: async (k: string) => {
          const v = kv.get(k) ?? null;
          // 外面那次读完 failedAt（null）之后，别的路径记下了失败
          if (k === LC_KEY.catalogFailedAt) kv.set(k, NOW - 60);
          return v;
        },
        put: async (k: string, v: unknown) => void kv.set(k, v),
      },
    } as unknown as Parameters<typeof ensure>[0];
    const f = fetcher();
    expect(await ensure(host, f)).toEqual(items);
    expect(f).not.toHaveBeenCalled();
  });

  it("没有清单又拉失败 → null", async () => {
    expect(await ensureCatalog(db, () => NOW, vi.fn(async () => { throw new Error("x"); }))).toBeNull();
  });

  it("同时来两次 → 只发一个请求", async () => {
    const f = fetcher();
    await Promise.all([ensureCatalog(db, () => NOW, f), ensureCatalog(db, () => NOW, f)]);
    expect(f).toHaveBeenCalledOnce();
  });
});

const lib = (problemId: number, slug: string, title: string): LibraryEntry => ({
  kind: "leetcode", lc: { problemId, slug }, cardId: cardIdFor(problemId, slug), path: `problems/${problemId}/meta.json`, blobSha: "a", title,
  attrs: { 难度: ["Easy"] }, tags: [], createdAt: null, updatedAt: null, lastCompletedAt: 1,
  schedule: { method: "interval", state: "scheduled", stage: 1, dueAt: "2026-12-30", lastCompletedAt: null,
    timezone: "UTC", policyVersion: "p", projectionVersion: 1 },
});

describe("needsDifficultyCatalog（心跳里补难度用：只看本机，零请求）", () => {
  it("有卡缺难度、本机没清单 → 要拉", async () => {
    await putLibrary(db, [{ ...lib(1004, "max-consecutive-ones-iii", "1004. 最大连续1的个数 III"), attrs: {} }]);
    expect(await needsDifficultyCatalog(db)).toBe(true);
  });
  it("清单已在本机 → 不拉（刷新交给 ensureCatalog 的 7 天规则）", async () => {
    await putLibrary(db, [{ ...lib(1004, "max-consecutive-ones-iii", "1004. 最大连续1的个数 III"), attrs: {} }]);
    await setKv(db, LC_KV.catalog, { fetchedAt: NOW, items });
    expect(await needsDifficultyCatalog(db)).toBe(false);
  });
  it("没有缺难度的卡 → 不拉", async () => {
    await putLibrary(db, [lib(1, "two-sum", "1. 两数之和")]);
    expect(await needsDifficultyCatalog(db)).toBe(false);
  });
});
