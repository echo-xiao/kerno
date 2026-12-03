import { openDB } from "idb";
import { describe, expect, it } from "vitest";
import { openDb } from "../../src/store/db.js";
import { kvKeyV5, libraryEntryV5, scopeV5 } from "../../src/store/migrateV5.js";
import { UNSCHEDULED } from "../../src/domain/types.js";
import { ANY_SCOPE } from "../../src/practice/candidates.js";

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
  // 坏行：schedule 是 null、groups 是字符串 —— 照样换形，schedule 回退成 UNSCHEDULED
  await db.put("library", { ...noteOld, cardId: "n-bad", path: "cards/n-bad/meta.json", schedule: null, metaSchedule: undefined, groups: "课程" });
  // 换不了的行（cardId 是空串）：删掉，下次同步按 blob SHA 补回来
  await db.put("library", { cardId: "", problemId: 7, blobSha: "zzz" });
  await db.put("kv", { key: "scope", value: { companies: [], techniques: ["题型/回溯"], lists: ["lists/a.md"], difficulties: ["Hard"], time: { kind: "recentDays", days: 7 }, v: 3 } });
  await db.put("kv", { key: "round", value: { number: 2, scope: { companies: [], techniques: ["题型/回溯"], lists: [], difficulties: [], time: { kind: "all" }, v: 3 } } });
  // 编辑器 / 草稿 / 题解缓存还是按题号存的（spec core-generic §5）
  await db.put("kv", { key: "slugMap", value: { "two-sum": 1 } });
  await db.put("kv", { key: "draft:22", value: { problemId: 22, slug: "generate-parentheses", text: "写了一半", baseText: null, baseSha: null, pendingImages: [], updatedAt: 5 } });
  await db.put("kv", { key: "recap:22", value: { problemId: 22, slug: "generate-parentheses", recap: "# 22", recapSha: "s22", readAt: 6 } });
  await db.put("kv", { key: "draft:1", value: { problemId: 1, slug: "two-sum", text: "一", baseText: null, baseSha: null, pendingImages: [], updatedAt: 7 } });
  await db.put("kv", { key: "draft:99999", value: { problemId: 99999, text: "换不出来" } });
  await db.put("kv", { key: "editing", value: { problemId: 22 } });
  await db.put("outbox", { opId: "op1", writerId: "w", status: "pending", attempts: 0, nextAttemptAt: null, lastError: null, createdAt: 1, seq: 1, ops: [{ kind: "recap", cardId: "lc-0022-generate-parentheses", problemId: 22, slug: "generate-parentheses", text: "x", baseText: null, images: [] }] });
  await db.put("events", { eventId: "e1", type: "ReviewCompleted", cardId: "lc-0022-generate-parentheses", problemId: 22, slug: "generate-parentheses", activityDay: "2026-12-01" });
  db.close();
}

