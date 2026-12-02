// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { acceptSearchResults, openFeedback, renderPanel, resetUiState, type SearchResultsView, type Send } from "../../src/panel/dom.js";
import { IMPORT_PROMPT, type PanelView, type RowView } from "../../src/panel/view.js";

const row = (id: number, over: Partial<RowView> = {}): RowView => ({
  id: String(id), flag: "·", cls: "", title: `${id}. 题${id}`, difficulty: { label: "Easy", cls: "easy" },
  due: null, href: `https://leetcode.com/problems/p${id}/`, alt: false, drag: id, ...over,
});

const view = (over: Partial<PanelView> = {}): PanelView => ({
  tab: "today", appearance: "system",
  rows: [row(1), row(2), row(3), row(9, { flag: "✓", cls: "done", drag: null })],
  empty: null, notes: [], settings: null, recap: null, recapEditor: null, search: true, ...over,
});

const results = (q: string, over: Partial<SearchResultsView> = {}): SearchResultsView => ({
  kind: "searchResults", q, source: "catalog", note: null,
  results: [
    { id: 1004, slug: "max-consecutive-ones-iii", title: "Max Consecutive Ones III", difficulty: "Medium", paidOnly: false, solved: false, inToday: false },
    { id: 1, slug: "two-sum", title: "Two Sum", difficulty: "Easy", paidOnly: false, solved: true, inToday: true },
  ],
  ...over,
});

let root: HTMLElement;
let sent: Array<Record<string, unknown>>;
const mount = (v: PanelView = view()) => {
  root = document.createElement("div");
  document.body.append(root);
  const send: Send = (m) => sent.push(m);
  renderPanel(root, v, send);
};
const input = () => root.querySelector<HTMLInputElement>(".barsearch input")!;
const openSearch = () => root.querySelector<HTMLButtonElement>(".mag")!.click();
const type = (q: string) => {
  input().value = q;
  input().dispatchEvent(new Event("input"));
};

beforeEach(() => {
  resetUiState();
  sent = [];
  document.body.innerHTML = "";
  vi.useFakeTimers();
});

describe("搜索框", () => {
  it("平时是放大镜（K 去掉了）；点开整条标题栏变成搜索框，tab 让位", () => {
    mount();
    expect(root.querySelector(".plogo")).toBeNull();
    expect(root.querySelector(".barsearch")).toBeNull();
    openSearch();
    expect(input().placeholder).toBe("搜题号或题名，加到今天");
    expect(root.querySelector(".pnav")).toBeNull();
  });

  it("不在「今天」点放大镜：先切到今天", () => {
    mount(view({ search: false, tab: "problem" } as Partial<PanelView>));
    openSearch();
    expect(sent).toEqual([{ v: 1, type: "setTab", tab: "today" }]);
  });

  it("取消：收起，回到 tab 和队列", () => {
    mount();
    openSearch();
    root.querySelector<HTMLButtonElement>(".barsearch .cancel")!.click();
    expect(root.querySelector(".barsearch")).toBeNull();
    expect(root.querySelector(".pnav")).not.toBeNull();
  });

  it("停 150ms 才发 searchProblems；先显示「正在搜」，队列让位", () => {
    mount();
    openSearch();
    type("10");
    expect(sent).toEqual([]);
    expect(root.textContent).toContain("正在搜");
    expect(root.querySelector("a.q")).toBeNull();
    vi.advanceTimersByTime(150);
    expect(sent).toEqual([{ v: 1, type: "searchProblems", q: "10" }]);
  });

  it("结果：做过的 ·、没做过的 +；在今天的显示「已在今天」，其余有「+」；输入框节点不换", () => {
    mount();
    openSearch();
    const box = input();
    type("1");
    acceptSearchResults(results("1"));
    const rows = [...root.querySelectorAll(".search-results .q")];
    expect(rows.map((r) => r.querySelector(".flag")!.textContent)).toEqual(["+", "·"]);
    expect(rows[0]!.querySelector("button.add")).not.toBeNull();
    expect(rows[1]!.textContent).toContain("已在今天");
    expect(input()).toBe(box);
  });

  it("过时的结果（不是框里现在的词）扔掉", () => {
    mount();
    openSearch();
    type("10");
    acceptSearchResults(results("1"));
    expect(root.textContent).toContain("正在搜");
  });

  it("点「+」发 addToToday，框清空", () => {
    mount();
    openSearch();
    type("1");
    acceptSearchResults(results("1"));
    root.querySelector<HTMLButtonElement>(".search-results button.add")!.click();
    expect(sent.at(-1)).toEqual({ v: 1, type: "addToToday", problemId: 1004 });
    mount();
    expect(root.querySelector(".barsearch")).toBeNull();
  });

  it("没清单时的说明照出；没结果说没找到", () => {
    mount();
    openSearch();
    type("zzz");
    acceptSearchResults(results("zzz", { results: [], note: "LeetCode 题目清单没拉到，只搜了本机题库和题单", source: "local" }));
    expect(root.textContent).toContain("只搜了本机");
    expect(root.textContent).toContain("没有找到这道题");
  });

  it("Esc 收起，回到队列", () => {
    mount();
    openSearch();
    type("1");
    input().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(root.querySelector(".barsearch")).toBeNull();
    expect(root.querySelector("a.q")).not.toBeNull();
  });
});

