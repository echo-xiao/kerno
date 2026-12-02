import { describe, expect, it } from "vitest";
import { buildImport, matchRecap, pickImportFiles } from "../../src/content/importRecaps.js";

const known = new Map([[347, "top-k-frequent-elements"], [1, "two-sum"]]);

describe("matchRecap", () => {
  it("文件名以题号开头", () => {
    expect(matchRecap("347 前K个高频元素 3f2a.md", "正文", known)).toEqual({ problemId: 347, slug: "top-k-frequent-elements" });
    expect(matchRecap("347.md", "x", known)?.problemId).toBe(347);
  });
  it("文件名没有题号就看第一行标题", () => {
    expect(matchRecap("Untitled.md", "# 1. 两数之和\n正文", known)?.problemId).toBe(1);
  });
  it("题库里没有这道题 → null（不新建卡片）", () => {
    expect(matchRecap("9999.md", "x", known)).toBeNull();
    expect(matchRecap("notes.md", "没有题号", known)).toBeNull();
  });
});

describe("matchRecap 边界", () => {
  it("文件名题号不在题库 → 退到标题；日期型文件名不当题号", () => {
    expect(matchRecap("2024 复盘.md", "# 347. 前 K 个高频元素\n正文", known)?.problemId).toBe(347);
    expect(matchRecap("2024-05-01 复盘.md", "# 1. 两数之和", known)?.problemId).toBe(1);
    expect(matchRecap("20240501.md", "x", new Map([[20240501 % 100000, "z"]]))).toBeNull();
  });
  it("标题只看第一个非空行", () => {
    expect(matchRecap("Untitled.md", "前言\n\n# 2 Sum", new Map([[2, "x"]]))).toBeNull();
    expect(matchRecap("Untitled.md", "\n# 2 Sum", new Map([[2, "x"]]))?.problemId).toBe(2);
  });
  it("题号后可接 、 : ： 或行尾", () => {
    expect(matchRecap("347、前K.md", "x", known)?.problemId).toBe(347);
    expect(matchRecap("347：前K.md", "x", known)?.problemId).toBe(347);
    expect(matchRecap("a.md", "# 1", known)?.problemId).toBe(1);
    expect(matchRecap("a.md", "#\n347 foo", known)).toBeNull();
  });
});

describe("pickImportFiles / buildImport", () => {
  it("只收 .md，超 200KB 的不要，最多 500 个", () => {
    const list = [
      { name: "1.md", size: 10 },
      { name: "2.txt", size: 10 },
      { name: "3.md", size: 200 * 1024 + 1 },
      ...Array.from({ length: 600 }, (_, i) => ({ name: `${i + 10}.md`, size: 1 })),
    ];
    const r = pickImportFiles(list);
    expect(r.accepted.length).toBe(500);
    expect(r.accepted[0]).toBe(0);
    expect(r.accepted).not.toContain(1);
    expect(r.accepted).not.toContain(2);
  });
  it("同一题只取第一份，文本原样，数不上的算跳过", () => {
    const r = buildImport(
      [
        { fileName: "1.md", text: "A\r\n" },
        { fileName: "1 副本.md", text: "B" },
        { fileName: "foo.md", text: "x" },
      ],
      known,
    );
    expect(r.items).toEqual([{ problemId: 1, slug: "two-sum", text: "A\r\n" }]);
    expect(r.skipped).toBe(2);
  });
});
