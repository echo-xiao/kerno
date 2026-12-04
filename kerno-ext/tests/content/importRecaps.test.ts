import { describe, expect, it } from "vitest";
import { IMPORT_MAX_BYTES, IMPORT_MAX_TOTAL_BYTES, buildImport, matchRecap, pickImportFiles } from "../../src/content/importRecaps.js";
import { drainPending, mergePending, noteFromFile, recapIds } from "../../src/content/importRecaps.js";

const known = new Map([[347, "top-k-frequent-elements"], [1, "two-sum"], [206, "reverse-linked-list"], [22, "generate-parentheses"]]);

// 2026-12-03 fix round 2（controller 定，最稳的赢）：只有三种算 LeetCode 题卡
//   (a) 文件名就是题号「22.md」，且题号在题库里；
//   (b) 第一行「22. 题名」（. ． 、 : ：，可带 #），题号在题库里，且题名就是这题的英文题名（不分大小写、不计标点，或就是 slug；可带 Notion id 尾巴）；
//   (c) 文件名「22. 题名.md」「22 题名 <notion id>.md」，题名同 (b)。
// 其余都是笔记。
describe("(a) 文件名只有题号", () => {
  it("「22.md」「dir/22.md」→ LeetCode 22；题库里没有 → null", () => {
    expect(matchRecap("347.md", "x", known)?.problemId).toBe(347);
    expect(matchRecap("dir/22.md", "x", known)).toEqual({ problemId: 22, slug: "generate-parentheses" });
    expect(matchRecap("9999.md", "x", known)).toBeNull();
    expect(matchRecap("20240501.md", "x", new Map([[20240501 % 100000, "z"]]))).toBeNull();
  });
  it("notes/2024.md：题库里有 2024 就算（prompt 让人这样起名）", () => {
    expect(matchRecap("notes/2024.md", "# 2024\n回顾", new Map([[2024, "maximize-the-confusion-of-an-exam"]]))?.problemId).toBe(2024);
    expect(matchRecap("notes/2024.md", "# 2024\n回顾", known)).toBeNull();
  });
});

describe("(b) 第一行「题号. 英文题名」", () => {
  it("题名对得上（不分大小写、不计标点、或就是 slug）→ 认", () => {
    expect(matchRecap("Untitled.md", "# 1. Two Sum\n正文", known)?.problemId).toBe(1);
    expect(matchRecap("a.md", "1．two sum", known)?.problemId).toBe(1);
    expect(matchRecap("a.md", "1、Two-Sum!", known)?.problemId).toBe(1);
    expect(matchRecap("a.md", "# 1：two-sum", known)?.problemId).toBe(1);
    expect(matchRecap("a.md", "347: Top K Frequent Elements 3f2a9b", known)?.problemId).toBe(347);
    expect(matchRecap("a.md", "\r\n# 22. Generate Parentheses\r\n正文", known)?.problemId).toBe(22);
  });
  it("front matter 之后的第一行非空行才是标题", () => {
    expect(matchRecap("a.md", "---\ntags: [lc]\n---\n\n# 22. Generate Parentheses\n", known)?.problemId).toBe(22);
    expect(matchRecap("a.md", "---\r\ntags: [lc]\r\n---\r\n# 22. Generate Parentheses\r\n", known)?.problemId).toBe(22);
  });
  it("题名对不上 → 笔记：「1. Introduction」「1、背景」「22. 括号生成」「206 … II」", () => {
    expect(matchRecap("a.md", "# 1. Introduction\n正文", known)).toBeNull();
    expect(matchRecap("a.md", "1、背景\n正文", known)).toBeNull();
    expect(matchRecap("a.md", "# 22. 括号生成\n正文", known)).toBeNull();
    expect(matchRecap("a.md", "206. Reverse Linked List II", known)).toBeNull();
    expect(matchRecap("a.md", "1. 两数之和 Two Sum", known)).toBeNull();
    expect(matchRecap("a.md", "1.", known)).toBeNull();
  });
  it("只看第一个非空行；只用空格隔开的第一行不算", () => {
    expect(matchRecap("Untitled.md", "前言\n\n# 2. Sum", new Map([[2, "sum"]]))).toBeNull();
    expect(matchRecap("Untitled.md", "\n# 2. Sum", new Map([[2, "sum"]]))?.problemId).toBe(2);
    expect(matchRecap("a.md", "# 22 Generate Parentheses", known)).toBeNull();
    expect(matchRecap("a.md", "#\n347 foo", known)).toBeNull();
  });
});