describe("IndexedDB v4 → v5（library 原地换形）", () => {
  it("两条 library 换成新形状、blobSha 不变；outbox / event 原样", async () => {
    const name = `kerno-v5-${n++}`;
    await v4(name);
    const db = await openDb(name);
    expect(db.version).toBe(7);

    const lc = await db.get("library", "lc-0022-generate-parentheses");
    expect(lc).toEqual(libraryEntryV5(lcOld));
    expect(lc!.blobSha).toBe("abc");
    const note = await db.get("library", "web-abc");
    expect(note).toEqual(libraryEntryV5(noteOld));
    expect(note!.blobSha).toBe("def");
    expect(await db.getFromIndex("library", "byPath", "cards/web-abc/meta.json")).toMatchObject({ cardId: "web-abc" });

    expect(await db.get("outbox", "op1")).toEqual({ opId: "op1", writerId: "w", status: "pending", attempts: 0, nextAttemptAt: null, lastError: null, createdAt: 1, seq: 1, ops: [{ kind: "recap", cardId: "lc-0022-generate-parentheses", problemId: 22, slug: "generate-parentheses", text: "x", baseText: null, images: [] }] });
    expect(await db.get("events", "e1")).toEqual({ eventId: "e1", type: "ReviewCompleted", cardId: "lc-0022-generate-parentheses", problemId: 22, slug: "generate-parentheses", activityDay: "2026-12-01" });

    const bad = await db.get("library", "n-bad");
    expect(bad).toMatchObject({ cardId: "n-bad", attrs: {}, schedule: UNSCHEDULED });
    expect(await db.get("library", "")).toBeUndefined();
    expect((await db.getAll("library")).map((e) => e.cardId).sort()).toEqual(["lc-0022-generate-parentheses", "n-bad", "web-abc"]);

    // kv scope 换成 v5；round 里存的那份也换（不然轮次会以为「范围改过了」）
    expect((await db.get("kv", "scope"))!.value).toEqual({ attrs: { 难度: ["Hard"] }, tags: ["题型/回溯"], lists: ["lists/a.md"], time: { kind: "recentDays", days: 7 }, v: 5 });
    expect((await db.get("kv", "round"))!.value).toEqual({ number: 2, scope: { attrs: {}, tags: ["题型/回溯"], lists: [], time: { kind: "all" }, v: 5 } });

    // 草稿 / 题解缓存换成按 cardId 的键（题库里有的按题库，没有的按 slugMap）；换不出来的丢掉
    expect((await db.get("kv", "draft:lc-0022-generate-parentheses"))!.value).toEqual({ cardId: "lc-0022-generate-parentheses", text: "写了一半", baseText: null, baseSha: null, pendingImages: [], updatedAt: 5 });
    expect((await db.get("kv", "recap:lc-0022-generate-parentheses"))!.value).toEqual({ cardId: "lc-0022-generate-parentheses", recap: "# 22", recapSha: "s22", readAt: 6 });
    expect((await db.get("kv", "draft:lc-0001-two-sum"))!.value).toMatchObject({ cardId: "lc-0001-two-sum", text: "一" });
    expect(await db.get("kv", "draft:22")).toBeUndefined();
    expect(await db.get("kv", "recap:22")).toBeUndefined();
    expect(await db.get("kv", "draft:1")).toBeUndefined();
    expect(await db.get("kv", "draft:99999")).toBeUndefined();
    expect((await db.get("kv", "editing"))!.value).toEqual({ cardId: "lc-0022-generate-parentheses" });
    // 别的 kv v5 那步不碰；v7 那步把它搬到 lc: 前缀下（migrateV7.test 测）
    expect((await db.get("kv", "lc:slugMap"))!.value).toEqual({ "two-sum": 1 });
    db.close();
  });

  it("editing 的题号换不出来 → 清掉（等于关掉编辑器），升级不抛", async () => {
    const name = `kerno-v5-${n++}`;
    const db4 = await openDB(name, 4, { upgrade(db) { db.createObjectStore("kv", { keyPath: "key" }); db.createObjectStore("library", { keyPath: "cardId" }).createIndex("byPath", "path"); for (const s of ["submissions", "events", "advances", "outbox"]) db.createObjectStore(s, { keyPath: s === "submissions" ? "submissionId" : s === "events" ? "eventId" : s === "advances" ? "cardId" : "opId" }); } });
    await db4.put("kv", { key: "editing", value: { problemId: 4242 } });
    await db4.put("kv", { key: "recap:7", value: null });
    db4.close();
    const db = await openDb(name);
    expect(await db.get("kv", "editing")).toBeUndefined();
    expect(await db.get("kv", "recap:7")).toBeUndefined();
    db.close();
  });

  it("kv scope 是垃圾：升级不抛，换成不限；没有 round 就不凭空写", async () => {
    const name = `kerno-v5-${n++}`;
    const db4 = await openDB(name, 4, { upgrade(db) { db.createObjectStore("kv", { keyPath: "key" }); db.createObjectStore("library", { keyPath: "cardId" }).createIndex("byPath", "path"); for (const s of ["submissions", "events", "advances", "outbox"]) db.createObjectStore(s, { keyPath: s === "submissions" ? "submissionId" : s === "events" ? "eventId" : s === "advances" ? "cardId" : "opId" }); } });
    await db4.put("kv", { key: "scope", value: "垃圾" });
    db4.close();
    const db = await openDb(name);
    expect((await db.get("kv", "scope"))!.value).toEqual(ANY_SCOPE);
    expect(await db.get("kv", "round")).toBeUndefined();
    db.close();
  });

  it("全新安装直接到最新版（v7），library 空", async () => {
    const db = await openDb(`kerno-v5-${n++}`);
    expect(db.version).toBe(7);
    expect(await db.getAll("library")).toEqual([]);
    db.close();
  });
});

const STORES = ["submissions", "events", "advances", "outbox", "kv", "library"] as const;

