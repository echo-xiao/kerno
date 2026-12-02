import { describe, expect, it } from "vitest";
import { IMPORT_MAX_BYTES, IMPORT_MAX_TOTAL_BYTES, buildImport, matchRecap, pickImportFiles } from "../../src/content/importRecaps.js";
import { drainPending, mergePending, recapIds } from "../../src/content/importRecaps.js";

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

describe("buildImport 兜底", () => {
  it("空白正文跳过，算 skipped", () => {
    const r = buildImport([{ fileName: "1.md", text: " \n " }], known);
    expect(r.items).toEqual([]);
    expect(r.skipped).toBe(1);
  });
  it("单篇上限按字节算：中文字数没超、UTF-8 字节超了 → 不要", () => {
    const zh = "中".repeat(Math.floor(IMPORT_MAX_BYTES / 2)); // 字符数 < 上限，字节数 = 1.5 倍上限
    expect(zh.length).toBeLessThan(IMPORT_MAX_BYTES);
    const r = buildImport([{ fileName: "1.md", text: zh }], known);
    expect(r.items).toEqual([]);
    expect(r.skipped).toBe(1);
  });
  it("总量超 5 MB 的后面不要", () => {
    const big = "a".repeat(150 * 1024);
    const k = new Map(Array.from({ length: 50 }, (_, i) => [i + 1, `s${i}`] as [number, string]));
    const files = Array.from({ length: 50 }, (_, i) => ({ fileName: `${i + 1}.md`, text: big }));
    const r = buildImport(files, k);
    expect(r.items.length).toBe(Math.floor(IMPORT_MAX_TOTAL_BYTES / big.length));
  });
});

describe("等题库补到再写（新用户刚连上，题库是空的）", () => {
  it("看得出题号、题库里没有 → pending，不算跳过", () => {
    const r = buildImport([{ fileName: "22.md", text: "# 22. 括号生成" }, { fileName: "笔记.md", text: "随便写写" }], new Map());
    expect(r.items).toEqual([]);
    expect(r.pending).toEqual([{ ids: [22], text: "# 22. 括号生成" }]);
    expect(r.skipped).toBe(1);
  });

  it("recapIds：文件名优先，标题其次，去重", () => {
    expect(recapIds("347 前K个.md", "# 22. x")).toEqual([347, 22]);
    expect(recapIds("2024-05-01 记.md", "# 22. x")).toEqual([22]);
  });

  it("mergePending：同一题号只留先来的", () => {
    const a = { ids: [22], text: "a" };
    expect(mergePending([a], [{ ids: [22], text: "b" }, { ids: [1], text: "c" }]).pending).toEqual([a, { ids: [1], text: "c" }]);
  });

  it("drainPending：题库补到的拿出来写，其余留着", () => {
    const r = drainPending([{ ids: [22], text: "a" }, { ids: [1], text: "c" }], new Map([[22, "generate-parentheses"]]));
    expect(r.items).toEqual([{ problemId: 22, slug: "generate-parentheses", text: "a" }]);
    expect(r.rest).toEqual([{ ids: [1], text: "c" }]);
  });
});

describe("第一行不带 #（2026-12-02 prompt 改成「22. 括号生成」）", () => {
  it("「22. 括号生成」认出 22；日期行不当题号", () => {
    expect(recapIds("note.md", "22. 括号生成\n正文")).toEqual([22]);
    expect(recapIds("note.md", "2024-11-02 复习\n正文")).toEqual([]);
  });
});
