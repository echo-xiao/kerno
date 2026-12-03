import { describe, expect, it } from "vitest";
import { listPathsOf, metaPathsOf, orphanCards, staleMetas } from "../../src/library/index.js";

const e = (path: string, sha: string) => ({ path, sha });

describe("metaPathsOf", () => {
  it("只认每道题的 meta.json", () => {
    const got = metaPathsOf([
      e("cards/lc-0001-two-sum/meta.json", "a"),
      e("cards/lc-0001-two-sum/prompt.md", "b"),
      e("cards/lc-0001-two-sum/solution_1.py", "c"),
      e("reviews/2026-11.jsonl", "d"),
      e("journey.json", "e"),
    ]);
    expect(got.map((x) => x.path)).toEqual(["cards/lc-0001-two-sum/meta.json"]);
  });
});

describe("orphanCards（core-generic §8：认所有 cards/<id>/）", () => {
  it("没 meta 的笔记卡也认；LeetCode 卡带上题号 / slug；有 meta 的不认", () => {
    const got = orphanCards([
      e("cards/n-20261203-1200-x/card.md", "a"),
      e("cards/lc-0022-generate-parentheses/card.md", "b"),
      e("cards/lc-0001-two-sum/card.md", "c"),
      e("cards/lc-0001-two-sum/meta.json", "d"),
      e("cards/deep/nested/card.md", "f"),
      e("lists/x.md", "g"),
    ]);
    expect(got).toEqual([
      { dir: "cards/n-20261203-1200-x", cardId: "n-20261203-1200-x", cardPath: "cards/n-20261203-1200-x/card.md", cardSha: "a" },
      {
        dir: "cards/lc-0022-generate-parentheses",
        cardId: "lc-0022-generate-parentheses",
        cardPath: "cards/lc-0022-generate-parentheses/card.md",
        cardSha: "b",
        lc: { problemId: 22, slug: "generate-parentheses" },
      },
    ]);
  });

  it("metaPathsOf 也认笔记卡的 meta", () => {
    expect(metaPathsOf([e("cards/n-20261203-1200-x/meta.json", "a")]).map((x) => x.path)).toEqual(["cards/n-20261203-1200-x/meta.json"]);
  });
});

describe("staleMetas", () => {
  it("SHA 没变的一个字节都不读 —— 这就是 blob SHA 当缓存键的全部意义", () => {
    const known = new Map([["cards/lc-0001-two-sum/meta.json", "a"]]);
    const { fetch } = staleMetas([e("cards/lc-0001-two-sum/meta.json", "a")], known);
    expect(fetch).toEqual([]);
  });

  it("SHA 变了就重读", () => {
    const known = new Map([["cards/lc-0001-two-sum/meta.json", "a"]]);
    const { fetch } = staleMetas([e("cards/lc-0001-two-sum/meta.json", "b")], known);
    expect(fetch.map((x) => x.path)).toEqual(["cards/lc-0001-two-sum/meta.json"]);
  });

  it("没见过的题要读", () => {
    const { fetch } = staleMetas([e("cards/lc-0002-x/meta.json", "z")], new Map());
    expect(fetch).toHaveLength(1);
  });

  it("树里没有、本地有的，报成 gone —— 但调用方决定要不要删", () => {
    const known = new Map([["cards/lc-0009-old/meta.json", "k"]]);
    const { gone } = staleMetas([], known);
    expect(gone).toEqual(["cards/lc-0009-old/meta.json"]);
  });
});

describe("题单路径", () => {
  it("只认 lists/ 下一层的 .md", () => {
    const got = listPathsOf([
      e("lists/fall.md", "a"),
      e("lists/sub/deep.md", "b"),
      e("lists/notes.txt", "c"),
      e("cards/lc-0001-two-sum/meta.json", "d"),
      e("README.md", "f"),
    ]);
    expect(got.map((x) => x.path)).toEqual(["lists/fall.md"]);
  });
});

describe("cards/ 布局", () => {
  it("只认 cards/ 下的 meta.json", () => {
    const got = metaPathsOf([
      { path: "cards/lc-0347-top-k-frequent-elements/meta.json", sha: "a" },
      { path: "problems/0347-top-k-frequent-elements/meta.json", sha: "b" },
      { path: "cards/lc-0347-top-k-frequent-elements/card.md", sha: "c" },
    ]);
    expect(got.map((e) => e.path)).toEqual(["cards/lc-0347-top-k-frequent-elements/meta.json"]);
  });
});
