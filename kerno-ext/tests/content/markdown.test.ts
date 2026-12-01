import { describe, expect, it } from "vitest";
import { parseMarkdown, type Block } from "../../src/content/markdown.js";

/** 只看块的种类，行内结构在下一组用例里钉 */
const kinds = (src: string): string[] => parseMarkdown(src).map((b) => b.kind);
const first = (src: string): Block => parseMarkdown(src)[0]!;

describe("块级结构（种类按 336 份 review.md 的实测排）", () => {
  it("# 标题 —— 336 份全都以它开头", () => {
    const b = first("# 33. 搜索旋转排序数组 · 复盘");
    expect(b.kind).toBe("heading");
    expect(b.kind === "heading" && b.level).toBe(1);
  });

  it("空行分段", () => {
    expect(kinds("第一段\n\n第二段")).toEqual(["paragraph", "paragraph"]);
  });

  it("同一段里的换行不分段 —— 用户的题解是一大段连续中文", () => {
    expect(kinds("第一行\n第二行")).toEqual(["paragraph"]);
  });

  it("有序列表", () => {
    const b = first("1. 判断是否命中\n2. 判断平路还是悬崖");
    expect(b.kind).toBe("list");
    expect(b.kind === "list" && b.ordered).toBe(true);
    expect(b.kind === "list" && b.items).toHaveLength(2);
  });

  it("无序列表（2C-2 的工具条会产出它）", () => {
    const b = first("- 一\n- 二");
    expect(b.kind === "list" && b.ordered).toBe(false);
  });

  it("代码围栏，带语言", () => {
    const b = first("```python\nwhile l <= r:\n    pass\n```");
    expect(b.kind).toBe("codeBlock");
    expect(b.kind === "codeBlock" && b.lang).toBe("python");
    expect(b.kind === "codeBlock" && b.text).toBe("while l <= r:\n    pass");
  });

  it("代码围栏里的 ** 和 == 不算标记", () => {
    const b = first("```\na ** b == c\n```");
    expect(b.kind === "codeBlock" && b.text).toBe("a ** b == c");
  });

  it("没闭合的围栏：到文件末尾为止都算代码，不抛", () => {
    const b = first("```\n还没写完");
    expect(b.kind === "codeBlock" && b.text).toBe("还没写完");
  });

  it("表格原样进 raw —— 一字不少（336 份里零例，但不能吞）", () => {
    const src = "| a | b |\n|---|---|\n| 1 | 2 |";
    const b = first(src);
    expect(b.kind).toBe("raw");
    expect(b.kind === "raw" && b.text).toBe(src);
  });

  it("裸 HTML 原样进 raw", () => {
    const b = first("<div>hi</div>");
    expect(b.kind).toBe("raw");
  });

  it("空文件给空数组，不抛", () => {
    expect(parseMarkdown("")).toEqual([]);
    expect(parseMarkdown("   \n\n  ")).toEqual([]);
  });

  it("真实的一份题解：标题 + 一大段", () => {
    const real = "# 33. 搜索旋转排序数组 · 复盘\n\n==**分析一，**==这题的逻辑其实是三层。";
    expect(kinds(real)).toEqual(["heading", "paragraph"]);
  });
});
