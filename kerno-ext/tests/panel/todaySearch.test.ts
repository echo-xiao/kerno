// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { acceptSearchResults, renderPanel, resetUiState, type SearchResultsView, type Send } from "../../src/panel/dom.js";
import type { PanelView, RowView } from "../../src/panel/view.js";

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
const input = () => root.querySelector<HTMLInputElement>(".today-search input")!;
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
  it("只在 view.search 时出现", () => {
    mount(view({ search: false }));
    expect(root.querySelector(".today-search")).toBeNull();
    mount();
    expect(input().placeholder).toBe("搜题号或题名，加到今天");
  });

  it("停 150ms 才发 searchProblems；先显示「正在搜」，队列让位", () => {
    mount();
    type("10");
    expect(sent).toEqual([]);
    expect(root.textContent).toContain("正在搜");
    expect(root.querySelector("a.q")).toBeNull();
    vi.advanceTimersByTime(150);
    expect(sent).toEqual([{ v: 1, type: "searchProblems", q: "10" }]);
  });

  it("结果：做过的 ·、没做过的 +；在今天的显示「已在今天」，其余有「+」；输入框节点不换", () => {
    mount();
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
    type("10");
    acceptSearchResults(results("1"));
    expect(root.textContent).toContain("正在搜");
  });

  it("点「+」发 addToToday，框清空", () => {
    mount();
    type("1");
    acceptSearchResults(results("1"));
    root.querySelector<HTMLButtonElement>(".search-results button.add")!.click();
    expect(sent.at(-1)).toEqual({ v: 1, type: "addToToday", problemId: 1004 });
    mount();
    expect(input().value).toBe("");
  });

  it("没清单时的说明照出；没结果说没找到", () => {
    mount();
    type("zzz");
    acceptSearchResults(results("zzz", { results: [], note: "LeetCode 题目清单没拉到，只搜了本机题库和题单", source: "local" }));
    expect(root.textContent).toContain("只搜了本机");
    expect(root.textContent).toContain("没有找到这道题");
  });

  it("Esc 清空，回到队列", () => {
    mount();
    type("1");
    input().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(input().value).toBe("");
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
