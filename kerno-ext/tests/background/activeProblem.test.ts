import { describe, expect, it } from "vitest";
import { asShown, lastUnlessNewPage, newPageKey, normalizeManual, readShown, shownKey, shownProblem, tabFor } from "../../src/background/activeProblem.js";
// slugFromUrl / resolveProblem 的测试跟着搬到了 tests/platforms/leetcode/tab.test.ts

describe("tabFor", () => {
  const manual = (tab: "today" | "problem" | "settings", cardId: string | null = null) => ({ tab, cardId });

  it("在题目页就切到本题 —— 面板自己会变（设计稿）", () => {
    expect(tabFor({ cardId: "two-sum", hasLast: false }, null, null)).toBe("problem");
  });

  it("离开题目页回到上次手动选的那个", () => {
    expect(tabFor({ cardId: null, hasLast: false }, manual("settings"), null)).toBe("settings");
  });

  it("没手动选过就回今天", () => {
    expect(tabFor({ cardId: null, hasLast: false }, null, null)).toBe("today");
  });

  it("在这道题上手动选了设置，就留在设置", () => {
    expect(tabFor({ cardId: "two-sum", hasLast: false }, manual("settings", "two-sum"), null)).toBe("settings");
  });

  // 这一条是真机上报出来的：手动点过任何一个 tab 之后，打开任何题目页都不再
  // 自动切「本题」—— 原来的实现第一行就 `if (lastManual !== null) return lastManual`，
  // 后面那句自动切换永远到不了。手动选择本该是「不在题目页时的兜底」，
  // 不是永久覆盖（三 tab 那份 spec：打开题目页自动切，**关掉**回到上次 tab）。
  it("换到另一道题：自动切回本题，不被上一次的手动选择钉住", () => {
    expect(tabFor({ cardId: "search-in-rotated-sorted-array", hasLast: false }, manual("settings", "two-sum"), null)).toBe(
      "problem",
    );
  });

  it("不在题目页时做的手动选择，进到题目页之后让位给自动切换", () => {
    expect(tabFor({ cardId: "two-sum", hasLast: false }, manual("today", null), null)).toBe("problem");
  });

  // 真机上提的：在本题读题解 → 切到另一个标签页查点东西 → 面板跳回今天 →
  // 回来还得再点一次。自动切换只负责「进」，不负责「出」。
  it("离开题目页：还记得最后看过哪道题，就留在本题，不跳回今天", () => {
    expect(tabFor({ cardId: null, hasLast: true }, null, null)).toBe("problem");
  });

  it("从来没看过任何题，才回今天", () => {
    expect(tabFor({ cardId: null, hasLast: false }, null, null)).toBe("today");
  });

  it("手动选过就听手动的 —— 哪怕记得最后那道题", () => {
    expect(tabFor({ cardId: null, hasLast: true }, manual("today", "two-sum"), null)).toBe("today");
  });

  it("在这道题上手动选了「今天」，就留在今天 —— 只要还在这道题上", () => {
    expect(tabFor({ cardId: "two-sum", hasLast: false }, manual("today", "two-sum"), null)).toBe("today");
  });
});


