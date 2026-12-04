// @vitest-environment jsdom
// 笔记页三种状态（spec 2026-12-03-kerno-generic-ui §3.2；稿子 2195–2242）+ 撞号出口 + 编辑器「链接 ⌘K」
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderPanel, resetUiState, type Send } from "../../src/panel/dom.js";
import { viewFor, type PanelState } from "../../src/panel/view.js";
import { fullFixture } from "./fixtures.js";
import { parseMarkdown } from "../../src/content/markdown.js";
import { setLang } from "../../src/i18n/index.js";

const ZHIHU = "https://www.zhihu.com/question/39948290";
const SSPAI = "https://sspai.com/post/56789";

const recapOf = (over: Partial<NonNullable<PanelState["recap"]>> = {}): NonNullable<PanelState["recap"]> => ({
  cardId: "n-20261203-1000-dp",
  title: "如何理解动态规划中的「状态」？",
  url: ZHIHU,
  shareName: "n-20261203-1000-dp",
  difficulty: null,
  blocks: parseMarkdown("状态 = ==先写出 dp[i] 的中文含义=="),
  source: "状态 = ==先写出 dp[i] 的中文含义==",
  empty: null,
  images: {},
  dueAt: null,
  nextupDays: [3, 7, 14],
  nextupCurrent: 7,
  skip: false,
  platform: "web",
  sourceUrl: ZHIHU,
  attrs: { 来源: ["zhihu.com"] },
  ...over,
});

// fullFixture 是英文界面；这里照稿子的中文比
const zh = { lang: "zh" as const, language: "zh" as const };

const webCard = (over: Partial<NonNullable<PanelState["recap"]>> = {}): PanelState => ({
  ...fullFixture,
  ...zh,
  tab: "problem",
  currentCard: { cardId: "n-20261203-1000-dp", platform: "web", title: "如何理解动态规划中的「状态」？", url: ZHIHU, isNew: false },
  recap: recapOf(over),
  recapEditor: null,
});

const newPage = (draft: NonNullable<PanelState["newCard"]>["draft"] = null): PanelState => ({
  ...fullFixture,
  ...zh,
  tab: "problem",
  currentCard: { cardId: null, platform: "web", title: "间隔重复：从 Anki 到自己的复习系统", url: SSPAI, isNew: true },
  recap: null,
  recapEditor: null,
  newCard: { url: SSPAI, title: "间隔重复：从 Anki 到自己的复习系统", draft },
});

const mount = (s: PanelState, send: Send = () => {}): HTMLElement => {
  const root = document.createElement("div");
  document.body.append(root);
  const paint = (): void => renderPanel(root, viewFor(s), send);
  paint();
  return root;
};

beforeEach(() => {
  resetUiState();
  document.body.replaceChildren();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  setLang("zh");
});

