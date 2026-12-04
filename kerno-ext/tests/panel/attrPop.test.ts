// @vitest-environment jsdom
// 笔记页：芯片展开的属性面板（spec 2026-12-03-kerno-generic-ui §3.3；稿子 2016–2025、3447–3591）
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderPanel, resetUiState, type Send } from "../../src/panel/dom.js";
import { viewFor, type PanelState } from "../../src/panel/view.js";
import { fullFixture } from "./fixtures.js";
import { parseMarkdown } from "../../src/content/markdown.js";
import { setLang } from "../../src/i18n/index.js";
import { attrPopRefused } from "../../src/panel/attrPop.js";

const ZHIHU = "https://www.zhihu.com/question/39948290";
const zh = { lang: "zh" as const, language: "zh" as const };

const scope = (): PanelState["scope"] => ({
  ...fullFixture.scope,
  attrs: {
    order: ["@platform", "难度", "公司", "题型", "@lists", "课程"],
    hidden: [],
    names: { 公司: "公司", 题型: "题型" },
    values: {
      "@platform": { LeetCode: ["lc-0022"], 网页: ["n-1"] },
      难度: { Medium: ["lc-0022"], Easy: ["x"] },
      公司: { Google: ["lc-0022", "a"], Meta: ["lc-0022"], Amazon: ["b"] },
      题型: { 滑动窗口: ["a"] },
      "@lists": { 秋招冲刺: ["lc-0022"] },
      课程: {},
    },
    titles: {},
  },
});

const lcState = (over: Partial<NonNullable<PanelState["recap"]>> = {}, s: Partial<PanelState> = {}): PanelState => ({
  ...fullFixture,
  ...zh,
  tab: "problem",
  scope: scope(),
  recapEditor: null,
  recap: {
    ...fullFixture.recap!,
    skip: false,
    platform: "leetcode",
    attrs: { 来源: ["LeetCode"], 公司: ["Google", "Meta"], 难度: ["Medium"], 清单: ["秋招冲刺"] },
    ...over,
  },
  ...s,
});

const webState = (over: Partial<NonNullable<PanelState["recap"]>> = {}, s: Partial<PanelState> = {}): PanelState =>
  lcState({
    cardId: "n-20261203-1000-dp", title: "如何理解动态规划中的「状态」？", url: ZHIHU, shareName: "n-20261203-1000-dp",
    difficulty: null, platform: "web", sourceUrl: ZHIHU, attrs: { 来源: ["zhihu.com"], 题型: ["滑动窗口"] },
    blocks: parseMarkdown("状态"), source: "状态", ...over,
  }, s);

let root: HTMLElement;
let sent: Record<string, unknown>[];
const send: Send = (m) => void sent.push(m);
const paint = (s: PanelState): void => renderPanel(root, viewFor(s), send);
const chip = () => root.querySelector<HTMLButtonElement>("#recap-chip")!;
const region = () => root.querySelector<HTMLElement>(".attr-pop")!;
const row = (k: string) => root.querySelector<HTMLElement>(`.ap-box .row[data-k="${k}"]`);
const rowKeys = () => [...root.querySelectorAll<HTMLElement>(".ap-box .row[data-k]")].map((r) => r.dataset.k);
const tagsOf = (k: string) => [...row(k)!.querySelectorAll(".selected-tag > span")].map((n) => n.textContent);
const key = (target: Element, k: string) => target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  resetUiState();
  document.body.replaceChildren();
  root = document.createElement("div");
  document.body.append(root);
  sent = [];
});
afterEach(() => setLang("zh"));

