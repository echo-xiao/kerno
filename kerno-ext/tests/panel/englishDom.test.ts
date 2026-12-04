// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openFeedback, renderPanel, renderPicker, resetUiState } from "../../src/panel/dom.js";
import { renderAttrEditor, resetAttrEditor } from "../../src/panel/attrEditor.js";
import { dailyCard, recapShareCard, sharePreview, type ShareDeps } from "../../src/panel/share.js";
import { shareDailyFor, viewFor, type AttrsView, type PanelState, type ScopeView } from "../../src/panel/view.js";
import { setLang } from "../../src/i18n/index.js";
import { emptyDaily, fullFixture } from "./fixtures.js";

// 用户内容（不翻译）：整段文字恰好等于它们才放行 —— 不是「包含」，界面文案不能借这个溜过去。
// 用户内容嵌在界面句子里的（aria-label、「秋招冲刺 · 10/50」…）逐条列出完整字符串，同样是整串相等
const USER_CONTENT = new Set([
  "秋招冲刺", "易错", "动态规划", "二叉树", "课程", "雇主", "书", "堆模板", "中文",
  "#易错", "Remove 秋招冲刺", "Remove #易错", "秋招冲刺 · 10/50",
  "Choose 课程", "Search 课程", "Show 课程 on the attribute card", "Remove 书 from all notes", "Open 课程",
  "Remove 动态规划", "Remove this note from 动态规划", "Remove 动态规划 from all notes", "Remove 二叉树 from all notes", "Open 动态规划", "Open 二叉树",
]);
const CJK = /[一-鿿]/;

/** 取所有文字节点和 title / aria-label / placeholder，去掉整段等于用户内容的 */
function visibleText(root: Element): string[] {
  const out: string[] = [];
  const walk = (n: Node): void => {
    if (n.nodeType === Node.TEXT_NODE) out.push((n.textContent ?? "").trim());
    if (n instanceof Element) {
      for (const a of ["title", "aria-label", "placeholder"]) {
        const v = n.getAttribute(a);
        if (v) out.push(v.trim());
      }
    }
    n.childNodes.forEach(walk);
  };
  walk(root);
  return out.filter((s) => s !== "" && !USER_CONTENT.has(s));
}
const bad = (root: Element): string[] => visibleText(root).filter((s) => CJK.test(s));

const en = (over: Partial<PanelState> = {}): PanelState => ({ ...fullFixture, ...over, lang: "en", language: "en" });
const attrs: AttrsView = {
  order: ["@platform", "公司", "题型", "课程", "难度", "@lists"],
  hidden: ["难度"],
  names: { 公司: "公司", 题型: "题型", 课程: "课程" },
  values: {
    "@platform": { leetcode: ["lc-1"] },
    公司: { Meta: ["lc-1"] },
    题型: { 动态规划: ["lc-1"], 二叉树: ["lc-2"] },
    课程: { 书: ["n-1"] },
    "难度": { Hard: ["lc-1"] },
    "@lists": { 秋招冲刺: ["lc-1"] },
  },
  titles: { "lc-1": "1. Two Sum", "lc-2": "2. Add Two Numbers", "n-1": "堆模板" },
};
const scopeWith = (a: AttrsView): ScopeView => ({ ...fullFixture.scope, attrs: a });

let root: HTMLElement;
let sent: Array<Record<string, unknown>>;
beforeEach(() => {
  root = document.createElement("div");
  document.body.replaceChildren(root);
  sent = [];
  resetUiState();
  resetAttrEditor();
});
afterEach(() => setLang("zh"));

