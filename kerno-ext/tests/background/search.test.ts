import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { searchFor, SEARCH_LIMIT } from "../../src/background/search.js";
import { LC_KV } from "../../src/platforms/leetcode/keys.js";
import type { CatalogItem } from "../../src/platforms/leetcode/lcCatalog.js";
import { getKv, openDb, putLibrary, setKv, type KernoDb, type LibraryEntry } from "../../src/store/db.js";
import type { DailyPlan } from "../../src/practice/planToday.js";
import { cardIdFor } from "../../src/domain/paths.js";

// spec 2026-12-03-kerno-generic-ui §4：先本机所有卡，再接 LeetCode 本机题目清单，按 cardId 去重。零请求。

let db: KernoDb;
let n = 0;
let fetchCalls: string[];
beforeEach(async () => {
  db = await openDb(`kerno-search-${n++}`);
  // 搜索一个请求都不许发（记忆 never-risk-rate-limits）：fetch 一被调就记下并抛错
  fetchCalls = [];
  vi.stubGlobal("fetch", vi.fn(async (u: unknown) => {
    fetchCalls.push(String(u));
    throw new Error("搜索不许联网");
  }));
});
afterEach(() => {
  expect(fetchCalls).toEqual([]);
  vi.unstubAllGlobals();
});

const schedule = {
  method: "interval", state: "scheduled", stage: 1, dueAt: "2026-12-30", lastCompletedAt: null,
  timezone: "UTC", policyVersion: "p", projectionVersion: 1,
} as const;
const base = { path: "x", blobSha: "a", attrs: {}, tags: [], createdAt: null, updatedAt: null, lastCompletedAt: 1, schedule };
const lc = (problemId: number, slug: string, title: string, over: Partial<LibraryEntry> = {}): LibraryEntry => ({
  ...base, kind: "leetcode", lc: { problemId, slug }, cardId: cardIdFor(problemId, slug), title,
  source: { url: `https://leetcode.com/problems/${slug}/`, platform: "leetcode" }, attrs: { 难度: ["Easy"] }, ...over,
});
const web = (cardId: string, title: string, url: string, over: Partial<LibraryEntry> = {}): LibraryEntry => ({
  ...base, kind: "web", cardId, title, source: { url, platform: "web" }, ...over,
});
const note = (cardId: string, title: string, over: Partial<LibraryEntry> = {}): LibraryEntry => ({
  ...base, kind: "note", cardId, title, ...over,
});
const catalog: CatalogItem[] = [
  { id: 1, slug: "two-sum", title: "Two Sum", difficulty: "Easy", paidOnly: false },
  { id: 3, slug: "longest-substring", title: "Longest Substring", difficulty: "Medium", paidOnly: false },
  { id: 70, slug: "climbing-stairs", title: "Climbing Stairs", difficulty: "Easy", paidOnly: false },
  { id: 1004, slug: "max-consecutive-ones-iii", title: "Max Consecutive Ones III", difficulty: "Medium", paidOnly: true },
];
const putCatalog = (items = catalog) => setKv(db, LC_KV.catalog, { fetchedAt: 1, items });

