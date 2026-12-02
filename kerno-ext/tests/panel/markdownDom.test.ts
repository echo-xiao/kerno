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
  it("#标签 显示成小标签；C#、行内代码里的 # 不算", () => {
    expect(html("选择了就+1。#组合")).toContain('+1。<span class="tag">#组合</span>');
    expect(html("#面试/字节 #堆，结束")).toBe('<p><span class="tag">#面试/字节</span> <span class="tag">#堆</span>，结束</p>');
    expect(html("用 C# 写")).not.toContain("tag");
    expect(html("`a #b`")).not.toContain("tag");
    expect(html("见 x.com/#a 和 a#b")).not.toContain("tag");
    // 编辑器不出标签 span：contenteditable 回车会把它的样式抄成空壳
    const host = document.createElement("div");
    host.append(renderBlocks(parseMarkdown("就+1。#组合"), {}, { tags: false }));
    expect(host.innerHTML).toBe("<p>就+1。#组合</p>");
  });

  it("标题的标签跟着层级走 —— 字阶只有一档是 CSS 的事，不该由标记承担", () => {
    // 原先一律渲染成 h3，于是层级丢在 DOM 里，而 domToMarkdown 要靠标签名
    // 把 `# / ## / ###` 还原回去 —— 丢了就往返不相等。
    expect(html("# 标题")).toContain("<h1>标题</h1>");
    expect(html("## 二级")).toContain("<h2>二级</h2>");
    expect(html("### 三级")).toContain("<h3>三级</h3>");
  });

  it("代码块的语言写进 class —— 不写就还原不出 ```js 那一行", () => {
    expect(html("```js\nconst x = 1;\n```")).toContain('<code class="language-js">');
    expect(html("```\nx\n```")).toContain("<code>");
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

describe("仓库里的图（2026-12-02 真机：一张都显示不出来）", () => {
  const render = (src: string, images: Record<string, string>) => {
    const host = document.createElement("div");
    host.append(renderBlocks(parseMarkdown(src), images));
    return host.querySelector("img")!;
  };

  it("相对路径 → 用 images 里的 data URL 显示，原路径留在 data-src", () => {
    const img = render("![](assets/a.png)", { "assets/a.png": "data:image/png;base64,AA==" });
    expect(img.getAttribute("src")).toBe("data:image/png;base64,AA==");
    expect(img.dataset.src).toBe("assets/a.png");
  });

  it("还没读到（images 里没有）→ 不给一个必然 404 的 src，标成加载中", () => {
    const img = render("![](assets/a.png)", {});
    expect(img.getAttribute("src")).toBeNull();
    expect(img.dataset.src).toBe("assets/a.png");
    expect(img.classList.contains("pending")).toBe(true);
  });

  it("http 的图照原样", () => {
    const img = render("![](https://x.com/a.png)", {});
    expect(img.getAttribute("src")).toBe("https://x.com/a.png");
  });
});
