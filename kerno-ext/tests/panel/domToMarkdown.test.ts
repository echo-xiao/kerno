// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { parseMarkdown } from "../../src/content/markdown.js";
import { renderBlocks } from "../../src/panel/markdownDom.js";
import { domToMarkdown } from "../../src/panel/domToMarkdown.js";

/** md → 节点树 → DOM → md。这一片的全部正确性就压在它上面。 */
const trip = (md: string): string => {
  const host = document.createElement("div");
  host.append(renderBlocks(parseMarkdown(md)));
  return domToMarkdown(host);
};

describe("往返逐字节相等", () => {
  it.each([
    "# 标题",
    "一段话",
    "---",
    "- 甲\n- 乙",
    "1. 甲\n2. 乙",
    "```js\nconst x = 1;\n```",
    "**粗体**",
    "<mark>高亮</mark>",
    "<mark>**粗体在高亮里**</mark>",
    "`行内代码`",
    "[文字](https://example.com)",
    "![](assets/abc.png)",
    "选择了就+1。#组合 #面试/字节",
    "# 标题\n\n正文<mark>高亮</mark>结束\n\n---\n\n- 甲\n- 乙",
  ])("%s", (md) => {
    expect(trip(md)).toBe(md);
  });

  it("只出 <mark>，不出 == —— 旧写法读得进来，写回去是新的", () => {
    expect(trip("==高亮==")).toBe("<mark>高亮</mark>");
  });

  it("空文档是空字符串，不是换行也不是 #", () => {
    expect(domToMarkdown(document.createElement("div"))).toBe("");
  });
});

describe("浏览器自己插的那些东西", () => {
  it("按回车插的 <div> 当段落", () => {
    const host = document.createElement("div");
    for (const t of ["上", "下"]) {
      const d = document.createElement("div");
      d.textContent = t;
      host.append(d);
    }
    expect(domToMarkdown(host)).toBe("上\n\n下");
  });

  it("<br> 是换行不是新段落", () => {
    const host = document.createElement("div");
    const p = document.createElement("p");
    p.append("上", document.createElement("br"), "下");
    host.append(p);
    expect(domToMarkdown(host)).toBe("上\n下");
  });

  it("认不出来的标签取里面的字，不抛也不丢 —— 粘贴进来的 <span style> 走这条", () => {
    const host = document.createElement("div");
    const p = document.createElement("p");
    const span = document.createElement("span");
    span.style.color = "red";
    span.textContent = "红字";
    p.append("前", span, "后");
    host.append(p);
    expect(domToMarkdown(host)).toBe("前红字后");
  });

  it("空的 <div>（光标占位）不产出一个空段落", () => {
    const host = document.createElement("div");
    host.append(document.createElement("div"));
    const d = document.createElement("div");
    d.textContent = "正文";
    host.append(d);
    expect(domToMarkdown(host)).toBe("正文");
  });

  it("不安全的 href 只留文字 —— 和渲染那侧同一条白名单", () => {
    const host = document.createElement("div");
    const p = document.createElement("p");
    const a = document.createElement("a");
    a.setAttribute("href", "javascript:alert(1)");
    a.textContent = "点我";
    p.append(a);
    host.append(p);
    expect(domToMarkdown(host)).toBe("点我");
  });
});

describe("图写回去用的是仓库里的相对路径，不是显示用的 data URL", () => {
  it("有 data-src 就用它", () => {
    const host = document.createElement("div");
    host.append(renderBlocks(parseMarkdown("![](assets/a.png)"), { "assets/a.png": "data:image/png;base64,AA==" }));
    expect(domToMarkdown(host).trim()).toBe("![](assets/a.png)");
  });
});

describe("最外层的行内节点（execCommand 插图时就长这样）", () => {
  const host = (build: (h: HTMLElement) => void) => {
    const h = document.createElement("div");
    build(h);
    return domToMarkdown(h);
  };
  const img = (src: string) => {
    const i = document.createElement("img");
    i.setAttribute("src", "data:image/png;base64,AA==");
    i.dataset.src = src;
    return i;
  };

  it("**一张光秃秃的 <img> 不能被写成空** —— 原先它整张丢了", () => {
    expect(host((h) => h.append(img("assets/a.png")))).toBe("![](assets/a.png)");
  });

  it("文字 + 图 + 粗体连在最外层 → 合成一段", () => {
    expect(
      host((h) => {
        h.append("前面", img("assets/a.png"));
        const b = document.createElement("b");
        b.textContent = "粗";
        h.append(b);
      }),
    ).toBe("前面![](assets/a.png)**粗**");
  });

  it("段落之间夹着的一张图 → 自己成一段，前后段落不受影响", () => {
    expect(
      host((h) => {
        const p1 = document.createElement("p");
        p1.textContent = "一";
        const p2 = document.createElement("p");
        p2.textContent = "二";
        h.append(p1, img("assets/a.png"), p2);
      }),
    ).toBe("一\n\n![](assets/a.png)\n\n二");
  });
});

describe("回车留下的空行不写进文件（2026-12-02 真机：0022 多出 4 个空行）", () => {
  const md = (html: string) => {
    const h = document.createElement("div");
    // 只在测试里用 innerHTML 造 Chrome 回车后的真实形状
    h.innerHTML = html;
    return domToMarkdown(h);
  };

  it("<div><br></div> 是一行空行，不是一段 —— 不产生任何东西", () => {
    expect(md("<p>一</p><div><br></div><div><br></div><p>二</p>")).toBe("一\n\n二");
  });

  it("段末的 <br> 不带进文件", () => {
    expect(md("<div>一<br></div>")).toBe("一");
  });

  it("段中的 <br> 是软换行，保留", () => {
    expect(md("<div>一<br>二</div>")).toBe("一\n二");
  });
});