describe("英文界面：DOM 层没有界面汉字", () => {
  for (const tab of ["today", "problem", "settings"] as const) {
    it(`${tab} 页`, () => {
      const state = en({ tab });
      renderPanel(root, viewFor(state, 1_000_000), (m) => sent.push(m));
      expect(bad(root)).toEqual([]);
    });
  }

  it("反馈页", () => {
    const state = en({ tab: "today" });
    renderPanel(root, viewFor(state, 1_000_000), () => {});
    openFeedback();
    expect(root.querySelector("textarea, input")).not.toBeNull();
    expect(bad(root)).toEqual([]);
    for (const f of Array.from(root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("textarea, input"))) {
      expect(CJK.test(f.value)).toBe(false);
    }
    expect(root.querySelector("textarea")!.value).toMatch(/What happened/);
  });

  it("编辑器的斜杠菜单没有汉字", async () => {
    const { placeCaret } = await import("../../src/panel/slashCommands.js");
    document.body.append(root);
    const state = en({ tab: "problem" });
    const view = viewFor(state, 1_000_000);
    renderPanel(root, { ...view, recapEditor: { images: {}, problemId: 33, dir: "cards/lc-0033-x", text: "", tools: [], count: 0, stateText: "" } } as never, () => {});
    const ta = root.querySelector<HTMLElement>(".recap-input")!;
    ta.innerHTML = "<p>/</p>";
    placeCaret(ta.firstChild!.firstChild!, 1);
    ta.dispatchEvent(new Event("input"));
    const items = root.querySelectorAll(".slash-item");
    expect(items.length).toBe(4);
    expect(bad(root)).toEqual([]);
    expect(items[0]!.textContent).toMatch(/Code block/);
    root.remove();
  });

  it("设置页的各个选择页", () => {
    setLang("en");
    const scope = scopeWith(attrs);
    for (const dim of ["companies", "techniques", "difficulties", "tags", "platforms", "lists", "mainList", "attr:课程"] as const) {
      expect(bad(renderPicker(dim, scope, () => {}, () => {}))).toEqual([]);
    }
  });

  it("题型选择页：题型值原样（用户内容），其余界面文案是英文；勾选后送出存值", () => {
    setLang("en");
    const scope: ScopeView = {
      ...fullFixture.scope,
      tags: ["题型/动态规划"],
      options: { ...fullFixture.scope.options, tags: { values: ["题型", "题型/动态规划", "题型/二叉树"], counts: {}, reason: null } },
    };
    const msgs: Array<Record<string, unknown>> = [];
    const el = renderPicker("techniques", scope, (m) => msgs.push(m), () => {});
    root.append(el);
    expect(bad(el)).toEqual([]);
    const labels = [...el.querySelectorAll(".po-label")].map((e) => e.textContent);
    expect(labels).toEqual(expect.arrayContaining(["动态规划", "二叉树"]));
    el.querySelector<HTMLInputElement>('input[value="题型/二叉树"]')!.click();
    expect(el.querySelector(".po-all")!.textContent).toContain("Select all");
    // 勾了不发，关页时发（Task 6 fix round 1）
    expect(msgs).toEqual([]);
    el.querySelector<HTMLButtonElement>("#picker-back")!.click();
    expect(msgs).toEqual([{ v: 1, type: "setScope", target: { kind: "tags" }, values: ["题型/动态规划", "题型/二叉树"] }]);
  });

  describe("编辑属性页", () => {
    const paint = (): void => {
      root.replaceChildren(renderAttrEditor(scopeWith(attrs), (m) => sent.push(m), () => {}, paint, true));
    };
    const click = (sel: string, text?: string): void => {
      const el = [...root.querySelectorAll<HTMLElement>(sel)].find((e) => text === undefined || e.textContent?.includes(text));
      el!.click();
    };

    it("列表：内置名随语言，题型值原样显示，× 发存值", () => {
      setLang("en");
      paint();
      expect(bad(root)).toEqual([]);
      const titles = [...root.querySelectorAll(".attr-row .ttl")].map((e) => e.textContent);
      expect(titles).toEqual(expect.arrayContaining(["Source", "Company", "Topic", "课程", "Difficulty", "Lists"]));
      const topicRow = [...root.querySelectorAll(".attr-row")].find((r) => r.querySelector(".ttl")?.textContent === "Topic")!;
      expect(topicRow.textContent).toContain("动态规划");
      const x = [...topicRow.querySelectorAll<HTMLButtonElement>(".selected-tag button")].find((b) => b.getAttribute("aria-label")?.includes("动态规划"))!;
      x.click();
      expect(sent).toEqual([{ v: 1, type: "attrChange", change: { op: "removeValue", group: "题型", value: "动态规划" } }]);
    });

    it("改过名的内置属性原样显示", () => {
      setLang("en");
      root.replaceChildren(renderAttrEditor(scopeWith({ ...attrs, names: { ...attrs.names, 公司: "雇主" } }), () => {}, () => {}, () => {}, true));
      expect([...root.querySelectorAll(".attr-row .ttl")].map((e) => e.textContent)).toContain("雇主");
    });

    it("详情：题型 → 值 → 展开 → 添加笔记", () => {
      setLang("en");
      paint();
      const open = [...root.querySelectorAll<HTMLElement>(".attr-row")].find((r) => r.querySelector(".ttl")?.textContent === "Topic")!;
      open.click();
      expect(bad(root)).toEqual([]);
      expect(root.querySelector("h3")!.textContent).toBe("Topic");
      click("button.attr-row", "动态规划");
      expect(bad(root)).toEqual([]);
      click("button.add");
      expect(bad(root)).toEqual([]);
      sent.length = 0;
      click("button.attr-pick");
      expect(sent).toEqual([{ v: 1, type: "attrChange", change: { op: "edit", cardId: "lc-2", group: "题型", add: ["动态规划"], remove: [] } }]);
    });

    it("详情：用户属性、新值报错、没连仓库", () => {
      setLang("en");
      paint();
      const open = [...root.querySelectorAll<HTMLElement>(".attr-row")].find((r) => r.querySelector(".ttl")?.textContent === "课程")!;
      open.click();
      const inp = root.querySelector<HTMLInputElement>("input[placeholder]")!;
      inp.value = "a/b";
      inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
      expect(root.querySelector("#attr-note")!.textContent).toBe("The value can't contain /");
      expect(bad(root)).toEqual([]);
      root.replaceChildren(renderAttrEditor(scopeWith(attrs), () => {}, () => {}, () => {}, false));
      expect(bad(root)).toEqual([]);
    });

    it("＋ 新属性 在英文界面起英文默认名", () => {
      setLang("en");
      paint();
      click("button.attr-add");
      expect(sent[0]).toEqual({ v: 1, type: "attrChange", change: { op: "new", name: "New attribute" } });
    });
  });

  describe("分享卡", () => {
    const deps = (): ShareDeps => ({
      loadCss: async () => "",
      theme: () => "light",
      toPng: async () => new Blob(),
      download: vi.fn(),
      copy: async () => {},
      close: () => {},
    });
    it("每日卡 + 预览层", () => {
      setLang("en");
      const daily = shareDailyFor({ ...emptyDaily(), account: "echo", date: "2026-12-03", done: 2, byDifficulty: { easy: 1, medium: 1, hard: 0 }, rows: [{ cardId: "lc-0001-two-sum", problemId: 1, title: "Two Sum", difficulty: "Easy", platform: "leetcode", url: null, at: 1 }, { cardId: "n-x", problemId: null, title: "Spaced repetition", difficulty: null, platform: "note", url: null, at: 2 }] });
      const card = dailyCard(daily);
      root.append(sharePreview(card, { label: "Share what I finished today", fileName: "x.png" }, deps()));
      expect(bad(root)).toEqual([]);
      expect(card.textContent).toContain("2026.12.03 · Done today");
      expect(card.textContent).toContain("2 done today");
    });
    it("单题卡", () => {
      setLang("en");
      const card = recapShareCard({ heading: null, blocks: [], images: {}, name: "echo", chip: "LeetCode", difficulty: { label: "Medium", cls: "medium" }, url: "https://x", fileName: "x.png" }, () => {});
      root.append(sharePreview(card, { label: "Share this problem's note", fileName: "x.png" }, deps()));
      expect(bad(root)).toEqual([]);
    });
  });
});