describe("(c) 文件名「题号. 英文题名」/「题号 英文题名 <notion id>」", () => {
  it("题名对得上 → 认", () => {
    expect(matchRecap("22 Generate Parentheses 1a2b3c.md", "正文", known)?.problemId).toBe(22);
    expect(matchRecap("dir/22. Generate Parentheses.md", "正文", known)?.problemId).toBe(22);
    expect(matchRecap("347、top-k-frequent-elements.md", "正文", known)?.problemId).toBe(347);
    expect(matchRecap("206 Reverse Linked List 0123456789abcdef0123456789abcdef.md", "x", known)?.problemId).toBe(206);
  });
  it("题名对不上 → 笔记（startsWith 不算）", () => {
    expect(matchRecap("206 Reverse Linked List II.md", "正文", known)).toBeNull();
    expect(matchRecap("206 Reverse Linked List II 1a2b.md", "正文", known)).toBeNull();
    expect(matchRecap("22 括号生成 1a2b3c.md", "# 22 括号生成", known)).toBeNull();
    expect(matchRecap("347. 前K个高频元素 3f2a.md", "正文", known)).toBeNull();
    expect(matchRecap("2024 回顾.md", "# 2024 回顾\n正文", new Map([[2024, "x"]]))).toBeNull();
    expect(matchRecap("2024.11.02 复盘.md", "2024.11.02 复盘", new Map([[2024, "x"]]))).toBeNull();
  });
});

describe("buildImport：其余都是笔记", () => {
  it("「# 1. Introduction」「1、背景」「22. 括号生成」→ notes，不碰 LeetCode 卡", () => {
    const r = buildImport(
      [
        { fileName: "a.md", text: "# 1. Introduction\n正文" },
        { fileName: "b.md", text: "1、背景\n正文" },
        { fileName: "c.md", text: "22. 括号生成\n正文" },
        { fileName: "2024 回顾.md", text: "# 2024 回顾\n正文" },
      ],
      known,
    );
    expect(r.items).toEqual([]);
    expect(r.pending).toEqual([]);
    expect(r.notes.map((n) => n.title)).toEqual(["1. Introduction", "1、背景", "22. 括号生成", "2024 回顾"]);
  });
  it("「22.md」「# 22. Generate Parentheses」→ LeetCode 22", () => {
    expect(buildImport([{ fileName: "22.md", text: "随便" }], known).items.map((i) => i.problemId)).toEqual([22]);
    expect(buildImport([{ fileName: "x.md", text: "# 22. Generate Parentheses\n正文" }], known).items.map((i) => i.problemId)).toEqual([22]);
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
        { fileName: "dir/1.md", text: "B" },
        { fileName: "foo.md", text: "x" },
      ],
      known,
    );
    expect(r.items).toEqual([{ problemId: 1, slug: "two-sum", text: "A\r\n" }]);
    // 看不出题号的 foo.md 建成笔记；只有标题那一行 → card.md 留着它（字不丢）
    expect(r.notes).toEqual([{ title: "x", text: "x" }]);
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
  it("只有 (a)「22.md」和第一行「22. 题名」进 pending（带文件名，补到时再按规则认一遍）", () => {
    const r = buildImport(
      [
        { fileName: "22.md", text: "# 22. 括号生成" },
        { fileName: "x.md", text: "# 1. Introduction\n正文" },
        { fileName: "22 Generate Parentheses.md", text: "正文" },
        { fileName: "笔记.md", text: "随便写写" },
      ],
      new Map(),
    );
    expect(r.items).toEqual([]);
    expect(r.pending).toEqual([
      { ids: [22], fileName: "22.md", text: "# 22. 括号生成" },
      { ids: [1], fileName: "x.md", text: "# 1. Introduction\n正文" },
    ]);
    // 文件名带题名的 (c) 确认不了 → 笔记，不排队
    expect(r.notes.map((n) => n.title)).toEqual(["正文", "随便写写"]);
    expect(r.skipped).toBe(0);
  });

  it("题号在题库里、题名对不上 → 笔记，不进 pending", () => {
    const r = buildImport([{ fileName: "x.md", text: "# 1. Introduction\n正文" }], known);
    expect(r.pending).toEqual([]);
    expect(r.notes).toEqual([{ title: "1. Introduction", text: "正文" }]);
  });

  it("recapIds：只认 (a) 和第一行的形状，文件名优先，去重", () => {
    expect(recapIds("347.md", "# 22. x")).toEqual([347, 22]);
    expect(recapIds("347. 前K个.md", "# 22. x")).toEqual([22]);
    expect(recapIds("2024-05-01 记.md", "# 22. x")).toEqual([22]);
    expect(recapIds("x.md", "22. 括号生成\n正文")).toEqual([22]);
    expect(recapIds("x.md", "# 2024 回顾\n正文")).toEqual([]);
    expect(recapIds("note.md", "2024-11-02 复习\n正文")).toEqual([]);
    expect(recapIds("2024.11.02 复盘.md", "2024.11.02 复盘")).toEqual([]);
  });

  it("mergePending：同一题号只留先来的", () => {
    const a = { ids: [22], text: "a" };
    expect(mergePending([a], [{ ids: [22], text: "b" }, { ids: [1], text: "c" }]).pending).toEqual([a, { ids: [1], text: "c" }]);
  });

  it("drainPending：补到的按规则再认一遍 —— 对上的写进题卡，题号都到了却对不上的变笔记，其余留着", () => {
    const r = drainPending(
      [
        { ids: [22], fileName: "22.md", text: "a" },
        { ids: [1], fileName: "x.md", text: "# 1. Introduction\n正文" },
        { ids: [347], fileName: "y.md", text: "# 347. Top K Frequent Elements\n正文" },
        { ids: [9], fileName: "9.md", text: "c" },
        // 旧版本排进来的（没有 fileName）：只按第一行认
        { ids: [206], text: "# 206. Reverse Linked List II\n正文" },
      ],
      known,
    );
    expect(r.items).toEqual([
      { problemId: 22, slug: "generate-parentheses", text: "a" },
      { problemId: 347, slug: "top-k-frequent-elements", text: "# 347. Top K Frequent Elements\n正文" },
    ]);
    expect(r.notes).toEqual([
      { title: "1. Introduction", text: "正文" },
      { title: "206. Reverse Linked List II", text: "正文" },
    ]);
    expect(r.rest).toEqual([{ ids: [9], fileName: "9.md", text: "c" }]);
  });
});