describe("拖拽排序", () => {
  const fire = (el: Element, type: string, clientY = 0) =>
    el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientY }));
  const qs = () => [...root.querySelectorAll<HTMLElement>("a.q")];

  it("没做完的行能拖，做完的不能", () => {
    mount();
    expect(qs().map((a) => a.draggable)).toEqual([true, true, true, false]);
  });

  it("把 3 拖到 1 的上半 → 发 [3, 1, 2]", () => {
    mount();
    const [a1, , a3] = qs();
    fire(a3!, "dragstart");
    fire(a1!, "dragover", -1);
    expect(a1!.classList.contains("drop-before")).toBe(true);
    fire(a1!, "drop", -1);
    expect(sent).toEqual([{ v: 1, type: "reorderToday", problemIds: [3, 1, 2] }]);
  });

  it("把 1 拖到 2 的下半 → 发 [2, 1, 3]", () => {
    mount();
    const [a1, a2] = qs();
    fire(a1!, "dragstart");
    fire(a2!, "drop", 1);
    expect(sent).toEqual([{ v: 1, type: "reorderToday", problemIds: [2, 1, 3] }]);
  });

  it("拖到自己身上 / 落到已完成的行上 → 什么都不发", () => {
    mount();
    const [a1, , , done] = qs();
    fire(a1!, "dragstart");
    fire(a1!, "drop", -1);
    fire(a1!, "dragstart");
    fire(done!, "drop", -1);
    expect(sent).toEqual([]);
  });
});

describe("反馈", () => {
  const fb = { click: () => openFeedback() };
  it("标题栏上没有反馈按钮（入口在工具栏图标的右键菜单）", () => {
    mount();
    expect(root.querySelector(".fb")).toBeNull();
  });
  it("openFeedback：内容区换成反馈卡；空着不能发", () => {
    mount();
    fb.click();
    expect(root.querySelector(".feedback")).not.toBeNull();
    expect(root.querySelector("a.q")).toBeNull();
    // 默认填好模板；原样不能发
    expect(root.querySelector<HTMLTextAreaElement>(".fb-body")!.value).toContain("遇到了什么");
    expect(root.querySelector<HTMLButtonElement>(".fb-actions .primary")!.disabled).toBe(true);
  });
  it("写了点发送：打开 kerno-feedback 的预填页，卡收起", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    mount();
    fb.click();
    const t = root.querySelector<HTMLTextAreaElement>(".fb-body")!;
    t.value = "搜索有点慢";
    t.dispatchEvent(new Event("input"));
    root.querySelector<HTMLButtonElement>(".fb-actions .primary")!.click();
    const url = new URL(String(open.mock.calls[0]![0]));
    expect(url.pathname).toBe("/echo-xiao/kerno-feedback/issues/new");
    expect(url.searchParams.get("body")).toContain("搜索有点慢");
    expect(root.querySelector(".feedback")).toBeNull();
    expect(sent).toEqual([]); // 零消息：只是开网页
    open.mockRestore();
  });
  it("取消 / 点 tab 都收起", () => {
    mount();
    fb.click();
    root.querySelector<HTMLButtonElement>(".fb-actions button:not(.primary)")!.click();
    expect(root.querySelector(".feedback")).toBeNull();
    fb.click();
    root.querySelector<HTMLButtonElement>(".pnav button")!.click();
    mount();
    expect(root.querySelector(".feedback")).toBeNull();
  });
});

