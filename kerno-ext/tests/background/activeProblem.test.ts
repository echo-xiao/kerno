import { describe, expect, it } from "vitest";
import { slugFromUrl, tabFor } from "../../src/background/activeProblem.js";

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

describe("tabFor", () => {
  it("在题目页就切到本题 —— 面板自己会变（设计稿）", () => {
    expect(tabFor({ slug: "two-sum" }, null)).toBe("problem");
  });

  it("离开题目页回到上次手动选的那个", () => {
    expect(tabFor({ slug: null }, "settings")).toBe("settings");
  });

  it("没手动选过就回今天", () => {
    expect(tabFor({ slug: null }, null)).toBe("today");
  });

  it("手动选了设置，就算在题目页也尊重用户的选择", () => {
    expect(tabFor({ slug: "two-sum" }, "settings")).toBe("settings");
  });
});
