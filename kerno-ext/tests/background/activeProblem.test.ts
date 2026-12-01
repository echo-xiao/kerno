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
  const manual = (tab: "today" | "problem" | "settings", slug: string | null = null) => ({ tab, slug });

  it("在题目页就切到本题 —— 面板自己会变（设计稿）", () => {
    expect(tabFor({ slug: "two-sum" }, null)).toBe("problem");
  });

  it("离开题目页回到上次手动选的那个", () => {
    expect(tabFor({ slug: null }, manual("settings"))).toBe("settings");
  });

  it("没手动选过就回今天", () => {
    expect(tabFor({ slug: null }, null)).toBe("today");
  });

  it("在这道题上手动选了设置，就留在设置", () => {
    expect(tabFor({ slug: "two-sum" }, manual("settings", "two-sum"))).toBe("settings");
  });

  // 这一条是真机上报出来的：手动点过任何一个 tab 之后，打开任何题目页都不再
  // 自动切「本题」—— 原来的实现第一行就 `if (lastManual !== null) return lastManual`，
  // 后面那句自动切换永远到不了。手动选择本该是「不在题目页时的兜底」，
  // 不是永久覆盖（三 tab 那份 spec：打开题目页自动切，**关掉**回到上次 tab）。
  it("换到另一道题：自动切回本题，不被上一次的手动选择钉住", () => {
    expect(tabFor({ slug: "search-in-rotated-sorted-array" }, manual("settings", "two-sum"))).toBe(
      "problem",
    );
  });

  it("不在题目页时做的手动选择，进到题目页之后让位给自动切换", () => {
    expect(tabFor({ slug: "two-sum" }, manual("today", null))).toBe("problem");
  });

  it("在这道题上手动选了「今天」，就留在今天 —— 只要还在这道题上", () => {
    expect(tabFor({ slug: "two-sum" }, manual("today", "two-sum"))).toBe("today");
  });
});

