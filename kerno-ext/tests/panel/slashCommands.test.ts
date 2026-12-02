// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  codeButton,
  enterInCode,
  filterSlash,
  parseFence,
  parseSlash,
  placeCaret,
  toCodeBlock,
} from "../../src/panel/slashCommands.js";
import { domToMarkdown } from "../../src/panel/domToMarkdown.js";
import { renderPanel, type Send } from "../../src/panel/dom.js";

afterEach(() => {
  document.body.replaceChildren();
});

describe("中文输入法", () => {
  it("「、」和「／」也当 /：中文输入法下按 / 打出来的是它们", () => {
    expect(parseSlash("、code")).toEqual({ query: "code", lang: "" });
    expect(parseSlash("／code py")).toEqual({ query: "code", lang: "py" });
    expect(parseSlash("/code\u00a0py")).toEqual({ query: "code", lang: "py" });
  });
});

describe("解析", () => {
  it("行首 / 开头才算命令，带语言", () => {
    expect(parseSlash("/")).toEqual({ query: "", lang: "" });
    expect(parseSlash("/co")).toEqual({ query: "co", lang: "" });
    expect(parseSlash("/code py")).toEqual({ query: "code", lang: "py" });
    expect(parseSlash("/code py")).toEqual({ query: "code", lang: "py" });
    expect(parseSlash("写了 /code")).toBeNull();
    expect(parseSlash("/code py 多一段")).toBeNull();
  });

  it("按前缀筛", () => {
    expect(filterSlash("").map((c) => c.id)).toEqual(["code", "ul", "ol", "hl"]);
    expect(filterSlash("c").map((c) => c.id)).toEqual(["code"]);
    expect(filterSlash("x")).toEqual([]);
  });

  it("``` 和 ```py 一行才算围栏", () => {
    expect(parseFence("```")).toBe("");
    expect(parseFence("```py")).toBe("py");
    expect(parseFence("``` py x")).toBeNull();
    expect(parseFence("a```")).toBeNull();
  });
});

const editable = (html: string): HTMLElement => {
  const root = document.createElement("div");
  root.setAttribute("contenteditable", "true");
  root.innerHTML = html; // 测试里构造固定 DOM，不经过面板代码
  document.body.append(root);
  return root;
};

describe("代码块", () => {
  it("把一段换成代码块，存出来是围栏，末尾落脚的 \\n 不进文件", () => {
    const root = editable("<p>前面</p><p>/code</p>");
    toCodeBlock(root.children[1] as HTMLElement, "py", "x = 1");
    expect(root.querySelector("pre code")!.className).toBe("language-py");
    expect(root.lastElementChild!.tagName).toBe("P"); // 下面留一段，能跳出去
    expect(domToMarkdown(root)).toBe("前面\n\n```py\nx = 1\n```");
  });

  it("代码块里回车插换行；空的最后一行再回车跳出去", () => {
    const root = editable("<p>x</p>");
    toCodeBlock(root.firstElementChild as HTMLElement, "", "a");
    const code = root.querySelector("code")!;
    placeCaret(code.firstChild!, 1); // a| \n
    expect(enterInCode(root)).toBe(true);
    expect(code.textContent).toBe("a\n\n");
    expect(enterInCode(root)).toBe(true); // 空行再回车
    expect(code.textContent).toBe("a\n");
    expect(document.getSelection()!.anchorNode).toBe(root.lastElementChild);
    expect(domToMarkdown(root)).toBe("```\na\n```");
  });

  it("中间回车不跳出", () => {
    const root = editable("<pre><code>ab\n</code></pre><p><br></p>");
    placeCaret(root.querySelector("code")!.firstChild!, 1);
    enterInCode(root);
    expect(root.querySelector("code")!.textContent).toBe("a\nb\n");
  });

  it("不在代码块里回车：不管", () => {
    const root = editable("<p>abc</p>");
    placeCaret(root.querySelector("p")!.firstChild!, 1);
    expect(enterInCode(root)).toBe(false);
  });
});

describe("工具栏 </>", () => {
  it("空行上点 → 代码块", () => {
    const root = editable("<p>甲</p><p><br></p>");
    placeCaret(root.children[1]!, 0);
    expect(codeButton(root)).toBe(true);
    expect(root.querySelector("pre")).not.toBeNull();
    expect(root.firstElementChild!.textContent).toBe("甲");
  });

  it("选中一段字（不跨行）→ 交回去包行内代码", () => {
    const root = editable("<p>abc</p>");
    const t = root.querySelector("p")!.firstChild!;
    const r = document.createRange();
    r.setStart(t, 0);
    r.setEnd(t, 2);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(r);
    expect(codeButton(root)).toBe(false);
    expect(root.querySelector("pre")).toBeNull();
  });
});

describe("接进编辑器", () => {
  const editor = {
    problemId: 33,
    dir: "cards/lc-0033-p33",
    text: "",
    count: 0,
    stateText: "草稿已保存",
    images: {},
    tools: [{ md: "code" as const, label: "</>", title: "代码" }],
  };
  const mount = (send: Send = () => {}) => {
    const root = document.createElement("div");
    document.body.append(root);
    renderPanel(
      root,
      { tab: "problem", appearance: "system", rows: [], empty: null, notes: [], settings: null,
        recap: null, recapEditor: editor } as never,
      send,
    );
    return root;
  };
  const typeLine = (ta: HTMLElement, text: string): void => {
    ta.replaceChildren();
    const p = document.createElement("p");
    p.textContent = text;
    ta.append(p);
    placeCaret(p.firstChild!, text.length);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  };

  it("打 /co 出菜单，回车变代码块，Esc 不关编辑器", () => {
    vi.useFakeTimers();
    const sent: Array<Record<string, unknown>> = [];
    const root = mount((m) => sent.push(m));
    const ta = root.querySelector(".recap-input") as HTMLElement;
    const menu = root.querySelector(".slash-menu") as HTMLElement;
    expect(menu.hidden).toBe(true);

    typeLine(ta, "/x");
    expect(menu.hidden).toBe(true); // 没有匹配的命令就不出

    typeLine(ta, "/");
    expect(menu.hidden).toBe(false);
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(menu.hidden).toBe(true);
    expect(sent.filter((m) => m.type === "saveDraft")).toEqual([]); // Esc 只关菜单

    typeLine(ta, "/co");
    expect([...menu.querySelectorAll(".slash-item span")].map((e) => e.textContent)).toEqual(["代码块"]);
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(menu.hidden).toBe(true);
    expect(ta.querySelector("pre")).not.toBeNull();
    vi.runAllTimers();
    expect(sent.at(-1)).toMatchObject({ type: "saveDraft", text: "```\n\n```" });
    vi.useRealTimers();
  });

  it("```py 回车变代码块", () => {
    const root = mount();
    const ta = root.querySelector(".recap-input") as HTMLElement;
    typeLine(ta, "```py");
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(ta.querySelector("pre code")!.className).toBe("language-py");
  });

  it("/hl 开一段高亮，零宽空格不进文件", () => {
    const root = mount();
    const ta = root.querySelector(".recap-input") as HTMLElement;
    typeLine(ta, "/hl");
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    const mark = ta.querySelector("mark")!;
    mark.firstChild!.textContent += "重点";
    expect(domToMarkdown(ta)).toBe("<mark>重点</mark>");
  });
});
