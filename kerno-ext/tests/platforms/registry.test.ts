// tests/platforms/registry.test.ts
import { describe, expect, it } from "vitest";
import { ADAPTERS, matchUrl } from "../../src/platforms/registry.js";
import { leetcode } from "../../src/platforms/leetcode/index.js";

describe("matchUrl", () => {
  it("LeetCode 题目页 → leetcode + slug；后面的 /description/、查询串不影响", () => {
    expect(matchUrl("https://leetcode.com/problems/two-sum/")).toEqual({
      platform: "leetcode",
      externalId: "two-sum",
      url: "https://leetcode.com/problems/two-sum/",
    });
    expect(matchUrl("https://leetcode.com/problems/two-sum/description/?envType=x")?.externalId).toBe("two-sum");
  });

  it("不是题目页 / 不是 leetcode.com / 坏网址 / 空 → null", () => {
    expect(matchUrl("https://leetcode.com/submissions/")).toBeNull();
    expect(matchUrl("https://example.com/problems/two-sum/")).toBeNull();
    expect(matchUrl("not a url")).toBeNull();
    expect(matchUrl(undefined)).toBeNull();
  });

  it("目前只注册了 leetcode", () => {
    expect(ADAPTERS.map((a) => a.platform)).toEqual(["leetcode"]);
    expect(ADAPTERS[0]).toBe(leetcode);
  });
});