describe("searchFor：本机所有卡", () => {
  it("标题 / 标签 / 网址都搜，不分大小写；行上是卡的标题 + 来源", async () => {
    await putLibrary(db, [
      web("web-20261203-0900-dp", "如何理解动态规划中的「状态」？", "https://www.zhihu.com/question/39948290"),
      note("note-20261203-0900-stack", "单调栈：递增还是递减", { tags: ["DP-tricks"] }),
      lc(70, "climbing-stairs", "Climbing Stairs"),
    ]);
    const byTitle = await searchFor(db, "动态规划");
    expect(byTitle.results).toEqual([{
      cardId: "web-20261203-0900-dp", title: "如何理解动态规划中的「状态」？", source: "zhihu.com",
      difficulty: null, paidOnly: false, solved: true, inToday: false, href: "https://www.zhihu.com/question/39948290",
    }]);
    // 标签，大小写不同
    expect((await searchFor(db, "dp-TRICKS")).results.map((r) => [r.cardId, r.source, r.href])).toEqual([
      ["note-20261203-0900-stack", "笔记", null], // 笔记卡没网页：href null（面板在笔记页显示），不拼 leetcode.com
    ]);
    // 网址：贴一条带锚点 / utm 的链接也认（归一化和当前卡同一个函数）
    expect((await searchFor(db, "https://WWW.zhihu.com/question/39948290/?utm_source=x#a")).results.map((r) => r.cardId))
      .toEqual(["web-20261203-0900-dp"]);
    expect((await searchFor(db, "zhihu.com/question")).results.map((r) => r.cardId)).toEqual(["web-20261203-0900-dp"]);
    // LeetCode 卡：标题带题号（和今天的行一样），来源 LeetCode、带难度
    expect((await searchFor(db, "climb")).results[0]).toMatchObject({
      cardId: cardIdFor(70, "climbing-stairs"), title: "70. Climbing Stairs", source: "LeetCode", difficulty: "Easy",
      href: "https://leetcode.com/problems/climbing-stairs/",
    });
  });

  it("来源改名（journey.platformNames）照用", async () => {
    await putLibrary(db, [note("note-20261203-0900-a", "abc")]);
    await setKv(db, "journey", { platformNames: { note: "随手记" } });
    expect((await searchFor(db, "abc")).results[0]!.source).toBe("随手记");
  });

  it("标题开头的排在标题包含的前面，再是标签、网址", async () => {
    await putLibrary(db, [
      web("web-20261203-0900-u", "zzz", "https://x.com/graph"),
      note("note-20261203-0900-t", "yyy", { tags: ["graph"] }),
      note("note-20261203-0900-c", "a graph note"),
      note("note-20261203-0900-s", "Graph basics"),
    ]);
    expect((await searchFor(db, "graph")).results.map((r) => r.cardId)).toEqual([
      "note-20261203-0900-s", "note-20261203-0900-c", "note-20261203-0900-t", "web-20261203-0900-u",
    ]);
  });

  it("空查询：什么都不读，空结果", async () => {
    expect(await searchFor(db, "  ")).toEqual({ kind: "searchResults", q: "  ", results: [], note: null });
  });
});