describe("芯片按钮（稿子 2027）", () => {
  it("button.chip.attr-chip：字 + 下箭头、aria-expanded；面板紧跟 .recap-head，收着时 inert", () => {
    paint(lcState());
    const c = chip();
    expect(c.tagName).toBe("BUTTON");
    expect(c.className).toBe("chip attr-chip");
    expect(c.getAttribute("aria-expanded")).toBe("false");
    expect(c.querySelector(".ac-text")!.textContent).toBe("LeetCode");
    expect(c.querySelector("svg.ac-caret")).not.toBeNull();
    expect(c.closest(".recap-head")!.nextElementSibling).toBe(region());
    expect(region().getAttribute("role")).toBe("region");
    expect(region().getAttribute("aria-label")).toBe("属性");
    expect(region().classList.contains("is-open")).toBe(false);
    expect(region().querySelector(".ap-inner")!.hasAttribute("inert")).toBe(true);
    // LeetCode 卡：三颗胶囊照旧在芯片右边
    expect(root.querySelector(".recap-head .nextup")).not.toBeNull();
  });

  it("点开：每个有值的属性一行，顺序同设置 › 编辑属性；没值的（题型、课程）不出", () => {
    paint(lcState());
    chip().click();
    expect(chip().getAttribute("aria-expanded")).toBe("true");
    expect(region().classList.contains("is-open")).toBe(true);
    expect(region().querySelector(".ap-inner")!.hasAttribute("inert")).toBe(false);
    expect(rowKeys()).toEqual(["@platform", "难度", "公司", "@lists"]);
    expect([...root.querySelectorAll(".ap-box .row[data-k] .ttl")].map((n) => n.textContent)).toEqual(["来源", "难度", "公司", "清单"]);
    expect(tagsOf("难度")).toEqual(["Med."]);
    expect(tagsOf("公司")).toEqual(["Google", "Meta"]);
    // 再点收起
    chip().click();
    expect(chip().getAttribute("aria-expanded")).toBe("false");
    expect(region().querySelector(".ap-inner")!.hasAttribute("inert")).toBe(true);
  });

  it("题库里还没这张卡（skip null）：芯片不是按钮，没有面板", () => {
    paint(lcState({ skip: null }));
    expect(chip().tagName).toBe("SPAN");
    expect(root.querySelector(".attr-pop")).toBeNull();
  });

  it("钉住的属性这张卡没值：芯片退回来源；有值就并排显示、悬停看全", () => {
    paint(lcState({}, { attrSlotNote: "题型" }));
    expect(chip().querySelector(".ac-text")!.textContent).toBe("LeetCode");
    paint(lcState({}, { attrSlotNote: "公司" }));
    expect(chip().querySelector(".ac-text")!.textContent).toBe("Google · Meta");
    expect(chip().title).toBe("公司：Google、Meta");
    paint(lcState({}, { attrSlotNote: "难度" }));
    expect(chip().querySelector(".ac-text")!.textContent).toBe("Med.");
  });
});

describe("LeetCode 卡的规矩", () => {
  it("来源：只显示 LeetCode，没有 ×、没有 ＋，点了不展开", () => {
    paint(lcState());
    chip().click();
    const r = row("@platform")!;
    expect(r.querySelector(".ap-x")).toBeNull();
    expect(r.querySelector(".ap-plus")).toBeNull();
    r.click();
    expect(root.querySelector(".ap-edit")).toBeNull();
  });

  it("难度：Easy/Med./Hard 标签、没有 ×（不能清）；点这一行单选换（显示本地化名），发 attrChange edit", () => {
    paint(lcState());
    chip().click();
    expect(row("难度")!.querySelector(".ap-x")).toBeNull();
    row("难度")!.click();
    const ed = root.querySelector<HTMLElement>('.ap-edit[data-k="难度"]')!;
    expect(ed.querySelector("input[type=search]")).toBeNull();
    const opts = [...ed.querySelectorAll<HTMLLabelElement>(".picker-option")];
    expect(opts.map((o) => o.textContent)).toEqual(["简单", "中等", "困难"]);
    expect(opts.map((o) => o.querySelector<HTMLInputElement>("input")!.type)).toEqual(["radio", "radio", "radio"]);
    expect(opts[1]!.querySelector<HTMLInputElement>("input")!.checked).toBe(true);
    const hard = opts[2]!.querySelector<HTMLInputElement>("input")!;
    hard.checked = true;
    hard.dispatchEvent(new Event("change", { bubbles: true }));
    expect(sent).toEqual([{ v: 1, type: "attrChange", change: { op: "edit", cardId: "lc-0022", group: "难度", add: ["Hard"], remove: [] } }]);
    // 单选挑完就收起
    expect(root.querySelector(".ap-edit")).toBeNull();
  });

  it("清单是只读的：没有 ×、没有 ＋", () => {
    paint(lcState());
    chip().click();
    expect(row("@lists")!.querySelector(".ap-x, .ap-plus")).toBeNull();
  });
});

