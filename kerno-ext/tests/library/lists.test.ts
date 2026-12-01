import { describe, expect, it, vi } from "vitest";
import { parseList } from "../../src/library/lists.js";

const FULL = `# 秋招冲刺

这一份按面试频率排，前 10 题必做。

| 题号 | 题目 | 难度 | 已做 | 复习次数 | 下次复习 |
| --- | --- | --- | --- | --- | --- |
| 1 | Two Sum | Easy | ✓ | 3 | 2026-11-20 |
| 104 | Maximum Depth of Binary Tree | Easy | ✓ | 1 | 2026-11-19 |
`;

describe("题单解析（§8.2）", () => {
  it("题号与行顺序是权威输入", () => {
    const got = parseList("lists/fall.md", FULL);
    expect(got.items.map((i) => i.problemId)).toEqual([1, 104]);
    expect(got.errors).toEqual([]);
  });

  it("标题取第一个 # 行", () => {
    expect(parseList("lists/fall.md", FULL).title).toBe("秋招冲刺");
  });

  it("没有标题就用文件名，不编一个「未命名题单」", () => {
    expect(parseList("lists/fall.md", "| 题号 |\n| --- |\n| 1 |\n").title).toBe("fall");
  });

  it("允许用户只写题号（§8.2）", () => {
    const got = parseList("lists/a.md", "| 题号 |\n| --- |\n| 1 |\n| 2 |\n");
    expect(got.items.map((i) => i.problemId)).toEqual([1, 2]);
  });

  it("缺列、多列、列名不同都照样读题号（§6.5）", () => {
    const md = "| id | 备注 | 我的优先级 |\n| --- | --- | --- |\n| 7 | 重做 | 高 |\n";
    expect(parseList("lists/a.md", md).items.map((i) => i.problemId)).toEqual([7]);
  });

  it("重复题号：首次出现留下，后续进 errors，整份仍可用（§8.2）", () => {
    const md = "| 题号 |\n| --- |\n| 5 |\n| 9 |\n| 5 |\n";
    const got = parseList("lists/a.md", md);
    expect(got.items.map((i) => i.problemId)).toEqual([5, 9]);
    expect(got.errors).toEqual([{ line: 5, kind: "duplicate" }]);
  });

  it("读不懂的行标行号，不整份作废（§6.5）", () => {
    const md = "| 题号 |\n| --- |\n| 1 |\n| 这行不是题号 |\n| 3 |\n";
    const got = parseList("lists/a.md", md);
    expect(got.items.map((i) => i.problemId)).toEqual([1, 3]);
    expect(got.errors).toEqual([{ line: 4, kind: "unparsable" }]);
  });

  it("123. 和 [123](url) 都取 123，URL 丢掉", () => {
    const md = "| 题号 |\n| --- |\n| 123. |\n| [456](https://leetcode.com/problems/x/) |\n";
    expect(parseList("lists/a.md", md).items.map((i) => i.problemId)).toEqual([123, 456]);
  });

  it("不发任何网络请求（§8.2：不抓取表格里的任意远程 URL）", () => {
    const spy = vi.fn();
    const saved = globalThis.fetch;
    globalThis.fetch = spy as unknown as typeof fetch;
    try {
      parseList("lists/a.md", "| 题号 |\n| --- |\n| [1](https://evil.example/x) |\n");
    } finally {
      globalThis.fetch = saved;
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it("表格外的正文不进 items", () => {
    expect(parseList("lists/a.md", FULL).items).toHaveLength(2);
  });

  it("表头行和分隔行不算错误", () => {
    expect(parseList("lists/a.md", FULL).errors).toEqual([]);
  });

  it("永不抛异常：空文件、没有表格、乱码都返回空题单", () => {
    for (const md of ["", "随便写点什么\n\n# 标题\n", "|||\n"]) {
      expect(() => parseList("lists/a.md", md)).not.toThrow();
    }
    expect(parseList("lists/a.md", "").items).toEqual([]);
  });

  it("负数和 0 不是题号", () => {
    const got = parseList("lists/a.md", "| 题号 |\n| --- |\n| 0 |\n| -3 |\n");
    expect(got.items).toEqual([]);
    expect(got.errors.map((e) => e.kind)).toEqual(["unparsable", "unparsable"]);
  });

  it("进度列过时也不影响成员（§8.2：读取时以题目元数据与事件为准）", () => {
    // 表里写着「已做 ✓、复习 3 次」，解析器一个字都不信 —— 它只取第一列
    const md = "| 题号 | 已做 | 复习次数 |\n| --- | --- | --- |\n| 42 | ✓ | 99 |\n";
    const got = parseList("lists/a.md", md);
    // 这张表没有「题目」「难度」列，所以显示列一个都不取 ——
    // 按列序硬取会把 ✓ 当成标题、99 当成难度（§6.5：认列名不认列序）。
    expect(got.items).toEqual([{ problemId: 42, line: 3, label: undefined, difficulty: undefined, slug: undefined }]);
  });
});

describe("按分类分成多张表（真实的 NeetCode 250 就是这个形状）", () => {
  const MULTI = `# NeetCode 250

## Arrays & Hashing

| 题号 | 题目 | 难度 |
| --- | --- | --- |
| 1929 | Concatenation of Array | Easy |
| 217 | Contains Duplicate | Easy |

## Two Pointers

| 题号 | 题目 | 难度 |
| --- | --- | --- |
| 125 | Valid Palindrome | Easy |
`;

  it("每一张表的表头都不算「读不懂」", () => {
    const got = parseList("lists/neetcode-250.md", MULTI);
    expect(got.errors).toEqual([]);
  });

  it("成员跨表按出现顺序合起来", () => {
    const got = parseList("lists/neetcode-250.md", MULTI);
    expect(got.items.map((i) => i.problemId)).toEqual([1929, 217, 125]);
  });

  it("分类标题是正文，不进成员", () => {
    expect(parseList("lists/a.md", MULTI).items).toHaveLength(3);
  });
});

describe("题单里的显示列（新题行要用）", () => {
  it("题目列留作显示，身份仍然只认题号", () => {
    const md = "| 题号 | 题目 | 难度 |\n| --- | --- | --- |\n| 1929 | Concatenation of Array | Easy |\n";
    const [item] = parseList("lists/a.md", md).items;
    expect(item!.problemId).toBe(1929);
    expect(item!.label).toBe("Concatenation of Array");
    expect(item!.difficulty).toBe("Easy");
  });

  it("题号写成链接时顺手留下 slug —— 新题行要能点开", () => {
    const md =
      "| 题号 | 题目 |\n| --- | --- |\n| [1929](https://leetcode.com/problems/concatenation-of-array/) | X |\n";
    const [item] = parseList("lists/a.md", md).items;
    expect(item!.problemId).toBe(1929);
    expect(item!.slug).toBe("concatenation-of-array");
  });

  it("不是 leetcode 题目链接就不当 slug 用", () => {
    const md = "| 题号 |\n| --- |\n| [1](https://evil.example/x) |\n";
    expect(parseList("lists/a.md", md).items[0]!.slug).toBe(undefined);
  });

  it("列名认不出来就不取 —— 按列序硬取会把「已做」当成标题", () => {
    const md = "| 题号 | 已做 | 复习次数 |\n| --- | --- | --- |\n| 42 | ✓ | 99 |\n";
    const [item] = parseList("lists/a.md", md).items;
    expect(item!.label).toBe(undefined);
    expect(item!.difficulty).toBe(undefined);
  });

  it("只有题号时这两列都是 undefined，不编", () => {
    const md = "| 题号 |\n| --- |\n| 7 |\n";
    const [item] = parseList("lists/a.md", md).items;
    expect(item!.label).toBe(undefined);
    expect(item!.difficulty).toBe(undefined);
  });
});