/** 和现在一样的 schema（v4 / v5 没有改过表结构），建在给定版本上 —— 模拟跑过半截 v5 步骤的中间版本 */
async function sameSchemaAt(name: string, version: number) {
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

describe("IndexedDB v5 → v6（中间版本只跑过 library 那一步）", () => {
  it("library 已换形、kv 还是旧的：scope / round / draft / recap / editing 照样换掉", async () => {
    const name = `kerno-v6-${n++}`;
    const db5 = await sameSchemaAt(name, 5);
    const lc = libraryEntryV5(lcOld)!;
    await db5.put("library", lc);
    await db5.put("kv", { key: "scope", value: { companies: ["Meta"], techniques: ["题型/回溯"], lists: [], difficulties: ["Hard"], time: { kind: "all" }, v: 3 } });
    await db5.put("kv", { key: "round", value: { number: 3, scope: { companies: [], techniques: ["题型/回溯"], lists: [], difficulties: [], time: { kind: "all" }, v: 3 } } });
    await db5.put("kv", { key: "slugMap", value: { "two-sum": 1 } });
    await db5.put("kv", { key: "draft:22", value: { problemId: 22, slug: "generate-parentheses", text: "写了一半", baseText: null, baseSha: null, pendingImages: [], updatedAt: 5 } });
    await db5.put("kv", { key: "recap:22", value: { problemId: 22, slug: "generate-parentheses", recap: "# 22", recapSha: "s22", readAt: 6 } });
    await db5.put("kv", { key: "draft:1", value: { problemId: 1, text: "一", baseText: null, baseSha: null, pendingImages: [], updatedAt: 7 } });
    await db5.put("kv", { key: "editing", value: { problemId: 22 } });
    db5.close();

    const db = await openDb(name);
    expect(db.version).toBe(7);
    expect(await db.get("library", lc.cardId)).toEqual(lc);
    expect((await db.get("kv", "scope"))!.value).toEqual({ attrs: { 公司: ["Meta"], 难度: ["Hard"] }, tags: ["题型/回溯"], lists: [], time: { kind: "all" }, v: 5 });
    expect((await db.get("kv", "round"))!.value).toEqual({ number: 3, scope: { attrs: {}, tags: ["题型/回溯"], lists: [], time: { kind: "all" }, v: 5 } });
    expect((await db.get("kv", "draft:lc-0022-generate-parentheses"))!.value).toEqual({ cardId: "lc-0022-generate-parentheses", text: "写了一半", baseText: null, baseSha: null, pendingImages: [], updatedAt: 5 });
    expect((await db.get("kv", "recap:lc-0022-generate-parentheses"))!.value).toEqual({ cardId: "lc-0022-generate-parentheses", recap: "# 22", recapSha: "s22", readAt: 6 });
    expect((await db.get("kv", "draft:lc-0001-two-sum"))!.value).toMatchObject({ cardId: "lc-0001-two-sum", text: "一" });
    for (const k of ["draft:22", "recap:22", "draft:1"]) expect(await db.get("kv", k)).toBeUndefined();
    expect((await db.get("kv", "editing"))!.value).toEqual({ cardId: "lc-0022-generate-parentheses" });
    expect((await db.get("kv", "lc:slugMap"))!.value).toEqual({ "two-sum": 1 });
    db.close();
  });

  it("全部已经是新形状：升级前后每张表逐条一致", async () => {
    const name = `kerno-v6-${n++}`;
    const db5 = await sameSchemaAt(name, 5);
    await db5.put("library", libraryEntryV5(lcOld)!);
    await db5.put("library", libraryEntryV5(noteOld)!);
    // 文件夹名恰好全是数字的笔记卡：它的 draft:123 已经是按 cardId 的键，不能当题号再换一次
    await db5.put("library", { ...libraryEntryV5(noteOld)!, cardId: "123", path: "cards/123/meta.json", blobSha: "n123" });
    await db5.put("kv", { key: "scope", value: { attrs: { 公司: ["Meta"], 课程: ["6.006"] }, tags: ["易错"], lists: ["lists/a.md"], time: { kind: "recentDays", days: 7 }, v: 5 } });
    await db5.put("kv", { key: "round", value: { number: 2, scope: { attrs: {}, tags: [], lists: [], time: { kind: "all" }, v: 5 } } });
    await db5.put("kv", { key: "lc:slugMap", value: { "two-sum": 1 } });
    await db5.put("kv", { key: "draft:lc-0022-generate-parentheses", value: { cardId: "lc-0022-generate-parentheses", text: "写了一半", baseText: null, baseSha: null, pendingImages: [], updatedAt: 5 } });
    await db5.put("kv", { key: "recap:lc-0022-generate-parentheses", value: { cardId: "lc-0022-generate-parentheses", recap: "# 22", recapSha: "s22", readAt: 6 } });
    await db5.put("kv", { key: "draft:123", value: { cardId: "123", text: "笔记草稿", baseText: null, baseSha: null, pendingImages: [], updatedAt: 8 } });
    await db5.put("kv", { key: "recap:123", value: { cardId: "123", recap: "# n", recapSha: "s123", readAt: 9 } });
    await db5.put("kv", { key: "editing", value: { cardId: "lc-0022-generate-parentheses" } });
    await db5.put("outbox", { opId: "op1", writerId: "w", status: "pending", attempts: 0, nextAttemptAt: null, lastError: null, createdAt: 1, seq: 1, ops: [] });
    await db5.put("events", { eventId: "e1", type: "ReviewCompleted", cardId: "lc-0022-generate-parentheses", activityDay: "2026-12-01" });
    await db5.put("advances", { cardId: "lc-0022-generate-parentheses", day: "2026-12-01" });
    await db5.put("submissions", { submissionId: "s1", submittedAt: 1 });
    const before: Record<string, unknown[]> = {};
    for (const s of STORES) before[s] = await db5.getAll(s);
    db5.close();

    const db = await openDb(name);
    expect(db.version).toBe(7);
    for (const s of STORES) expect(await db.getAll(s), s).toEqual(before[s]);
    db.close();
  });
});

describe("kvKeyV5（草稿 / 题解缓存的键，纯函数）", () => {
  const f = (id: number) => (id === 22 ? "lc-0022-generate-parentheses" : null);
  it("draft:<题号> / recap:<题号> → 按 cardId", () => {
    expect(kvKeyV5("draft:22", f)).toBe("draft:lc-0022-generate-parentheses");
    expect(kvKeyV5("recap:22", f)).toBe("recap:lc-0022-generate-parentheses");
  });
  it("已经是新键、或者不是题号键：原样", () => {
    expect(kvKeyV5("draft:lc-0022-x", f)).toBe("draft:lc-0022-x");
    expect(kvKeyV5("scope", f)).toBe("scope");
  });
  it("换不出来 → null", () => {
    expect(kvKeyV5("draft:99999", f)).toBeNull();
  });
});

describe("scopeV5（kv scope 换形，纯函数）", () => {
  it("v3：companies → attrs.公司，difficulties → attrs.难度，techniques → tags；空数组的属性不放进 attrs", () => {
    expect(scopeV5({ companies: ["Meta"], techniques: ["题型/回溯"], lists: ["lists/a.md"], difficulties: ["Easy"], time: { kind: "all" }, v: 3 })).toEqual({
      attrs: { 公司: ["Meta"], 难度: ["Easy"] },
      tags: ["题型/回溯"],
      lists: ["lists/a.md"],
      time: { kind: "all" },
      v: 5,
    });
    expect(scopeV5({ companies: [], techniques: [], lists: [], difficulties: [], time: { kind: "all" }, v: 3 }).attrs).toEqual({});
    expect(scopeV5({ companies: [], techniques: [], lists: [], time: { kind: "all" }, v: 3 }).attrs).toEqual({});
  });

  it("没有 v 的更旧版：先按 currentScope 的老规则换成分层标签", () => {
    expect(scopeV5({ companies: ["Meta"], techniques: ["回溯"], lists: [], time: { kind: "recentDays", days: 7 } })).toEqual({
      attrs: {},
      tags: ["题型/回溯", "公司/Meta"],
      lists: [],
      time: { kind: "recentDays", days: 7 },
      v: 5,
    });
  });

  it("已经是 v5：原样（去掉空数组的属性）", () => {
    const v5 = { attrs: { 课程: ["6.006"], 公司: [] }, tags: ["易错"], lists: [], time: { kind: "all" }, v: 5 };
    expect(scopeV5(v5)).toEqual({ ...v5, attrs: { 课程: ["6.006"] } });
  });

  it("垃圾不抛，回退成不限", () => {
    for (const junk of [null, undefined, 3, "x", [], { v: 3, techniques: "x" }, { attrs: "x", v: 5 }]) {
      expect(() => scopeV5(junk)).not.toThrow();
    }
    expect(scopeV5(null)).toEqual(ANY_SCOPE);
    // 回的是新数组：改它不动 ANY_SCOPE
    const fresh = scopeV5(null);
    fresh.tags.push("x");
    fresh.lists.push("y");
    expect(ANY_SCOPE.tags).toEqual([]);
    expect(ANY_SCOPE.lists).toEqual([]);
    expect(scopeV5({ v: 3, techniques: "x", time: { kind: "recentDays", days: -1 } })).toEqual(ANY_SCOPE);
  });
});