describe("视图：三种页面", () => {
  it("没读过、远端有（empty loading）：「正在读」，不是「还没写」；写一条 / 编辑都禁掉（不从空白开始写）", () => {
    const sent: Record<string, unknown>[] = [];
    const s = webCard({ blocks: null, source: null, empty: "loading" });
    const v = viewFor(s).recap!;
    expect(v.emptyText).toBe("正在读这张卡的笔记…");
    expect(v.write.disabled).toBe(true);
    expect(v.menu.find((m) => m.action === "editRecap")?.disabled).toBe(true);
    const root = mount(s, (m) => sent.push(m));
    expect(root.textContent).not.toContain("这页还没有笔记");
    const cta = root.querySelector<HTMLButtonElement>(".note-empty .cta")!;
    expect(cta.disabled).toBe(true);
    cta.click();
    expect(sent).toEqual([]);
  });

  it("LeetCode 卡：没有标题框（note null），三颗胶囊照旧", () => {
    const v = viewFor({ ...webCard({ platform: "leetcode", sourceUrl: null }) }).recap!;
    expect(v.note).toBeNull();
    expect(v.nextup).toHaveLength(3);
  });

  it("网页卡：域名芯片、标题框、保存过的链接（去协议和 www.），没有胶囊", () => {
    const v = viewFor(webCard()).recap!;
    expect(v.chip).toBe("zhihu.com");
    expect(v.note).toEqual({ title: "如何理解动态规划中的「状态」？", titleLabel: "题名（默认取网页标题）", src: { href: ZHIHU, label: "原网页 ↗" } });
    expect(v.nextup).toEqual([]);
  });

  it("自己的笔记：芯片「笔记」；没网址就没有链接", () => {
    const v = viewFor(webCard({ platform: "note", sourceUrl: null, attrs: { 来源: ["笔记"] } })).recap!;
    expect(v.chip).toBe("笔记");
    expect(v.note?.src).toBeNull();
    expect(v.nextup).toEqual([]);
  });

  it("网页、还没卡：newCard（芯片域名、小字来源），没有空态那句、不列提交", () => {
    const v = viewFor(newPage());
    expect(v.recap).toBeNull();
    expect(v.empty).toBeNull();
    expect(v.rows).toEqual([]);
    expect(v.newCard).toMatchObject({
      url: SSPAI, chip: "sspai.com", emptyText: "这页还没有笔记", write: "写一条", title: "间隔重复：从 Anki 到自己的复习系统", started: false,
    });
    // 别的 tab 上没有
    expect(viewFor({ ...newPage(), tab: "today" }).newCard).toBeNull();
  });

  it("草稿里的标题压过网页标题；有草稿 = 已经在写", () => {
    const v = viewFor(newPage({ title: "我起的名", text: "写了一半", images: {} })).newCard!;
    expect(v.title).toBe("我起的名");
    expect(v.started).toBe(true);
    expect(v.editor.text).toBe("写了一半");
  });

  it("英文界面：新文案都有英文", () => {
    const v = viewFor({ ...newPage(), lang: "en", language: "en" }).newCard!;
    expect(v.emptyText).toBe("No note on this page yet");
    expect(v.src.label).toBe("Original page ↗");
    expect(v.editor.tools.find((x) => x.md === "link")!.title).toBe("Link ⌘K");
  });
});

