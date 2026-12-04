import { describe, expect, it } from "vitest";
import { lcSearch, searchProblems } from "../../../src/platforms/leetcode/search.js";
import { LC_KEY } from "../../../src/platforms/leetcode/keys.js";
import type { LocalCard, LocalCtx } from "../../../src/platforms/types.js";
import { cardIdFor } from "../../../src/domain/paths.js";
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

describe("lcSearch（适配器的 search：只读本机已存的清单）", () => {
  const ctx = (kv: Record<string, unknown>, library: LocalCard[] = []): LocalCtx => ({ library, kv: (k) => kv[k] });

  it("本机没有清单、也没有题单 → stored: false、没有命中（不拉）", async () => {
    expect(await lcSearch("two", ctx({}))).toEqual({ hits: [], stored: false });
  });

  it("没有清单：退回题单里有题号的行（按题号去重；没 slug 的新题算不出卡名 → cardId null，本机有卡的用那张）", async () => {
    const library: LocalCard[] = [{ cardId: "lc-0010-regex", lc: { problemId: 10, slug: "regex" } }];
    const lists = [
      { items: [{ problemId: 1, slug: "two-sum", label: "两数之和", difficulty: "Easy" }, { problemId: 10, label: "正则" }, { label: "无题号" }] },
      { items: [{ problemId: 1, slug: "two-sum", label: "重复" }, { problemId: 100, label: "相同的树" }] },
    ];
    const r = await lcSearch("1", { ...ctx({}, library), lists });
    expect(r.stored).toBe(false);
    expect(r.hits.map((h) => [h.title, h.cardId, h.difficulty])).toEqual([
      ["1. 两数之和", cardIdFor(1, "two-sum"), "Easy"],
      ["10. 正则", "lc-0010-regex", null],
      ["100. 相同的树", null, null],
    ]);
    expect(r.hits[0]!.ref.url).toBe("https://leetcode.com/problems/two-sum/");
    // 有清单就不看题单
    expect((await lcSearch("两数", { ...ctx({ [LC_KEY.catalog]: { fetchedAt: 1, items } }), lists })).hits).toEqual([]);
  });

  it("命中 → `{题号}. {题名}`、难度、题目页；cardId 按 lcCardIdOf（本机有卡用真实文件夹名）", async () => {
    const library: LocalCard[] = [{ cardId: "lc-1004-old-slug", lc: { problemId: 1004, slug: "old-slug" } }];
    const { hits, stored } = await lcSearch("1", ctx({ [LC_KEY.catalog]: { fetchedAt: 1, items } }, library));
    expect(stored).toBe(true);
    expect(hits.map((h) => h.title)).toEqual(["1. Two Sum", "10. Regular Expression Matching", "100. Same Tree", "1004. Max Consecutive Ones III"]);
    expect(hits[0]).toEqual({
      ref: { platform: "leetcode", externalId: "two-sum", url: "https://leetcode.com/problems/two-sum/" },
      title: "1. Two Sum", cardId: cardIdFor(1, "two-sum"), difficulty: "Easy", paidOnly: false,
    });
    expect(hits[3]!.cardId).toBe("lc-1004-old-slug");
  });
});
