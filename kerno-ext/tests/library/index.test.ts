import { describe, expect, it } from "vitest";
import { listPathsOf, metaPathsOf, staleMetas } from "../../src/library/index.js";

const e = (path: string, sha: string) => ({ path, sha });

describe("metaPathsOf", () => {
  it("只认每道题的 meta.json", () => {
    const got = metaPathsOf([
      e("problems/0001-two-sum/meta.json", "a"),
      e("problems/0001-two-sum/prompt.md", "b"),
      e("problems/0001-two-sum/solution_1.py", "c"),
      e("reviews/2026-11.jsonl", "d"),
      e("journey.json", "e"),
    ]);
    expect(got.map((x) => x.path)).toEqual(["problems/0001-two-sum/meta.json"]);
  });
});

describe("staleMetas", () => {
  it("SHA 没变的一个字节都不读 —— 这就是 blob SHA 当缓存键的全部意义", () => {
    const known = new Map([["problems/0001-two-sum/meta.json", "a"]]);
    const { fetch } = staleMetas([e("problems/0001-two-sum/meta.json", "a")], known);
    expect(fetch).toEqual([]);
  });

  it("SHA 变了就重读", () => {
    const known = new Map([["problems/0001-two-sum/meta.json", "a"]]);
    const { fetch } = staleMetas([e("problems/0001-two-sum/meta.json", "b")], known);
    expect(fetch.map((x) => x.path)).toEqual(["problems/0001-two-sum/meta.json"]);
  });

  it("没见过的题要读", () => {
    const { fetch } = staleMetas([e("problems/0002-x/meta.json", "z")], new Map());
    expect(fetch).toHaveLength(1);
  });

  it("树里没有、本地有的，报成 gone —— 但调用方决定要不要删", () => {
    const known = new Map([["problems/0009-old/meta.json", "k"]]);
    const { gone } = staleMetas([], known);
    expect(gone).toEqual(["problems/0009-old/meta.json"]);
  });
});

describe("题单路径", () => {
  it("只认 lists/ 下一层的 .md", () => {
    const got = listPathsOf([
      e("lists/fall.md", "a"),
      e("lists/sub/deep.md", "b"),
      e("lists/notes.txt", "c"),
      e("problems/0001-two-sum/meta.json", "d"),
      e("README.md", "f"),
    ]);
    expect(got.map((x) => x.path)).toEqual(["lists/fall.md"]);
  });
});
