import { describe, expect, it } from "vitest";
import { IMPORT_MAX_BYTES, IMPORT_MAX_TOTAL_BYTES, buildImport, matchRecap, pickImportFiles } from "../../src/content/importRecaps.js";
import { drainPending, mergePending, noteFromFile, recapIds } from "../../src/content/importRecaps.js";

const known = new Map([[347, "top-k-frequent-elements"], [1, "two-sum"]]);

describe("matchRecap", () => {
  it("文件名以题号开头", () => {
    expect(matchRecap("347. 前K个高频元素 3f2a.md", "正文", known)).toEqual({ problemId: 347, slug: "top-k-frequent-elements" });
    expect(matchRecap("347.md", "x", known)?.problemId).toBe(347);
    expect(matchRecap("dir/22.md", "x", new Map([[22, "generate-parentheses"]]))?.problemId).toBe(22);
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
    expect(matchRecap("Untitled.md", "前言\n\n# 2. Sum", new Map([[2, "x"]]))).toBeNull();
    expect(matchRecap("Untitled.md", "\n# 2. Sum", new Map([[2, "x"]]))?.problemId).toBe(2);
  });
  it("题号后可接 . ． 、 : ：；文件名还可以只有题号", () => {
    expect(matchRecap("347、前K.md", "x", known)?.problemId).toBe(347);
    expect(matchRecap("347：前K.md", "x", known)?.problemId).toBe(347);
    expect(matchRecap("347:前K.md", "x", known)?.problemId).toBe(347);
    expect(matchRecap("347．前K.md", "x", known)?.problemId).toBe(347);
    expect(matchRecap("a.md", "1．两数之和", known)?.problemId).toBe(1);
    expect(matchRecap("a.md", "1、两数之和", known)?.problemId).toBe(1);
    expect(matchRecap("a.md", "# 1：两数之和", known)?.problemId).toBe(1);
    expect(matchRecap("a.md", "#\n347 foo", known)).toBeNull();
  });
});

