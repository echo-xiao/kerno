import { describe, expect, it } from "vitest";
import { resolveProblem, slugFromUrl } from "../../../src/platforms/leetcode/tab.js";

describe("slugFromUrl", () => {
  it("认得题目页", () => {
    expect(slugFromUrl("https://leetcode.com/problems/two-sum/")).toBe("two-sum");
    expect(slugFromUrl("https://leetcode.com/problems/two-sum/description/?envType=x")).toBe(
      "two-sum",
    );
  });

  it("提交列表页不是题目页", () => {
    expect(slugFromUrl("https://leetcode.com/submissions/")).toBeNull();
  });

  it("别的站点一律不认", () => {
    expect(slugFromUrl("https://example.com/problems/two-sum/")).toBeNull();
    expect(slugFromUrl(undefined)).toBeNull();
  });

  it("坏 URL 不抛，返回 null", () => {
    expect(slugFromUrl("not a url")).toBeNull();
  });
});

describe("从 slug 认出题号", () => {
  const lib = [
    { problemId: 33, slug: "search-in-rotated-sorted-array", title: "33. 搜索旋转排序数组" },
    { problemId: 1, slug: "two-sum", title: "1. 两数之和" },
  ];

  // 真机现象：打开 33 显示「还没写题解」，而仓库里那份 card.md 有 2103 字节。
  // 原因是题号只从 slugMap 取 —— 那张表是**采集**建的，只有被采到过提交的题才在
  // 里面。取不到就给 0，于是去读 cards/lc-0000-…/card.md，树里当然没有。
  it("题库索引里有就用它的题号 —— 414 道全都有 slug 和题号", () => {
    expect(resolveProblem("search-in-rotated-sorted-array", lib, {})).toEqual({
      problemId: 33,
      slug: "search-in-rotated-sorted-array",
      title: "33. 搜索旋转排序数组",
    });
  });

  it("题库里没有就退回 slugMap（采集见过的新题）", () => {
    const got = resolveProblem("brand-new", [], { "brand-new": 9999 });
    expect(got.problemId).toBe(9999);
  });

  it("两边都没有：题号 0，只给 slug —— 它还没入库也没被采到过", () => {
    expect(resolveProblem("never-seen", [], {}).problemId).toBe(0);
  });

  it("标题优先用题库里的（meta.json 里的中文名），不是从页面标题切出来的", () => {
    expect(resolveProblem("two-sum", lib, {}).title).toBe("1. 两数之和");
  });

  it("题库里没有时标题退回 slug —— 不编一个出来", () => {
    expect(resolveProblem("never-seen", [], {}).title).toBe("never-seen");
  });
});
