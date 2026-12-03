import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ensureCatalog as ensure,
  needsDifficultyCatalog as needs,
  _resetCatalogInflight,
} from "../../../src/platforms/leetcode/catalog.js";
import { BudgetExceeded } from "../../../src/platforms/host.js";
import { LC_KV } from "../../../src/platforms/leetcode/keys.js";
import { lcHost } from "../../../src/background/sourceHost.js";
// searchFor 是 background 那层壳（配界面提示）：搜本身在 platforms/leetcode/catalog.ts 的 searchCatalog
import { searchFor } from "../../../src/background/search.js";
import type { ParsedCatalog } from "../../../src/platforms/leetcode/lcCatalog.js";
import { getKv, openDb, putLibrary, setKv, type KernoDb, type LibraryEntry } from "../../../src/store/db.js";
import type { CatalogItem } from "../../../src/platforms/leetcode/lcCatalog.js";
import type { DailyPlan } from "../../../src/practice/planToday.js";
import { cardIdFor } from "../../../src/domain/paths.js";

let db: KernoDb;
let n = 0;
beforeEach(async () => {
  db = await openDb(`kerno-catalog-${n++}`);
  _resetCatalogInflight();
});

// 搬家前这两个吃 db（+ now）；现在吃 host。测试里包一层，断言一个字不改
const ensureCatalog = (d: KernoDb, now: () => number, f?: () => Promise<ParsedCatalog>, offline?: boolean) =>
  ensure(lcHost(d, { now }), f, offline);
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

describe("searchFor", () => {
  it("有清单：从清单搜，带 solved / inToday", async () => {
    await putLibrary(db, [lib(1, "two-sum", "1. 两数之和")]);
    await setKv(db, "dailyPlan", {
      schemaVersion: 1, planId: "plan-x", revision: 1, versionRef: "v", date: "2026-12-02", timezone: "UTC",
      items: [{ itemId: "a", cardId: cardIdFor(1, "two-sum"), kind: "review", status: "pending", creditedBy: null }],
    } satisfies DailyPlan);
    const r = await searchFor(db, "1", () => NOW, fetcher());
    expect(r.source).toBe("catalog");
    expect(r.results[0]).toMatchObject({ id: 1, solved: true, inToday: true });
    expect(r.results[1]).toMatchObject({ id: 1004, solved: false, inToday: false });
  });

  it("没有清单 → 退回本机题库，note 说清楚", async () => {
    await putLibrary(db, [lib(1, "two-sum", "1. 两数之和")]);
    const r = await searchFor(db, "two", () => NOW, vi.fn(async () => { throw new Error("x"); }));
    expect(r.source).toBe("local");
    expect(r.note).toContain("只搜了本机");
    expect(r.results.map((x) => x.id)).toEqual([1]);
  });
});

describe("LeetCode 关着（offline）", () => {
  it("不发请求：有存的就用存的，没有就 null", async () => {
    const f = vi.fn(async () => ({ items: [], solvedCount: null }));
    expect(await ensureCatalog(db, () => NOW, f, true)).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });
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
