import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { openDb, getKv, setKv, type KernoDb } from "../../src/store/db.js";
import { cnCatalogTick, cnLookup, CN_CATALOG_KEY, CN_FAILED_KEY, CN_PROGRESS_KEY, CN_MAX_PAGES, shouldTickCn, _resetCnInflight } from "../../src/background/cnCatalog.js";
import type { CnPage } from "../../src/platforms/leetcode/cnCatalog.js";

const NOW = 1_800_000_000;
const item = (id: number) => ({ id, slug: `p${id}`, en: `P${id}`, zh: `题${id}`, tags: [{ slug: "array", en: "Array", zh: "数组" }] });
// 共 n 页：每页 1 道，最后一页 hasMore=false
const pages = (n: number) => (skip: number): Promise<CnPage> => {
  const k = skip / 100;
  return Promise.resolve({ items: [item(k + 1)], total: n, hasMore: k + 1 < n });
};

let db: KernoDb;
beforeEach(async () => { _resetCnInflight(); db = await openDb(`cn-${Math.random()}`); });

const deps = (fetchPage: (skip: number) => Promise<CnPage>, log: string[], now = NOW) => ({
  db, now: () => now, sleep: async (ms: number) => { log.push(`sleep ${ms}`); },
  fetchPage: (skip: number) => { log.push(`page ${skip}`); return fetchPage(skip); },
});

describe("cnCatalogTick 的闸", () => {
  it("一次心跳最多 5 页，页间隔 3 秒；12 页分三次心跳拉完", async () => {
    const log: string[] = [];
    expect(await cnCatalogTick(deps(pages(12), log))).toEqual({ pages: 5, done: false });
    expect(log).toEqual(["page 0", "sleep 3000", "page 100", "sleep 3000", "page 200", "sleep 3000", "page 300", "sleep 3000", "page 400"]);
    await cnCatalogTick(deps(pages(12), log));
    expect(await cnCatalogTick(deps(pages(12), log))).toEqual({ pages: 2, done: true });
    expect(log.filter((l) => l.startsWith("page"))).toHaveLength(12);
  });

  it("拉完之后 7 天内零请求", async () => {
    const log: string[] = [];
    for (let i = 0; i < 3; i++) await cnCatalogTick(deps(pages(12), log));
    log.length = 0;
    expect(await cnCatalogTick(deps(pages(12), log, NOW + 6 * 86_400))).toEqual({ pages: 0, done: true });
    expect(log).toEqual([]);
  });

  it("出错就停 24 小时，不重试", async () => {
    const log: string[] = [];
    const boom = () => Promise.reject(new Error("HTTP 429"));
    expect(await cnCatalogTick(deps(boom, log))).toEqual({ pages: 0, done: false });
    expect(log).toEqual(["page 0"]);
    log.length = 0;
    await cnCatalogTick(deps(pages(12), log, NOW + 3600));
    expect(log).toEqual([]);
  });

  it("出错后过了 24 小时接着从断点拉", async () => {
    const log: string[] = [];
    await cnCatalogTick(deps(pages(12), log));
    await setKv(db, CN_FAILED_KEY, NOW);
    log.length = 0;
    await cnCatalogTick(deps(pages(12), log, NOW + 86_401));
    expect(log[0]).toBe("page 500");
  });

  it("第一页是空的：当失败，不存清单，停 24 小时", async () => {
    const log: string[] = [];
    const empty = () => Promise.resolve({ items: [], total: 0, hasMore: false });
    expect(await cnCatalogTick(deps(empty, log))).toEqual({ pages: 0, done: false });
    expect(await getKv(db, CN_CATALOG_KEY)).toBeNull();
    expect(await getKv(db, CN_FAILED_KEY)).toBe(NOW);
    log.length = 0;
    await cnCatalogTick(deps(pages(12), log, NOW + 3600));
    expect(log).toEqual([]);
  });

  it("拉完但不到 total 的 90%：不存，进度清零，停 24 小时", async () => {
    const log: string[] = [];
    // 每页 1 道，只有 2 页，却声称 total = 100
    const short = (skip: number): Promise<CnPage> =>
      Promise.resolve({ items: [item(skip / 100 + 1)], total: 100, hasMore: skip < 100 });
    expect(await cnCatalogTick(deps(short, log))).toEqual({ pages: 2, done: false });
    expect(await getKv(db, CN_CATALOG_KEY)).toBeNull();
    expect(await getKv(db, CN_PROGRESS_KEY)).toBeNull();
    expect(await getKv(db, CN_FAILED_KEY)).toBe(NOW);
  });
});