describe("只用空格隔开的题号不算（防「2024 回顾」写进 LeetCode 2024 的卡）", () => {
  const k = new Map([[2024, "maximize-the-confusion-of-an-exam"], [22, "generate-parentheses"]]);
  it("「# 2024 回顾」「2024 回顾」→ 笔记，不进 2024 的卡", () => {
    expect(recapIds("x.md", "# 2024 回顾\n正文")).toEqual([]);
    expect(recapIds("2024 回顾.md", "正文")).toEqual([]);
    expect(recapIds("x.md", "2024 回顾")).toEqual([]);
    expect(recapIds("x.md", "# 2024")).toEqual([]);
    // 点号日期「2024.11.02」：分隔符后面紧跟数字的不算
    expect(recapIds("2024.11.02 复盘.md", "2024.11.02 复盘")).toEqual([]);
    expect(recapIds("2024-05-01 记.md", "2024-11-02 复习")).toEqual([]);
    expect(matchRecap("2024 回顾.md", "# 2024 回顾\n正文", k)).toBeNull();
    const r = buildImport([{ fileName: "2024 回顾.md", text: "# 2024 回顾\n正文" }], k);
    expect(r.items).toEqual([]);
    expect(r.pending).toEqual([]);
    expect(r.notes).toEqual([{ title: "2024 回顾", text: "正文" }]);
  });
  it("「22. 括号生成」「# 22. 括号生成」「22.md」→ LeetCode 22", () => {
    expect(recapIds("x.md", "22. 括号生成")).toEqual([22]);
    expect(recapIds("x.md", "# 22. 括号生成")).toEqual([22]);
    expect(recapIds("22.md", "正文")).toEqual([22]);
    expect(recapIds("22. Generate Parentheses.md", "正文")).toEqual([22]);
    expect(buildImport([{ fileName: "x.md", text: "# 22. 括号生成\n正文" }], k).items.map((i) => i.problemId)).toEqual([22]);
  });
  it("空格隔开、题库里有、后面就是这题的英文题名（Notion 导出）→ 仍认", () => {
    expect(matchRecap("22 Generate Parentheses 1a2b3c.md", "正文", k)?.problemId).toBe(22);
    expect(matchRecap("x.md", "# 22 Generate Parentheses\n正文", k)?.problemId).toBe(22);
    // 中文题名对不上英文 slug，没法确认 → 笔记
    expect(matchRecap("22 括号生成 1a2b3c.md", "# 22 括号生成", k)).toBeNull();
    // 题库里还没有：确认不了，不进等待队列
    expect(buildImport([{ fileName: "22 Generate Parentheses.md", text: "正文" }], new Map()).pending).toEqual([]);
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
        { fileName: "1. 副本.md", text: "B" },
        { fileName: "foo.md", text: "x" },
      ],
      known,
    );
    expect(r.items).toEqual([{ problemId: 1, slug: "two-sum", text: "A\r\n" }]);
    // 看不出题号的 foo.md 现在建成笔记（spec 2026-12-03 onboarding-import §4.1），不算跳过
    expect(r.notes).toEqual([{ title: "x", text: "" }]);
    expect(r.skipped).toBe(1);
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
    expect(r.notes).toEqual([{ title: "随便写写", text: "" }]);
    expect(r.skipped).toBe(0);
  });

  it("recapIds：文件名优先，标题其次，去重", () => {
    expect(recapIds("347. 前K个.md", "# 22. x")).toEqual([347, 22]);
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

describe("看不出题号 → 自己的笔记（spec 2026-12-03 onboarding-import §4.1）", () => {
  it("标题 = 第一行去掉开头的 # 和空白；正文 = 去掉标题那一行（和紧跟的空行）后的原文", () => {
    expect(noteFromFile("x.md", "# 间隔重复怎么做\n\n正文 **一** 句\n\n#学习\n")).toEqual({ title: "间隔重复怎么做", text: "正文 **一** 句\n\n#学习\n" });
    expect(noteFromFile("x.md", "\uFEFF##   读书笔记  \r\n第二行")).toEqual({ title: "读书笔记", text: "第二行" });
  });
  it("第一行空或超过 200 字 → 用文件名（去 .md、去路径），正文是全文", () => {
    expect(noteFromFile("dir/间隔 重复.md", "\n正文")).toEqual({ title: "间隔 重复", text: "正文" });
    const long = "长".repeat(201);
    expect(noteFromFile("短标题.MD", `${long}\n下一行`)).toEqual({ title: "短标题", text: `${long}\n下一行` });
    expect(noteFromFile("x.md", `# ${"长".repeat(200)}`)?.title).toBe("长".repeat(200));
  });
  it("第一行和文件名都不行 → null（跳过）", () => {
    expect(noteFromFile(".md", "\n正文")).toBeNull();
    expect(noteFromFile(`${"a".repeat(201)}.md`, "#\n正文")).toBeNull();
  });
  it("buildImport：有题号照旧、没有题号建笔记；本机已有同标题的笔记卡 → 跳过", () => {
    const r = buildImport(
      [
        { fileName: "1.md", text: "# 1. Two Sum" },
        { fileName: "a.md", text: "# 已经有了\n旧的" },
        { fileName: "b.md", text: "# 新的一篇\n正文" },
        { fileName: "c.md", text: "# 新的一篇\n同一批同名的照建（cardId 加后缀）" },
      ],
      known,
      new Set(["已经有了"]),
    );
    expect(r.items.map((i) => i.problemId)).toEqual([1]);
    expect(r.notes).toEqual([
      { title: "新的一篇", text: "正文" },
      { title: "新的一篇", text: "同一批同名的照建（cardId 加后缀）" },
    ]);
    expect(r.skipped).toBe(1);
  });
  it("笔记也算进总量上限", () => {
    const big = "a".repeat(150 * 1024);
    const files = Array.from({ length: 50 }, (_, i) => ({ fileName: `n${i}.md`, text: `# t${i}\n${big}` }));
    const r = buildImport(files, known);
    expect(r.notes.length).toBe(Math.floor(IMPORT_MAX_TOTAL_BYTES / (big.length + 5)));
    expect(r.skipped).toBe(50 - r.notes.length);
  });
});
