import { describe, expect, it } from "vitest";
import { searchCards } from "../../src/practice/searchCards.js";

// spec 2026-12-03-kerno-generic-ui §4：标题、标签、网址。旧的 LeetCode 卡可能没存 source.url —— 网址那一档按 slug 认
describe("searchCards", () => {
  const card = (cardId: string, title: string, over: object = {}) => ({ cardId, title, tags: [] as string[], ...over });

  it("LeetCode 卡没有 source.url：敲 slug / 题目页网址也找得到（Task 9）", () => {
    const lib = [
      card("lc-0001-two-sum", "Two Sum", { lc: { problemId: 1, slug: "two-sum" } }),
      card("n-1", "别的"),
    ];
    expect(searchCards(lib, "two-sum").map((e) => e.cardId)).toEqual(["lc-0001-two-sum"]);
    expect(searchCards(lib, "https://leetcode.com/problems/two-sum/description/").map((e) => e.cardId)).toEqual(["lc-0001-two-sum"]);
    // two-sum 的卡不认 two-sum-ii 的链接
    expect(searchCards(lib, "https://leetcode.com/problems/two-sum-ii/")).toEqual([]);
  });
});