describe("searchFor：LeetCode 题目清单接在后面", () => {
  it("清单里没卡的题 `{题号}. {题名}` + 难度；已有卡的题不重复（按 cardId 去重）", async () => {
    await putCatalog();
    await putLibrary(db, [lc(1, "two-sum", "Two Sum"), note("note-20261203-0900-s", "sum of notes")]);
    const r = await searchFor(db, "s");
    const ids = r.results.map((x) => x.cardId);
    expect(new Set(ids).size).toBe(ids.length);
    // 本机卡在前（标题开头的先），清单里没卡的接在后面
    expect(r.results.slice(0, 2).map((x) => x.solved)).toEqual([true, true]);
    expect(r.results.filter((x) => !x.solved).map((x) => [x.title, x.difficulty, x.source, x.href])).toEqual([
      ["3. Longest Substring", "Medium", null, "https://leetcode.com/problems/longest-substring/"],
      ["70. Climbing Stairs", "Easy", null, "https://leetcode.com/problems/climbing-stairs/"],
      ["1004. Max Consecutive Ones III", "Medium", null, "https://leetcode.com/problems/max-consecutive-ones-iii/"],
    ]);
    expect(r.results.find((x) => x.title.startsWith("1004"))!.paidOnly).toBe(true);
    expect(r.note).toBeNull();
  });

  it("cardId 用 lcCardIdOf 那一条：改过 slug 的题对上本机那张卡（画成卡，不另出一行新题）", async () => {
    await putCatalog();
    // 本机这张卡的文件夹还是老 slug
    await putLibrary(db, [lc(1004, "max-ones-old", "最大连续1的个数 III")]);
    const r = await searchFor(db, "1004");
    expect(r.results).toHaveLength(1);
    expect(r.results[0]).toMatchObject({ cardId: cardIdFor(1004, "max-ones-old"), solved: true, source: "LeetCode" });
  });

  it("敲题号：本机卡标题里没这个词，也从清单那条认出来，画成卡", async () => {
    await putCatalog();
    await putLibrary(db, [lc(70, "climbing-stairs", "爬楼梯")]);
    const r = await searchFor(db, "70");
    expect(r.results.map((x) => [x.cardId, x.title, x.solved])).toEqual([[cardIdFor(70, "climbing-stairs"), "70. 爬楼梯", true]]);
  });

  it("已在今天的标出来（本机卡和清单的题都按 cardId 比）", async () => {
    await putCatalog();
    await putLibrary(db, [lc(1, "two-sum", "Two Sum")]);
    await setKv(db, "dailyPlan", {
      schemaVersion: 1, planId: "p", revision: 1, versionRef: "v", date: "2026-12-03", timezone: "UTC",
      items: [
        { itemId: "a", cardId: cardIdFor(1, "two-sum"), kind: "review", status: "pending", creditedBy: null },
        { itemId: "b", cardId: cardIdFor(70, "climbing-stairs"), kind: "new", status: "pending", creditedBy: null },
      ],
    } satisfies DailyPlan);
    const r = await searchFor(db, "t");
    expect(r.results.filter((x) => x.inToday).map((x) => x.cardId).sort()).toEqual([cardIdFor(1, "two-sum"), cardIdFor(70, "climbing-stairs")].sort());
  });

  it("本机没有清单：不去拉（零请求），只搜本机卡，note 说一句", async () => {
    await putLibrary(db, [lc(1, "two-sum", "Two Sum")]);
    const r = await searchFor(db, "two");
    expect(r.results.map((x) => x.cardId)).toEqual([cardIdFor(1, "two-sum")]);
    expect(r.note).toBe("LeetCode 题目清单还不在本机，只搜了你的卡和题单");
    // 清单过期很久了 searchFor 也不拉：刷新是 index.ts 在后面按 ensureCatalog 的闸踢的（searchNoFetch 测）
    await setKv(db, LC_KV.catalog, { fetchedAt: 0, items: catalog });
    expect((await searchFor(db, "two")).note).toBeNull();
    expect(await getKv(db, LC_KV.catalogFailedAt)).toBeNull();
  });

  it("本机没有清单：退回题单里的题（零请求），note 照说", async () => {
    await putLibrary(db, [lc(1, "two-sum", "Two Sum")]);
    await setKv(db, "lists", [{ listId: "lists/a.md", title: "A", blobSha: "x", errors: [], items: [
      { line: 3, problemId: 70, slug: "climbing-stairs", label: "Climbing Stairs", difficulty: "Easy" },
      { line: 4, problemId: 1, slug: "two-sum", label: "Two Sum" },
    ] }]);
    const r = await searchFor(db, "climb");
    expect(r.results.map((x) => [x.cardId, x.title, x.solved, x.href])).toEqual([
      [cardIdFor(70, "climbing-stairs"), "70. Climbing Stairs", false, "https://leetcode.com/problems/climbing-stairs/"],
    ]);
    expect(r.note).not.toBeNull();
    // 题单里的题本机有卡：画成那张卡，不重复
    expect((await searchFor(db, "1")).results.map((x) => x.cardId)).toEqual([cardIdFor(1, "two-sum")]);
  });

  it(`最多 ${SEARCH_LIMIT} 条，本机卡占满了就不再接清单`, async () => {
    await putCatalog();
    await putLibrary(db, Array.from({ length: 25 }, (_, i) => note(`note-20261203-0900-${String(i).padStart(2, "0")}`, `Sum ${i}`)));
    const r = await searchFor(db, "sum");
    expect(r.results).toHaveLength(SEARCH_LIMIT);
    expect(r.results.every((x) => x.solved)).toBe(true);
  });
});
