import { describe, expect, it } from "vitest";
import { tagMatches, tagsOf, upgradeScopeTags, withAncestors } from "../../src/practice/tags.js";

describe("分层标签（spec §13）", () => {
  it("tagsOf：正文标签 ∪ 题型/… ∪ 公司/…；旧条目缺字段也行", () => {
    expect(tagsOf({ tags: ["组合"], attrs: { 题型: ["回溯"], 公司: ["Meta"] } })).toEqual(["组合", "题型/回溯", "公司/Meta"]);
    expect(tagsOf({ tags: [], attrs: {} })).toEqual([]);
  });
  it("withAncestors 带父级", () => {
    expect(withAncestors(["公司/Meta", "面试/字节/二面"])).toEqual(["公司", "公司/Meta", "面试", "面试/字节", "面试/字节/二面"]);
  });
  it("选父级 = 选整组；不会把「公司A」当成「公司」的子级", () => {
    expect(tagMatches(["公司"], ["公司/Meta"])).toBe(true);
    expect(tagMatches(["公司/Meta"], ["公司/Meta"])).toBe(true);
    expect(tagMatches(["公司"], ["公司A"])).toBe(false);
  });
  it("旧范围换算", () => {
    expect(upgradeScopeTags(["回溯"], ["Meta"])).toEqual(["题型/回溯", "公司/Meta"]);
  });
});

describe("tagMatches：同组或、跨组且", () => {
  const owned = ["组合", "题型/回溯", "公司/Google"];
  it("跨组是且", () => {
    expect(tagMatches(["公司/Google", "题型/回溯"], owned)).toBe(true);
    expect(tagMatches(["公司/Meta", "题型/回溯"], owned)).toBe(false);
  });
  it("同组是或", () => {
    expect(tagMatches(["公司/Meta", "公司/Google"], owned)).toBe(true);
  });
  it("没分组的标签之间是或，和分组之间是且", () => {
    expect(tagMatches(["组合", "双指针"], owned)).toBe(true);
    expect(tagMatches(["双指针", "题型/回溯"], owned)).toBe(false);
  });
  it("选组名 = 整组", () => {
    expect(tagMatches(["公司", "题型/回溯"], owned)).toBe(true);
  });
});

describe("用户建的属性也能筛（meta v4 groups）", () => {
  it("LeetCode 卡的 难度 不进标签（它是只读的「@difficulty」）；笔记填的 难度 进", () => {
    expect(tagsOf({ tags: [], attrs: { 难度: ["Medium"] }, lc: { problemId: 1, slug: "a" } })).toEqual([]);
    expect(tagsOf({ tags: [], attrs: { 难度: ["Hard"] } })).toEqual(["难度/Hard"]);
  });
  it("「属性/值」并进标签，同组或、异组且照旧", () => {
    const owned = tagsOf({ tags: ["易错"], attrs: { 题型: ["回溯"], 课程: ["CS61B"] } });
    expect(owned).toEqual(["易错", "题型/回溯", "课程/CS61B"]);
    expect(tagMatches(["课程/CS61B", "题型/回溯"], owned)).toBe(true);
    expect(tagMatches(["课程/CS106"], owned)).toBe(false);
  });
});

describe("过渡期：题型新旧值混在一起（2026-12-03 起题型 = LeetCode 英文 topicTags）", () => {
  const old = tagsOf({ tags: [], attrs: { 题型: ["数组双指针"] } });
  const fresh = tagsOf({ tags: [], attrs: { 题型: ["Array", "Two Pointers"] } });
  it("英文值按原样进标签，和旧中文值互不干扰", () => {
    expect(fresh).toEqual(["题型/Array", "题型/Two Pointers"]);
    expect(tagMatches(["题型/Array"], fresh)).toBe(true);
    expect(tagMatches(["题型/Array"], old)).toBe(false);
  });
  it("新旧值一起选（同组是或）两种卡都命中；选组名「题型」也都命中", () => {
    expect(tagMatches(["题型/数组双指针", "题型/Array"], old)).toBe(true);
    expect(tagMatches(["题型/数组双指针", "题型/Array"], fresh)).toBe(true);
    expect(tagMatches(["题型"], old)).toBe(true);
    expect(tagMatches(["题型"], fresh)).toBe(true);
  });
});