describe("多选属性（公司 / 题型 / 自建）", () => {
  it("× 只从这张卡去掉这个值", () => {
    paint(lcState());
    chip().click();
    row("公司")!.querySelector<HTMLButtonElement>('.selected-tag[data-v="Meta"] .ap-x')!.click();
    expect(sent).toEqual([{ v: 1, type: "attrChange", change: { op: "edit", cardId: "lc-0022", group: "公司", add: [], remove: ["Meta"] } }]);
  });

  it("＋：就地展开 搜索 + 勾选（候选按笔记数，已有的勾上）；勾 / 取消各发一条", () => {
    paint(lcState());
    chip().click();
    row("公司")!.querySelector<HTMLButtonElement>(".ap-plus")!.click();
    const ed = root.querySelector<HTMLElement>('.ap-edit[data-k="公司"]')!;
    expect(ed.previousElementSibling).toBe(row("公司"));
    const q = ed.querySelector<HTMLInputElement>(".picker-search input[type=search]")!;
    expect(q.placeholder).toBe("搜索或新建公司");
    expect(document.activeElement).toBe(q);
    const boxes = [...ed.querySelectorAll<HTMLInputElement>(".picker-option input")];
    expect(boxes.map((b) => [b.type, b.closest("label")!.textContent, b.checked])).toEqual([
      ["checkbox", "Google", true], ["checkbox", "Amazon", false], ["checkbox", "Meta", true],
    ]);
    boxes[1]!.checked = true;
    boxes[1]!.dispatchEvent(new Event("change", { bubbles: true }));
    boxes[0]!.checked = false;
    boxes[0]!.dispatchEvent(new Event("change", { bubbles: true }));
    expect(sent).toEqual([
      { v: 1, type: "attrChange", change: { op: "edit", cardId: "lc-0022", group: "公司", add: ["Amazon"], remove: [] } },
      { v: 1, type: "attrChange", change: { op: "edit", cardId: "lc-0022", group: "公司", add: [], remove: ["Google"] } },
    ]);
  });

  it("搜不到 → 新建「…」（回车也行）；值里有 / 不能建", () => {
    paint(lcState());
    chip().click();
    row("公司")!.click();
    const q = root.querySelector<HTMLInputElement>('.ap-edit[data-k="公司"] input[type=search]')!;
    q.value = "ama";
    q.dispatchEvent(new Event("input", { bubbles: true }));
    // 只有部分匹配：候选 + 新建「ama」（稿子 3524：没有一模一样的才给新建）
    expect([...root.querySelectorAll(".ap-edit .picker-option")].map((o) => o.textContent)).toEqual(["Amazon", "新建「ama」"]);
    q.value = "Stripe";
    q.dispatchEvent(new Event("input", { bubbles: true }));
    const n = root.querySelector<HTMLButtonElement>(".ap-edit .ap-new")!;
    expect(n.textContent).toBe("新建「Stripe」");
    key(q, "Enter");
    expect(sent).toEqual([{ v: 1, type: "attrChange", change: { op: "edit", cardId: "lc-0022", group: "公司", add: ["Stripe"], remove: [] } }]);
    sent.length = 0;
    q.value = "a/b";
    q.dispatchEvent(new Event("input", { bubbles: true }));
    const bad = root.querySelector<HTMLButtonElement>(".ap-edit .ap-new")!;
    expect(bad.disabled).toBe(true);
    expect(bad.title).toBe("值里不能有 /");
    key(q, "Enter");
    expect(sent).toEqual([]);
  });

  it("后台推回新状态（整块重建）：面板、正在挑的那一行、搜索框的字和焦点都还在", async () => {
    paint(lcState());
    chip().click();
    row("公司")!.click();
    const q = root.querySelector<HTMLInputElement>('.ap-edit[data-k="公司"] input[type=search]')!;
    q.value = "go";
    q.dispatchEvent(new Event("input", { bubbles: true }));
    paint(lcState({ attrs: { 来源: ["LeetCode"], 公司: ["Google"], 难度: ["Medium"] } }));
    await flush();
    const q2 = root.querySelector<HTMLInputElement>('.ap-edit[data-k="公司"] input[type=search]')!;
    expect(q2).not.toBe(q);
    expect(q2.value).toBe("go");
    expect(document.activeElement).toBe(q2);
    expect(chip().getAttribute("aria-expanded")).toBe("true");
    expect(tagsOf("公司")).toEqual(["Google"]);
  });

  it("换了一张卡：面板收起", () => {
    paint(lcState());
    chip().click();
    paint(webState());
    expect(chip().getAttribute("aria-expanded")).toBe("false");
  });
});

