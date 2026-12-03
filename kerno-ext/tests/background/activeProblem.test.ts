import { describe, expect, it } from "vitest";
import {
  normalizeManual,
  resolveProblem,
  shownKey,
  shownProblem,
  slugFromUrl,
  tabFor,
} from "../../src/background/activeProblem.js";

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
    expect(tabFor({ slug: "two-sum", lastSlug: null }, null, null)).toBe("problem");
  });

  it("离开题目页回到上次手动选的那个", () => {
    expect(tabFor({ slug: null, lastSlug: null }, manual("settings"), null)).toBe("settings");
  });

  it("没手动选过就回今天", () => {
    expect(tabFor({ slug: null, lastSlug: null }, null, null)).toBe("today");
  });

  it("在这道题上手动选了设置，就留在设置", () => {
    expect(tabFor({ slug: "two-sum", lastSlug: null }, manual("settings", "two-sum"), null)).toBe("settings");
  });

  // 这一条是真机上报出来的：手动点过任何一个 tab 之后，打开任何题目页都不再
  // 自动切「本题」—— 原来的实现第一行就 `if (lastManual !== null) return lastManual`，
  // 后面那句自动切换永远到不了。手动选择本该是「不在题目页时的兜底」，
  // 不是永久覆盖（三 tab 那份 spec：打开题目页自动切，**关掉**回到上次 tab）。
  it("换到另一道题：自动切回本题，不被上一次的手动选择钉住", () => {
    expect(tabFor({ slug: "search-in-rotated-sorted-array", lastSlug: null }, manual("settings", "two-sum"), null)).toBe(
      "problem",
    );
  });

  it("不在题目页时做的手动选择，进到题目页之后让位给自动切换", () => {
    expect(tabFor({ slug: "two-sum", lastSlug: null }, manual("today", null), null)).toBe("problem");
  });

  // 真机上提的：在本题读题解 → 切到另一个标签页查点东西 → 面板跳回今天 →
  // 回来还得再点一次。自动切换只负责「进」，不负责「出」。
  it("离开题目页：还记得最后看过哪道题，就留在本题，不跳回今天", () => {
    expect(tabFor({ slug: null, lastSlug: "two-sum" }, null, null)).toBe("problem");
  });

  it("从来没看过任何题，才回今天", () => {
    expect(tabFor({ slug: null, lastSlug: null }, null, null)).toBe("today");
  });

  it("手动选过就听手动的 —— 哪怕记得最后那道题", () => {
    expect(tabFor({ slug: null, lastSlug: "two-sum" }, manual("today", "two-sum"), null)).toBe("today");
  });

  it("在这道题上手动选了「今天」，就留在今天 —— 只要还在这道题上", () => {
    expect(tabFor({ slug: "two-sum", lastSlug: null }, manual("today", "two-sum"), null)).toBe("today");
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

describe("旧形状的 manualTab 要收口（真机上「在 LC 页面切不走」就是它）", () => {
  it("裸字符串当成「不在题目页时做的选择」", () => {
    expect(normalizeManual("settings")).toEqual({ tab: "settings", slug: null });
  });

  it("新形状原样放行", () => {
    expect(normalizeManual({ tab: "today", slug: "two-sum" })).toEqual({
      tab: "today",
      slug: "two-sum",
    });
  });

  it("没有 / 认不出来 → null", () => {
    expect(normalizeManual(null)).toBeNull();
    expect(normalizeManual(undefined)).toBeNull();
    expect(normalizeManual(42)).toBeNull();
    expect(normalizeManual({})).toBeNull();
  });

  // 不收口的后果：lastManual 是真值但 .tab 是 undefined，于是在题目页上
  // slug 对不上 → 永远返回 "problem" → 切不走。
  it("收口之后，旧值在题目页上让位给自动切换，而不是把人锁死", () => {
    const manual = normalizeManual("today");
    expect(tabFor({ slug: "two-sum", lastSlug: null }, manual, null)).toBe("problem");
    expect(tabFor({ slug: null, lastSlug: null }, manual, null)).toBe("today");
  });
});

describe("面板显示哪道题 —— 刷新和渲染必须用同一个答案", () => {
  const p33 = { problemId: 33, slug: "p33", title: "33" };
  const p1 = { problemId: 1, slug: "p1", title: "1" };

  it("在题目页上就是那道题", () => {
    expect(shownProblem(p1, p33)).toEqual(p1);
  });

  it("**不在题目页时退回上次那道** —— 你可能正开着 GitHub 查东西", () => {
    // 这一条是真机报回来的那个 bug：人在 GitHub 上改了 card.md，
    // 面板显示的还是第 33 题（靠 lastProblem 记着），但 tick 里只给
    // 「当前标签页那道题」刷题解 —— 当前标签页是 GitHub，于是整段跳过，
    // 永远不刷。渲染用 `problem ?? last`，刷新只用 `problem`，两处不一致。
    expect(shownProblem(null, p33)).toEqual(p33);
  });

  it("两个都没有就是没有", () => {
    expect(shownProblem(null, null)).toBeNull();
  });
});

describe("shownKey：该不该推一声", () => {
  it("显示哪道题 + 哪个 tab 都一样 → 同一个 key", () => {
    expect(shownKey({ problemId: 33, slug: "a" }, "problem")).toBe(
      shownKey({ problemId: 33, slug: "a" }, "problem"),
    );
  });

  it("换了题，或者换了 tab → key 变", () => {
    expect(shownKey({ problemId: 33, slug: "a" }, "problem")).not.toBe(
      shownKey({ problemId: 34, slug: "b" }, "problem"),
    );
    expect(shownKey({ problemId: 33, slug: "a" }, "problem")).not.toBe(
      shownKey({ problemId: 33, slug: "a" }, "today"),
    );
  });

  it("不在任何题上也有一个稳定的 key —— 在两个非题目页之间切不该推", () => {
    expect(shownKey(null, "today")).toBe(shownKey(null, "today"));
  });

  it("**slug 变而 problemId 没变不算变** —— 它不影响面板画什么", () => {
    expect(shownKey({ problemId: 33, slug: "a" }, "problem")).toBe(
      shownKey({ problemId: 33, slug: "a-renamed" }, "problem"),
    );
  });
});

describe("tabFor 认 editing", () => {
  it("editing 非空 → 回 problem，哪怕自动切换算出来不是", () => {
    expect(tabFor({ slug: null, lastSlug: null }, null, { cardId: "lc-0033-p33" })).toBe("problem");
    // 这是真机上那个流程：当前标签页是 GitHub，手动点过「今天」
    expect(tabFor({ slug: null, lastSlug: "a" }, { tab: "today", slug: null }, { cardId: "lc-0033-p33" })).toBe(
      "problem",
    );
  });

  it("editing 为 null → 和以前一模一样（这三条是原有行为的回归）", () => {
    expect(tabFor({ slug: "a", lastSlug: "a" }, null, null)).toBe("problem");
    expect(tabFor({ slug: null, lastSlug: null }, { tab: "settings", slug: null }, null)).toBe("settings");
    expect(tabFor({ slug: null, lastSlug: null }, null, null)).toBe("today");
  });
});
