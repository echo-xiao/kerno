// tests/store/migrateV7.test.ts
//
// spec 2026-12-03-kerno-adapters-pipeline §7：LeetCode 的 kv 收到 `lc:` 前缀下。
// 本机、零网络、可重复跑；值原样搬（在途回溯接着翻，不从头、不当成补完）。
import { openDB } from "idb";
import { describe, expect, it } from "vitest";
import { getKv, openDb } from "../../src/store/db.js";
import { LC_KV_V7 } from "../../src/store/migrateV7.js";
import { LC_KV } from "../../src/platforms/leetcode/keys.js";
import { pageToTake, type BackfillState } from "../../src/platforms/leetcode/backfill.js";
import { backfillState } from "../../src/platforms/leetcode/history.js";
import { lcHost } from "../../src/background/sourceHost.js";
import type { RawSubmission } from "../../src/platforms/leetcode/cursor.js";

let n = 0;
const NOW = 1_764_700_000;

/** 用户真机上那种在途回溯：翻到一半、暂停过一次、退避翻倍过 */
const inFlight: BackfillState = {
  target: "all",
  cutoff: null,
  offset: 340,
  oldestSeen: NOW - 86_400 * 200,
  archived: 287,
  status: "running",
  pausedUntil: NOW - 60,
  backoff: 7200,
  lastError: "HTTP 429",
};

/** 旧键全套，值是真实形状 */
const OLD: Record<string, unknown> = {
  leetcodeEnabled: false,
  lcLastRunAt: NOW - 300,
  lastLoginState: "ok",
  firstRunDone: true,
  firstCapture: { total: 5, done: 5, finished: true },
  coverage: { schemaVersion: 1, account: "echo", newestSubmittedAt: NOW, oldestCoveredAt: NOW - 100, lastCaptureAt: NOW, incomplete: true, incompleteReason: "firstCaptureLookbackLimit" },
  slugMap: { "two-sum": 1, p7: 7 },
  historyBackfill: inFlight,
  lcCatalog: { fetchedAt: 1, items: [{ id: 3, slug: "longest-substring", title: "L", difficulty: "Medium", paidOnly: false }] },
  lcCatalogFailedAt: NOW - 50,
  lcSolvedCount: 414,
  lcTopicsDone: ["lc-0001-two-sum"],
  lcTopicsFailCount: 2,
  companyFailedAt: NOW - 70,
};

const NEW_OF: Record<string, string> = {
  leetcodeEnabled: "lc:enabled",
  lcLastRunAt: "lc:lastRunAt",
  lastLoginState: "lc:loginState",
  firstRunDone: "lc:firstRunDone",
  firstCapture: "lc:firstCapture",
  coverage: "lc:coverage",
  slugMap: "lc:slugMap",
  historyBackfill: "lc:historyBackfill",
  lcCatalog: "lc:catalog",
  lcCatalogFailedAt: "lc:catalogFailedAt",
  lcSolvedCount: "lc:solvedCount",
  lcTopicsDone: "lc:topicsDone",
  lcTopicsFailCount: "lc:topicsFailCount",
  companyFailedAt: "lc:companyFailedAt",
};

/** 现在的表结构（v4 起没变过），建在给定版本上 */
async function schemaAt(name: string, version: number) {
  return openDB(name, version, {
    upgrade(db) {
      const subs = db.createObjectStore("submissions", { keyPath: "submissionId" });
      subs.createIndex("byTime", "submittedAt");
      const events = db.createObjectStore("events", { keyPath: "eventId" });
      events.createIndex("byDay", "activityDay");
      db.createObjectStore("advances", { keyPath: "cardId" });
      db.createObjectStore("outbox", { keyPath: "opId" });
      db.createObjectStore("kv", { keyPath: "key" });
      const lib = db.createObjectStore("library", { keyPath: "cardId" });
      lib.createIndex("byPath", "path");
    },
  });
}

async function v6With(kv: Record<string, unknown>): Promise<string> {
  const name = `kerno-v7-${n++}`;
  const db6 = await schemaAt(name, 6);
  for (const [key, value] of Object.entries(kv)) await db6.put("kv", { key, value });
  db6.close();
  return name;
}

