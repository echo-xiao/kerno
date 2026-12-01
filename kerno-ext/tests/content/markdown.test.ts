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

/** 取第一段的行内结构 */
const inlineOf = (src: string) => {
  const b = parseMarkdown(src)[0]!;
  if (b.kind !== "paragraph") throw new Error(`不是段落：${b.kind}`);
  return b.inline;
};

describe("行内标记", () => {
  it("纯文字", () => {
    expect(inlineOf("就是一句话")).toEqual([{ kind: "text", text: "就是一句话" }]);
  });

  it("**粗体**（101/336 份有）", () => {
    expect(inlineOf("前**粗**后")).toEqual([
      { kind: "text", text: "前" },
      { kind: "strong", children: [{ kind: "text", text: "粗" }] },
      { kind: "text", text: "后" },
    ]);
  });

  it("==高亮== —— 用户自己的写法，标准 markdown 没有", () => {
    expect(inlineOf("==亮==")).toEqual([
      { kind: "mark", children: [{ kind: "text", text: "亮" }] },
    ]);
  });

  it("==**嵌套**== —— 真实数据里就是这个形状（==**分析一，**==）", () => {
    expect(inlineOf("==**分析一，**==这题")).toEqual([
      {
        kind: "mark",
        children: [{ kind: "strong", children: [{ kind: "text", text: "分析一，" }] }],
      },
      { kind: "text", text: "这题" },
    ]);
  });

  it("行内代码（13/336 份有），里面的 ** 不是粗体", () => {
    expect(inlineOf("`a ** b`")).toEqual([{ kind: "code", text: "a ** b" }]);
  });

  it("链接", () => {
    expect(inlineOf("见 [这里](https://x.dev)")).toEqual([
      { kind: "text", text: "见 " },
      { kind: "link", href: "https://x.dev", children: [{ kind: "text", text: "这里" }] },
    ]);
  });

  it("图片 —— 仓库里现在零张，但 2C-2 插了图这里要显示得出来", () => {
    expect(inlineOf("![截图](assets/a.png)")).toEqual([
      { kind: "image", src: "assets/a.png", alt: "截图" },
    ]);
  });

  it("单个 == 当普通文字 —— 奇数个标记不许吞掉内容", () => {
    expect(inlineOf("a == b")).toEqual([{ kind: "text", text: "a == b" }]);
  });

  it("未闭合的 ** 当普通文字", () => {
    expect(inlineOf("前**没收尾")).toEqual([{ kind: "text", text: "前**没收尾" }]);
  });

  it("截断的 ![]( 不抛，当普通文字", () => {
    expect(() => inlineOf("![alt](assets/a.png")).not.toThrow();
    expect(inlineOf("![alt](assets/a.png")[0]!.kind).toBe("text");
  });

  it("一行里两组高亮各自配对", () => {
    const got = inlineOf("==一== 和 ==二==");
    expect(got.filter((n) => n.kind === "mark")).toHaveLength(2);
  });

  it("标题里的行内标记也解析", () => {
    const b = parseMarkdown("# 33. **搜索**旋转")[0]!;
    expect(b.kind === "heading" && b.inline.some((n) => n.kind === "strong")).toBe(true);
  });
});

describe("高亮的两种写法读出来是同一棵树", () => {
  it("==x== 和 <mark>x</mark> 等价", () => {
    expect(parseMarkdown("<mark>高亮</mark>")).toEqual(parseMarkdown("==高亮=="));
  });

  it("<mark> 开头的段落**不是** raw —— 迁移之后那 101 份都是这个形状", () => {
    // `UNSUPPORTED` 原先是 /^(\||<[a-zA-Z])/：以 < 开头的行一律判 raw。
    // 迁移后第一段就是 `<mark>**分析一，**</mark>…` —— 那条宽正则会把 101 份
    // 全判成 raw，整段变源文本显示，而且按「raw 就拒绝打开编辑器」会连编辑一起锁死。
    const [block] = parseMarkdown("<mark>**分析一，**</mark>这给题目的逻辑");
    expect(block?.kind).toBe("paragraph");
  });

  it("<mark> 里套 **粗体**（语料里那 101 份的形状）", () => {
    expect(parseMarkdown("<mark>**粗**</mark>")).toEqual([
      {
        kind: "paragraph",
        inline: [
          { kind: "mark", children: [{ kind: "strong", children: [{ kind: "text", text: "粗" }] }] },
        ],
      },
    ]);
  });

  it("块级裸 HTML 仍然是 raw —— 表格和 div 我们真的不支持", () => {
    expect(parseMarkdown("<div>x</div>")[0]?.kind).toBe("raw");
    expect(parseMarkdown("| a | b |")[0]?.kind).toBe("raw");
    expect(parseMarkdown("<table><tr><td>1</td></tr></table>")[0]?.kind).toBe("raw");
  });

  it("没闭合的 <mark> 原样当文字 —— 不吞内容", () => {
    const [block] = parseMarkdown("<mark>没关");
    expect(block?.kind).toBe("paragraph");
    expect(JSON.stringify(block)).toContain("<mark>没关");
  });
});

describe("--- 是分隔线，不是一段文字（42 份真题解在用）", () => {
  it("单独一行 --- → hr", () => {
    expect(parseMarkdown("---")).toEqual([{ kind: "hr" }]);
  });

  it("前后有正文时也认", () => {
    expect(parseMarkdown("上\n\n---\n\n下").map((b) => b.kind)).toEqual([
      "paragraph",
      "hr",
      "paragraph",
    ]);
  });

  it("三个以上也算；`-- -` 这种不算", () => {
    expect(parseMarkdown("-----")).toEqual([{ kind: "hr" }]);
    expect(parseMarkdown("-- -")[0]?.kind).toBe("paragraph");
  });

  it("`- 甲` 还是列表，没被分隔线那条抢走", () => {
    expect(parseMarkdown("- 甲")[0]?.kind).toBe("list");
  });
});