describe("DOM：网页卡（稿子 2195–2215）", () => {
  it("芯片、input.note-title、a.note-src、正文 .web-body；没有胶囊", () => {
    const root = mount(webCard());
    expect(root.querySelector("#recap-chip")!.textContent).toBe("zhihu.com");
    const title = root.querySelector<HTMLInputElement>(".note-card input.note-title")!;
    expect(title.value).toBe("如何理解动态规划中的「状态」？");
    const src = root.querySelector<HTMLAnchorElement>(".note-card a.note-src")!;
    expect(src.getAttribute("href")).toBe(ZHIHU);
    expect(src.textContent).toBe("原网页 ↗");
    expect(src.title).toBe(ZHIHU);
    // 原网页在标题前面
    expect(src.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(src.target).toBe("_blank");
    expect(src.rel).toBe("noopener noreferrer");
    expect(root.querySelector(".recap-body.web-body mark")).not.toBeNull();
    expect(root.querySelector(".nextup")).toBeNull();
  });

  it("··· 只剩 分享 / 编辑 / 跳过", () => {
    const root = mount(webCard());
    expect([...root.querySelectorAll<HTMLButtonElement>(".recap-actions button")].map((b) => b.dataset.action)).toEqual([
      "shareRecap", "editRecap", "toggleSkip",
    ]);
    expect(root.querySelector(".recap-actions .attr-head")).toBeNull();
  });

  it("标题：打字不发；离开框才提交一次 setTitle；没变 / 空的不发", () => {
    const sent: Record<string, unknown>[] = [];
    const root = mount(webCard(), (m) => sent.push(m));
    const title = root.querySelector<HTMLInputElement>("input.note-title")!;
    title.focus();
    title.value = "DP 的状态";
    title.dispatchEvent(new Event("input", { bubbles: true }));
    expect(sent).toEqual([]);
    title.blur();
    expect(sent).toEqual([{ v: 1, type: "setTitle", cardId: "n-20261203-1000-dp", title: "DP 的状态" }]);
    sent.length = 0;
    // 空的：不发，字回到原来的
    title.focus();
    title.value = "   ";
    title.blur();
    expect(sent).toEqual([]);
    expect(title.value).toBe("如何理解动态规划中的「状态」？");
  });

  it("回车提交（一次）；Esc 放弃改动", () => {
    const sent: Record<string, unknown>[] = [];
    const root = mount(webCard(), (m) => sent.push(m));
    const title = root.querySelector<HTMLInputElement>("input.note-title")!;
    title.focus();
    title.value = "新名字";
    title.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(sent).toEqual([{ v: 1, type: "setTitle", cardId: "n-20261203-1000-dp", title: "新名字" }]);
    sent.length = 0;
    title.focus();
    title.value = "不要了";
    title.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(sent).toEqual([]);
    expect(title.value).toBe("如何理解动态规划中的「状态」？");
  });

  it("后台推新状态时：正在改的标题框原地留着（同一个节点、字不丢）；正文照常换新", () => {
    const sent: Record<string, unknown>[] = [];
    const root = document.createElement("div");
    document.body.append(root);
    renderPanel(root, viewFor(webCard()), (m) => sent.push(m));
    const title = root.querySelector<HTMLInputElement>("input.note-title")!;
    title.focus();
    title.value = "改到一半";
    renderPanel(root, viewFor(webCard({ blocks: parseMarkdown("新正文"), source: "新正文" })), (m) => sent.push(m));
    expect(root.querySelector("input.note-title")).toBe(title);
    expect(title.value).toBe("改到一半");
    expect(root.querySelector(".web-body")!.textContent).toBe("新正文");
    // 框没在用：标题跟着后台
    title.blur();
    sent.length = 0;
    renderPanel(root, viewFor(webCard({ title: "别处改的" })), () => {});
    expect(root.querySelector<HTMLInputElement>("input.note-title")!.value).toBe("别处改的");
  });

  it("自己的笔记没网址：没有链接那一行，芯片「笔记」", () => {
    const root = mount(webCard({ platform: "note", sourceUrl: null, attrs: { 来源: ["笔记"] } }));
    expect(root.querySelector(".note-src")).toBeNull();
    expect(root.querySelector("#recap-chip")!.textContent).toBe("笔记");
    expect(root.querySelector("input.note-title")).not.toBeNull();
  });

  it("编辑态：芯片、标题框、链接留在编辑区上面，编辑器照旧按 cardId 存", () => {
    const sent: Record<string, unknown>[] = [];
    const s: PanelState = {
      ...webCard(),
      recapEditor: { cardId: "n-20261203-1000-dp", dir: "cards/n-20261203-1000-dp", images: {}, text: "状态", state: "fresh" },
    };
    const root = mount(s, (m) => sent.push(m));
    expect(root.querySelector(".recap-body")).toBeNull();
    expect(root.querySelector(".note-card input.note-title")).not.toBeNull();
    expect(root.querySelector(".note-card a.note-src")).not.toBeNull();
    expect(root.querySelector(".note-card .recap-editor")).not.toBeNull();
    (root.querySelector(".save-dot") as HTMLButtonElement).click();
    expect(sent).toEqual([{ v: 1, type: "saveRecap", cardId: "n-20261203-1000-dp" }]);
  });
});

describe("DOM：网页还没卡（稿子 #web-empty / #web-new）", () => {
  it("没写过：一句话 +「写一条」+ 小字来源；点了出标题框（缺省网页标题）+ 链接 + 编辑区", () => {
    const root = mount(newPage());
    const empty = root.querySelector("#web-empty")!;
    expect(empty.querySelector("p")!.textContent).toBe("这页还没有笔记");
    expect(empty.querySelector("small")).toBeNull();
    expect(root.querySelector("#web-new")).toBeNull();
    (root.querySelector("#web-write") as HTMLButtonElement).click();
    expect(root.querySelector("#web-empty")).toBeNull();
    const card = root.querySelector("#web-new")!;
    expect(card.querySelector(".recap-head .chip")!.textContent).toBe("sspai.com");
    expect(card.querySelector<HTMLInputElement>("input.note-title")!.value).toBe("间隔重复：从 Anki 到自己的复习系统");
    expect(card.querySelector<HTMLAnchorElement>("a.note-src")!.getAttribute("href")).toBe(SSPAI);
    const draft = card.querySelector<HTMLElement>("#web-draft")!;
    expect(draft.dataset.ph).toBe("写点自己的…");
    expect(document.activeElement).toBe(draft);
  });

  it("打字 → 500ms 后 saveNewDraft（按网址，带标题）；改标题也落一次草稿", () => {
    vi.useFakeTimers();
    const sent: Record<string, unknown>[] = [];
    const root = mount(newPage({ title: "间隔重复：从 Anki 到自己的复习系统", text: "", images: {} }), (m) => sent.push(m));
    const box = root.querySelector<HTMLElement>("#web-draft")!;
    box.textContent = "间隔";
    box.dispatchEvent(new Event("input", { bubbles: true }));
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual([{ v: 1, type: "saveNewDraft", url: SSPAI, title: "间隔重复：从 Anki 到自己的复习系统", text: "间隔", images: [] }]);
    sent.length = 0;
    const title = root.querySelector<HTMLInputElement>("input.note-title")!;
    title.value = "Anki 之后";
    title.dispatchEvent(new Event("input", { bubbles: true }));
    vi.advanceTimersByTime(500);
    expect(sent).toEqual([{ v: 1, type: "saveNewDraft", url: SSPAI, title: "Anki 之后", text: "间隔", images: [] }]);
  });

  it("面板重开：有草稿的页直接是编辑区，字和图都在", () => {
    const root = mount(newPage({ title: "我起的名", text: "![](assets/ab.png)写了一半", images: { "assets/ab.png": "data:image/png;base64,QUJD" } }));
    expect(root.querySelector("#web-empty")).toBeNull();
    expect(root.querySelector<HTMLInputElement>("#web-new input.note-title")!.value).toBe("我起的名");
    const draft = root.querySelector<HTMLElement>("#web-draft")!;
    expect(draft.textContent).toContain("写了一半");
    expect(draft.querySelector("img")!.getAttribute("src")).toBe("data:image/png;base64,QUJD");
  });

  it("保存 = createCard：这一页的网址、标题框里的字、正文、编辑区里那几张图（assets/… + base64）", () => {
    const sent: Record<string, unknown>[] = [];
    const root = mount(newPage({ title: " 我起的名 ", text: "![](assets/ab.png)正文", images: { "assets/ab.png": "data:image/png;base64,QUJD" } }), (m) => sent.push(m));
    (root.querySelector("#web-new .save-dot") as HTMLButtonElement).click();
    expect(sent).toEqual([{
      v: 1, type: "createCard", url: SSPAI, title: "我起的名", text: "![](assets/ab.png)正文",
      images: [{ path: "assets/ab.png", base64: "QUJD" }],
    }]);
  });

  it("标题框清空了就用网页标题；什么都没写不建卡", () => {
    const sent: Record<string, unknown>[] = [];
    const root = mount(newPage(), (m) => sent.push(m));
    (root.querySelector("#web-write") as HTMLButtonElement).click();
    root.querySelector<HTMLInputElement>("input.note-title")!.value = "";
    (root.querySelector("#web-new .save-dot") as HTMLButtonElement).click();
    expect(sent).toEqual([]);
    const box = root.querySelector<HTMLElement>("#web-draft")!;
    box.textContent = "一句";
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }));
    expect(sent.at(-1)).toMatchObject({ type: "createCard", title: "间隔重复：从 Anki 到自己的复习系统", text: "一句" });
  });

  it("换到另一个没卡的网页：回到「这页还没有笔记」（点过的「写一条」只认那一页）", () => {
    const root = document.createElement("div");
    document.body.append(root);
    renderPanel(root, viewFor(newPage()), () => {});
    (root.querySelector("#web-write") as HTMLButtonElement).click();
    expect(root.querySelector("#web-new")).not.toBeNull();
    const other: PanelState = { ...newPage(), newCard: { url: "https://b.com/x", title: "B", draft: null } };
    renderPanel(root, viewFor(other), () => {});
    expect(root.querySelector("#web-new")).toBeNull();
    expect(root.querySelector("#web-empty p")!.textContent).toBe("这页还没有笔记");
  });
});

