import { describe, expect, it } from "vitest";
import {
  currentScope,
  dropUnusedScopeTags,
  listMembersFor,
  mainListIdOf,
  mainListItems,
  scopeView,
} from "../../src/background/scope.js";
import { ANY_SCOPE } from "../../src/practice/candidates.js";
import { getKv, openDb, putLibrary, setKv, type LibraryEntry } from "../../src/store/db.js";
import type { StoredList } from "../../src/background/library.js";
import { cardIdFor } from "../../src/domain/paths.js";

const fresh = () => openDb(`kerno-scope-${Math.random()}`);
const co = (e: LibraryEntry, companies: string[]): LibraryEntry => ({ ...e, attrs: { ...e.attrs, 公司: companies } });

const entry = (problemId: number, techniques: string[] | null): LibraryEntry => ({
  kind: "leetcode",
  lc: { problemId, slug: `p${problemId}` },
  cardId: cardIdFor(problemId, `p${problemId}`),
  path: `problems/${problemId}-x/meta.json`,
  blobSha: "a",
  title: `题 ${problemId}`,
  attrs: { 难度: ["Easy"], ...(techniques ? { 题型: techniques } : {}) },
  tags: [],
  createdAt: null,
  updatedAt: null,
  lastCompletedAt: 100,
  schedule: {
    method: null,
    state: "waitingForFirstReview",
    stage: null,
    dueAt: null,
    lastCompletedAt: null,
    timezone: null,
    policyVersion: null,
    projectionVersion: 1,
  },
});

const list = (listId: string, title: string, ids: number[], errors: StoredList["errors"] = []): StoredList => ({
  listId,
  title,
  blobSha: "s",
  // 题单链接里带 slug —— 题库里没有的题也换算得出 cardId
  items: ids.map((problemId, i) => ({ problemId, line: i + 3, slug: `p${problemId}` })),
  errors,
});

describe("范围的本地取数", () => {
  it("kv 里没有 scope 时就是不限", async () => {
    expect(await currentScope(await fresh())).toEqual(ANY_SCOPE);
  });

  it("选中题单的成员取并集（同组 OR）", async () => {
    const db = await fresh();
    await setKv(db, "lists", [list("lists/a.md", "A", [1]), list("lists/b.md", "B", [2])]);
    const members = await listMembersFor(db, { ...ANY_SCOPE, lists: ["lists/a.md", "lists/b.md"] });
    expect([...(members ?? [])].sort()).toEqual(["lc-0001-p1", "lc-0002-p2"]);
  });

  it("换算不出 cardId 的行（没 slug、题库 / 题目清单 / slugMap 都没有）跳过", async () => {
    const db = await fresh();
    const a = list("lists/a.md", "A", [1]);
    await setKv(db, "lists", [{ ...a, items: [...a.items, { problemId: 77, line: 9 }] }]);
    const members = await listMembersFor(db, { ...ANY_SCOPE, lists: ["lists/a.md"] });
    expect([...(members ?? [])]).toEqual(["lc-0001-p1"]);
  });

  it("没选题单时成员集是 null（不限），不是空集合（谁都不匹配）", async () => {
    expect(await listMembersFor(await fresh(), ANY_SCOPE)).toBe(null);
  });

  it("选中的题单在本地找不到时，成员集是空的 —— 不悄悄变成「不限」", async () => {
    const db = await fresh();
    await setKv(db, "lists", [list("lists/a.md", "A", [1])]);
    const members = await listMembersFor(db, { ...ANY_SCOPE, lists: ["lists/gone.md"] });
    expect(members).not.toBe(null);
    expect([...(members ?? [])]).toEqual([]);
  });

  it("主线题单给出按题单顺序的题号，不按题号大小", async () => {
    const db = await fresh();
    await setKv(db, "lists", [list("lists/a.md", "A", [9, 4])]);
    await setKv(db, "mainListId", "lists/a.md");
    expect(await mainListItems(db)).toEqual(["lc-0009-p9", "lc-0004-p4"]);
  });

  it("主线题单被删掉后给空数组，不抛", async () => {
    const db = await fresh();
    await setKv(db, "mainListId", "lists/gone.md");
    expect(await mainListItems(db)).toEqual([]);
  });
});