async function kvTable(name: string): Promise<Record<string, unknown>> {
  const db = await openDb(name);
  const rows = await db.getAll("kv");
  db.close();
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

describe("IndexedDB v6 → v7（LeetCode kv 收到 lc: 前缀下）", () => {
  it("键名表 = spec §7；新名和 keys.ts 里的一致", () => {
    expect(Object.fromEntries(LC_KV_V7)).toEqual(NEW_OF);
    expect(new Set(Object.values(LC_KV))).toEqual(new Set(Object.values(NEW_OF)));
  });

  it("旧键全套 → 新键值深相等、旧键删掉；不相干的键不碰", async () => {
    const name = await v6With({ ...OLD, captureEpochStartedAt: 123, schedules: { a: 1 }, importPending: true, lastProblem: "x" });
    const db = await openDb(name);
    expect(db.version).toBe(7);
    db.close();
    const kv = await kvTable(name);
    const expected: Record<string, unknown> = { captureEpochStartedAt: 123, schedules: { a: 1 }, importPending: true, lastProblem: "x" };
    for (const [old, value] of Object.entries(OLD)) expected[NEW_OF[old]!] = value;
    expect(kv).toEqual(expected);
  });

  it("可重复跑：迁完再跑一遍，结果一样", async () => {
    const name = await v6With(OLD);
    const once = await kvTable(name);
    // 版本号降不回去：直接在普通事务里再调一次那一步（它只碰 kv）
    const { upgradeKvV7 } = await import("../../src/store/migrateV7.js");
    const db = await openDb(name);
    const tx = db.transaction("kv", "readwrite");
    await upgradeKvV7(tx);
    await tx.done;
    db.close();
    expect(await kvTable(name)).toEqual(once);
  });

  it("新旧都在 → 删旧、新值不动", async () => {
    const name = await v6With({ slugMap: { old: 1 }, "lc:slugMap": { fresh: 2 }, historyBackfill: { ...inFlight, offset: 0 }, "lc:historyBackfill": inFlight });
    const kv = await kvTable(name);
    expect(kv).toEqual({ "lc:slugMap": { fresh: 2 }, "lc:historyBackfill": inFlight });
  });

  it("旧键不在 → 什么都不写（不凭空造 lc: 键）", async () => {
    const name = await v6With({ schedules: {} });
    expect(await kvTable(name)).toEqual({ schedules: {} });
  });

  it("值是 null / false / 0 的旧键也照搬（在 ≠ 真值）", async () => {
    const name = await v6With({ leetcodeEnabled: false, lcTopicsFailCount: 0, firstCapture: null });
    expect(await kvTable(name)).toEqual({ "lc:enabled": false, "lc:topicsFailCount": 0, "lc:firstCapture": null });
  });

  it("在途回溯：每个字段原样，backfillState 读到的和搬前一样，pageToTake 结果不变", async () => {
    const name = await v6With({ historyBackfill: inFlight });
    const db = await openDb(name);
    const after = await backfillState(lcHost(db));
    expect(after).toEqual(inFlight);
    expect(await getKv(db, "historyBackfill")).toBeNull();
    db.close();
    const page = [
      { id: "9", titleSlug: "a", timestamp: String(NOW - 10), statusDisplay: "Accepted", lang: "python3" },
      { id: "8", titleSlug: "b", timestamp: String(NOW - 20), statusDisplay: "Accepted", lang: "python3" },
    ] as unknown as RawSubmission[];
    const known = new Set(["8"]);
    expect(pageToTake(page, known, after.cutoff)).toEqual(pageToTake(page, known, inFlight.cutoff));
    expect(after.status).toBe("running");
    expect(after.offset).toBe(340);
  });
});

describe("从 v3 一路升到 v7：v6 之前的步骤先读旧名，v7 最后搬", () => {
  it("v4 那步用旧名 lcCatalog 换算计划里的新题；之后清单在 lc:catalog", async () => {
    const name = `kerno-v7-${n++}`;
    const db3 = await openDB(name, 3, {
      upgrade(db) {
        const subs = db.createObjectStore("submissions", { keyPath: "submissionId" });
        subs.createIndex("byTime", "submittedAt");
        const events = db.createObjectStore("events", { keyPath: "eventId" });
        events.createIndex("byDay", "activityDay");
        db.createObjectStore("advances", { keyPath: "problemId" });
        db.createObjectStore("outbox", { keyPath: "opId" });
        db.createObjectStore("kv", { keyPath: "key" });
        const lib = db.createObjectStore("library", { keyPath: "problemId" });
        lib.createIndex("byPath", "path");
      },
    });
    const catalog = { fetchedAt: 1, items: [{ id: 3, slug: "longest-substring" }] };
    await db3.put("kv", { key: "lcCatalog", value: catalog });
    await db3.put("kv", { key: "slugMap", value: { "two-sum": 1 } });
    await db3.put("kv", { key: "historyBackfill", value: inFlight });
    await db3.put("kv", { key: "dailyPlan", value: {
      planId: "plan-2026-12-02", revision: 1, date: "2026-12-02",
      items: [
        { itemId: "plan-2026-12-02:new:3", problemId: 3, kind: "new", status: "pending", creditedBy: null },
        { itemId: "plan-2026-12-02:new:1", problemId: 1, kind: "new", status: "pending", creditedBy: null },
      ],
      removed: [],
    } });
    // v5 那步：草稿按题号存，靠 slugMap（旧名）换 cardId
    await db3.put("kv", { key: "draft:1", value: { problemId: 1, slug: "two-sum", text: "一" } });
    db3.close();

    const db = await openDb(name);
    expect(db.version).toBe(7);
    const plan = await getKv<{ items: Array<{ cardId: string }> }>(db, "dailyPlan");
    expect(plan!.items.map((i) => i.cardId)).toEqual(["lc-0003-longest-substring", "lc-0001-two-sum"]);
    expect(await getKv(db, "draft:lc-0001-two-sum")).toMatchObject({ cardId: "lc-0001-two-sum", text: "一" });
    expect(await getKv(db, "lc:catalog")).toEqual(catalog);
    expect(await getKv(db, "lc:slugMap")).toEqual({ "two-sum": 1 });
    expect(await getKv(db, "lc:historyBackfill")).toEqual(inFlight);
    for (const k of ["lcCatalog", "slugMap", "historyBackfill"]) expect(await getKv(db, k)).toBeNull();
    db.close();
  });

  it("全新安装直接到 v7，kv 空", async () => {
    const db = await openDb(`kerno-v7-${n++}`);
    expect(db.version).toBe(7);
    expect(await db.getAll("kv")).toEqual([]);
    db.close();
  });
});