describe("建卡撞号：笔记页两个出口", () => {
  const failed: PanelState["sync"] = { kind: "failed", reason: "另一台电脑同一分钟建了同名的卡", action: "idTaken", cardId: "n-x" };

  it("笔记页：一条带「丢弃 / 重新建一张」的提示，按钮发 resolveIdTaken drop / recreate；同步那条不重复", () => {
    const sent: Record<string, unknown>[] = [];
    const s: PanelState = { ...webCard(), sync: failed, idTaken: { cardId: "n-x", title: "我的笔记", quarantined: true } };
    const v = viewFor(s);
    expect(v.notes.filter((n) => n.bad).map((n) => n.text)).toEqual(["「我的笔记」没建成：另一台电脑同一分钟建了同名的卡"]);
    const root = mount(s, (m) => sent.push(m));
    const buttons = [...root.querySelectorAll<HTMLButtonElement>(".note.bad button")];
    expect(buttons.map((b) => b.textContent)).toEqual(["丢弃", "重新建一张"]);
    buttons[0]!.click();
    buttons[1]!.click();
    expect(sent).toEqual([
      { cardId: "n-x", action: "drop", v: 1, type: "resolveIdTaken" },
      { cardId: "n-x", action: "recreate", v: 1, type: "resolveIdTaken" },
    ]);
  });

  it("放弃后留下的那份：另一句话，同两个按钮；别的 tab 上不出按钮", () => {
    const kept: PanelState = { ...webCard(), idTaken: { cardId: "n-x", title: "我的笔记", quarantined: false } };
    expect(viewFor(kept).notes.find((n) => n.bad)?.text).toBe("「我的笔记」没建成，写的内容还留着");
    const todayState: PanelState = { ...kept, tab: "today", sync: failed, idTaken: { cardId: "n-x", title: "我的笔记", quarantined: true } };
    const today = viewFor(todayState);
    // 别的 tab 只有同步失败那一句，丢弃 / 重新建一张不在这里给 —— 给一个「到笔记页处理」（showCard）
    const bad = today.notes.filter((n) => n.bad);
    expect(bad.map((n) => n.text)).toEqual(["同步失败：另一台电脑同一分钟建了同名的卡"]);
    expect(bad[0]!.actions).toEqual([{ label: "到笔记页处理", type: "showCard", payload: { cardId: "n-x" } }]);
    const sent: Record<string, unknown>[] = [];
    const root = mount(todayState, (m) => sent.push(m));
    const go = [...root.querySelectorAll<HTMLButtonElement>(".note.bad button")];
    expect(go.map((b) => b.textContent)).toEqual(["到笔记页处理"]);
    go[0]!.click();
    expect(sent).toEqual([{ cardId: "n-x", v: 1, type: "showCard" }]);
  });
});