describe("设置页的「反馈」", () => {
  it("点「写反馈 ›」打开反馈卡，不发消息；取消回到设置", () => {
    const base = view();
    const settingsView = {
      ...base,
      tab: "settings",
      settings: {
        first: "rules", scope: null, connectionNote: null, connection: null, appearance: "light",
        mode: { kind: "seg", title: "练习内容", disabled: false, note: null, current: "review", options: [] },
        fresh: null, review: null,
        prefs: [{ rows: [{ kind: "link", title: "反馈", disabled: false, note: null, label: "写反馈 ›", action: "openFeedback" }] }],
      },
    } as unknown as PanelView;
    mount(settingsView);
    const link = [...root.querySelectorAll<HTMLButtonElement>("button.link")].find((b) => b.textContent === "写反馈 ›")!;
    link.click();
    expect(root.querySelector(".feedback")).not.toBeNull();
    expect(sent).toEqual([]);
    root.querySelector<HTMLButtonElement>(".fb-actions button:not(.primary)")!.click();
    expect(root.querySelector(".feedback")).toBeNull();
  });
});

describe("导入卡的 prompt 页", () => {
  it("点「看 prompt」打开那一页：全文 + 「复制」写进剪贴板；‹ 设置 回去；不发消息", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const base = view();
    const v = {
      ...base,
      tab: "settings",
      settings: {
        first: "rules", scope: null, connectionNote: null, connection: null, appearance: "light",
        mode: { kind: "seg", title: "练习内容", disabled: false, note: null, current: "review", options: [] },
        fresh: null, review: null, prefs: [], importOffer: { queued: 0 },
      },
    } as unknown as PanelView;
    mount(v);
    [...root.querySelectorAll<HTMLButtonElement>("button.link")].find((x) => x.textContent === "看 prompt，给 AI 转")!.click();
    expect(root.querySelector(".prompt-text")!.textContent).toBe(IMPORT_PROMPT);
    const copy = root.querySelector<HTMLButtonElement>(".prompt-page .cta")!;
    copy.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(writeText).toHaveBeenCalledWith(IMPORT_PROMPT);
    expect(copy.textContent).toBe("已复制");
    root.querySelector<HTMLButtonElement>(".prompt-page .picker-head .link")!.click();
    expect(root.querySelector(".prompt-page")).toBeNull();
    expect(root.querySelector(".import-offer")).not.toBeNull();
    expect(sent).toEqual([]);
  });
});

describe("从今天移出", () => {
  it("没做完的行有 ×，做完的没有；点 × 发 removeFromToday，不冒泡到行", () => {
    mount();
    const rows = [...root.querySelectorAll<HTMLElement>("a.q")];
    const withRm = rows.filter((r) => r.querySelector(".rm"));
    expect(withRm.length).toBeGreaterThan(0);
    expect(withRm.length).toBeLessThan(rows.length);
    const ev = new MouseEvent("click", { bubbles: true, cancelable: true });
    withRm[0]!.querySelector<HTMLButtonElement>(".rm")!.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(sent.filter((m) => m.type === "removeFromToday")).toHaveLength(1);
    expect(sent.some((m) => m.type === "openedFromQueue")).toBe(false);
  });
});

describe("设置页的「导入题解」", () => {
  it("有隐藏的 .md 多选 input；选完把文件读出来发一条 importRecaps，非 .md 不发", async () => {
    const base = view();
    const settingsView = {
      ...base,
      tab: "settings",
      settings: {
        first: "rules", scope: null, connectionNote: null, connection: null, appearance: "light",
        mode: { kind: "seg", title: "练习内容", disabled: false, note: null, current: "review", options: [] },
        fresh: null, review: null,
        prefs: [{ rows: [{ kind: "file", title: "导入题解", disabled: false, note: "规则", label: "选文件 ›" }] }],
      },
    } as unknown as PanelView;
    mount(settingsView);
    const input = root.querySelector<HTMLInputElement>('input[type="file"]')!;
    expect(input.multiple).toBe(true);
    expect(input.accept).toBe(".md");
    expect(input.hidden).toBe(true);
    // jsdom 的 File 没有 text()
    const mk = (body: string, name: string) =>
      Object.assign(new File([body], name), { text: async () => body });
    const files = [mk("# 1. 两数之和", "1.md"), mk("x", "a.txt")];
    Object.defineProperty(input, "files", { value: files, configurable: true });
    input.dispatchEvent(new Event("change"));
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(sent).toEqual([{ v: 1, type: "importRecaps", files: [{ fileName: "1.md", text: "# 1. 两数之和" }] }]);
  });
});
