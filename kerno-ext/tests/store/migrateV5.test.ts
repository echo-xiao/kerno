import { openDB } from "idb";
import { describe, expect, it } from "vitest";
import { openDb } from "../../src/store/db.js";
import { libraryEntryV5 } from "../../src/store/migrateV5.js";

const schedule = { method: null, state: "waitingForFirstReview", stage: null, dueAt: null, lastCompletedAt: null, timezone: null, policyVersion: null, projectionVersion: 1 };

/** v4 形状的一条 LeetCode 索引条目（真机 2026-12-03 的样子） */
const lcOld = {
  cardId: "lc-0022-generate-parentheses",
  problemId: 22,
  platform: "leetcode",
  url: "https://leetcode.com/problems/generate-parentheses/",
  cardSha: null,
  path: "cards/lc-0022-generate-parentheses/meta.json",
  blobSha: "abc",
  slug: "generate-parentheses",
  title: "Generate Parentheses",
  difficulty: "Medium",
  techniques: ["回溯"],
  companies: ["Google"],
  lastAcceptedAt: 100,
  schedule,
  noteTags: ["易错"],
  groups: { 课程: ["6.006"] },
  createdAt: 50,
  updatedAt: 100,
};

const noteOld = {
  cardId: "web-abc",
  problemId: null,
  platform: "web",
  url: "https://example.com/post",
  cardSha: "s1",
  path: "cards/web-abc/meta.json",
  blobSha: "def",
  slug: "",
  title: "一篇文章",
  difficulty: null,
  techniques: null,
  companies: null,
  lastAcceptedAt: null,
  schedule,
  metaSchedule: schedule,
  noteTags: [],
  groups: { 难度: ["Hard"] },
  createdAt: 10,
  updatedAt: 20,
};

describe("libraryEntryV5（v4 索引条目 → attrs + lc）", () => {
  it("LeetCode 条目：题号 / slug 进 lc，难度 / 题型 / 公司 / 其余分组进 attrs，noteTags → tags", () => {
    expect(libraryEntryV5(lcOld)).toEqual({
      cardId: "lc-0022-generate-parentheses",
      kind: "leetcode",
      path: "cards/lc-0022-generate-parentheses/meta.json",
      blobSha: "abc",
      title: "Generate Parentheses",
      source: { url: "https://leetcode.com/problems/generate-parentheses/", platform: "leetcode" },
      lc: { problemId: 22, slug: "generate-parentheses" },
      attrs: { 难度: ["Medium"], 题型: ["回溯"], 公司: ["Google"], 课程: ["6.006"] },
      tags: ["易错"],
      schedule,
      createdAt: 50,
      updatedAt: 100,
      lastCompletedAt: 100,
      cardSha: null,
    });
  });

  it("companies / difficulty 是 null：attrs 里没有那个键（null = 没填过）", () => {
    const e = libraryEntryV5({ ...lcOld, companies: null, difficulty: null, techniques: null, groups: undefined });
    expect(e!.attrs).toEqual({});
    expect("公司" in e!.attrs).toBe(false);
    expect("难度" in e!.attrs).toBe(false);
  });

  it("[] 公司 = 问过、没有：保留空数组", () => {
    expect(libraryEntryV5({ ...lcOld, companies: [] })!.attrs["公司"]).toEqual([]);
  });

  it("笔记 / 网页条目：没有 lc，来源保留（kind 和 source）", () => {
    const e = libraryEntryV5(noteOld)!;
    expect(e.lc).toBeUndefined();
    expect("lc" in e).toBe(false);
    expect(e.kind).toBe("web");
    expect(e.source).toEqual({ url: "https://example.com/post", platform: "web" });
    expect(e.attrs).toEqual({ 难度: ["Hard"] });
    expect(e.metaSchedule).toEqual(schedule);
    expect(e.cardSha).toBe("s1");
    expect(e.blobSha).toBe("def");
  });

  it("更老的条目缺 platform / noteTags / groups / createdAt：按 problemId 推 kind，缺的给 null / []", () => {
    const { platform: _p, url: _u, noteTags: _n, groups: _g, createdAt: _c, updatedAt: _up, cardSha: _s, ...bare } = lcOld;
    const e = libraryEntryV5(bare)!;
    expect(e.kind).toBe("leetcode");
    expect(e.tags).toEqual([]);
    expect(e.createdAt).toBeNull();
    expect(e.updatedAt).toBeNull();
    expect(e.source).toBeUndefined();
    const n = libraryEntryV5({ cardId: "n-1", problemId: null, path: "cards/n-1/meta.json", blobSha: "x", slug: "", title: "t", difficulty: null, techniques: null, companies: null, lastAcceptedAt: null, schedule })!;
    expect(n.kind).toBe("note");
    expect(n.lc).toBeUndefined();
  });

  it("没有网址的旧条目：platform 记在 kind 里", () => {
    const e = libraryEntryV5({ ...noteOld, url: null, platform: "deepml" })!;
    expect(e.source).toBeUndefined();
    expect(e.kind).toBe("deepml");
  });

  it("已经是 v5 形状的原样返回；没有 cardId 的丢掉", () => {
    const v5 = libraryEntryV5(lcOld)!;
    expect(libraryEntryV5(v5 as unknown as Record<string, unknown>)).toEqual(v5);
    expect(libraryEntryV5({ problemId: 1 })).toBeNull();
  });
});

