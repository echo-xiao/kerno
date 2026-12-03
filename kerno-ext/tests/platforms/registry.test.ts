// tests/platforms/registry.test.ts
import { describe, expect, it } from "vitest";
import { ADAPTERS, matchUrl } from "../../src/platforms/registry.js";
import { leetcode } from "../../src/platforms/leetcode/index.js";
import { lcCardIdOf } from "../../src/platforms/leetcode/cardId.js";
import type { LocalCard, LocalCtx } from "../../src/platforms/types.js";
import { makeLocalCtx } from "../../src/background/localCtx.js";

describe("matchUrl", () => {
  it("LeetCode 题目页 → leetcode + slug；后面的 /description/、查询串不影响", () => {
    expect(matchUrl("https://leetcode.com/problems/two-sum/")).toEqual({
      platform: "leetcode",
      externalId: "two-sum",
      url: "https://leetcode.com/problems/two-sum/",
    });
    expect(matchUrl("https://leetcode.com/problems/two-sum/description/?envType=x")?.externalId).toBe("two-sum");
  });

  it("不是题目页 / 不是 leetcode.com → leetcode 不认；坏网址 / 空 → 谁都不认", () => {
    expect(leetcode.match("https://leetcode.com/submissions/")).toBeNull();
    expect(leetcode.match("https://example.com/problems/two-sum/")).toBeNull();
    expect(matchUrl("not a url")).toBeNull();
    expect(matchUrl(undefined)).toBeNull();
  });

  it("注册表按顺序：leetcode → web → note；LeetCode 题目页归 leetcode，不被 web 兜走", () => {
    expect(ADAPTERS.map((a) => a.platform)).toEqual(["leetcode", "web", "note"]);
    expect(ADAPTERS[0]).toBe(leetcode);
    expect(matchUrl("https://leetcode.com/problems/two-sum/")?.platform).toBe("leetcode");
    // LeetCode 域名上不是题目页的链接：leetcode 认下（无卡），不落给 web —— 免得列表页、提交页显示「写一条」
    expect(matchUrl("https://leetcode.com/submissions/")).toBeNull();
    expect(matchUrl("https://leetcode.com/problemset/")).toBeNull();
    expect(leetcode.owns?.("https://www.leetcode.com/u/x/")).toBe(true);
    expect(leetcode.owns?.("https://notleetcode.com/")).toBe(false);
    // 别的 http(s) 链接由 web 兜底（spec §3）
    expect(matchUrl("https://example.com/problems/two-sum/")?.platform).toBe("web");
  });
});

const lcCard = (cardId: string, problemId: number, slug: string): LocalCard => ({ cardId, lc: { problemId, slug } });
// kv 给的是本机 kv 的真键名（带 `lc:`）；LocalCtx 按适配器前缀读，适配器只写短名
const ctx = (library: LocalCard[], kv: Record<string, unknown> = {}): LocalCtx => makeLocalCtx(library, kv, leetcode.kvPrefix);

describe("LeetCode：题号 → cardId 只有一条规则（spec §5）", () => {
  it("题库里有同题号的卡 → 那个文件夹名，哪怕 slug 改了", () => {
    const of = lcCardIdOf([lcCard("lc-0001-old", 1, "old")]);
    expect(of(1, "new")).toBe("lc-0001-old");
  });

  it("题库里没有 → 按题号 + slug 算", () => {
    expect(lcCardIdOf([lcCard("lc-0001-two-sum", 1, "two-sum")])(2, "add-two-numbers")).toBe("lc-0002-add-two-numbers");
    expect(lcCardIdOf([])(1, "two-sum")).toBe("lc-0001-two-sum");
  });

  it("适配器 cardIdFor：slug → 题号（题库 / slugMap / 题目清单），再走同一条规则", () => {
    const lib = [lcCard("lc-0001-old", 1, "old")];
    const ref = (slug: string) => leetcode.match(`https://leetcode.com/problems/${slug}/`)!;
    // 题库里 slug 对得上
    expect(leetcode.cardIdFor(ref("old"), ctx(lib))).toBe("lc-0001-old");
    // slug 改名：slugMap 知道新 slug 是第 1 题 → 还是老文件夹
    expect(leetcode.cardIdFor(ref("new"), ctx(lib, { "lc:slugMap": { new: 1 } }))).toBe("lc-0001-old");
    // 题目清单里有、题库里没有 → 算出来的
    expect(leetcode.cardIdFor(ref("two-sum"), ctx([], { "lc:catalog": { items: [{ id: 1, slug: "two-sum" }] } }))).toBe("lc-0001-two-sum");
    // 本机哪儿都查不到题号 → null（不发请求去问）
    expect(leetcode.cardIdFor(ref("unknown"), ctx(lib))).toBeNull();
  });
});