describe("网页 / 笔记卡", () => {
  it("来源三选一：LeetCode（不能选）/ 域名（网页）/ 笔记；选「笔记」发 setSource", () => {
    paint(webState());
    chip().click();
    expect(tagsOf("@platform")).toEqual(["zhihu.com"]);
    expect(row("@platform")!.querySelector(".ap-x, .ap-plus")).toBeNull();
    row("@platform")!.click();
    const opts = [...root.querySelectorAll<HTMLLabelElement>('.ap-edit[data-k="@platform"] .picker-option')];
    expect(opts.map((o) => [o.querySelector("span")!.textContent, o.querySelector("small")?.textContent ?? null])).toEqual([
      ["LeetCode", null], ["zhihu.com", "网页"], ["笔记", null],
    ]);
    const [lc, web, note] = opts.map((o) => o.querySelector<HTMLInputElement>("input")!);
    expect(lc!.disabled).toBe(true);
    expect(web!.checked).toBe(true);
    note!.checked = true;
    note!.dispatchEvent(new Event("change", { bubbles: true }));
    expect(sent).toEqual([{ v: 1, type: "setSource", cardId: "n-20261203-1000-dp", kind: "note" }]);
  });

  it("没网址的笔记：来源里没有「网页」那一项", () => {
    paint(webState({ platform: "note", sourceUrl: null, attrs: { 来源: ["笔记"] } }));
    chip().click();
    row("@platform")!.click();
    expect([...root.querySelectorAll('.ap-edit[data-k="@platform"] .picker-option span')].map((n) => n.textContent)).toEqual(["LeetCode", "笔记"]);
  });

  it("难度能清：有 ×", () => {
    paint(webState({ attrs: { 来源: ["zhihu.com"], 难度: ["Easy"] } }));
    chip().click();
    row("难度")!.querySelector<HTMLButtonElement>(".ap-x")!.click();
    expect(sent).toEqual([{ v: 1, type: "attrChange", change: { op: "edit", cardId: "n-20261203-1000-dp", group: "难度", add: [], remove: ["Easy"] } }]);
  });

  it("「＋ 属性」：列出这张卡还没值的属性（不含来源、清单）；选一个 = 出这一行并打开挑值", () => {
    paint(webState());
    chip().click();
    const add = root.querySelector<HTMLButtonElement>(".ap-box button.row.ap-add-row")!;
    expect(add.textContent).toBe("＋ 属性");
    add.click();
    expect(add.isConnected).toBe(false); // 就地重画了
    expect(root.querySelector(".ap-box .ap-add-row")!.classList.contains("is-open")).toBe(true);
    const opts = [...root.querySelectorAll<HTMLButtonElement>(".ap-add-list .ap-attr-opt")];
    expect(opts.map((o) => o.textContent)).toEqual(["难度", "公司", "课程"]);
    expect(document.activeElement).toBe(root.querySelector(".ap-add-input"));
    opts[0]!.click();
    expect(rowKeys()).toContain("难度");
    expect(root.querySelector('.ap-edit[data-k="难度"]')).not.toBeNull();
    expect(root.querySelector(".ap-add-list")).toBeNull();
  });

  it("「新建属性…」回车：发 attrChange new；状态回来那一行就开着挑值", () => {
    paint(webState());
    chip().click();
    root.querySelector<HTMLButtonElement>(".ap-add-row")!.click();
    const inp = root.querySelector<HTMLInputElement>(".ap-add-input")!;
    expect(inp.placeholder).toBe("新建属性…");
    inp.value = "书";
    key(inp, "Enter");
    expect(sent).toEqual([{ v: 1, type: "attrChange", change: { op: "new", name: "书" } }]);
    const sc = scope();
    sc.attrs = { ...sc.attrs!, order: [...sc.attrs!.order, "书"], values: { ...sc.attrs!.values, 书: {} } };
    paint(webState({}, { scope: sc }));
    expect(root.querySelector('.ap-edit[data-k="书"] input[type=search]')).not.toBeNull();
    // 已有的名字：不新建，直接打开它
    sent.length = 0;
    root.querySelector<HTMLButtonElement>(".ap-add-row")!.click();
    const inp2 = root.querySelector<HTMLInputElement>(".ap-add-input")!;
    inp2.value = "公司";
    key(inp2, "Enter");
    expect(sent).toEqual([]);
    expect(root.querySelector('.ap-edit[data-k="公司"]')).not.toBeNull();
  });

  it("后台拒了 op:new（重名 / 斜杠…）：不再开着那个不存在的属性，「＋ 属性」列表回来（Task 9）", () => {
    paint(webState());
    chip().click();
    root.querySelector<HTMLButtonElement>(".ap-add-row")!.click();
    const inp = root.querySelector<HTMLInputElement>(".ap-add-input")!;
    inp.value = "a/b";
    key(inp, "Enter");
    expect(sent).toEqual([{ v: 1, type: "attrChange", change: { op: "new", name: "a/b" } }]);
    attrPopRefused(sent[0]!.change);
    paint(webState());
    expect(root.querySelector('.ap-edit[data-k="a/b"]')).toBeNull();
    expect(rowKeys()).not.toContain("a/b");
    expect(root.querySelector(".ap-add-row")!.classList.contains("is-open")).toBe(true);
    expect(root.querySelector(".ap-add-list")).not.toBeNull();
  });

  it("设置里没勾的属性不出", () => {
    const sc = scope();
    sc.attrs = { ...sc.attrs!, hidden: ["题型"] };
    paint(webState({}, { scope: sc }));
    chip().click();
    expect(rowKeys()).toEqual(["@platform"]);
  });
});

