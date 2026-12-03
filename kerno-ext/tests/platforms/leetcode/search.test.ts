import { describe, expect, it } from "vitest";
import { searchProblems } from "../../../src/platforms/leetcode/search.js";
import type { CatalogItem } from "../../../src/platforms/leetcode/lcCatalog.js";

const it_ = (id: number, title: string, slug = title.toLowerCase().replace(/ /g, "-")): CatalogItem =>
  ({ id, slug, title, difficulty: "Easy", paidOnly: false });
const items = [it_(1, "Two Sum"), it_(10, "Regular Expression Matching"), it_(100, "Same Tree"),
  it_(1004, "Max Consecutive Ones III"), it_(239, "Sliding Window Maximum"), it_(76, "Minimum Window Substring")];

describe("searchProblems", () => {
  it("题号精确 > 题号前缀", () => {
    expect(searchProblems(items, "10").map((i) => i.id)).toEqual([10, 100, 1004]);
  });
  it("标题 / slug 包含，不分大小写；按题号升序", () => {
    expect(searchProblems(items, "WINDOW").map((i) => i.id)).toEqual([76, 239]);
    expect(searchProblems(items, "ones-iii").map((i) => i.id)).toEqual([1004]);
  });
  it("前后空白、开头的 # 和结尾的 . 不算（「1004.」「#1」）", () => {
    expect(searchProblems(items, " 1004. ").map((i) => i.id)[0]).toBe(1004);
    expect(searchProblems(items, "#1").map((i) => i.id)[0]).toBe(1);
  });
  it("空串没有结果；最多 limit 条", () => {
    expect(searchProblems(items, "  ")).toEqual([]);
    expect(searchProblems(items, "e", 2)).toHaveLength(2);
  });
});