describe("编辑器「链接 ⌘K」（稿子 2043）", () => {
  const editorState = (): PanelState => ({
    ...fullFixture,
    ...zh,
    tab: "problem",
    recap: null,
    recapEditor: { cardId: "lc-0033-p33", dir: "cards/lc-0033-p33", images: {}, text: "看这里", state: "fresh" },
  });
  const stubExec = (): ReturnType<typeof vi.fn> => {
    const fn = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { value: fn, configurable: true });
    return fn;
  };
  const select = (node: Node): void => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
  };

  it("工具条第六个：data-md=link，图标按钮，title「链接 ⌘K」", () => {
    const root = mount(editorState());
    const b = root.querySelector<HTMLButtonElement>('.editor-tools button[data-md="link"]')!;
    expect(b.title).toBe("链接 ⌘K");
    expect(b.getAttribute("aria-label")).toBe("链接 ⌘K");
    expect(b.querySelector("svg path")).not.toBeNull();
    expect([...root.querySelectorAll<HTMLButtonElement>(".editor-tools button")].map((x) => x.dataset.md)).toEqual([
      "bold", "ul", "ol", "hl", "code", "link",
    ]);
  });

  it("⌘K：选中的字问一次地址，插 <a href>；取消了什么都不插", () => {
    const exec = stubExec();
    const root = mount(editorState());
    const ta = root.querySelector<HTMLElement>(".recap-input")!;
    select(ta);
    const prompt = vi.spyOn(window, "prompt").mockReturnValue("https://example.com/a?b=1&c=\"x\"");
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }));
    expect(prompt).toHaveBeenCalledOnce();
    const call = exec.mock.calls.find((c) => c[0] === "insertHTML")!;
    expect(call[2]).toBe('<a href="https://example.com/a?b=1&amp;c=&quot;x&quot;">看这里</a>');
    exec.mockClear();
    prompt.mockReturnValue(null);
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }));
    expect(exec.mock.calls.some((c) => c[0] === "insertHTML")).toBe(false);
    prompt.mockRestore();
  });

  it("选中的本身就是网址：直接链过去，不问；javascript: 不进正文", () => {
    const exec = stubExec();
    const root = mount({ ...editorState(), recapEditor: { ...editorState().recapEditor!, text: "https://a.com/x" } });
    const ta = root.querySelector<HTMLElement>(".recap-input")!;
    select(ta);
    const prompt = vi.spyOn(window, "prompt").mockReturnValue("javascript:alert(1)");
    (root.querySelector('.editor-tools button[data-md="link"]') as HTMLButtonElement).click();
    expect(prompt).not.toHaveBeenCalled();
    expect(exec.mock.calls.find((c) => c[0] === "insertHTML")![2]).toBe('<a href="https://a.com/x">https://a.com/x</a>');
    exec.mockClear();
    root.replaceChildren();
    const root2 = mount(editorState());
    const ta2 = root2.querySelector<HTMLElement>(".recap-input")!;
    select(ta2);
    ta2.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
    expect(exec.mock.calls.some((c) => c[0] === "insertHTML")).toBe(false);
    prompt.mockRestore();
  });
});