describe("看不出题号 → 自己的笔记（spec 2026-12-03 onboarding-import §4.1）", () => {
  it("标题 = 第一行去掉开头的 # 和空白；正文 = 去掉标题那一行（和紧跟的空行）后的原文", () => {
    expect(noteFromFile("x.md", "# 间隔重复怎么做\n\n正文 **一** 句\n\n#学习\n")).toEqual({ title: "间隔重复怎么做", text: "正文 **一** 句\n\n#学习\n" });
    expect(noteFromFile("x.md", "\uFEFF##   读书笔记  \r\n第二行")).toEqual({ title: "读书笔记", text: "第二行" });
    expect(noteFromFile("x.md", "# 标题\r\n\r\n正文\r\n")).toEqual({ title: "标题", text: "正文\r\n" });
  });
  it("YAML front matter 不当标题：标题是后面的第一行非空行，front matter 留在正文里", () => {
    const md = "---\ntags: [读书]\ncreated: 2024-01-01\n---\n\n# 真正的标题\n\n正文\n";
    expect(noteFromFile("x.md", md)).toEqual({ title: "真正的标题", text: "---\ntags: [读书]\ncreated: 2024-01-01\n---\n\n正文\n" });
    expect(noteFromFile("x.md", "---\r\na: 1\r\n---\r\n标题\r\n正文")).toEqual({ title: "标题", text: "---\r\na: 1\r\n---\r\n正文" });
  });
  it("只有标题 → card.md 留标题那一行（不留空文件、字不丢）", () => {
    expect(noteFromFile("x.md", "# 只有标题\n")).toEqual({ title: "只有标题", text: "# 只有标题\n" });
    expect(noteFromFile("x.md", "\n\n只有标题")).toEqual({ title: "只有标题", text: "只有标题" });
  });
  it("第一行非空行超过 200 字 → 用文件名（去 .md、去路径），正文是全文", () => {
    expect(noteFromFile("dir/间隔 重复.md", "\n正文\n第二行")).toEqual({ title: "正文", text: "第二行" });
    const long = "长".repeat(201);
    expect(noteFromFile("短标题.MD", `${long}\n下一行`)).toEqual({ title: "短标题", text: `${long}\n下一行` });
    expect(noteFromFile("x.md", `# ${"长".repeat(200)}`)?.title).toBe("长".repeat(200));
  });
  it("第一行和文件名都不行 → null（跳过）", () => {
    expect(noteFromFile(".md", "#\n#")).toBeNull();
    expect(noteFromFile(".md", `${"长".repeat(201)}`)).toBeNull();
    expect(noteFromFile(`${"a".repeat(201)}.md`, `#\n${"长".repeat(201)}`)).toBeNull();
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
  it("front matter 的笔记再导一次：标题是真标题，不会都当成「---」互相去重", () => {
    const files = [
      { fileName: "a.md", text: "---\ntags: [x]\n---\n# 甲\n正文" },
      { fileName: "b.md", text: "---\ntags: [y]\n---\n# 乙\n正文" },
    ];
    expect(buildImport(files, known, new Set(["---"])).notes.map((n) => n.title)).toEqual(["甲", "乙"]);
    expect(buildImport(files, known, new Set(["甲"])).notes.map((n) => n.title)).toEqual(["乙"]);
  });
  it("笔记也算进总量上限", () => {
    const big = "a".repeat(150 * 1024);
    const files = Array.from({ length: 50 }, (_, i) => ({ fileName: `n${i}.md`, text: `# t${i}\n${big}` }));
    const r = buildImport(files, known);
    expect(r.notes.length).toBe(Math.floor(IMPORT_MAX_TOTAL_BYTES / (big.length + 5)));
    expect(r.skipped).toBe(50 - r.notes.length);
  });
});