describe("旧形状的 manualTab 要收口（真机上「在 LC 页面切不走」就是它）", () => {
  it("裸字符串当成「不在题目页时做的选择」", () => {
    expect(normalizeManual("settings")).toEqual({ tab: "settings", cardId: null });
  });

  it("新形状原样放行", () => {
    expect(normalizeManual({ tab: "today", cardId: "lc-0001-two-sum" })).toEqual({
      tab: "today",
      cardId: "lc-0001-two-sum",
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
    expect(tabFor({ cardId: "two-sum", hasLast: false }, manual, null)).toBe("problem");
    expect(tabFor({ cardId: null, hasLast: false }, manual, null)).toBe("today");
  });
});

describe("面板显示哪道题 —— 刷新和渲染必须用同一个答案", () => {
  const p33 = { cardId: "lc-0033-p33", platform: "leetcode", title: "33", url: "https://leetcode.com/problems/p33/" };
  const p1 = { cardId: "lc-0001-p1", platform: "leetcode", title: "1", url: "https://leetcode.com/problems/p1/" };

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
  it("显示哪张卡 + 哪个 tab 都一样 → 同一个 key", () => {
    expect(shownKey("lc-0033-a", "problem")).toBe(shownKey("lc-0033-a", "problem"));
  });

  it("换了卡，或者换了 tab → key 变", () => {
    expect(shownKey("lc-0033-a", "problem")).not.toBe(shownKey("lc-0034-b", "problem"));
    expect(shownKey("lc-0033-a", "problem")).not.toBe(shownKey("lc-0033-a", "today"));
  });

  it("不在任何卡上也有一个稳定的 key —— 在两个非题目页之间切不该推", () => {
    expect(shownKey(null, "today")).toBe(shownKey(null, "today"));
  });

  // 原来按 problemId：slug 改名不影响面板画什么。现在按 cardId —— 改名之后卡片文件夹不变（lcCardIdOf），同样不变
});

describe("lastProblem 换了形（{cardId, platform, title, url}），旧行照读", () => {
  it("2026-12-03 之前的 {problemId, slug, title}（没 cardId）→ LeetCode 卡，cardId 留给 shownCardId 现算", () => {
    expect(readShown({ problemId: 33, slug: "p33", title: "33. 搜索" })).toEqual({
      platform: "leetcode",
      title: "33. 搜索",
      url: "https://leetcode.com/problems/p33/",
      lc: { problemId: 33, slug: "p33" },
    });
  });

  it("子项目 2 的 {cardId, problemId, slug, title} → 带上 cardId", () => {
    expect(readShown({ cardId: "lc-0033-old", problemId: 33, slug: "p33", title: "t" })).toEqual({
      cardId: "lc-0033-old",
      platform: "leetcode",
      title: "t",
      url: "https://leetcode.com/problems/p33/",
      lc: { problemId: 33, slug: "p33" },
    });
  });

  it("新形状原样；认不出来 → null", () => {
    const now = { cardId: "lc-0001-p1", platform: "leetcode", title: "1", url: "https://leetcode.com/problems/p1/", lc: { problemId: 1, slug: "p1" } };
    expect(readShown(now)).toEqual(now);
    expect(readShown(null)).toBeNull();
    expect(readShown("x")).toBeNull();
    expect(readShown({})).toBeNull();
  });
});

describe("旧形状 manualTab 带 slug（2026-12-03 之前）", () => {
  it("当成「不在卡上做的选择」：离开题目页照旧听它，进到题目页让位给自动切换", () => {
    expect(normalizeManual({ tab: "settings", slug: "two-sum" })).toEqual({ tab: "settings", cardId: null });
  });
});

describe("tabFor 认 editing", () => {
  it("editing 非空 → 回 problem，哪怕自动切换算出来不是", () => {
    expect(tabFor({ cardId: null, hasLast: false }, null, { cardId: "lc-0033-p33" })).toBe("problem");
    // 这是真机上那个流程：当前标签页是 GitHub，手动点过「今天」
    expect(tabFor({ cardId: null, hasLast: true }, { tab: "today", cardId: null }, { cardId: "lc-0033-p33" })).toBe(
      "problem",
    );
  });

  it("editing 为 null → 和以前一模一样（这三条是原有行为的回归）", () => {
    expect(tabFor({ cardId: "a", hasLast: true }, null, null)).toBe("problem");
    expect(tabFor({ cardId: null, hasLast: false }, { tab: "settings", cardId: null }, null)).toBe("settings");
    expect(tabFor({ cardId: null, hasLast: false }, null, null)).toBe("today");
  });
});

describe("网页进「笔记」那一屏（子项目 3 Task 4，spec §3.2）", () => {
  const web = (cardId: string | null) => ({ cardId, platform: "web", title: "知乎", url: "https://zhihu.com/q/1" });
  const last = { cardId: "lc-0033-p33", platform: "leetcode", title: "33", url: "https://leetcode.com/problems/p33/" };

  it("asShown：有 cardId 的网页卡也进；还没卡的不进", () => {
    expect(asShown(web("n-1"))).toEqual({ cardId: "n-1", platform: "web", title: "知乎", url: "https://zhihu.com/q/1" });
    expect(asShown(web(null))).toBeNull();
  });

  it("还没卡的网页不退回上次那张（那一屏是「写一条」）；chrome:// / LeetCode 非题目页照旧退回", () => {
    expect(shownProblem(asShown(web(null)), lastUnlessNewPage(web(null), last))).toBeNull();
    expect(shownProblem(null, lastUnlessNewPage(null, last))).toEqual(last);
    expect(lastUnlessNewPage(web("n-1"), last)).toEqual(last);
  });

  it("压在前面的卡（编辑着的 / 钉住的，cards.heldCard）排在当前标签页前面", () => {
    const held = { cardId: "n-1", platform: "note", title: "笔记", url: "" };
    expect(shownProblem(asShown(web("n-2")), last, held)).toEqual(held);
    expect(shownProblem(asShown(web(null)), lastUnlessNewPage(web(null), last), held)).toEqual(held);
  });

  it("指纹：没卡的网页之间换页也算变了", () => {
    expect(newPageKey(web(null))).toBe("new:https://zhihu.com/q/1");
    expect(newPageKey(web("n-1"))).toBeNull();
    expect(newPageKey(null)).toBeNull();
  });
});