describe("防失控", () => {
  it("服务端总说 hasMore 且页重复：在上限内停下，24 小时内零请求", async () => {
    const log: string[] = [];
    const stuck = () => Promise.resolve({ items: [item(1)], total: 300, hasMore: true });
    for (let i = 0; i < 20; i++) await cnCatalogTick(deps(stuck, log));
    expect(log.filter((l) => l.startsWith("page")).length).toBeLessThanOrEqual(CN_MAX_PAGES);
    expect(await getKv(db, CN_FAILED_KEY)).toBe(NOW);
    expect(await getKv(db, CN_PROGRESS_KEY)).toBeNull();
    log.length = 0;
    await cnCatalogTick(deps(stuck, log, NOW + 3600));
    expect(log).toEqual([]);
  });

  it("中途出现空页：失败", async () => {
    const log: string[] = [];
    const f = (skip: number) => Promise.resolve(skip === 0 ? { items: [item(1)], total: 500, hasMore: true } : { items: [], total: 500, hasMore: true });
    expect(await cnCatalogTick(deps(f, log))).toEqual({ pages: 1, done: false });
    expect(await getKv(db, CN_FAILED_KEY)).toBe(NOW);
    expect(await getKv(db, CN_PROGRESS_KEY)).toBeNull();
  });

  it("每页拉完就存进度", async () => {
    const f = (skip: number) => skip < 200 ? pages(12)(skip) : Promise.reject(new Error("x"));
    await cnCatalogTick(deps(f, []));
    expect((await getKv<{ skip: number }>(db, CN_PROGRESS_KEY))?.skip).toBe(200);
  });
});

describe("shouldTickCn", () => {
  it("只有 alarm 且采集轮且 LeetCode 开着才动", () => {
    expect(shouldTickCn("alarm", true, true)).toBe(true);
    for (const r of ["panel", "startup", "online", "connect", "retry", "lcSubmissionObserved"]) expect(shouldTickCn(r, true, true)).toBe(false);
    expect(shouldTickCn("alarm", false, true)).toBe(false);
    expect(shouldTickCn("alarm", true, false)).toBe(false);
  });
});

describe("cnLookup", () => {
  it("按语言取题名；中文题型名翻英文；查不到原样", async () => {
    for (let i = 0; i < 3; i++) await cnCatalogTick(deps(pages(12), []));
    const l = await cnLookup(db);
    expect(l.titleOf(1, "zh")).toBe("题1");
    expect(l.titleOf(1, "en")).toBe("P1");
    expect(l.titleOf(999, "zh")).toBeNull();
    expect(l.topicsZhOf(1)).toEqual(["数组"]);
    expect(l.topicName("数组", "en")).toBe("Array");
    expect(l.topicName("图论", "en")).toBe("图论");
  });
});

describe("cnLookup 记忆", () => {
  it("连续两次只读一次 kv；新清单存入后马上反映", async () => {
    const { cnLookup, _resetCnLookupMemo } = await import("../../src/background/cnCatalog.js");
    _resetCnLookupMemo();
    await setKv(db, CN_CATALOG_KEY, { fetchedAt: NOW, items: [item(1)] });
    let reads = 0;
    const counted = { get: (...a: unknown[]) => { reads += 1; return (db.get as (...x: unknown[]) => unknown)(...a); } } as unknown as KernoDb;
    const a = await cnLookup(counted);
    const b = await cnLookup(counted);
    expect(a).toBe(b);
    expect(reads).toBe(1);
    expect(a.titleOf(1, "zh")).toBe("题1");
    expect(a.titleOf(2, "zh")).toBeNull();
    // 拉满一份新清单（1 页）
    const log: string[] = [];
    await cnCatalogTick({ ...deps(pages(1), log, NOW + 8 * 86_400) });
    const c = await cnLookup(counted);
    expect(c.titleOf(1, "zh")).toBe("题1");
    expect(c).not.toBe(a);
  });
});