describe("建卡被拒：等着的防抖草稿不撤（只在建成时撤）", () => {
  const typeAndSave = async (reply: unknown): Promise<string[]> => {
    vi.useFakeTimers();
    const sent: Record<string, unknown>[] = [];
    const root = mount(newPage({ title: "T", text: "", images: {} }), (m) => {
      sent.push(m);
      return m.type === "createCard" ? Promise.resolve(reply) : undefined;
    });
    const box = root.querySelector<HTMLElement>("#web-draft")!;
    box.textContent = "最后半秒打的字";
    box.dispatchEvent(new Event("input", { bubbles: true }));
    (root.querySelector("#web-save") as HTMLButtonElement).click();
    await vi.runAllTimersAsync();
    return sent.map((m) => `${String(m.type)}${m.type === "saveNewDraft" ? `:${String(m.text)}` : ""}`);
  };

  it("后台拒了（{ ok: false }）：那半秒的字照样落进草稿", async () => {
    expect(await typeAndSave({ ok: false, reason: "标题不对" })).toEqual(["createCard", "saveNewDraft:最后半秒打的字"]);
  });

  it("路由出错（{ error }，index.ts onMessage 的 catch）也算没建成：那半秒的字照样落", async () => {
    expect(await typeAndSave({ error: "Error: boom" })).toEqual(["createCard", "saveNewDraft:最后半秒打的字"]);
  });

  it("✓ 之后、回应之前又打了字：新的那一下不被撤，等建成了再落（编辑区全文，后台 adoptNewDraft 并进新卡）", async () => {
    vi.useFakeTimers();
    const sent: string[] = [];
    let reply!: (r: unknown) => void;
    const root = mount(newPage({ title: "T", text: "", images: {} }), (m) => {
      sent.push(`${String(m.type)}${m.type === "saveNewDraft" ? `:${String(m.text)}` : ""}`);
      return m.type === "createCard" ? new Promise((r) => (reply = r)) : undefined;
    });
    const box = root.querySelector<HTMLElement>("#web-draft")!;
    box.textContent = "先写的";
    box.dispatchEvent(new Event("input", { bubbles: true }));
    (root.querySelector("#web-save") as HTMLButtonElement).click();
    box.textContent = "先写的又补一句";
    box.dispatchEvent(new Event("input", { bubbles: true }));
    // 停够了半秒、回应还没到：先不落（落早了会被 createCard 收尾的 clearNewDraft 清掉）
    await vi.advanceTimersByTimeAsync(600);
    expect(sent).toEqual(["createCard"]);
    reply({ state: {}, cardId: "n-1", created: true });
    await vi.runAllTimersAsync();
    expect(sent).toEqual(["createCard", "saveNewDraft:先写的又补一句"]);
  });

  it("✓ 之后、回应之前又打了字，回应先到：新的那一下照常半秒后落", async () => {
    vi.useFakeTimers();
    const sent: string[] = [];
    let reply!: (r: unknown) => void;
    const root = mount(newPage({ title: "T", text: "", images: {} }), (m) => {
      sent.push(`${String(m.type)}${m.type === "saveNewDraft" ? `:${String(m.text)}` : ""}`);
      return m.type === "createCard" ? new Promise((r) => (reply = r)) : undefined;
    });
    const box = root.querySelector<HTMLElement>("#web-draft")!;
    box.textContent = "先写的";
    box.dispatchEvent(new Event("input", { bubbles: true }));
    (root.querySelector("#web-save") as HTMLButtonElement).click();
    box.textContent = "先写的又补一句";
    box.dispatchEvent(new Event("input", { bubbles: true }));
    reply({ state: {}, cardId: "n-1", created: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual(["createCard"]);
    await vi.runAllTimersAsync();
    expect(sent).toEqual(["createCard", "saveNewDraft:先写的又补一句"]);
  });

  it("建成了：不再落一份旧的", async () => {
    expect(await typeAndSave({ state: {}, cardId: "n-1", created: true })).toEqual(["createCard"]);
  });
});

describe("fix round 1（Task 4）", () => {
  it("保存那一下把等着的防抖草稿撤掉：建卡后不会再冒出一份旧的 saveNewDraft", () => {
    vi.useFakeTimers();
    const sent: Record<string, unknown>[] = [];
    const root = mount(newPage({ title: "T", text: "", images: {} }), (m) => sent.push(m));
    const box = root.querySelector<HTMLElement>("#web-draft")!;
    box.textContent = "一句";
    box.dispatchEvent(new Event("input", { bubbles: true }));
    (root.querySelector("#web-save") as HTMLButtonElement).click();
    vi.advanceTimersByTime(1000);
    expect(sent.map((m) => m.type)).toEqual(["createCard"]);
  });

  it("面板藏起来 / 关掉（visibilitychange hidden、pagehide）：两种编辑器等着的草稿马上落盘", () => {
    vi.useFakeTimers();
    const sent: Record<string, unknown>[] = [];
    const root = mount(newPage({ title: "T", text: "", images: {} }), (m) => sent.push(m));
    const box = root.querySelector<HTMLElement>("#web-draft")!;
    box.textContent = "没停够半秒";
    box.dispatchEvent(new Event("input", { bubbles: true }));
    window.dispatchEvent(new Event("pagehide"));
    expect(sent).toEqual([{ v: 1, type: "saveNewDraft", url: SSPAI, title: "T", text: "没停够半秒", images: [] }]);
    // 落过了就不再落第二次
    vi.advanceTimersByTime(1000);
    expect(sent).toHaveLength(1);

    document.body.replaceChildren();
    sent.length = 0;
    const s: PanelState = {
      ...webCard(),
      recapEditor: { cardId: "n-20261203-1000-dp", dir: "cards/n-20261203-1000-dp", images: {}, text: "", state: "fresh" },
    };
    const root2 = mount(s, (m) => sent.push(m));
    const ta = root2.querySelector<HTMLElement>("#recap-draft")!;
    ta.textContent = "题解写到一半";
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    hidden.mockRestore();
    expect(sent).toEqual([{ v: 1, type: "saveDraft", cardId: "n-20261203-1000-dp", text: "题解写到一半", images: [] }]);
  });

  it("标题框改着、侧栏关掉 / 藏起来（pagehide、hidden）：标题当场 setTitle，不等 blur", () => {
    const sent: Record<string, unknown>[] = [];
    const root = mount(webCard(), (m) => sent.push(m));
    const title = root.querySelector<HTMLInputElement>("input.note-title")!;
    title.focus();
    title.value = "关面板前改的名";
    title.dispatchEvent(new Event("input", { bubbles: true }));
    window.dispatchEvent(new Event("pagehide"));
    expect(sent).toEqual([{ v: 1, type: "setTitle", cardId: "n-20261203-1000-dp", title: "关面板前改的名" }]);
    // 又藏一次：同一个值不发第二次
    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    hidden.mockRestore();
    expect(sent).toHaveLength(1);
    // 没改（和 data-base 一样）就不发
    sent.length = 0;
    title.value = "关面板前改的名";
    title.dataset.base = "关面板前改的名";
    title.dispatchEvent(new Event("input", { bubbles: true }));
    window.dispatchEvent(new Event("pagehide"));
    expect(sent).toEqual([]);
  });

  it("标题框改着、整块被换掉（比如点了编辑）：节点拿掉之前先 setTitle，不靠 blur", () => {
    const sent: Record<string, unknown>[] = [];
    const root = document.createElement("div");
    document.body.append(root);
    renderPanel(root, viewFor(webCard()), (m) => sent.push(m));
    const title = root.querySelector<HTMLInputElement>("input.note-title")!;
    title.focus();
    title.value = "改到一半的名字";
    // 被拿掉的节点上 blur 不一定发：这里把它吞掉，确认不靠它
    title.addEventListener("blur", (e) => e.stopImmediatePropagation(), { capture: true });
    renderPanel(root, viewFor({ ...webCard(), recap: null, newCard: { url: SSPAI, title: "x", draft: null } }), (m) => sent.push(m));
    expect(title.isConnected).toBe(false);
    expect(sent).toEqual([{ v: 1, type: "setTitle", cardId: "n-20261203-1000-dp", title: "改到一半的名字" }]);
  });

  it("稿子对齐：#web-write 只有 text-button（没有 link）；#web-new 的保存按钮 id=web-save", () => {
    const root = mount(newPage());
    expect(root.querySelector("#web-write")!.className).toBe("write-btn");
    expect(root.querySelector("#web-empty small")).toBeNull();
    (root.querySelector("#web-write") as HTMLButtonElement).click();
    expect(root.querySelector("#web-new .save-dot")!.id).toBe("web-save");
  });
});

describe("视图：属性面板（spec §3.3）", () => {
  const attrs = (hidden: string[] = []): NonNullable<PanelState["scope"]["attrs"]> => ({
    order: ["@platform", "难度", "公司", "@lists", "课程"],
    hidden,
    names: { 公司: "公司" },
    values: { 公司: { Meta: ["a"], Google: ["a", "b"] }, 课程: {} },
    titles: {},
  });
  const withAttrs = (s: PanelState, hidden: string[] = []): PanelState => ({ ...s, scope: { ...s.scope, attrs: attrs(hidden) } });

  it("网页卡：行 = 设置的顺序（藏了的不出）；来源三选一（LeetCode 不能选）、难度能清、清单只读、公司候选按笔记数", () => {
    const p = viewFor(withAttrs(webCard({ attrs: { 来源: ["zhihu.com"], 难度: ["Medium"], 公司: ["Meta"] } }), ["课程"])).recap!.attrPanel!;
    expect(p.cardId).toBe("n-20261203-1000-dp");
    expect(p.rows.map((r) => [r.key, r.name, r.slot, r.kind, r.editable, r.pinned])).toEqual([
      ["@platform", "来源", "来源", "source", true, true],
      ["难度", "难度", "难度", "single", true, false],
      ["公司", "公司", "公司", "multi", true, false],
      ["@lists", "清单", "清单", "readonly", false, false],
    ]);
    const [src, diff, co] = p.rows;
    expect(src!.values).toEqual([{ value: "web", label: "zhihu.com", removable: false }]);
    expect(src!.options).toEqual([
      { value: "leetcode", label: "LeetCode", disabled: true, checked: false },
      { value: "web", label: "zhihu.com", hint: "网页", checked: true },
      { value: "note", label: "笔记", checked: false },
    ]);
    // 值标签和候选一样用本地化名（spec §3.3）
    expect(diff!.values).toEqual([{ value: "Medium", label: "中等", removable: true }]);
    expect(diff!.options.map((o) => [o.value, o.label, o.checked])).toEqual([["Easy", "简单", false], ["Medium", "中等", true], ["Hard", "困难", false]]);
    expect(co!.options.map((o) => [o.value, o.checked])).toEqual([["Google", false], ["Meta", true]]);
  });

  it("LeetCode 卡：来源不能改、难度不能清；老状态没有 attrs.难度 时用 difficulty", () => {
    const s = withAttrs(webCard({ platform: "leetcode", sourceUrl: null, difficulty: "Hard", attrs: { 来源: ["LeetCode"] } }));
    const p = viewFor(s).recap!.attrPanel!;
    expect(p.rows[0]).toMatchObject({ kind: "source", editable: false, values: [{ value: "leetcode", label: "LeetCode", removable: false }] });
    expect(p.rows[1]!.values).toEqual([{ value: "Hard", label: "困难", removable: false }]);
  });

  it("没网址的笔记：来源里没有网页那一项；题库里还没这张卡（skip null）不给面板", () => {
    const p = viewFor(withAttrs(webCard({ platform: "note", sourceUrl: null, attrs: { 来源: ["笔记"] } }))).recap!.attrPanel!;
    expect(p.rows[0]!.options.map((o) => o.value)).toEqual(["leetcode", "note"]);
    expect(viewFor(withAttrs(webCard({ skip: null }))).recap!.attrPanel).toBeNull();
  });

  it("钉住的属性：pinned 跟着 attrSlotNote；芯片在它有值时显示它，藏了 / 没值退回来源", () => {
    const s = { ...withAttrs(webCard({ attrs: { 来源: ["zhihu.com"], 公司: ["Meta", "Google"] } })), attrSlotNote: "公司" };
    const v = viewFor(s).recap!;
    expect(v.attrPanel!.rows.find((r) => r.pinned)!.key).toBe("公司");
    expect(v).toMatchObject({ chip: "Meta · Google", chipTip: "公司：Meta、Google" });
    expect(viewFor({ ...s, scope: { ...s.scope, attrs: attrs(["公司"]) } }).recap!.chip).toBe("zhihu.com");
    expect(viewFor({ ...s, attrSlotNote: "课程" }).recap!).toMatchObject({ chip: "zhihu.com", chipTip: "来源：zhihu.com" });
  });
});
