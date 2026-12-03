import { describe, expect, it } from "vitest";
import { ANY_SCOPE } from "../../src/practice/candidates.js";
import { countsByValue, matchedCount } from "../../src/practice/scopeCount.js";
import type { LibraryEntry } from "../../src/store/db.js";
import { cardIdFor } from "../../src/domain/paths.js";

// 题单成员集现在装的是卡片 id；测试里按题号写，再换算
const cid = (problemId: number): string => cardIdFor(problemId, `p${problemId}`);
const members = (...ids: number[]): Set<string> => new Set(ids.map(cid));

const entry = (problemId: number, techniques: string[] | null): LibraryEntry => ({
  cardId: cid(problemId),
  kind: "leetcode",
  lc: { problemId, slug: `p${problemId}` },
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

const ctx = { listMembers: null, today: "2026-11-30", timezone: "UTC" };
const lib = [
  entry(1, ["二叉树"]),
  entry(2, ["二叉树", "贪心"]),
  entry(3, ["滑动窗口"]),
  entry(4, null),
];

describe("匹配计数（范围内的全部入库题）", () => {
  it("不限时等于全库", () => {
    expect(matchedCount(lib, ANY_SCOPE, ctx)).toBe(4);
  });

  it("选了标签时只数匹配的，没有标签的那道不算", () => {
    expect(matchedCount(lib, { ...ANY_SCOPE, tags: ["题型/二叉树"] }, ctx)).toBe(2);
  });
});

describe("每个候选值的计数", () => {
  it("数的是「其余维度已筛之后，选它会得到多少」", () => {
    const got = countsByValue(
      lib,
      ANY_SCOPE,
      ctx,
      { kind: "tags" },
      ["题型/二叉树", "题型/贪心", "题型/滑动窗口"],
      () => null,
    );
    expect(got.get("题型/二叉树")).toBe(2);
    expect(got.get("题型/贪心")).toBe(1);
    expect(got.get("题型/滑动窗口")).toBe(1);
  });

  it("本维已选的值不参与互相排除 —— 同组是 OR，不是 AND", () => {
    // 已经选了「滑动窗口」时，「二叉树」的计数仍是 2（选它会得到 2 题），
    // 不是 0（「同时是滑动窗口和二叉树」的题数）。
    const picked = { ...ANY_SCOPE, tags: ["题型/滑动窗口"] };
    const got = countsByValue(lib, picked, ctx, { kind: "tags" }, ["题型/二叉树"], () => null);
    expect(got.get("题型/二叉树")).toBe(2);
  });

  it("其余维度参与排除 —— ctx.listMembers 由调用方按当前 scope 解析好", () => {
    const withList = { ...ANY_SCOPE, lists: ["lists/a.md"] };
    const membersOf = (id: string) => (id === "lists/a.md" ? members(1) : null);
    // 算非题单维时用的是传进来的 ctx：生产里 scopeView 先把当前选中的题单
    // 解析成成员集再调这里，所以测试也得这么传。
    const resolved = { ...ctx, listMembers: members(1) };
    const got = countsByValue(lib, withList, resolved, { kind: "tags" }, ["题型/二叉树"], membersOf);
    expect(got.get("题型/二叉树")).toBe(1); // 题 2 不在题单里，被排除掉了
  });

  it("题单维的计数用那份题单自己的成员集，不用当前选中的", () => {
    const got = countsByValue(
      lib,
      ANY_SCOPE,
      ctx,
      { kind: "lists" },
      ["lists/a.md", "lists/b.md"],
      (id) => (id === "lists/a.md" ? members(1, 2) : members(3)),
    );
    expect(got.get("lists/a.md")).toBe(2);
    expect(got.get("lists/b.md")).toBe(1);
  });

  it("按属性名数：本属性整组换成不限，其余属性照常排除", () => {
    const withAttrs = (e: LibraryEntry, attrs: Record<string, string[]>): LibraryEntry => ({ ...e, attrs: { ...e.attrs, ...attrs } });
    const lib2 = [withAttrs(entry(1, null), { 难度: ["Hard"], 课程: ["a"] }), withAttrs(entry(2, null), { 难度: ["Easy"], 课程: ["a"] }), withAttrs(entry(3, null), { 难度: ["Hard"] })];
    const picked = { ...ANY_SCOPE, attrs: { 难度: ["Easy"], 课程: ["a"] } };
    const got = countsByValue(lib2, picked, ctx, { kind: "attr", attr: "难度" }, ["Easy", "Medium", "Hard"], () => null);
    expect(Object.fromEntries(got)).toEqual({ Easy: 1, Medium: 0, Hard: 1 });
  });
});