let n = 0;

/** 照 v4 的 schema 建库，塞两条旧 library、一条 outbox、一条 event */
async function v4(name: string): Promise<void> {
  const db = await openDB(name, 4, {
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
  await db.put("library", lcOld);
  await db.put("library", noteOld);
  await db.put("outbox", { opId: "op1", writerId: "w", status: "pending", attempts: 0, nextAttemptAt: null, lastError: null, createdAt: 1, seq: 1, ops: [{ kind: "recap", cardId: "lc-0022-generate-parentheses", problemId: 22, slug: "generate-parentheses", text: "x", baseText: null, images: [] }] });
  await db.put("events", { eventId: "e1", type: "ReviewCompleted", cardId: "lc-0022-generate-parentheses", problemId: 22, slug: "generate-parentheses", activityDay: "2026-12-01" });
  db.close();
}

describe("IndexedDB v4 → v5（library 原地换形）", () => {
  it("两条 library 换成新形状、blobSha 不变；outbox / event 原样", async () => {
    const name = `kerno-v5-${n++}`;
    await v4(name);
    const db = await openDb(name);
    expect(db.version).toBe(5);

    const lc = await db.get("library", "lc-0022-generate-parentheses");
    expect(lc).toEqual(libraryEntryV5(lcOld));
    expect(lc!.blobSha).toBe("abc");
    const note = await db.get("library", "web-abc");
    expect(note).toEqual(libraryEntryV5(noteOld));
    expect(note!.blobSha).toBe("def");
    expect(await db.getFromIndex("library", "byPath", "cards/web-abc/meta.json")).toMatchObject({ cardId: "web-abc" });

    expect(await db.get("outbox", "op1")).toEqual({ opId: "op1", writerId: "w", status: "pending", attempts: 0, nextAttemptAt: null, lastError: null, createdAt: 1, seq: 1, ops: [{ kind: "recap", cardId: "lc-0022-generate-parentheses", problemId: 22, slug: "generate-parentheses", text: "x", baseText: null, images: [] }] });
    expect(await db.get("events", "e1")).toEqual({ eventId: "e1", type: "ReviewCompleted", cardId: "lc-0022-generate-parentheses", problemId: 22, slug: "generate-parentheses", activityDay: "2026-12-01" });
    db.close();
  });

  it("全新安装直接到 v5，library 空", async () => {
    const db = await openDb(`kerno-v5-${n++}`);
    expect(db.version).toBe(5);
    expect(await db.getAll("library")).toEqual([]);
    db.close();
  });
});
