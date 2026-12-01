// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderBlocks } from "../../src/panel/markdownDom.js";
import { parseMarkdown } from "../../src/content/markdown.js";

/** innerHTML 只在断言里用 —— 实现里一个都不许有，下面有一条审计钉住 */
const html = (src: string): string => {
  const host = document.createElement("div");
  host.append(renderBlocks(parseMarkdown(src)));
  return host.innerHTML;
};

describe("渲染", () => {
  it("标题渲染成 h3 —— 面板里只有一档标题字阶", () => {
    expect(html("# 标题")).toContain("<h3>标题</h3>");
  });

  it("==高亮== 渲染成 mark（CSS 里 mark 已经有底色）", () => {
    expect(html("==亮==")).toContain("<mark>亮</mark>");
  });

  it("嵌套：mark 里套 strong", () => {
    expect(html("==**x**==")).toContain("<mark><strong>x</strong></mark>");
  });

  it("代码块渲染成 pre > code", () => {
    expect(html("```\na\n```")).toContain("<pre><code>a</code></pre>");
  });

  it("列表", () => {
    expect(html("1. 一\n2. 二")).toContain("<ol><li>一</li><li>二</li></ol>");
  });

  it("链接带 target 和 rel —— 开新标签页，且不把 opener 漏出去", () => {
    const out = html("[x](https://a.dev)");
    expect(out).toContain('target="_blank"');
    expect(out).toContain('rel="noopener noreferrer"');
  });

  it("图片用相对路径（§6.3：图存在 assets/ 下，正文写相对路径）", () => {
    const out = html("![截图](assets/a.png)");
    expect(out).toContain('src="assets/a.png"');
    expect(out).toContain('alt="截图"');
  });

  it("raw 渲染成源文本，一个字不少", () => {
    expect(html("| a | b |")).toContain("| a | b |");
  });
});

describe("不信任自己的文件", () => {
  it("<script> 当文字显示 —— DOM 里不出现 script 元素", () => {
    const host = document.createElement("div");
    host.append(renderBlocks(parseMarkdown("<script>alert(1)</script>")));
    expect(host.querySelector("script")).toBeNull();
    expect(host.textContent).toContain("<script>alert(1)</script>");
  });

  it("javascript: 链接不渲染成可点的 a，但也不吞掉", () => {
    const host = document.createElement("div");
    host.append(renderBlocks(parseMarkdown("[x](javascript:alert(1))")));
    expect(host.querySelector("a")).toBeNull();
    expect(host.textContent).toContain("javascript:");
  });

  it("源码审计：这个文件里不出现 innerHTML / outerHTML / insertAdjacentHTML", () => {
    // 按工作目录取，不用 import.meta.url —— 这个文件跑在 jsdom 下，
    // 那里的 import.meta.url 是 http: 而不是 file:，readFileSync 不收。
    const raw = readFileSync("src/panel/markdownDom.ts", "utf8");
    // 先剥注释 —— 注释里写清楚「为什么不用 innerHTML」是有价值的，那不是一行代码。
    // CSS 审计（tokens.test.ts）也是这么做的。
    const src = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    for (const bad of ["innerHTML", "outerHTML", "insertAdjacentHTML"]) {
      expect(src, bad).not.toContain(bad);
    }
  });
});

it("hr 渲染成 <hr> —— 42 份真题解在用 ---，原先它是三个横杠", () => {
  const host = document.createElement("div");
  host.append(renderBlocks([{ kind: "hr" }]));
  expect(host.querySelector("hr")).not.toBeNull();
  expect(host.textContent).toBe("");
});