describe("ScopeView", () => {
  it("标签候选来自索引里的并集，带计数", async () => {
    const db = await fresh();
    await putLibrary(db, [entry(1, ["二叉树"]), entry(2, ["二叉树", "贪心"])]);
    const v = await scopeView(db, "2026-11-30", "UTC");
    // 分层标签带父级（spec §13）：选「题型」= 整组
    expect(v.options.tags.values).toEqual(["题型", "题型/二叉树", "题型/贪心"]);
    expect(v.options.tags.counts).toEqual({ 题型: 2, "题型/二叉树": 2, "题型/贪心": 1 });
    expect(v.options.tags.reason).toBe(null);
    expect(v.matched).toBe(2);
  });

  it("公司全是 null 时给出理由，而不是一个空列表让面板自己猜", async () => {
    const db = await fresh();
    await putLibrary(db, [entry(1, ["二叉树"])]);
    const v = await scopeView(db, "2026-11-30", "UTC");
    expect(v.attrOptions["公司"]!.values).toEqual([]);
    expect(v.attrOptions["公司"]!.reason).toContain("公司数据");
  });

  it("没有题单时给出理由", async () => {
    const v = await scopeView(await fresh(), "2026-11-30", "UTC");
    expect(v.options.lists.reason).toContain("lists/");
  });

  it("题库还没读到和「这一维没数据」是两种说法", async () => {
    const v = await scopeView(await fresh(), "2026-11-30", "UTC");
    expect(v.options.tags.reason).toBe("题库还没读到");
    expect(v.attrOptions["公司"]!.reason).toContain("公司数据");
  });

  it("已选题单显示标题，但选中值是 listId", async () => {
    const db = await fresh();
    await setKv(db, "lists", [list("lists/fall.md", "秋招冲刺", [1])]);
    await setKv(db, "scope", { ...ANY_SCOPE, lists: ["lists/fall.md"] });
    const v = await scopeView(db, "2026-11-30", "UTC");
    expect(v.lists).toEqual([{ listId: "lists/fall.md", title: "秋招冲刺" }]);
  });

  it("题单解析错误要带到界面上（§8.2：保留上次有效版本并显示错误）", async () => {
    const db = await fresh();
    await setKv(db, "lists", [
      list("lists/a.md", "A", [1], [{ line: 4, kind: "unparsable" }]),
    ]);
    const v = await scopeView(db, "2026-11-30", "UTC");
    expect(v.listErrors[0]?.text).toContain("第 4 行读不懂");
  });

  it("匹配数按当前范围算，不是全库", async () => {
    const db = await fresh();
    await putLibrary(db, [entry(1, ["二叉树"]), entry(2, ["贪心"])]);
    await setKv(db, "scope", { ...ANY_SCOPE, tags: ["题型/二叉树"] });
    expect((await scopeView(db, "2026-11-30", "UTC")).matched).toBe(1);
  });

  it("题单维的计数用每份题单自己的成员，不受当前选中影响", async () => {
    const db = await fresh();
    await putLibrary(db, [entry(1, null), entry(2, null), entry(3, null)]);
    await setKv(db, "lists", [list("lists/a.md", "A", [1, 2]), list("lists/b.md", "B", [3])]);
    await setKv(db, "scope", { ...ANY_SCOPE, lists: ["lists/a.md"] });
    const v = await scopeView(db, "2026-11-30", "UTC");
    expect(v.options.lists.counts).toEqual({ "lists/a.md": 2, "lists/b.md": 1 });
  });
});

describe("「不选」那一项", () => {
  it("空串和没有是同一件事 —— 否则会拿空串去找题单", async () => {
    const db = await fresh();
    await setKv(db, "lists", [list("lists/a.md", "A", [1])]);
    await setKv(db, "mainListId", "");
    expect(await mainListIdOf(db)).toBe(null);
    expect(await mainListItems(db)).toEqual([]);
  });
});

describe("公司回填的进度（控件要么说得出为什么不能用，要么说得出它正在变成能用）", () => {
  it("一道都没填过 → 说的是「还没有公司数据」", async () => {
    const db = await fresh();
    await putLibrary(db, [entry(1, ["二叉树"]), entry(2, ["贪心"])]);
    const v = await scopeView(db, "2026-12-01", "UTC");
    expect(v.attrOptions["公司"]!.reason).toContain("还没有公司数据");
    expect(v.attrOptions["公司"]!.reason).not.toContain("还剩");
  });

  it("填了一部分 → 说的是还剩几题", async () => {
    const db = await fresh();
    await putLibrary(db, [
      co(entry(1, ["二叉树"]), ["Google"]),
      entry(2, ["贪心"]),
      entry(3, ["贪心"]),
    ]);
    const v = await scopeView(db, "2026-12-01", "UTC");
    expect(v.attrOptions["公司"]!.reason).toBe("正在补公司标签，还剩 2 题");
  });

  it("问过但这题没有标签（空数组）也算填过了", async () => {
    const db = await fresh();
    await putLibrary(db, [co(entry(1, ["二叉树"]), []), entry(2, ["贪心"])]);
    expect((await scopeView(db, "2026-12-01", "UTC")).attrOptions["公司"]!.reason).toBe(
      "正在补公司标签，还剩 1 题",
    );
  });

  it("全填完了 → 这一维解禁，没有理由", async () => {
    const db = await fresh();
    await putLibrary(db, [
      co(entry(1, ["二叉树"]), ["Google"]),
      co(entry(2, ["贪心"]), []),
    ]);
    const v = await scopeView(db, "2026-12-01", "UTC");
    expect(v.attrOptions["公司"]!.reason).toBeNull();
    expect(v.attrOptions["公司"]!.values).toEqual(["Google"]);
  });

  it("全问完但一家公司都没有 → 继续说「还没有公司数据」，不解禁一个空列表", async () => {
    const db = await fresh();
    await putLibrary(db, [co(entry(1, ["二叉树"]), [])]);
    const v = await scopeView(db, "2026-12-01", "UTC");
    expect(v.attrOptions["公司"]!.reason).toContain("还没有公司数据");
  });

  it("attrs 里没有 公司 这个键也算「没问过」", async () => {
    const db = await fresh();
    await putLibrary(db, [co(entry(1, ["二叉树"]), ["Google"]), entry(2, ["贪心"])]);
    expect((await scopeView(db, "2026-12-01", "UTC")).attrOptions["公司"]!.reason).toBe(
      "正在补公司标签，还剩 1 题",
    );
  });

  it("题库还没读到的时候不说进度 —— 那是另一回事", async () => {
    const v = await scopeView(await fresh(), "2026-12-01", "UTC");
    expect(v.attrOptions["公司"]!.reason).toContain("还没有公司数据");
  });
});

