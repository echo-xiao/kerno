import { describe, expect, it } from "vitest";
import { parseList } from "../../src/library/lists.js";
import { makeListRefResolver, normalizeUrl } from "../../src/domain/cardIdOf.js";

const md = `# 秋招冲刺

| 内容 | 备注 |
| --- | --- |
| [22. 括号生成](https://leetcode.com/problems/generate-parentheses/) | |
| [括号生成又一遍](https://leetcode.cn/problems/generate-parentheses/description/) | 重复 |
| [Two Sum](https://leetcode.com/problems/two-sum/) | 没写题号 |
| [Attention 实现](https://www.deep-ml.com/problems/53) | |
| [这篇论文](https://arxiv.org/abs/1706.03762#sec3) | 先读第 3 节 |
| [[n-20261201-1501-堆模板\\|堆模板]] | 已有的笔记 |
| [[n-20261201-1501-堆模板]] | 重复 |
| 1 | 旧格式照样认 |
`;

describe("清单按链接解析（spec any-content §8）", () => {
  const list = parseList("lists/a.md", md);

  it("LeetCode 链接（题号取自文字）、任意网址、[[cardId]]、旧格式题号都认；重复的报出来", () => {
    expect(list.items.map(({ line: _l, difficulty: _d, ...r }) => r)).toEqual([
      { problemId: 22, slug: "generate-parentheses", label: "括号生成" },
      { slug: "two-sum", label: "Two Sum" },
      { url: "https://www.deep-ml.com/problems/53", label: "Attention 实现" },
      { url: "https://arxiv.org/abs/1706.03762#sec3", label: "这篇论文" },
      { cardId: "n-20261201-1501-堆模板", label: "堆模板" },
      { problemId: 1, label: undefined, slug: undefined },
    ]);
    expect(list.errors.map((e) => e.kind)).toEqual(["duplicate", "duplicate"]);
  });

  it("「做过」按本地卡片：题号 / slug / cardId / 归一化后的 source.url；认不出 → null", () => {
    const resolve = makeListRefResolver(
      [
        { problemId: 22, cardId: "lc-0022-generate-parentheses", slug: "generate-parentheses" },
        { problemId: null, cardId: "n-1", slug: "", url: "https://arxiv.org/abs/1706.03762/?utm_source=x" },
        { problemId: null, cardId: "n-20261201-1501-堆模板", slug: "" },
      ],
      [{ id: 1, slug: "two-sum" }],
      {},
    );
    expect(list.items.map(resolve)).toEqual([
      "lc-0022-generate-parentheses",
      "lc-0001-two-sum",
      null,
      "n-1",
      "n-20261201-1501-堆模板",
      "lc-0001-two-sum",
    ]);
  });

  it("网址归一化：域名小写、去 #、去 utm_*、去结尾 /", () => {
    expect(normalizeUrl("https://ArXiv.org/abs/1/?utm_source=a&x=1#top")).toBe("https://arxiv.org/abs/1/?x=1");
  });
});
