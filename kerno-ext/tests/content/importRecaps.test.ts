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