describe("图钉 = 芯片显示哪个属性", () => {
  it("每行一个；钉住的那行 aria-pressed；点别的发 setAttrSlot{where:note}", () => {
    paint(lcState({}, { attrSlotNote: "公司" }));
    chip().click();
    expect(rowKeys().map((k) => row(k!)!.querySelector(".ap-pin")!.getAttribute("aria-pressed"))).toEqual(["false", "false", "true", "false"]);
    expect(row("公司")!.querySelector(".ap-pin")!.getAttribute("aria-label")).toBe("胶囊正在显示公司");
    row("难度")!.querySelector<HTMLButtonElement>(".ap-pin")!.click();
    row("@lists")!.querySelector<HTMLButtonElement>(".ap-pin")!.click();
    expect(sent).toEqual([
      { v: 1, type: "setAttrSlot", where: "note", value: "难度" },
      { v: 1, type: "setAttrSlot", where: "note", value: "清单" },
    ]);
    // 点钉子不打开挑值
    expect(root.querySelector(".ap-edit")).toBeNull();
  });
});

describe("Esc 和焦点", () => {
  it("Esc 先收挑值，再收整段；焦点回芯片", () => {
    paint(lcState());
    chip().click();
    row("公司")!.click();
    key(root.querySelector('.ap-edit input[type=search]')!, "Escape");
    expect(root.querySelector(".ap-edit")).toBeNull();
    expect(chip().getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(chip());
    key(chip(), "Escape");
    expect(chip().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(chip());
  });

  it("「新建属性…」里 Esc 收起列表", () => {
    paint(webState());
    chip().click();
    root.querySelector<HTMLButtonElement>(".ap-add-row")!.click();
    key(root.querySelector(".ap-add-input")!, "Escape");
    expect(root.querySelector(".ap-add-list")).toBeNull();
    expect(chip().getAttribute("aria-expanded")).toBe("true");
  });

  it("焦点在别处（标题框）时重建不抢焦点", async () => {
    paint(webState());
    chip().click();
    const title = root.querySelector<HTMLInputElement>("input.note-title")!;
    title.focus();
    paint(webState({ attrs: { 来源: ["zhihu.com"], 题型: ["滑动窗口", "图"] } }));
    await flush();
    expect(document.activeElement).toBe(title);
  });
});

describe("编辑态（网页卡）", () => {
  it("芯片照样是按钮；后台推新状态时芯片和面板跟着换，编辑区节点不动", () => {
    const editing = (attrs: Record<string, string[]>): PanelState => ({
      ...webState({ attrs }),
      recapEditor: { cardId: "n-20261203-1000-dp", dir: "cards/n-20261203-1000-dp", images: {}, text: "状态", state: "fresh" },
    });
    paint(editing({ 来源: ["zhihu.com"], 题型: ["滑动窗口"] }));
    chip().click();
    const ta = root.querySelector(".recap-input");
    expect(tagsOf("题型")).toEqual(["滑动窗口"]);
    paint(editing({ 来源: ["zhihu.com"], 题型: ["滑动窗口", "图"] }));
    expect(root.querySelector(".recap-input")).toBe(ta);
    expect(tagsOf("题型")).toEqual(["滑动窗口", "图"]);
    expect(root.querySelectorAll(".attr-pop")).toHaveLength(1);
    expect(root.querySelectorAll(".recap-head")).toHaveLength(1);
  });
});

describe("英文界面", () => {
  it("面板文案有英文；难度候选 Easy / Medium / Hard", () => {
    paint({ ...webState(), lang: "en", language: "en" });
    chip().click();
    expect(region().getAttribute("aria-label")).toBe("Attributes");
    expect(root.querySelector(".ap-add-row")!.textContent).toBe("＋ Attribute");
    root.querySelector<HTMLButtonElement>(".ap-add-row")!.click();
    root.querySelector<HTMLButtonElement>(".ap-attr-opt")!.click();
    expect([...root.querySelectorAll(".ap-edit .picker-option span")].map((n) => n.textContent)).toEqual(["Easy", "Medium", "Hard"]);
  });
});