describe("dropUnusedScopeTags（筛选跟着卡走）", () => {
  const scopeWith = (tags: string[]) => ({ ...ANY_SCOPE, tags });
  it("勾着的值没有卡在用 → 去掉；还有卡在用的、组名本身留着", async () => {
    const d = await fresh();
    await putLibrary(d, [entry(1, ["Binary Tree"]), entry(2, ["Array"])]);
    await setKv(d, "scope", scopeWith(["题型/二叉树", "题型/Binary Tree", "题型"]));
    expect(await dropUnusedScopeTags(d)).toBe(true);
    expect((await currentScope(d)).tags).toEqual(["题型/Binary Tree", "题型"]);
  });
  it("都还在用 → 不改", async () => {
    const d = await fresh();
    await putLibrary(d, [entry(1, ["Binary Tree"])]);
    await setKv(d, "scope", scopeWith(["题型/Binary Tree"]));
    expect(await dropUnusedScopeTags(d)).toBe(false);
  });
  it("索引还没读完 / 没有卡 → 不动（不把读到一半当成没卡在用）", async () => {
    const d = await fresh();
    await setKv(d, "scope", scopeWith(["题型/二叉树"]));
    expect(await dropUnusedScopeTags(d)).toBe(false);
    await putLibrary(d, [entry(1, ["Array"])]);
    await setKv(d, "libraryProgress", { done: 1 });
    expect(await dropUnusedScopeTags(d)).toBe(false);
    expect(((await getKv(d, "scope")) as { tags: string[] }).tags).toEqual(["题型/二叉树"]);
  });
});

describe("Scope v5（属性名筛选）", () => {
  it("currentScope 读到非 v5 的也换形（v3 → attrs / tags）；坏值回退成不限", async () => {
    const d = await fresh();
    await setKv(d, "scope", { companies: [], techniques: ["题型/回溯"], lists: [], difficulties: ["Hard"], time: { kind: "all" }, v: 3 });
    expect(await currentScope(d)).toEqual({ attrs: { 难度: ["Hard"] }, tags: ["题型/回溯"], lists: [], time: { kind: "all" }, v: 5 });
    await setKv(d, "scope", "垃圾");
    expect(await currentScope(d)).toEqual(ANY_SCOPE);
  });

  it("难度按属性名出候选和计数：笔记填的 难度 也算", async () => {
    const d = await fresh();
    const note: LibraryEntry = { ...entry(9, null), cardId: "n-9", kind: "note", attrs: { 难度: ["Hard"] } };
    delete (note as { lc?: unknown }).lc;
    await putLibrary(d, [entry(1, null), note]);
    await setKv(d, "reviewPlatforms", ["leetcode", "note"]);
    const v = await scopeView(d, "2026-11-30", "UTC");
    expect(v.attrOptions["难度"]).toEqual({ values: ["Easy", "Hard"], counts: { Easy: 1, Medium: 0, Hard: 1 }, reason: null });
    await setKv(d, "scope", { ...ANY_SCOPE, attrs: { 难度: ["Hard"] } });
    const picked = await scopeView(d, "2026-11-30", "UTC");
    expect(picked.byAttr).toEqual({ 难度: ["Hard"] });
    expect(picked.matched).toBe(1);
  });

  it("属性行：journey 里旧的 @difficulty 读成 难度（顺序和隐藏都换），值来自 attrs.难度", async () => {
    const d = await fresh();
    await putLibrary(d, [entry(1, null)]);
    await setKv(d, "journey", { scopeRows: ["@platform", "@difficulty", "公司", "题型", "@lists"], scopeHidden: ["@difficulty"] });
    const v = await scopeView(d, "2026-11-30", "UTC");
    expect(v.attrs!.order.slice(0, 5)).toEqual(["@platform", "难度", "公司", "题型", "@lists"]);
    expect(v.attrs!.hidden).toEqual(["难度"]);
    expect(v.attrs!.values["难度"]).toEqual({ Easy: [entry(1, null).cardId] });
    expect(v.attrs!.values["@difficulty"]).toBeUndefined();
  });
});
