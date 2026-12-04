// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPicker, PICKER_IDLE_MS, renderPanel, renderPicker, resetUiState, tickCountdowns, type Send } from "../../src/panel/dom.js";
import {
  importPrompt,
  NEW_REPO_URL,
  REPO_LOCAL_DEFAULT,
  installUrl,
  viewFor,
  repoCard,
  type PanelState,
  type PanelView,
  type RecapView,
  type ScopeView,
} from "../../src/panel/view.js";
import { emptyDaily, emptyScope } from "./fixtures.js";
import { parseMarkdown } from "../../src/content/markdown.js";
import { cardIdFor } from "../../src/domain/paths.js";

/** 每个设置页夹具都要有的那一行。它决定哪张卡出现。 */
const modeRow = {
  kind: "seg" as const,
  title: "练习内容",
  disabled: false,
  note: null,
  current: "review",
  action: "setPracticeMode" as const,
  options: [
    { value: "review", label: "复习", disabled: false },
    { value: "new", label: "新题", disabled: false },
    { value: "learn", label: "复习+新题", disabled: false },
  ],
};

const view: PanelView = {
  tab: "today",
  appearance: "system",
  rows: [
    {
      id: "643",
      flag: "✓",
      cls: "done",
      title: "643. 最大平均子数组 I",
      difficulty: { label: "Easy", cls: "easy" },
      due: "下次 12-02",
      href: "https://leetcode.com/problems/maximum-average-subarray-i/",
      alt: false,
    },
  ],
  empty: null,
  notes: [{ text: "已同步到 GitHub · 刚刚", bad: false, actions: [] }],
  settings: null,
  recap: null,
  recapEditor: null,
};

describe("renderPanel", () => {
  it("三个 tab 都在，当前那个有 aria-current", () => {
    const root = document.createElement("div");
    renderPanel(root, view, () => {});
    const tabs = [...root.querySelectorAll(".pnav button")].map((b) => b.textContent);
    expect(tabs).toEqual(["今天", "笔记", "设置"]);
    expect(root.querySelector('[aria-current="true"]')!.textContent).toBe("今天");
  });

  it("点 tab 只发消息，不自己切 —— 该显示哪个 tab 是后台算的", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    renderPanel(root, view, send);
    (root.querySelectorAll(".pnav button")[2] as HTMLButtonElement).click();
    expect(send).toHaveBeenCalledWith({ v: 1, type: "setTab", tab: "settings" });
  });

  it("行的符号、斑马纹、链接都落到 DOM 上", () => {
    const root = document.createElement("div");
    renderPanel(root, view, () => {});
    const q = root.querySelector(".q")!;
    expect(q.querySelector(".flag")!.textContent).toBe("✓");
    expect(q.classList.contains("done")).toBe(true);
    expect(q.getAttribute("href")).toContain("leetcode.com");
  });

  it("斑马纹那一位真的变成 class", () => {
    const root = document.createElement("div");
    renderPanel(root, { ...view, rows: [view.rows[0]!, { ...view.rows[0]!, id: "1", alt: true }] }, () => {});
    const qs = [...root.querySelectorAll(".q")];
    expect(qs.map((q) => q.classList.contains("alt"))).toEqual([false, true]);
  });

  it("渲染是替换不是追加 —— 重画两次不会出现两份", () => {
    const root = document.createElement("div");
    renderPanel(root, view, () => {});
    renderPanel(root, view, () => {});
    expect(root.querySelectorAll(".q")).toHaveLength(1);
  });

  it("只有 bad 的状态条才带动作按钮", () => {
    const root = document.createElement("div");
    renderPanel(
      root,
      { ...view, notes: [{ text: "同步失败", bad: true, actions: [{ label: "重试", type: "retry" }] }] },
      () => {},
    );
    expect(root.querySelector(".note.bad button")!.textContent).toBe("重试");
  });

  it("空态就画空态，不画一个空列表", () => {
    const root = document.createElement("div");
    renderPanel(root, { ...view, rows: [], empty: "今天还没有记录" }, () => {});
    expect(root.querySelector(".empty")!.textContent).toBe("今天还没有记录");
    expect(root.querySelector(".qlist")).toBeNull();
  });

  it("设置页：分组逐行渲染，禁用的行带原因", () => {
    const root = document.createElement("div");
    renderPanel(
      root,
      {
        ...view,
        tab: "settings",
        appearance: "system" as const,
        rows: [],
        settings: {
          first: "rules",
          scope: emptyScope(),
          connectionNote: null,
          connection: null,
          appearance: "system",
          mode: modeRow,
          fresh: null,
          prefs: [],
          review: {
              rows: [
                {
                  kind: "seg",
                  title: "复习方式",
                  disabled: false,
                  note: "轮次复习要等今日队列那一片做出来",
                  current: "interval",
                  action: "pickMethod" as const,
                  options: [
                    { value: "interval", label: "阶梯复习", disabled: false },
                    { value: "round", label: "轮次复习", disabled: true },
                  ],
                },
                {
                  kind: "tags",
                  title: "公司",
                  disabled: true,
                  note: "仓库里还没有公司数据：只在新做出一道题时采集，历史题目不回填",
                  action: "openPicker:companies" as const,
                  tags: [],
                },
                { kind: "text", title: "GitHub 仓库", disabled: false, note: null, value: "echo-xiao / kerno-data", dot: null },
              ],
          },
        },
      },
      () => {},
    );

    // 练习内容 + 复习卡那三行
    const rows = [...root.querySelectorAll(".row")];
    expect(rows).toHaveLength(4);

    const round = [...root.querySelectorAll(".seg button")].find((b) => b.textContent === "轮次复习")!;
    expect((round as HTMLButtonElement).disabled).toBe(true);

    const company = rows.find((r) => r.textContent?.startsWith("公司"))!;
    expect(company.classList.contains("off")).toBe(true);
    // 禁用必须说得出原因 —— 悬停看得到。断言原因**被带到了 DOM 上**，
    // 不断言具体那句话：理由会随「这一维为什么没数据」变，而规矩不变。
    expect(company.getAttribute("title")).toContain("公司数据");

    // 底部那条绿汇总没有了：它和「今天」tab 报的是同一件事
    expect(root.querySelector(".summary")).toBeNull();
    expect(root.textContent).toContain("echo-xiao / kerno-data");
  });
});

describe("队列行的结构照设计稿", () => {
  const one = (over: Partial<PanelView["rows"][number]> = {}) => {
    const root = document.createElement("div");
    renderPanel(
      root,
      {
        ...view,
        rows: [
          {
            id: "20",
            flag: "!",
            cls: "late",
            title: "20. 有效的括号",
            difficulty: { label: "Med.", cls: "medium" },
            due: "3 天",
            href: "https://leetcode.com/problems/valid-parentheses/",
            alt: false,
            ...over,
          },
        ],
      },
      () => {},
    );
    return root;
  };

  it("难度是 em.difficulty，到期是 span.due，中间一个间隔点", () => {
    const sub = one().querySelector(".qsub")!;
    expect(sub.querySelector("em.difficulty.medium")!.textContent).toBe("Med.");
    expect(sub.querySelector("span.due")!.textContent).toBe("3 天");
    expect(sub.textContent).toBe("Med. · 3 天");
  });

  it("没有到期信息时不留一个孤零零的间隔点", () => {
    const root = one({ due: null, difficulty: { label: "Easy", cls: "easy" } });
    expect(root.querySelector(".qsub")!.textContent).toBe("Easy");
    expect(root.querySelector(".qsub .due")).toBeNull();
  });

  it("标题是 .qmain > b，稿子就是这个选择器", () => {
    expect(one().querySelector(".qmain > b")!.textContent).toBe("20. 有效的括号");
  });

  it("点开今天队列里的一行：发 openedFromQueue，题目照常在新标签页打开", () => {
    const sent: Array<Record<string, unknown>> = [];
    const root = document.createElement("div");
    renderPanel(
      root,
      { ...view, rows: [{ ...view.rows[0]!, opened: { cardId: cardIdFor(643, "maximum-average-subarray-i"), date: "2026-11-16" } }] },
      (m) => sent.push(m),
    );
    const a = root.querySelector<HTMLAnchorElement>("a.q")!;
    const ev = new MouseEvent("click", { bubbles: true, cancelable: true });
    a.dispatchEvent(ev);
    expect(sent).toEqual([{ v: 1, type: "openedFromQueue", cardId: cardIdFor(643, "maximum-average-subarray-i"), date: "2026-11-16" }]);
    expect(ev.defaultPrevented).toBe(false);
  });

  it("LeetCode / 网页行：新标签页打开，结构不变", () => {
    const a = one().querySelector<HTMLAnchorElement>("a.q")!;
    expect(a.getAttribute("href")).toBe("https://leetcode.com/problems/valid-parentheses/");
    expect(a.target).toBe("_blank");
    expect(a.rel).toBe("noopener noreferrer");
  });

  it("笔记行（稿子 1986）：不开新标签，点了发 showCard 切到笔记页；openedFromQueue 照发", () => {
    const sent: Array<Record<string, unknown>> = [];
    const root = document.createElement("div");
    renderPanel(
      root,
      {
        ...view,
        rows: [{
          id: "note-mono", flag: "·", cls: "", title: "单调栈", due: null, alt: false,
          difficulty: { label: "", cls: "none", title: "没设难度" },
          href: null, show: "note-mono", opened: { cardId: "note-mono", date: "2026-11-16" },
        }],
      },
      (m) => sent.push(m),
    );
    const a = root.querySelector<HTMLAnchorElement>("a.q")!;
    expect(a.hasAttribute("target")).toBe(false);
    const em = a.querySelector<HTMLElement>(".qsub em.difficulty.none")!;
    expect(em.textContent).toBe("");
    expect(em.title).toBe("没设难度");
    const ev = new MouseEvent("click", { bubbles: true, cancelable: true });
    a.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(sent).toEqual([
      { v: 1, type: "openedFromQueue", cardId: "note-mono", date: "2026-11-16" },
      { v: 1, type: "showCard", cardId: "note-mono" },
    ]);
  });

  it("空难度格子后面有到期：不出孤零零的间隔点", () => {
    const sub = one({ difficulty: { label: "", cls: "none", title: "没设难度" }, due: "3 天" }).querySelector(".qsub")!;
    expect(sub.textContent).toBe("3 天");
  });

  it("已完成的行上没有撤销按钮", () => {
    expect(one({ flag: "✓", cls: "done", due: "下次 12-02" }).querySelector(".q button")).toBeNull();
  });

  it("旗标的类名落在 .q 上，颜色才分得开", () => {
    expect(one({ cls: "fresh", flag: "+" }).querySelector(".q.fresh .flag")!.textContent).toBe("+");
  });
});

// —— 2B-3：面板内的搜索多选页 ——
//
// 结构照设计稿量出来的样子：<label class="picker-option"> + 真 checkbox + span + small。
// 计划里原本写的是 button + aria-pressed，量了稿子才知道不对 —— 真 checkbox
// 自带键盘语义（§7 要求不能只靠鼠标），而且稿子的 .picker-option 样式是按
// label 写的。
describe("picker（spec 2026-12-03-kerno-generic-ui §5：勾一下立刻生效）", () => {
  const scope: ScopeView = {
    byAttr: {},
    tags: ["二叉树"],
    lists: [],
    time: { kind: "all" },
    matched: 62,
    attrOptions: { 公司: { values: [], counts: {}, reason: "仓库里还没有公司数据" } },
    options: {
      tags: {
        values: ["二叉树", "贪心", "滑动窗口"],
        counts: { 二叉树: 62, 贪心: 57, 滑动窗口: 49 },
        reason: null,
      },
      lists: { values: [], counts: {}, reason: "没有题单" },
    },
    mainListId: null,
    listErrors: [],
  };

  function mount(
    dimension: "companies" | "techniques" | "tags" | "lists",
    send: Send | Partial<ScopeView> = () => {},
  ) {
    const host = document.createElement("div");
    const over = typeof send === "function" ? {} : send;
    const fn = typeof send === "function" ? send : () => {};
    host.append(renderPicker(dimension, { ...scope, ...over }, fn, () => {}));
    return host;
  }

  /** 选项的勾选框（不含最上面的「全选」） */
  const boxes = (host: HTMLElement) =>
    [...host.querySelectorAll<HTMLInputElement>("#picker-options .picker-option:not(.po-all) input[type=checkbox]")];
  const allBox = (host: HTMLElement) => host.querySelector<HTMLInputElement>(".po-all input")!;

  /**
   * 勾一个选项。
   *
   * 不用 `.click()`：jsdom 里 <label> 的激活行为会把点击再转发给里面的
   * checkbox，于是一次 click 变成两次切换，净结果是没勾上。真浏览器不这样。
   * 这里直接设值 + 派 change，和用户勾选产生的事件序列一致。
   */
  const tick = (box: HTMLInputElement) => {
    box.checked = !box.checked;
    box.dispatchEvent(new Event("change", { bubbles: true }));
  };
  /**
   * 勾一个、再当它关页（发攒着的那一条）。下面多数用例测的是「发出去的是哪一组」；
   * 什么时候发由「关页时才发」那几条专门测。
   */
  const tickSend = (box: HTMLInputElement) => {
    tick(box);
    flushPicker();
  };

  it("选择题单页：单选，点一行就发 setMainList 并关；「不选」发空串；最后一行「新建题单」开 FORMAT.md", () => {
    const sent: Array<Record<string, unknown>> = [];
    let closed = 0;
    const host = document.createElement("div");
    const withLists = {
      ...scope,
      mainListId: "lists/a.md",
      options: { ...scope.options, lists: { values: [
        { listId: "lists/a.md", title: "NeetCode 250", size: 250 },
        { listId: "lists/b.md", title: "秋招冲刺", size: 40 },
      ], counts: {}, reason: null } },
    };
    host.append(renderPicker("mainList", withLists, (m) => sent.push(m), () => { closed += 1; }));
    const rows = () => [...host.querySelectorAll<HTMLButtonElement>(".main-list-row")];
    expect(rows().map((b) => b.querySelector(".po-label")!.textContent)).toEqual(["NeetCode 250", "秋招冲刺", "不选", "新建清单"]);
    expect(rows()[0]!.getAttribute("aria-pressed")).toBe("true");
    // 左边方框（稿子 .sp-box）；「新建清单」那行只占位
    expect(rows().map((b) => b.firstElementChild!.className)).toEqual(["sp-box", "sp-box", "sp-box", "sp-box is-blank"]);
    rows()[3]!.click();
    expect(sent.pop()).toMatchObject({ type: "openUrl", url: expect.stringContaining("FORMAT.md") });
    rows()[1]!.click();
    expect(sent).toEqual([{ v: 1, type: "setMainList", value: "lists/b.md" }]);
    expect(closed).toBe(1);
    const q = host.querySelector<HTMLInputElement>("#picker-query")!;
    q.value = "neet";
    q.dispatchEvent(new Event("input"));
    expect(rows().map((b) => b.querySelector(".po-label")!.textContent)).toEqual(["NeetCode 250", "新建清单"]);
  });

  it("难度选择页：候选来自 attrOptions.难度，已选来自 byAttr.难度；勾一下就按属性名整组提交", () => {
    const sent: unknown[] = [];
    const diffScope: ScopeView = {
      ...scope,
      byAttr: { 难度: ["Hard"], 公司: ["Meta"] },
      attrOptions: { ...scope.attrOptions, 难度: { values: ["Easy", "Medium", "Hard"], counts: { Easy: 3, Medium: 2, Hard: 1 }, reason: null } },
    };
    const host = document.createElement("div");
    host.append(renderPicker("difficulties", diffScope, (m) => sent.push(m), () => {}));
    const boxes = [...host.querySelectorAll<HTMLInputElement>(".picker-option:not(.po-all) input[type=checkbox]")];
    expect(boxes.map((b) => [b.value, b.checked])).toEqual([["Hard", true], ["Easy", false], ["Medium", false]]);
    tickSend(boxes[1]!);
    expect(sent.pop()).toEqual({ v: 1, type: "setScope", target: { kind: "attr", attr: "难度" }, values: ["Hard", "Easy"] });
  });

  it("公司 / 题型 / 标签三行各管一份：题型页只列 题型/…（去前缀）；标签页列其余、分层；公司页只列公司；提交时另外两份原样带上（spec any-content §7–§8）", () => {
    const sent: unknown[] = [];
    const tagScope = {
      ...scope,
      tags: ["公司/Meta", "题型/回溯"],
      options: { ...scope.options, tags: {
        values: ["公司", "公司/Meta", "公司/Google", "题型", "题型/回溯", "题型/二叉树", "面试", "面试/字节", "组合"],
        counts: {}, reason: null } },
    };
    const host = document.createElement("div");
    const labels = () => [...host.querySelectorAll(".picker-option:not(.po-all) .po-label")].map((x) => x.textContent);

    host.append(renderPicker("techniques", tagScope, (m) => sent.push(m), () => {}));
    expect(labels()).toEqual(["回溯", "二叉树"]);
    expect(host.querySelector("h3")!.textContent).toBe("选择题型");
    const q = host.querySelector<HTMLInputElement>("#picker-query")!;
    q.value = "二";
    q.dispatchEvent(new Event("input"));
    expect(labels()).toEqual(["二叉树"]);
    tickSend(boxes(host)[0]!);
    expect(sent.pop()).toEqual({ v: 1, type: "setScope", target: { kind: "tags" }, values: ["公司/Meta", "题型/回溯", "题型/二叉树"] });

    host.replaceChildren(renderPicker("tags", tagScope, (m) => sent.push(m), () => {}));
    expect(labels()).toEqual(["面试", "组合"]);
    expect(host.querySelector("h3")!.textContent).toBe("选择标签");
    host.querySelector<HTMLButtonElement>(".po-into")!.click(); // 面试 ›
    expect(labels()).toEqual(["字节"]);
    host.querySelector<HTMLButtonElement>("#picker-back")!.click();
    expect(labels()).toEqual(["面试", "组合"]);
    tickSend(boxes(host).find((b) => b.value === "组合")!);
    expect(sent.pop()).toEqual({ v: 1, type: "setScope", target: { kind: "tags" }, values: ["公司/Meta", "题型/回溯", "组合"] });

    host.replaceChildren(renderPicker("companies", tagScope, (m) => sent.push(m), () => {}));
    expect(labels()).toEqual(["Meta", "Google"]);
    expect(host.querySelector("h3")!.textContent).toBe("选择公司");
    // 全选是半选（Meta 勾着）→ 点一下全勾；再点全清。另外两份原样带上
    expect(allBox(host).indeterminate).toBe(true);
    tickSend(allBox(host));
    expect(sent.pop()).toEqual({ v: 1, type: "setScope", target: { kind: "tags" }, values: ["题型/回溯", "公司/Meta", "公司/Google"] });
    tickSend(allBox(host));
    expect(sent.pop()).toEqual({ v: 1, type: "setScope", target: { kind: "tags" }, values: ["题型/回溯"] });
  });

  it("勾一下只改这一页、不发；关页（返回）时发一条整组；没有「完成」（Task 6 fix round 1：一勾一个 commit）", () => {
    const sent: Array<Record<string, unknown>> = [];
    let closed = 0;
    const host = document.createElement("div");
    host.append(renderPicker("tags", scope, (m) => sent.push(m), () => { closed += 1; }));
    expect(host.querySelector("#picker-done, .picker-footer, .cta")).toBeNull();
    tick(boxes(host)[1]!);
    tick(boxes(host)[0]!);
    expect(boxes(host).map((b) => b.checked)).toEqual([false, true, false]);
    expect(sent).toEqual([]);
    (host.querySelector("#picker-back") as HTMLButtonElement).click();
    expect(sent).toEqual([{ v: 1, type: "setScope", target: { kind: "tags" }, values: ["贪心"] }]);
    expect(closed).toBe(1);
  });

  it("勾了又取消再关：一条都不发；没勾就关也不发", () => {
    const sent: unknown[] = [];
    let closed = 0;
    const host = document.createElement("div");
    host.append(renderPicker("tags", scope, (m) => sent.push(m), () => { closed += 1; }));
    tick(boxes(host)[1]!);
    tick(boxes(host)[1]!);
    // 全选三下：全勾 → 全清 → 全勾；再把后两个取消，回到打开时的「二叉树」
    tick(allBox(host));
    tick(allBox(host));
    tick(allBox(host));
    tick(boxes(host)[1]!);
    tick(boxes(host)[2]!);
    host.querySelector("#scope-picker")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(sent).toEqual([]);
    (host.querySelector("#picker-back") as HTMLButtonElement).click();
    expect(sent).toEqual([]);
    expect(closed).toBe(2);
  });

  it("Esc 关页也发；开着不动 30 秒兜底发一次，之后没再改就不再发", () => {
    vi.useFakeTimers();
    try {
      const sent: Array<Record<string, unknown>> = [];
      const host = document.createElement("div");
      host.append(renderPicker("tags", scope, (m) => sent.push(m), () => {}));
      // 隔 6 秒勾一下，勾十下：每一下都把 30 秒重新算，一条不发
      for (let i = 0; i < 10; i++) {
        tick(boxes(host)[i % 3]!);
        vi.advanceTimersByTime(6000);
      }
      expect(sent).toEqual([]);
      vi.advanceTimersByTime(PICKER_IDLE_MS);
      expect(sent).toHaveLength(1);
      host.querySelector("#scope-picker")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(sent).toHaveLength(1);
      tick(boxes(host)[0]!);
      host.querySelector("#scope-picker")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(sent).toHaveLength(2);
      vi.advanceTimersByTime(PICKER_IDLE_MS * 2);
      expect(sent).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("侧栏关掉（pagehide）：攒着的那一条发出去，只发一次", () => {
    const sent: unknown[] = [];
    const host = document.createElement("div");
    host.append(renderPicker("tags", scope, (m) => sent.push(m), () => {}));
    tick(boxes(host)[2]!);
    window.dispatchEvent(new Event("pagehide"));
    expect(sent).toHaveLength(1);
    window.dispatchEvent(new Event("pagehide"));
    expect(sent).toHaveLength(1);
  });

  it("全选行：一个没勾 = 空，勾了一部分 = 半选，全勾 = 勾；搜着时叫「全选搜索结果」、只管搜出来的", () => {
    const sent: Array<Record<string, unknown>> = [];
    const host = mount("tags", (m) => sent.push(m));
    expect(host.querySelector(".po-all .po-label")!.textContent).toBe("全选");
    expect(host.querySelector(".po-all .po-count")!.textContent).toBe("3 项");
    expect([allBox(host).checked, allBox(host).indeterminate]).toEqual([false, true]);
    tickSend(allBox(host));
    expect(sent.pop()!.values).toEqual(["二叉树", "贪心", "滑动窗口"]);
    expect(boxes(host).every((b) => b.checked)).toBe(true);
    expect([allBox(host).checked, allBox(host).indeterminate]).toEqual([true, false]);
    // 单勾一个回到半选
    tickSend(boxes(host)[2]!);
    expect(allBox(host).indeterminate).toBe(true);
    const q = host.querySelector("#picker-query") as HTMLInputElement;
    q.value = "贪";
    q.dispatchEvent(new Event("input", { bubbles: true }));
    expect(host.querySelector(".po-all .po-label")!.textContent).toBe("全选搜索结果");
    expect(allBox(host).checked).toBe(true);
    tickSend(allBox(host));
    expect(sent.pop()!.values).toEqual(["二叉树"]);
  });

  it("已选置顶", () => {
    const host = mount("tags");
    expect(host.querySelector("#picker-options .picker-option:not(.po-all)")!.textContent).toMatch(/^二叉树/);
  });

  it("搜索时不重排 —— 打字时行跳动会点错", () => {
    const host = mount("tags");
    const q = host.querySelector("#picker-query") as HTMLInputElement;
    q.value = "贪";
    q.dispatchEvent(new Event("input", { bubbles: true }));
    const labels = [...host.querySelectorAll("#picker-options .picker-option:not(.po-all) .po-label")].map((n) => n.textContent);
    expect(labels).toEqual(["贪心"]);
  });

  it("没有匹配项时出稿子那句话", () => {
    const host = mount("tags");
    const q = host.querySelector("#picker-query") as HTMLInputElement;
    q.value = "zzz";
    q.dispatchEvent(new Event("input", { bubbles: true }));
    expect(host.textContent).toContain("没有匹配项，试试其他关键词。");
  });

  it("每个选项带「N 张」—— 选之前就知道会筛出多少", () => {
    const host = mount("tags");
    const counts = [...host.querySelectorAll("#picker-options .picker-option:not(.po-all) .po-count")].map((n) => n.textContent);
    expect(counts).toEqual(["62 张", "57 张", "49 张"]);
  });

  it("是 dialog，可被辅助技术识别", () => {
    const dlg = mount("tags").querySelector("#scope-picker") as HTMLElement;
    expect(dlg.getAttribute("role")).toBe("dialog");
    expect(dlg.getAttribute("aria-modal")).toBe("true");
  });

  it("选项是真 checkbox，键盘能到（§7：不能只靠鼠标滚轮）", () => {
    const host = mount("tags");
    expect(boxes(host)).toHaveLength(3);
    expect(boxes(host)[0]!.checked).toBe(true);
  });

  it("题单维显示标题，提交的是 listId", () => {
    const sent: Array<Record<string, unknown>> = [];
    const withLists: ScopeView = {
      ...scope,
      lists: [],
      options: {
        ...scope.options,
        lists: {
          values: [{ listId: "lists/fall.md", title: "秋招冲刺" }],
          counts: { "lists/fall.md": 30 },
          reason: null,
        },
      },
    };
    const host = document.createElement("div");
    host.append(renderPicker("lists", withLists, (m) => sent.push(m), () => {}));
    expect(host.querySelector(".picker-option:not(.po-all) .po-label")!.textContent).toBe("秋招冲刺");
    tickSend(boxes(host)[0]!);
    expect(sent[0]!.values).toEqual(["lists/fall.md"]);
  });

  it("选择来源页：勾一下就发 setReviewPlatforms（按选项顺序，题库外的旧选择原样留着）；每行「N 张」；有全选", () => {
    const sent: Array<Record<string, unknown>> = [];
    const host = document.createElement("div");
    const withPlatforms: ScopeView = {
      ...scope,
      platforms: { selected: ["gone", "leetcode"], options: { values: ["leetcode", "note", "web"], counts: { leetcode: 3, note: 2, web: 1 }, reason: null } },
    };
    host.append(renderPicker("platforms", withPlatforms, (m) => sent.push(m), () => {}));
    expect(host.querySelector("h3")!.textContent).toBe("选择来源");
    expect([...host.querySelectorAll(".picker-option:not(.po-all) .po-label")].map((x) => x.textContent)).toEqual(["LeetCode", "笔记", "网页"]);
    expect([...host.querySelectorAll(".picker-option:not(.po-all) .po-count")].map((x) => x.textContent)).toEqual(["3 张", "2 张", "1 张"]);
    expect(host.querySelector("#picker-done, .cta")).toBeNull();
    const web = boxes(host).find((b) => b.value === "web")!;
    tickSend(web);
    expect(sent).toEqual([{ v: 1, type: "setReviewPlatforms", values: ["gone", "leetcode", "web"] }]);
    expect(allBox(host).indeterminate).toBe(true);
    tickSend(allBox(host));
    expect(sent.pop()).toEqual({ v: 1, type: "setReviewPlatforms", values: ["gone", "leetcode", "note", "web"] });
  });

  it("来源就地改名：点名字换成输入框，Enter 发 platformName；原样回车不发；Esc 不发；点名字不切换勾选", () => {
    const sent: Array<Record<string, unknown>> = [];
    const host = document.createElement("div");
    document.body.append(host);
    const withPlatforms: ScopeView = {
      ...scope,
      platforms: { selected: ["leetcode"], options: { values: ["leetcode", "note"], counts: { leetcode: 3, note: 2 }, reason: null }, names: { note: "读书" } },
    };
    host.append(renderPicker("platforms", withPlatforms, (m) => sent.push(m), () => {}));
    const nameOf = (v: string) => boxes(host).find((b) => b.value === v)!.closest("label")!.querySelector<HTMLElement>(".po-name")!;
    expect(nameOf("note").textContent).toBe("读书");
    const rename = (v: string, text: string, key = "Enter") => {
      nameOf(v).click();
      const input = host.querySelector<HTMLInputElement>(".po-name-input")!;
      input.value = text;
      input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    };
    rename("note", "读书");
    rename("note", "  读书 ");
    rename("leetcode", "力扣", "Escape");
    expect(sent).toEqual([]);
    expect(boxes(host).find((b) => b.value === "note")!.checked).toBe(false);
    rename("note", "书摘");
    expect(sent).toEqual([{ v: 1, type: "attrChange", change: { op: "platformName", platform: "note", name: "书摘" } }]);
    expect(nameOf("note").textContent).toBe("书摘");
    // 清空 = 恢复默认
    rename("note", "");
    expect(sent.pop()).toEqual({ v: 1, type: "attrChange", change: { op: "platformName", platform: "note", name: "" } });
    expect(nameOf("note").textContent).toBe("笔记");
    host.remove();
  });

  it("来源改名和别的来源现在的名字撞了：不发、名字不变、页上说原因", () => {
    const sent: Array<Record<string, unknown>> = [];
    const host = document.createElement("div");
    document.body.append(host);
    const withPlatforms: ScopeView = {
      ...scope,
      platforms: { selected: ["leetcode"], options: { values: ["leetcode", "note", "web"], counts: {}, reason: null }, names: { note: "读书" } },
    };
    host.append(renderPicker("platforms", withPlatforms, (m) => sent.push(m), () => {}));
    const nameOf = (v: string) => boxes(host).find((b) => b.value === v)!.closest("label")!.querySelector<HTMLElement>(".po-name")!;
    const rename = (v: string, text: string) => {
      nameOf(v).click();
      const input = host.querySelector<HTMLInputElement>(".po-name-input")!;
      input.value = text;
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    };
    rename("web", "读书");
    rename("web", "leetcode");
    expect(sent).toEqual([]);
    expect(nameOf("web").textContent).toBe("网页");
    const err = host.querySelector<HTMLElement>("#picker-name-error")!;
    expect(err.hidden).toBe(false);
    expect(err.textContent).toBe("已经有来源叫这个名字了");
    rename("web", "文章");
    expect(sent).toEqual([{ v: 1, type: "attrChange", change: { op: "platformName", platform: "web", name: "文章" } }]);
    expect(err.hidden).toBe(true);
    host.remove();
  });

  it("选择来源页：勾了又取消再关一条不发；改了关页时发一条", () => {
    const sent: Array<Record<string, unknown>> = [];
    const host = document.createElement("div");
    const withPlatforms: ScopeView = {
      ...scope,
      platforms: { selected: ["leetcode"], options: { values: ["leetcode", "note"], counts: {}, reason: null } },
    };
    host.append(renderPicker("platforms", withPlatforms, (m) => sent.push(m), () => {}));
    const note = boxes(host).find((b) => b.value === "note")!;
    tick(note);
    tick(note);
    host.querySelector<HTMLButtonElement>("#picker-back")!.click();
    expect(sent).toEqual([]);
    tick(note);
    expect(sent).toEqual([]);
    host.querySelector("#scope-picker")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(sent).toEqual([{ v: 1, type: "setReviewPlatforms", values: ["leetcode", "note"] }]);
  });


  it("清单的选择页标题用新名字", () => {
    const lists = renderPicker("lists", scope, () => {}, () => {});
    expect(lists.querySelector("h3")!.textContent).toBe("选择清单");
  });

  it("源码里没有 +N 折叠逻辑（§7：已选项全部渲染）", () => {
    // jsdom 环境下 import.meta.url 不是 file: URL，所以从 cwd 走相对路径
    const src = readFileSync("src/panel/dom.ts", "utf8");
    expect(src).not.toMatch(/\+\$\{[^}]*\.length[^}]*\}/);
  });
});

// 2B-3 解禁了「主线题单」和「时间」两行，但这个控件是 2A 的占位件：
// 它只负责画出来。解禁的是外观，不是功能。
describe("下拉框要真的能用", () => {
  const selectRow = {
    kind: "select" as const,
    title: "主线题单",
    disabled: false,
    note: null,
    value: "lists/neetcode-250.md",
    options: [
      { value: "", label: "不选（今天不排新题）" },
      { value: "lists/neetcode-250.md", label: "NeetCode 250" },
      { value: "lists/fall.md", label: "秋招冲刺" },
    ],
    action: "setMainList" as const,
  };

  function mountRow(row: typeof selectRow, send: Send) {
    const root = document.createElement("div");
    renderPanel(
      root,
      {
        ...view,
        tab: "settings",
        appearance: "system" as const,
        rows: [],
        settings: {
          first: "rules",
          scope: emptyScope(),
          connectionNote: null,
          connection: null,
          appearance: "system",
          mode: modeRow,
          review: { rows: [row] },
          fresh: null,
          prefs: [],
        },
      },
      send,
    );
    return root;
  }

  it("选中之后发消息 —— 不发的话这一行等于没解禁", () => {
    const sent: Array<Record<string, unknown>> = [];
    const root = mountRow(selectRow, (m) => sent.push(m));
    const sel = root.querySelector("select") as HTMLSelectElement;
    sel.value = "lists/fall.md";
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    expect(sent).toEqual([{ v: 1, type: "setMainList", value: "lists/fall.md" }]);
  });

  it("送的是 listId 不是标题 —— 两份题单可以同名（§8.2 按路径识别）", () => {
    const sent: Array<Record<string, unknown>> = [];
    const root = mountRow(selectRow, (m) => sent.push(m));
    const sel = root.querySelector("select") as HTMLSelectElement;
    sel.selectedIndex = 1;
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    expect(sent[0]!.value).toBe("lists/neetcode-250.md");
  });

  it("带 tip 的行：行名是 has-tip、能用键盘聚焦、data-tip 是那句说明；不带 tip 的行没有这些", () => {
    const root = document.createElement("div");
    renderPanel(
      root,
      {
        ...view,
        tab: "settings",
        appearance: "system" as const,
        rows: [],
        settings: {
          first: "rules",
          scope: emptyScope(),
          connectionNote: null,
          connection: null,
          appearance: "system",
          mode: modeRow,
          review: { rows: [{ ...selectRow, title: "时间", tip: "只复习这段时间里做过的" }, { ...selectRow, title: "无说明" }] },
          fresh: null,
          prefs: [],
        },
      },
      () => {},
    );
    const ttls = [...root.querySelectorAll<HTMLElement>(".row .ttl")];
    const withTip = ttls.find((t) => t.textContent === "时间")!;
    expect(withTip.classList.contains("has-tip")).toBe(true);
    expect(withTip.tabIndex).toBe(0);
    expect(withTip.dataset.tip).toBe("只复习这段时间里做过的");
    const plain = ttls.find((t) => t.textContent === "无说明")!;
    expect(plain.classList.contains("has-tip")).toBe(false);
    expect(plain.dataset.tip).toBeUndefined();
  });

  it("禁用的行不发消息", () => {
    const sent: unknown[] = [];
    const root = mountRow({ ...selectRow, disabled: true }, (m) => sent.push(m));
    const sel = root.querySelector("select") as HTMLSelectElement;
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    expect(sent).toEqual([]);
  });

  it("当前值一定在选项里 —— 否则 <select> 渲染成空白", () => {
    const root = mountRow(selectRow, () => {});
    const sel = root.querySelector("select") as HTMLSelectElement;
    expect(sel.value).toBe("lists/neetcode-250.md");
    expect(sel.selectedIndex).toBe(1);
  });
});

describe("间隔阶梯：点药丸只动草稿，应用才落盘", () => {
  // 草稿是模块级的（它要活过重画），所以用例之间得清 —— 否则上一个用例
  // 拧过的那条梯子会当成这一个用例的草稿接着用。
  beforeEach(resetUiState);

  const ladderRow = (current: number[]) => ({
    kind: "pills" as const,
    title: "间隔阶梯",
    disabled: false,
    note: null,
    current,
    apply: { dailyCap: 20, timezone: "America/Los_Angeles" },
  });

  const mount = (current: number[], send: Send) => {
    const root = document.createElement("div");
    renderPanel(
      root,
      {
        ...view,
        tab: "settings",
        appearance: "system" as const,
        rows: [],
        settings: {
          first: "rules",
          scope: emptyScope(),
          connectionNote: null,
          connection: null,
          appearance: "system",
          mode: modeRow,
          fresh: null,
          prefs: [],
          review: { rows: [ladderRow(current)] },
        },
      },
      send,
    );
    return root;
  };

  const pills = (root: HTMLElement) => [...root.querySelectorAll(".pill")] as HTMLButtonElement[];
  const pill = (root: HTMLElement, label: string) =>
    pills(root).find((b) => b.textContent === label)!;
  const preview = (root: HTMLElement) => root.querySelector(".policy-preview");
  const btn = (root: HTMLElement, label: string) =>
    [...root.querySelectorAll(".policy-preview button")].find(
      (b) => b.textContent === label,
    ) as HTMLButtonElement | undefined;

  it("刻度盘是固定 12 档，按下的只有当前规则那几档", () => {
    const root = mount([1, 3, 7, 14, 30, 60], () => {});
    expect(pills(root).map((b) => b.textContent)).toEqual([
      "1天", "2天", "3天", "5天", "7天", "10天",
      "14天", "21天", "30天", "45天", "60天", "90天",
    ]);
    expect(pills(root).filter((b) => b.getAttribute("aria-pressed") === "true").length).toBe(6);
  });

  it("点一档只改草稿 —— 一条消息都不发", () => {
    const sent: unknown[] = [];
    const root = mount([1, 3, 7, 14, 30, 60], (m) => sent.push(m));
    pill(root, "21天").click();
    expect(sent).toEqual([]);
  });

  it("按下的是草稿那几档，不是当前规则那几档", () => {
    const root = mount([1, 3, 7, 14, 30, 60], () => {});
    pill(root, "14天").click();
    expect(pill(root, "14天").getAttribute("aria-pressed")).toBe("false");
    expect(pill(root, "7天").getAttribute("aria-pressed")).toBe("true");
  });

  it("点下去会违反约束的档位是 disabled 属性，不是点了没反应", () => {
    // 只剩三档 → 一档都移不掉
    const root = mount([1, 3, 30], () => {});
    expect(pill(root, "1天").disabled).toBe(true);
    expect(pill(root, "30天").disabled).toBe(true);
    expect(pill(root, "7天").disabled).toBe(false);
  });

  it("默认梯子上 12 档全都点得动 —— 真机上报回来的「其他天数都没了」", () => {
    const root = mount([1, 3, 7, 14, 30, 60], () => {});
    expect(pills(root)).toHaveLength(12);
    expect(pills(root).every((b) => !b.disabled)).toBe(true);
  });

  it("草稿和当前规则一样时没有预览行", () => {
    expect(preview(mount([1, 3, 7, 14, 30, 60], () => {}))).toBeNull();
  });

  it("改过之后预览行写明「此后生效」和「已排好的日期不动」", () => {
    const root = mount([1, 3, 7, 14, 30, 60], () => {});
    pill(root, "14天").click();
    const text = preview(root)!.textContent!;
    expect(text).toContain("此后");
    expect(text).toContain("已排好");
  });

  it("点应用发 applyPolicy：intervals 是草稿那条，额度和时区原样带上", () => {
    const sent: Array<Record<string, unknown>> = [];
    const root = mount([1, 3, 7, 14, 30, 60], (m) => sent.push(m));
    // 换一档：去掉 14 天、加上 21 天
    pill(root, "14天").click();
    pill(root, "21天").click();
    btn(root, "应用")!.click();
    expect(sent).toEqual([
      {
        v: 1,
        type: "applyPolicy",
        params: {
          method: "interval",
          intervals: [1, 3, 7, 21, 30, 60],
          dailyCap: 20,
          timezone: "America/Los_Angeles",
        },
      },
    ]);
  });

  it("点还原：草稿回到当前规则，预览行消失，一条消息都不发", () => {
    const sent: unknown[] = [];
    const root = mount([1, 3, 7, 14, 30, 60], (m) => sent.push(m));
    pill(root, "14天").click();
    btn(root, "还原")!.click();
    expect(preview(root)).toBeNull();
    expect(pill(root, "14天").getAttribute("aria-pressed")).toBe("true");
    expect(sent).toEqual([]);
  });

  it("应用成功后新状态回来 → 草稿自动消失，不会再挂一行预览", () => {
    const root = mount([1, 3, 7, 14, 30, 60], () => {});
    pill(root, "14天").click();
    expect(preview(root)).not.toBeNull();
    // 后台应用完了，新状态里的 intervals 已经是草稿那条
    const root2 = mount([1, 3, 7, 30, 60], () => {});
    expect(preview(root2)).toBeNull();
  });
});

describe("复习方式：点选项只出预览，应用才落盘（轮次 spec 流程 1）", () => {
  beforeEach(resetUiState);

  const methodRow = (current: "interval" | "round") => ({
    kind: "seg" as const,
    title: "复习方式",
    disabled: false,
    note: null,
    current,
    action: "pickMethod" as const,
    apply: { intervals: [1, 3, 7], dailyCap: 20, timezone: "UTC", roundSize: 61, nextNumber: 1 },
    options: [
      { value: "interval", label: "阶梯复习", disabled: false },
      { value: "round", label: "轮次复习", disabled: false },
    ],
  });

  const mount = (rows: unknown[], send: Send) => {
    const root = document.createElement("div");
    renderPanel(
      root,
      {
        ...view,
        tab: "settings",
        appearance: "system" as const,
        rows: [],
        settings: {
          first: "rules", scope: emptyScope(), connectionNote: null, connection: null,
          appearance: "system", mode: modeRow, fresh: null, prefs: [],
          review: { rows: rows as never },
        },
      },
      send,
    );
    return root;
  };
  const seg = (root: HTMLElement, label: string) =>
    [...root.querySelectorAll(".seg button")].find((b) => b.textContent === label) as HTMLButtonElement;
  const btn = (root: HTMLElement, label: string) =>
    [...root.querySelectorAll(".policy-preview button")].find((b) => b.textContent === label) as HTMLButtonElement;

  it("点「轮次复习」不发消息，出预览：几道、每天几道、几天过完", () => {
    const sent: unknown[] = [];
    const root = mount([methodRow("interval")], (m) => sent.push(m));
    seg(root, "轮次复习").click();
    expect(sent).toEqual([]);
    expect(root.querySelector(".policy-preview")!.textContent).toContain("一轮 61 道，每天 20 道，约 4 天过完");
    expect(seg(root, "轮次复习").getAttribute("aria-pressed")).toBe("true");
  });

  it("预览轮次时间隔阶梯藏起来，取消就回来", () => {
    const ladder = { kind: "pills" as const, title: "间隔阶梯", disabled: false, note: null,
      current: [1, 3, 7], apply: { dailyCap: 20, timezone: "UTC" } };
    const root = mount([methodRow("interval"), ladder], () => {});
    seg(root, "轮次复习").click();
    expect(root.textContent).not.toContain("间隔阶梯");
    btn(root, "取消").click();
    expect(root.textContent).toContain("间隔阶梯");
  });

  it("点应用发 applyPolicy：method round，梯子 / 额度 / 时区原样带上", () => {
    const sent: unknown[] = [];
    const root = mount([methodRow("interval")], (m) => sent.push(m));
    seg(root, "轮次复习").click();
    btn(root, "应用").click();
    expect(sent).toEqual([
      { v: 1, type: "applyPolicy", params: { method: "round", intervals: [1, 3, 7], dailyCap: 20, timezone: "UTC" } },
    ]);
  });

  it("点取消：预览消失，按下态回到当前方式，不发消息", () => {
    const sent: unknown[] = [];
    const root = mount([methodRow("interval")], (m) => sent.push(m));
    seg(root, "轮次复习").click();
    btn(root, "取消").click();
    expect(sent).toEqual([]);
    expect(root.querySelector(".policy-preview")).toBeNull();
    expect(seg(root, "阶梯复习").getAttribute("aria-pressed")).toBe("true");
  });

  it("本轮进度的说明（读不到几道）看得见", () => {
    const root = mount(
      [methodRow("round"), { kind: "text", title: "本轮进度", disabled: false, note: "2 道读不到", value: "18 / 61", dot: null }],
      () => {},
    );
    expect(root.querySelector(".policy-preview")!.textContent).toBe("2 道读不到");
  });
});

describe("题解卡渲染（稿子 02 屏）", () => {
  const recap: RecapView = { images: {},
    cardId: cardIdFor(33, "p33"),
    title: "33. 搜索旋转排序数组",
    heading: null,
    blocks: parseMarkdown("==**分析一，**==三层"),
    source: "==**分析一，**==三层",
    emptyText: null,
    nextup: [
      { days: 3, label: "3天", current: false },
      { days: 7, label: "7天", current: true },
      { days: 14, label: "14天", current: false },
    ],
    write: { label: "写一条", disabled: true, note: "写题解要等编辑那一片" },
    skip: false,
    menu: [
      { label: "跳过", action: "toggleSkip" as const, disabled: false, note: null },
      { label: "分享", action: "shareRecap" as const, disabled: true, note: "等导出" },
      { label: "编辑", action: "editRecap" as const, disabled: true, note: "等编辑" },
    ],
  };

  const mountRecap = (over: Partial<RecapView> = {}, send: Send = () => {}) => {
    const root = document.createElement("div");
    renderPanel(
      root,
      { tab: "problem", appearance: "system", rows: [], empty: null, notes: [], settings: null,
        recap: { ...recap, ...over }, recapEditor: null },
      send,
    );
    return root;
  };

  it("正文渲染出来，==高亮== 是 mark 不是两个等号", () => {
    const host = mountRecap();
    expect(host.querySelector(".recap-body mark")).not.toBeNull();
    expect(host.textContent).not.toContain("==");
  });

  it("三颗药丸，恰好一颗 aria-pressed=true", () => {
    const pressed = [...mountRecap().querySelectorAll(".nextup button")].map((b) =>
      b.getAttribute("aria-pressed"),
    );
    expect(pressed).toEqual(["false", "true", "false"]);
  });

  it("点一颗发 setNextDue，带卡片 id 和天数", () => {
    const sent: Record<string, unknown>[] = [];
    const host = mountRecap({}, (m) => sent.push(m));
    (host.querySelectorAll(".nextup button")[2] as HTMLButtonElement).click();
    expect(sent).toEqual([{ v: 1, type: "setNextDue", cardId: cardIdFor(33, "p33"), days: 14 }]);
  });

  it("没有 Show More —— 正文整段显示（2026-12-01 定的）", () => {
    const host = mountRecap();
    expect(host.querySelector(".recap-more")).toBeNull();
    expect(host.querySelector(".recap-body")).not.toBeNull();
  });

  it("没题解：居中一句「这页还没有笔记」+ 整宽主按钮「写一条」，没有正文", () => {
    const host = mountRecap({ blocks: null, emptyText: "这页还没有笔记" });
    expect(host.querySelector(".recap-body")).toBeNull();
    expect(host.querySelector(".note-empty p")!.textContent).toBe("这页还没有笔记");
    const write = host.querySelector<HTMLButtonElement>(".note-empty button.cta")!;
    expect(write.textContent).toBe("写一条");
    expect(write.disabled).toBe(true);
    expect(write.title).toBeTruthy();
  });

  it("··· 菜单：禁着的两项不发消息，「跳过」只发一条 setSkip", () => {
    const sent: Record<string, unknown>[] = [];
    const host = mountRecap({}, (m) => sent.push(m));
    const byAction = (a: string) =>
      host.querySelector(`.recap-actions button[data-action="${a}"]`) as HTMLButtonElement;
    for (const a of ["shareRecap", "editRecap", "toggleSkip"]) byAction(a).click();
    expect(sent).toEqual([{ v: 1, type: "setSkip", cardId: cardIdFor(33, "p33"), skip: true }]);
  });

  // 笔记页的 ··· 不再有「属性」（稿子 2026-12-03：挪到属性行的图钉）；「今天」的 ··· 还有，同一套菜单机制
  it("「今天」··· › 属性（稿子）：先只有「属性」一行，点开露出勾选框；选一个发 setAttrSlot，菜单一关又收回", () => {
    const sent: Record<string, unknown>[] = [];
    const opt = (label: string, checked: boolean) =>
      ({ label, action: "pickAttr" as const, value: label, checked, disabled: false, note: null });
    const host = document.createElement("div");
    renderPanel(
      host,
      { tab: "today", appearance: "system", rows: [], empty: null, notes: [], settings: null, recap: null, recapEditor: null,
        todayMenu: [{ label: "分享", action: "shareDaily", disabled: false, note: null }, opt("来源", true), opt("公司", false)] },
      (m) => sent.push(m),
    );
    (host.querySelector(".recap-menu") as HTMLButtonElement).click();
    const head = host.querySelector<HTMLButtonElement>(".recap-actions .attr-head")!;
    const opts = () => [...host.querySelectorAll<HTMLButtonElement>(".recap-actions .attr-opt")];
    expect(head.textContent).toBe("属性");
    expect(opts().every((o) => o.hidden)).toBe(true);
    head.click();
    expect(host.querySelector<HTMLElement>(".recap-actions")!.hidden).toBe(false); // 点「属性」不关菜单
    expect(opts().map((o) => [o.textContent, o.hidden, o.getAttribute("aria-checked")])).toEqual([
      ["来源", false, "true"],
      ["公司", false, "false"],
    ]);
    opts()[1]!.click();
    expect(sent).toEqual([{ v: 1, type: "setAttrSlot", value: "公司" }]);
    (host.querySelector(".recap-menu") as HTMLButtonElement).click();
    expect(opts().every((o) => o.hidden)).toBe(true);
  });

  it("已跳过 →「恢复复习」发 setSkip skip:false", () => {
    const sent: Record<string, unknown>[] = [];
    const host = mountRecap(
      { skip: true, menu: [{ label: "恢复复习", action: "toggleSkip", disabled: false, note: null }] },
      (m) => sent.push(m),
    );
    const btn = host.querySelector<HTMLButtonElement>('.recap-actions button[data-action="toggleSkip"]')!;
    expect(btn.textContent).toContain("恢复复习");
    btn.click();
    expect(sent).toEqual([{ v: 1, type: "setSkip", cardId: cardIdFor(33, "p33"), skip: false }]);
  });

  // 「禁不禁」是视图模型算的（skip == null），这一层只管「点了会不会发消息」
  it("题库里还没有这张卡（skip 为 null）时点「跳过」什么都不发", () => {
    const sent: Record<string, unknown>[] = [];
    const host = mountRecap(
      { skip: null, menu: [{ label: "跳过", action: "toggleSkip", disabled: true, note: "还没做过的题没有卡片，不用跳过" }] },
      (m) => sent.push(m),
    );
    (host.querySelector('.recap-actions button[data-action="toggleSkip"]') as HTMLButtonElement).click();
    expect(sent).toEqual([]);
  });

  it("<script> 当文字显示 —— 整条链路上都不许变成元素", () => {
    const host = mountRecap({ blocks: parseMarkdown("<script>alert(1)</script>") });
    expect(host.querySelector("script")).toBeNull();
    expect(host.textContent).toContain("<script>");
  });

  describe("··· 菜单要关得掉（真机上它盖住药丸，表现为「药丸没反应」）", () => {
    const open = (host: HTMLElement) => {
      (host.querySelector(".recap-menu") as HTMLButtonElement).click();
      return host.querySelector(".recap-actions") as HTMLElement;
    };

    it("点 ··· 开，再点一次关", () => {
      const host = mountRecap();
      const menu = open(host);
      expect(menu.hidden).toBe(false);
      (host.querySelector(".recap-menu") as HTMLButtonElement).click();
      expect(menu.hidden).toBe(true);
    });

    it("点别处就关 —— 不然它一直盖在药丸上，点药丸等于点在菜单的空白上", () => {
      const host = mountRecap();
      document.body.append(host);
      const menu = open(host);
      document.body.click();
      expect(menu.hidden).toBe(true);
      host.remove();
    });

    it("Esc 也关", () => {
      const host = mountRecap();
      document.body.append(host);
      const menu = open(host);
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(menu.hidden).toBe(true);
      host.remove();
    });

    it("选了一项也关 —— 留着它盖住正文没有意义", () => {
      const host = mountRecap();
      document.body.append(host);
      const menu = open(host);
      (host.querySelector('.recap-actions button[data-action="toggleSkip"]') as HTMLButtonElement).click();
      expect(menu.hidden).toBe(true);
      host.remove();
    });
  });
});

it("菜单默认是收着的 —— 稿子里要点 ··· 才出现", () => {
  const root = document.createElement("div");
  renderPanel(
    root,
    {
      tab: "problem",
      appearance: "system" as const,
      rows: [],
      empty: null,
      notes: [],
      settings: null,
      recapEditor: null,
      recap: { images: {},
        cardId: cardIdFor(33, "p33"),
        title: "33",
        heading: null,
        blocks: parseMarkdown("正文"),
        source: "正文",
        emptyText: null,
        nextup: [{ days: 7, label: "7天", current: true }],
        write: { label: "写笔记", disabled: true, note: "等编辑" },
        menu: [{ label: "跳过", action: "toggleSkip", disabled: false, note: null }],
      },
    },
    () => {},
  );
  expect((root.querySelector(".recap-actions") as HTMLElement).hidden).toBe(true);
});

it("挑值的行整行可点：没有「选择 ›」，行尾的 › 钉在右边，不在横向滚动的标签区里面（公司选多了它会被滚没）", () => {
  const root = document.createElement("div");
  renderPanel(
    root,
    {
      tab: "settings",
      appearance: "system" as const,
      rows: [],
      empty: null,
      notes: [],
      recap: null,
  recapEditor: null,
      settings: {
        first: "rules",
        scope: emptyScope(),
        connectionNote: null,
        connection: null,
        appearance: "system",
        mode: modeRow,
        fresh: null,
        prefs: [],
        review: {
          rows: [
            {
              kind: "tags",
              title: "公司",
              disabled: false,
              note: null,
              tags: ["ADP", "AMD", "AT&T", "Accenture", "Accolite"],
              action: "openPicker:companies" as const,
            },
          ],
        },
      },
    },
    () => {},
  );
  expect(root.textContent).not.toContain("选择 ›");
  expect(root.querySelector(".picker-open")).toBeNull();
  const row = root.querySelector<HTMLElement>(".sf-row")!;
  expect(row.dataset.dimension).toBe("companies");
  expect([row.tabIndex, row.getAttribute("role"), row.getAttribute("aria-label")]).toEqual([0, "button", "选择公司"]);
  const chev = row.querySelector(".sf-chev")!;
  // › 的父节点不能是滚动容器本身
  expect(chev.parentElement).toBe(row);
  expect(root.querySelectorAll(".selected-tags .selected-tag")).toHaveLength(5);
});

describe("编辑态（稿子 #recap-editor）", () => {
  const editor = {
    cardId: "lc-0033-p33",
    dir: "cards/lc-0033-p33",
    text: "原来的正文",
    count: 5,
    stateText: "草稿已保存",
    tools: [
      { md: "bold" as const, label: "B", title: "粗体 ⌘B" },
      { md: "ul" as const, label: "☰", title: "无序列表" },
      { md: "ol" as const, label: "1.", title: "有序列表" },
      { md: "hl" as const, label: "A", title: "高亮 ⌘E" },
      { md: "code" as const, label: "</>", title: "行内代码" },
    ],
  };

  const mount = (send: Send = () => {}, over: Partial<typeof editor & { images: Record<string, string> }> = {}) => {
    const root = document.createElement("div");
    document.body.append(root);
    renderPanel(
      root,
      { tab: "problem", appearance: "system", rows: [], empty: null, notes: [], settings: null,
        recap: null, recapEditor: { images: {}, ...editor, ...over } },
      send,
    );
    return root;
  };

  /** 编辑区现在是 contenteditable，不是 textarea */
  const ta = (root: HTMLElement) =>
    root.querySelector(".recap-input") as HTMLElement;

  /** jsdom 没有 execCommand。工具按钮全走它，所以测试里自己装一个替身。 */
  const stubExec = (): ReturnType<typeof vi.fn> => {
    const fn = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { value: fn, configurable: true });
    return fn;
  };

  it("编辑区里的图用后台给的 data URL 显示（2026-12-02 真机：一张裂图）", () => {
    const root = mount(() => {}, {
      text: "![](assets/a.png)",
      images: { "assets/a.png": "data:image/png;base64,AA==" },
    });
    expect(ta(root).querySelector("img")!.getAttribute("src")).toBe("data:image/png;base64,AA==");
  });

  it("**粘一张图：当场显示得出来（data URL），写回 markdown 的是相对路径**", async () => {
    // 替身照真浏览器的样子把 <img src=value> 插进编辑区
    const exec = vi.fn((cmd: string, _ui: boolean, value: string) => {
      if (cmd === "insertImage") {
        const img = document.createElement("img");
        img.setAttribute("src", value);
        ta(root).append(img);
      }
      return true;
    });
    Object.defineProperty(document, "execCommand", { value: exec, configurable: true });
    const sent: Array<{ type: string; text?: string; images?: Array<{ path: string }> }> = [];
    const root = mount((m) => void sent.push(m as never), { text: "" });
    const e = new Event("paste", { bubbles: true, cancelable: true });
    const file = new File([new Uint8Array([137, 80, 78, 71])], "x.png", { type: "image/png" });
    Object.defineProperty(e, "clipboardData", { value: { files: [file], getData: () => "" } });
    ta(root).dispatchEvent(e);
    await vi.waitFor(() => expect(sent.some((m) => m.type === "saveDraft")).toBe(true));

    const [cmd, , value] = exec.mock.calls.find((c) => c[0] === "insertImage")!;
    expect(cmd).toBe("insertImage");
    expect(value).toMatch(/^data:image\/png;base64,/);
    const img = ta(root).querySelector("img")!;
    expect(img.dataset.src).toMatch(/^assets\/[0-9a-f]{16}\.png$/);
    const draft = sent.find((m) => m.type === "saveDraft")!;
    expect(draft.text).toContain(`![](${img.dataset.src})`);
    expect(draft.text).not.toContain("data:");
    expect(draft.images![0]!.path).toBe(`${editor.dir}/${img.dataset.src}`);
  });

  it("编辑区画的是**渲染后的样子**，框里一个 == 都看不见", () => {
    const root = mount(() => {}, { text: "==高亮==原样" });
    const box = ta(root);
    expect(box.querySelector("mark")?.textContent).toBe("高亮");
    expect(box.textContent).not.toContain("==");
    expect(box.isContentEditable || box.getAttribute("contenteditable")).toBeTruthy();
  });

  it("编辑态在时不画阅读态 —— 两者共用同一张卡，只换中间那一块", () => {
    const root = mount();
    expect(root.querySelector(".recap-body")).toBeNull();
    expect(root.querySelector(".recap-editor")).not.toBeNull();
  });

  it("加粗走 execCommand，不是自己改 DOM —— 自己改会把撤销栈弄废", () => {
    const exec = stubExec();
    const root = mount();
    (root.querySelector('.editor-tools button[data-md="bold"]') as HTMLButtonElement).click();
    expect(exec.mock.calls.map((c) => c[0])).toContain("bold");
    // styleWithCSS=false，否则浏览器出的是 <span style> 而不是 <b>
    expect(exec).toHaveBeenCalledWith("styleWithCSS", false, "false");
  });

  it("列表走 insertUnorderedList / insertOrderedList", () => {
    const exec = stubExec();
    const root = mount();
    (root.querySelector('.editor-tools button[data-md="ul"]') as HTMLButtonElement).click();
    (root.querySelector('.editor-tools button[data-md="ol"]') as HTMLButtonElement).click();
    const names = exec.mock.calls.map((c) => c[0]);
    expect(names).toContain("insertUnorderedList");
    expect(names).toContain("insertOrderedList");
  });

  it("⌘E 插一对 <mark>（没有原生命令，走 insertHTML）", () => {
    const exec = stubExec();
    const root = mount();
    ta(root).dispatchEvent(new KeyboardEvent("keydown", { key: "e", metaKey: true, bubbles: true }));
    const call = exec.mock.calls.find((c) => c[0] === "insertHTML");
    expect(String(call?.[2])).toContain("<mark>");
  });

  it("编辑区不在文档里时工具按钮一律不生效（稿子点名的那个坑）", () => {
    const exec = stubExec();
    const root = mount();
    const btn = root.querySelector('.editor-tools button[data-md="bold"]') as HTMLButtonElement;
    root.remove(); // 从文档里摘掉
    btn.click();
    expect(exec).not.toHaveBeenCalled();
  });

  it("⌘Enter 发 saveRecap", () => {
    const sent: Record<string, unknown>[] = [];
    const root = mount((m) => sent.push(m));
    ta(root).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }),
    );
    expect(sent).toEqual([{ v: 1, type: "saveRecap", cardId: "lc-0033-p33" }]);
  });

  it("⌘Enter / ✓ 落在 500ms 防抖里：最后几个字跟着 saveRecap 一起走（不另发一条并发的 saveDraft）", () => {
    vi.useFakeTimers();
    for (const press of ["key", "click"] as const) {
      const sent: Record<string, unknown>[] = [];
      const root = mount((m) => sent.push(m), { text: "写了" });
      (ta(root).querySelector("p") ?? ta(root)).append(document.createTextNode("一半"));
      ta(root).dispatchEvent(new Event("input", { bubbles: true }));
      if (press === "key") ta(root).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }));
      else (root.querySelector(".save-dot") as HTMLButtonElement).click();
      vi.advanceTimersByTime(1000);
      expect(sent, press).toEqual([{ v: 1, type: "saveRecap", cardId: "lc-0033-p33", text: "写了一半" }]);
      root.remove();
    }
    vi.useRealTimers();
  });

  it("防抖刚落盘（saveDraft 还在路上）就 ⌘Enter：全文照样跟着 saveRecap 走（Task 9）", () => {
    vi.useFakeTimers();
    const sent: Record<string, unknown>[] = [];
    const root = mount((m) => sent.push(m), { text: "写了" });
    (ta(root).querySelector("p") ?? ta(root)).append(document.createTextNode("一半"));
    ta(root).dispatchEvent(new Event("input", { bubbles: true }));
    vi.advanceTimersByTime(500);
    ta(root).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }));
    expect(sent).toEqual([
      { v: 1, type: "saveDraft", cardId: "lc-0033-p33", text: "写了一半", images: [] },
      { v: 1, type: "saveRecap", cardId: "lc-0033-p33", text: "写了一半" },
    ]);
    root.remove();
    vi.useRealTimers();
  });

  it("点那个绿勾也发 saveRecap", () => {
    const sent: Record<string, unknown>[] = [];
    const root = mount((m) => sent.push(m));
    (root.querySelector(".save-dot") as HTMLButtonElement).click();
    expect(sent).toEqual([{ v: 1, type: "saveRecap", cardId: "lc-0033-p33" }]);
  });

  it("Esc 把草稿存下来 —— 关掉编辑器**不等于**丢内容（§6.3）", () => {
    const sent: Record<string, unknown>[] = [];
    const root = mount((m) => sent.push(m), { text: "写了一半" });
    ta(root).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(sent).toEqual([
      { v: 1, type: "saveDraft", cardId: "lc-0033-p33", text: "写了一半", images: [] },
    ]);
  });

  it("存的是 markdown，不是 DOM —— 而且高亮按新语法写回去", () => {
    const sent: Record<string, unknown>[] = [];
    const root = mount((m) => sent.push(m), { text: "==高亮==原样" });
    ta(root).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(sent[0]!.text).toBe("<mark>高亮</mark>原样");
  });

  it("打字**不立刻**发消息 —— 500ms 防抖，不然每个字符一次 IndexedDB 写", () => {
    vi.useFakeTimers();
    const sent: Record<string, unknown>[] = [];
    const root = mount((m) => sent.push(m));
    const box = ta(root);
    box.textContent = "一";
    box.dispatchEvent(new Event("input", { bubbles: true }));
    box.textContent = "一二";
    box.dispatchEvent(new Event("input", { bubbles: true }));
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(500);
    // 连续打字只落一次，而且落的是最后那一版
    expect(sent).toEqual([
      { v: 1, type: "saveDraft", cardId: "lc-0033-p33", text: "一二", images: [] },
    ]);
    vi.useRealTimers();
  });

  it("字数按**看得见的字**算：`**粗体**` 是 2 不是 6", () => {
    const root = mount(() => {}, { text: "**粗体**" });
    const box = ta(root);
    box.dispatchEvent(new Event("input", { bubbles: true }));
    expect(root.querySelector(".draft-count")!.textContent).toBe("2 字");
  });

  it("字数仍按非空白字符算", () => {
    const root = mount();
    const box = ta(root);
    box.textContent = "a b c";
    box.dispatchEvent(new Event("input", { bubbles: true }));
    expect(root.querySelector(".draft-count")!.textContent).toBe("3 字");
  });

  it("打字时状态是「保存中」，落盘之后变「草稿已保存」", () => {
    vi.useFakeTimers();
    const root = mount();
    ta(root).dispatchEvent(new Event("input", { bubbles: true }));
    expect(root.querySelector(".draft-state")!.textContent).toBe("保存中");
    vi.advanceTimersByTime(500);
    expect(root.querySelector(".draft-state")!.textContent).toBe("草稿已保存");
    vi.useRealTimers();
  });

  /** 造一个 paste 事件。所见即所得之后粘贴要自己接管 —— 外来 HTML 会原样长在编辑区里 */
  const paste = (root: HTMLElement, data: { html?: string; text?: string }) => {
    const e = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(e, "clipboardData", {
      value: {
        files: [],
        getData: (t: string) => (t === "text/html" ? (data.html ?? "") : (data.text ?? "")),
      },
    });
    ta(root).dispatchEvent(e);
    return e;
  };

  it("粘一段带 <span style> 的 HTML：壳丢掉，字和白名单标签留着", () => {
    const exec = stubExec();
    const root = mount();
    paste(root, { html: '<div class="x"><span style="color:red">红</span><b>粗</b></div>' });
    const inserted = String(exec.mock.calls.find((c) => c[0] === "insertHTML")?.[2]);
    expect(inserted).not.toContain("style");
    expect(inserted).not.toContain("class");
    expect(inserted).toContain("红");
    expect(inserted).toContain("<b>粗</b>");
  });

  it("粘表格：只剩里面的字，不把 <table> 搬进来", () => {
    const exec = stubExec();
    const root = mount();
    paste(root, { html: "<table><tr><td>甲</td><td>乙</td></tr></table>" });
    const inserted = String(exec.mock.calls.find((c) => c[0] === "insertHTML")?.[2]);
    expect(inserted).not.toContain("table");
    expect(inserted).toContain("甲");
  });

  it("只有纯文本时按原样插，并且转义掉尖括号", () => {
    const exec = stubExec();
    const root = mount();
    paste(root, { text: "a < b & c" });
    const inserted = String(exec.mock.calls.find((c) => c[0] === "insertHTML")?.[2]);
    expect(inserted).toBe("a &lt; b &amp; c");
  });

  it("不安全的 href 只留文字 —— 和渲染那侧同一条白名单", () => {
    const exec = stubExec();
    const root = mount();
    paste(root, { html: '<a href="javascript:alert(1)">点我</a>' });
    const inserted = String(exec.mock.calls.find((c) => c[0] === "insertHTML")?.[2]);
    expect(inserted).toBe("点我");
  });

  it("剪贴板里什么都没有时不拦 —— 别把一次空粘贴也吃掉", () => {
    const root = mount();
    expect(paste(root, {}).defaultPrevented).toBe(false);
  });
});

describe("外观：手动切白天 / 黑夜", () => {
  beforeEach(resetUiState);

  const paint = (appearance: PanelView["appearance"]) => {
    const root = document.createElement("div");
    renderPanel(root, { ...view, appearance }, () => {});
    return root;
  };

  it("light / dark 写到 <html data-theme> 上", () => {
    paint("light");
    expect(document.documentElement.dataset.theme).toBe("light");
    paint("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("跟随系统就**不写**这个属性 —— 交给 prefers-color-scheme", () => {
    paint("dark");
    paint("system");
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });

  it("每次重画都施一遍 —— 不是只在设置页施", () => {
    // 它挂在 renderPanel 上而不是设置页的某个回调上：原先「面板从来没有把
    // appearance 应用到 DOM」，就是因为没有任何一个地方非施不可。
    const root = document.createElement("div");
    renderPanel(root, { ...view, tab: "today", appearance: "dark" }, () => {});
    expect(document.documentElement.dataset.theme).toBe("dark");
  });
});

describe("keyed 复用：重画不换节点", () => {
  /** 「本题」那一屏的夹具。recap 非空 → bar 的右槽是 ··· 菜单。 */
  const recap: RecapView = { images: {},
    source: "# 33\n\n正文",
    cardId: cardIdFor(33, "p33"),
    title: "33. 搜索旋转排序数组",
    heading: null,
    blocks: parseMarkdown("正文"),
    emptyText: null,
    nextup: [{ days: 3, label: "3天", current: true }],
    write: { label: "写笔记", disabled: false, note: null },
    skip: false,
    menu: [
      { action: "toggleSkip", label: "跳过", disabled: false, note: null },
      { action: "editRecap", label: "编辑", disabled: false, note: null },
    ],
  };
  const problemView: PanelView = { ...view, tab: "problem", recap, rows: [] };

  beforeEach(() => resetUiState());

  it("连着跑两次，同一个状态 → 顶层节点一个都没被换", () => {
    const root = document.createElement("div");
    renderPanel(root, problemView, () => {});
    const bar = root.querySelector(".pbar");
    const body = root.querySelector(".pbody");
    renderPanel(root, problemView, () => {});
    expect(root.querySelector(".pbar")).toBe(bar);
    expect(root.querySelector(".pbody")).toBe(body);
  });

  it("**.pbody 那个容器本身也没被换** —— 不钉它的话下面所有 update 都白写", () => {
    const root = document.createElement("div");
    renderPanel(root, problemView, () => {});
    const body = root.querySelector(".pbody")!;
    body.setAttribute("data-mark", "1"); // 换掉就没这个标记了
    renderPanel(root, problemView, () => {});
    expect(root.querySelector(".pbody")!.getAttribute("data-mark")).toBe("1");
  });

  it("菜单点开 → 跑一次 renderPanel → 还开着", () => {
    const root = document.createElement("div");
    renderPanel(root, problemView, () => {});
    const menu = root.querySelector<HTMLElement>(".recap-actions")!;
    (root.querySelector(".recap-menu") as HTMLButtonElement).click();
    expect(menu.hidden).toBe(false);
    renderPanel(root, problemView, () => {});
    expect(root.querySelector(".recap-actions")).toBe(menu);
    expect(menu.hidden).toBe(false);
  });

  it("菜单项的 disabled / title 还是会跟着状态变（update 负责的那两样）", () => {
    const root = document.createElement("div");
    renderPanel(root, problemView, () => {});
    const menu = root.querySelector(".recap-actions")!;
    const locked = {
      ...problemView,
      recap: {
        ...recap,
        menu: [
          { action: "toggleSkip" as const, label: "跳过", disabled: false, note: null },
          { action: "editRecap" as const, label: "编辑", disabled: true, note: "有处理不了的写法" },
        ],
      },
    };
    renderPanel(root, locked, () => {});
    expect(root.querySelector(".recap-actions")).toBe(menu); // 节点没换
    const edit = menu.querySelector<HTMLButtonElement>('[data-action="editRecap"]')!;
    expect(edit.disabled).toBe(true);
    expect(edit.title).toBe("有处理不了的写法");
  });

  it("切出题目页 → 右槽 key 从 menu:33 变成 slot → 开着的菜单跟着没了", () => {
    const root = document.createElement("div");
    renderPanel(root, problemView, () => {});
    (root.querySelector(".recap-menu") as HTMLButtonElement).click();
    renderPanel(root, { ...view, recap: null }, () => {});
    expect(root.querySelector(".recap-actions")).toBeNull();
    expect(root.querySelector(".pslot")).not.toBeNull();
  });

  it("编辑区：重画之后是同一个节点，光标所在的那棵没被动过", () => {
    const root = document.createElement("div");
    const editing: PanelView = {
      ...problemView,
      recapEditor: { images: {}, cardId: "lc-0033-x", dir: "cards/lc-0033-x", text: "正文", count: 2, stateText: "草稿已保存", tools: [] },
    };
    renderPanel(root, editing, () => {});
    const ta = root.querySelector(".recap-input")!;
    renderPanel(root, editing, () => {});
    expect(root.querySelector(".recap-input")).toBe(ta);
  });

  it("编辑态下 footer 能更新，而编辑区节点不变", () => {
    const root = document.createElement("div");
    const base = { cardId: "lc-0033-x", dir: "cards/lc-0033-x", text: "正文", tools: [] };
    renderPanel(root, { ...problemView, recapEditor: { images: {}, ...base, count: 2, stateText: "草稿已保存" } }, () => {});
    const ta = root.querySelector(".recap-input")!;
    renderPanel(root, { ...problemView, recapEditor: { images: {}, ...base, count: 7, stateText: "保存中" } }, () => {});
    expect(root.querySelector(".recap-input")).toBe(ta);
    expect(root.querySelector(".draft-count")!.textContent).toBe("7 字");
    expect(root.querySelector(".draft-state")!.textContent).toBe("保存中");
  });

  it("**换一道题 → 编辑区节点被换掉**（复用不许跨题）", () => {
    const root = document.createElement("div");
    const base = { dir: "cards/lc-0033-x", text: "正文", count: 2, stateText: "草稿已保存", tools: [] };
    renderPanel(root, { ...problemView, recapEditor: { images: {}, ...base, cardId: "lc-0033-x" } }, () => {});
    const ta = root.querySelector(".recap-input")!;
    renderPanel(root, { ...problemView, recapEditor: { images: {}, ...base, cardId: "lc-0034-y" } }, () => {});
    expect(root.querySelector(".recap-input")).not.toBe(ta);
  });

  it("picker 开着 → 跑 renderPanel → 勾选照旧（验收 #7：不再靠已删的那条 return，靠 bodyBlocks 的空 update）", () => {
    // techniques 给两个真实值、scope 里一个都没选中，这样「勾上」才是一次
    // 真正的状态变化 —— 如果 picker 被重建，新的 checkbox 会按 scope 回到未勾选，
    // 这条测试才测得出区别。
    const scope: ScopeView = emptyScope({
      options: {
        tags: {
          values: ["二叉树", "贪心"],
          counts: { 二叉树: 10, 贪心: 5 },
          reason: null,
        },
        lists: { values: [], counts: {}, reason: "没有题单" },
      },
    });
    const settingsView: PanelView = {
      tab: "settings",
      appearance: "system",
      rows: [],
      empty: null,
      notes: [],
      recap: null,
      recapEditor: null,
      settings: {
        first: "rules",
        scope,
        connectionNote: null,
        connection: null,
        appearance: "system",
        mode: modeRow,
        fresh: null,
        prefs: [],
        review: {
          rows: [
            {
              kind: "tags",
              title: "标签",
              disabled: false,
              note: null,
              tags: [],
              action: "openPicker:tags",
            },
          ],
        },
      },
    };
    const root = document.createElement("div");
    renderPanel(root, settingsView, () => {});
    // 点行是本地动作（settingsSend 截的），不是后台消息 —— 点一下就开 picker
    root.querySelector<HTMLElement>(".sf-row")!.click();
    const picker = root.querySelector("#scope-picker");
    expect(picker).not.toBeNull();

    // 勾上一项（立刻发给后台），然后后台推回的状态再画一次 —— 这一页不该被换掉
    const box = root.querySelector<HTMLInputElement>(
      "#picker-options .picker-option:not(.po-all) input[type=checkbox]",
    )!;
    expect(box.checked).toBe(false);
    // 不用 .click()：jsdom 里 <label> 的激活行为会把点击转发给里面的
    // checkbox，一次 click 变成两次切换，净结果是没勾上（picker 那组测试同样的理由）。
    box.checked = true;
    box.dispatchEvent(new Event("change", { bubbles: true }));
    expect(box.checked).toBe(true);

    // 这一下走的是 reconcile 的 update 路径：bodyBlocks 在 picker 开着时只产出
    // 一个 key 是 `picker:tags` 的 block，且声明了空 update —— 没有它，
    // 这个 block 没有 update 字段，reconcile 就会把这一块当成「重建」，picker
    // 会被换成一个全新节点，刚勾的那一项也跟着没了。
    renderPanel(root, settingsView, () => {});

    // 两个断言都要过，才说明是「同一棵树在原地」，不是碰巧状态对上了：
    // 1）节点本身没换
    expect(root.querySelector("#scope-picker")).toBe(picker);
    // 2）勾着的样子活过了这次 renderPanel（推回来的状态里还没有它也不跳回去）
    expect(
      root.querySelector<HTMLInputElement>("#picker-options .picker-option:not(.po-all) input[type=checkbox]")!.checked,
    ).toBe(true);
  });

  it("repaint 换了 recap.skip（problemId 不变）→ 点「跳过 / 恢复复习」用的是新状态，不是 build 那一刻的旧状态（review finding 1）", () => {
    const sent: Record<string, unknown>[] = [];
    const send = (m: Record<string, unknown>) => sent.push(m);
    const root = document.createElement("div");
    renderPanel(root, problemView, send);
    // problemId 没变，key 还是 menu:33 → 走 update，不是重建；菜单节点原地复用，
    // 如果点击监听是 build 那一刻闭包住的，这里点下去会按旧的 skip:false 再发一次 skip:true。
    const skipped: PanelView = {
      ...problemView,
      recap: { ...recap, skip: true, menu: [{ action: "toggleSkip", label: "恢复复习", disabled: false, note: null }, recap.menu[1]!] },
    };
    renderPanel(root, skipped, send);
    (root.querySelector('.recap-actions button[data-action="toggleSkip"]') as HTMLButtonElement).click();
    expect(sent).toEqual([{ v: 1, type: "setSkip", cardId: recap.cardId, skip: false }]);
  });

  it("build 时禁着（没挂监听）→ repaint 解禁 → 点一下真的触发，不是「画了但没接线」（review finding 1）", () => {
    const sent: Record<string, unknown>[] = [];
    const send = (m: Record<string, unknown>) => sent.push(m);
    const lockedMenu = recap.menu.map((m) => ({ ...m, disabled: true, note: "等编辑" }));
    const root = document.createElement("div");
    // build 的时候两项都禁着 —— 这一轮不会给任何按钮挂点击监听
    renderPanel(root, { ...problemView, recap: { ...recap, menu: lockedMenu } }, send);
    // repaint 解禁：走 update，节点没换，但监听必须跟着这一轮的 disabled 重新挂上
    renderPanel(root, { ...problemView, recap: { ...recap, menu: recap.menu } }, send);

    const skipBtn = root.querySelector<HTMLButtonElement>(
      '.recap-actions button[data-action="toggleSkip"]',
    )!;
    expect(skipBtn.disabled).toBe(false);
    skipBtn.click();
    expect(sent).toContainEqual({ v: 1, type: "setSkip", cardId: recap.cardId, skip: true });

    const editBtn = root.querySelector<HTMLButtonElement>(
      '.recap-actions button[data-action="editRecap"]',
    )!;
    editBtn.click();
    expect(sent).toContainEqual({ v: 1, type: "openEditor", cardId: recap.cardId });
  });

  it("监听刷新（recap 变了触发的那次 attachMenuListeners）不会把开着的菜单关掉，节点也不换（review finding 1）", () => {
    const root = document.createElement("div");
    renderPanel(root, problemView, () => {});
    const wrap = root.querySelector(".recap-menu-wrap");
    const menu = root.querySelector<HTMLElement>(".recap-actions")!;
    (root.querySelector(".recap-menu") as HTMLButtonElement).click();
    expect(menu.hidden).toBe(false);
    const edited: PanelView = { ...problemView, recap: { ...recap, source: "# 33\n\n又换了一遍" } };
    renderPanel(root, edited, () => {});
    expect(root.querySelector(".recap-menu-wrap")).toBe(wrap); // 外层节点没换
    expect(root.querySelector(".recap-actions")).toBe(menu); // menu 本身也没换
    expect(menu.hidden).toBe(false); // 刷新监听没碰 hidden，开着的还开着
  });

  it("打字防抖那 500ms 里来了一份新 view → footer 先不动，debounce 完事才补上去（不能被吃掉，review finding 2）", () => {
    vi.useFakeTimers();
    const root = document.createElement("div");
    const base = { cardId: "lc-0033-x", dir: "cards/lc-0033-x", text: "正文", tools: [] };
    renderPanel(
      root,
      { ...problemView, recapEditor: { images: {}, ...base, count: 2, stateText: "草稿已保存" } },
      () => {},
    );
    const ta = root.querySelector(".recap-input")!;
    // 打字：进入 500ms 防抖窗口，dirty() 自己把 footer 写成「保存中」，并挂上
    // card.dataset.saving —— 这道闸就是为了不让下面这次 repaint 直接盖 footer。
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    expect(root.querySelector(".draft-state")!.textContent).toBe("保存中");

    // 这 500ms 里后台推了一份新 view 过来（它不知道面板正在存）—— 这次 repaint
    // 走的是 update，不是重建，所以不能直接拿它盖 footer，但也不能悄悄扔掉：
    // 如果这是最后一份 view，不存住它就再也显示不出来了。
    renderPanel(
      root,
      { ...problemView, recapEditor: { images: {}, ...base, count: 99, stateText: "后台来的新状态" } },
      () => {},
    );
    expect(root.querySelector(".recap-input")).toBe(ta); // 节点没换，光标保住
    expect(root.querySelector(".draft-state")!.textContent).toBe("保存中"); // 没被盖
    expect(root.querySelector(".draft-count")!.textContent).not.toBe("99 字"); // 也没被盖

    // debounce 完事：之前被挡住的那份 view 要在这时候补上，不是被 setTimeout 吃掉
    vi.advanceTimersByTime(500);
    expect(root.querySelector(".draft-state")!.textContent).toBe("后台来的新状态");
    expect(root.querySelector(".draft-count")!.textContent).toBe("99 字");
    vi.useRealTimers();
  });

  it("一条审计：dom.ts 里不许再出现全树清空", () => {
    // jsdom 环境下 import.meta.url 不是 file: URL，所以从 cwd 走相对路径
    // （同文件 389 行那条审计一样的理由）
    const src = readFileSync("src/panel/dom.ts", "utf8");
    expect(src).not.toMatch(/textContent\s*=\s*""/);
  });
});

describe("ui：节点被重建也得活的那两样", () => {
  it("一条审计：编辑区只碰这几个 view 字段 —— 多一个就得想清楚它该不该进 update", () => {
    // 这条审计不保证「处理器没捕获不该捕获的东西」（那要做数据流分析）。
    // 它保证的是：**往编辑区里引一个新的 view 字段，必须经过一次人的判断。**
    // 规矩是「只许捕获 key，或 key 推导得出的值」—— dir 在名单里，因为它是
    // problemDir(problemId, slug) 算出来的，跟着 key 走。
    // jsdom 环境下 import.meta.url 不是 file: URL，所以从 cwd 走相对路径
    // （同文件 389 行那条审计一样的理由）
    const src = readFileSync("src/panel/dom.ts", "utf8");
    const from = src.indexOf("function recapEditorCard");
    const to = src.indexOf("function recapCard");
    const fields = new Set([...src.slice(from, to).matchAll(/view\.(\w+)/g)].map((m) => m[1]));
    // images（2026-12-02）：和 text 同一类 —— 只在 build 时画一次编辑区用，不进 update
    // （人正在打字，不能重画编辑区）。粘进来的图当场用本地 data URL 显示；
    // 原有的图在打开编辑器之前读题解时就已经读进缓存了。
    expect([...fields].sort()).toEqual(["cardId", "count", "dir", "images", "stateText", "text", "tools"]);
  });
});

describe("设置页的连接卡", () => {
  const settingsWith = (connection: NonNullable<PanelView["settings"]>["connection"]): PanelView => ({
    ...view,
    tab: "settings",
    rows: [],
    notes: [],
    settings: {
      first: "connection",
      scope: emptyScope(),
      connectionNote: null,
      connection,
      appearance: "system",
      mode: modeRow,
      fresh: null,
      prefs: [],
      review: null,
    },
  });
  const shell = {
    title: "授权",
    lines: ["在 GitHub 上输入这串码"],
    bad: false,
    code: null,
    footnote: null,
    repos: null,
    steps: null,
    actions: [],
  };

  it("小字说在码后面：先看见码", () => {
    const root = document.createElement("div");
    renderPanel(
      root,
      settingsWith({ ...shell, footnote: "能读公开仓库", code: { text: "C-1", expiresAt: 2000, left: "x" } }),
      () => {},
    );
    const kids = [...root.querySelector(".conn")!.children].map((n) => n.className);
    expect(kids.indexOf("conn-code")).toBeLessThan(kids.indexOf("conn-line conn-foot"));
  });

  it("卡排在设置页最上面", () => {
    const root = document.createElement("div");
    renderPanel(root, settingsWith(shell), () => {});
    expect(root.querySelector(".pbody")!.firstElementChild!.classList.contains("conn")).toBe(true);
  });

  it("已连接（connection 为 null）→ 没有这张卡", () => {
    const root = document.createElement("div");
    renderPanel(root, settingsWith(null), () => {});
    expect(root.querySelector(".conn")).toBeNull();
  });

  it("码用等宽的 .code，剩余时间带 data-expires-at，tickCountdowns 原地改它", () => {
    const root = document.createElement("div");
    renderPanel(
      root,
      settingsWith({ ...shell, code: { text: "WDJB-MJHT", expiresAt: 2000, left: "还剩 12 分钟" } }),
      () => {},
    );
    expect(root.querySelector(".conn .code")!.textContent).toBe("WDJB-MJHT");
    const left = root.querySelector<HTMLElement>("[data-expires-at]")!;
    expect(left.textContent).toBe("还剩 12 分钟");
    tickCountdowns(root, 2000 - 90);
    expect(left.textContent).toBe("还剩 2 分钟");
  });

  it("「复制并打开 GitHub」：写剪贴板 + 发 openUrl（同一次点击里）", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const root = document.createElement("div");
    const send = vi.fn();
    renderPanel(
      root,
      settingsWith({
        ...shell,
        actions: [
          { kind: "copyOpen", label: "复制并打开 GitHub", code: "WDJB-MJHT", url: "https://github.com/login/device", primary: true },
        ],
      }),
      send,
    );
    (root.querySelector(".conn-actions button") as HTMLButtonElement).click();
    expect(writeText).toHaveBeenCalledWith("WDJB-MJHT");
    expect(send).toHaveBeenCalledWith({ v: 1, type: "openUrl", url: "https://github.com/login/device" });
  });

  it("剪贴板写不进去 → 说一句，标签页照样开", async () => {
    const writeText = vi.fn(async () => {
      throw new Error("denied");
    });
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const root = document.createElement("div");
    const send = vi.fn();
    renderPanel(
      root,
      settingsWith({
        ...shell,
        code: { text: "WDJB-MJHT", expiresAt: 2000, left: "还剩 12 分钟" },
        actions: [{ kind: "copyOpen", label: "复制", code: "WDJB-MJHT", url: "https://github.com/login/device", primary: true }],
      }),
      send,
    );
    (root.querySelector(".conn-actions button") as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 0));
    expect(send).toHaveBeenCalled();
    expect(root.querySelector(".conn")!.textContent).toContain("没复制上");
  });

  it("选仓库：点一行发 chooseRepo 带三元组；公开的有「公开」标", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    renderPanel(
      root,
      settingsWith({
        ...shell,
        repos: [
          { owner: "o", repo: "notes", branch: "main", label: "o / notes", tag: null },
          { owner: "o", repo: "pub", branch: "trunk", label: "o / pub", tag: "公开" },
        ],
      }),
      send,
    );
    const rows = root.querySelectorAll<HTMLButtonElement>(".conn-repo");
    expect(rows).toHaveLength(2);
    expect(rows[1]!.textContent).toContain("公开");
    rows[1]!.click();
    expect(send).toHaveBeenCalledWith({ v: 1, type: "chooseRepo", owner: "o", repo: "pub", branch: "trunk" });
  });

  it("send 动作发它那条消息；open 动作发 openUrl；引导里的链接也是 openUrl", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    renderPanel(
      root,
      settingsWith({
        ...shell,
        steps: [{ text: "① 建一个私有仓库", link: { label: "去建仓库", url: "https://github.com/new" } }],
        actions: [
          { kind: "send", label: "装好了，刷新", type: "listRepos", primary: true },
          { kind: "open", label: "去装 App", url: "https://github.com/apps/kerno/installations/new", primary: false },
        ],
      }),
      send,
    );
    (root.querySelector(".conn-steps button") as HTMLButtonElement).click();
    const [refresh, install] = root.querySelectorAll<HTMLButtonElement>(".conn-actions button");
    refresh!.click();
    install!.click();
    expect(send.mock.calls.map((c) => c[0])).toEqual([
      { v: 1, type: "openUrl", url: "https://github.com/new" },
      { v: 1, type: "listRepos" },
      { v: 1, type: "openUrl", url: "https://github.com/apps/kerno/installations/new" },
    ]);
  });

  it("有连接卡时，底下不再另挂一条 connectionNote（同一句话不说两遍）", () => {
    const root = document.createElement("div");
    const v = settingsWith({ ...shell, lines: ["仓库是空的"], bad: true });
    renderPanel(root, { ...v, settings: { ...v.settings!, connectionNote: "仓库是空的" } }, () => {});
    expect(root.textContent!.match(/仓库是空的/g)).toHaveLength(1);
  });
});

describe("主界面的入口", () => {
  it("空态上的「去设置」发 setTab settings（带 payload）", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    renderPanel(
      root,
      { ...view, rows: [], empty: "还没连上数据仓库", emptyAction: { label: "去设置", type: "setTab", payload: { tab: "settings" } } },
      send,
    );
    const b = [...root.querySelectorAll("button")].find((x) => x.textContent === "去设置")!;
    b.click();
    expect(send).toHaveBeenCalledWith({ v: 1, type: "setTab", tab: "settings" });
  });

  it("note 上的「去重新授权」发一条 reauth", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    renderPanel(
      root,
      { ...view, notes: [{ text: "GitHub 授权失效了", bad: true, actions: [{ label: "去重新授权", type: "reauth" }] }] },
      send,
    );
    const b = [...root.querySelectorAll("button")].find((x) => x.textContent === "去重新授权")!;
    b.click();
    expect(send).toHaveBeenCalledWith({ v: 1, type: "reauth" });
  });
});

describe("引导：选仓库一屏四步（面板本地的 ui.repo / ui.stepOpen）", () => {
  beforeEach(() => resetUiState());
  type NeedsRepo = Extract<PanelState["connection"], { kind: "needsRepo" }>;
  const two: NeedsRepo = {
    kind: "needsRepo",
    repos: [
      { owner: "me", repo: "kerno-data", branch: "main", private: true },
      { owner: "me", repo: "pub", branch: "trunk", private: false },
    ],
    listError: null,
  };
  const at = (c: NeedsRepo | null, connection = c ? repoCard(c, REPO_LOCAL_DEFAULT) : null): PanelView => ({
    ...view,
    tab: "settings",
    rows: [],
    notes: [],
    settings: {
      first: "connection",
      scope: emptyScope(),
      connectionNote: null,
      connection,
      repoChoice: c,
      appearance: "system",
      mode: modeRow,
      fresh: null,
      prefs: [],
      review: null,
    },
  });
  const btn = (root: HTMLElement, text: string) =>
    [...root.querySelectorAll<HTMLButtonElement>(".conn button")].find((b) => b.textContent === text)!;
  const title = (root: HTMLElement) => root.querySelector(".conn-title")!.textContent;

  const step = (root: HTMLElement, n: number) =>
    root.querySelectorAll<HTMLElement>(".conn-steps li:not(.step-more) .step-body")[n]!;

  it("「进入」：选叫 kerno-data 的那个连上；一个都认不出就重新列、打开第 1 步", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    renderPanel(root, at(two), send);
    btn(root, "进入")!.click();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: "chooseRepo", repo: "kerno-data" }));
  });

  it("一屏四步；点第 1 步，已有仓库列表滑出来；点一行就发 chooseRepo（没有「用这个」），连点不连发", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    renderPanel(root, at(two), send);
    expect(title(root)).toBe("去 GitHub 建好仓库");
    expect(root.querySelector(".step-more")).toBeNull();
    step(root, 0).click();
    expect(root.querySelector(".step-more.slide-in .pick")).not.toBeNull();
    expect(send).not.toHaveBeenCalled(); // 列表 main.ts 早列过了
    expect(btn(root, "用这个")).toBeUndefined();
    const rows = [...root.querySelectorAll<HTMLButtonElement>(".step-more .pick button")];
    expect(rows.map((b) => b.textContent)).toEqual(["kerno-data", "pub公开"]);
    rows[1]!.click();
    rows[1]!.click();
    expect(send.mock.calls.map((c) => c[0])).toEqual([{ v: 1, type: "chooseRepo", owner: "me", repo: "pub", branch: "trunk" }]);
  });

  it("第 2 步「导入历史笔记」：点一下滑出 prompt 全文，没有「选文件导入」；右边「打开 ›」", () => {
    const root = document.createElement("div");
    renderPanel(root, at(two), () => {});
    step(root, 1).click();
    expect(root.querySelector(".step-more .prompt-text")!.textContent).toBe(importPrompt());
    expect(btn(root, "选文件导入")).toBeUndefined();
    expect(root.querySelectorAll(".conn-steps a, .conn-steps .link").length).toBeGreaterThan(0);
    step(root, 1).click();
    expect(root.querySelector(".step-more")).toBeNull();
  });

  it("第 1 步「打开 ›」：开建仓页 + 开始等；2 秒后**只补开一次**安装页（开在后面）", () => {
    vi.useFakeTimers();
    try {
      const root = document.createElement("div");
      const send = vi.fn();
      renderPanel(root, at(two), send);
      root.querySelector<HTMLButtonElement>(".conn-steps li button")!.click();
      expect(send.mock.calls.map((c) => c[0])).toEqual([
        { v: 1, type: "openUrl", url: NEW_REPO_URL },
        { v: 1, type: "watchNewRepo", on: true },
      ]);
      vi.advanceTimersByTime(1999);
      expect(send).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(1);
      expect(send).toHaveBeenLastCalledWith({ v: 1, type: "openUrl", url: installUrl(), background: true });
      vi.advanceTimersByTime(10_000);
      expect(send).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("等着等着离开了选仓库（认出来了 / 授权丢了…）→ 发一次 watchNewRepo on:false 兜底", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    renderPanel(root, at(two), send);
    root.querySelector<HTMLButtonElement>(".conn-steps li button")!.click();
    send.mockClear();
    renderPanel(root, at(null, { title: "正在连接", lines: [], bad: false, code: null, footnote: null, repos: null, steps: null, actions: [] }), send);
    expect(send.mock.calls.map((c) => c[0])).toEqual([{ v: 1, type: "watchNewRepo", on: false }]);
    renderPanel(root, at(null, { title: "正在连接", lines: [], bad: false, code: null, footnote: null, repos: null, steps: null, actions: [] }), send);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("发消息的按钮点一下就禁用，等回话重画（连点不翻倍打 GitHub）", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    const empty = { ...two, repos: [] };
    renderPanel(root, at(empty), send);
    step(root, 0).click();
    btn(root, "刷新").click();
    expect(btn(root, "刷新").disabled).toBe(true);
    btn(root, "刷新").click();
    expect(send.mock.calls.filter((c) => c[0].type === "listRepos")).toHaveLength(1);
    renderPanel(root, at(empty), send);
    expect(btn(root, "刷新").disabled).toBe(false);
  });

  it("等待确认：码在 .auth-code 里，下面一句「等待确认… 还剩 N 分钟」，主按钮是 .cta", () => {
    const root = document.createElement("div");
    renderPanel(
      root,
      at(null, {
        title: "在 GitHub 输入这串码", lines: [], bad: false, footnote: null, repos: null, steps: null,
        code: { text: "B93B-7856", expiresAt: 2000, left: "还剩 12 分钟", label: "等待确认…" },
        actions: [{ kind: "copyOpen", label: "复制", code: "B93B-7856", url: "https://github.com/login/device", primary: true }],
      }),
      () => {},
    );
    expect(root.querySelector(".conn .auth-code")!.textContent).toBe("B93B-7856");
    expect(root.querySelector(".conn")!.textContent).toContain("等待确认… 还剩 12 分钟");
    expect(btn(root, "复制").classList.contains("cta")).toBe(true);
  });
});

const settingsBase = (): PanelState => ({
  tab: "settings", notice: null, currentCard: null,
  queue: { kind: "ready", date: "2026-11-29", items: [], progress: { completed: 0, due: 0, cap: 20 } },
  connection: { kind: "connected", owner: "echo-xiao", repo: "kerno-data" },
  sync: { kind: "synced", at: 1795985489 }, capture: { kind: "ok" },
  policy: { method: "interval", intervals: [1, 3, 7], dailyCap: 20, timezone: "UTC", policyVersion: "p", roundSize: 0 },
  round: null, appearance: "system", practiceMode: "review", newGoal: 0, scope: emptyScope(),
  todayAc: [], daily: emptyDaily(), recap: null, recapEditor: null,
});

describe("引导是独立整屏：从没连上时没有顶栏，只有一张卡", () => {
  beforeEach(() => resetUiState());
  const NOW = 1_800_000_000;
  const at = (over: Partial<PanelState>): PanelState => ({ ...settingsBase(), ...over });
  const standalone = (root: HTMLElement) => {
    // 没有顶栏内容：没有 K（和卡里 logo 重复）、没有 tab、没有放大镜、没有右槽菜单
    expect(root.querySelector(".pbar")?.childElementCount ?? 0).toBe(0);
    expect(root.querySelector(".plogo")).toBeNull();
    expect(root.querySelector(".pnav")).toBeNull();
    expect(root.querySelector(".mag")).toBeNull();
    // 内容区只有一张卡：没有设置行、没有队列、没有 note
    expect(root.querySelector(".row")).toBeNull();
    expect(root.querySelector(".qlist")).toBeNull();
    expect(root.querySelector(".note")).toBeNull();
    expect(root.querySelector(".pbody")!.children).toHaveLength(1);
    expect(root.classList.contains("onboarding")).toBe(true);
  };

  for (const tab of ["today", "problem", "settings"] as const) {
    it(`没授权（tab=${tab}）→ 只有连接卡，不管当前 tab`, () => {
      const root = document.createElement("div");
      renderPanel(root, viewFor(at({ tab, connection: { kind: "needsAuth", reason: "never" } }), NOW), () => {});
      standalone(root);
      expect(root.querySelector(".pbody > .conn .conn-title")!.textContent).toBe("连接 GitHub");
    });
  }

  it("needsRepo：一屏四步，点开第 1 步选仓库，照样走（还是独立整屏）", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    const v = viewFor(
      at({
        tab: "today",
        connection: {
          kind: "needsRepo",
          repos: [{ owner: "me", repo: "kerno-data", branch: "main", private: true }],
          listError: null,
        },
      }),
      NOW,
    );
    renderPanel(root, v, send);
    standalone(root);
    expect(root.querySelector(".conn-title")!.textContent).toBe("去 GitHub 建好仓库");
  });

  it("连不上（旧格式仓库）是连接卡的一态 → 也是独立整屏，「重试」还在", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    renderPanel(
      root,
      viewFor(at({ connection: { kind: "failed", owner: "o", repo: "r", problem: "legacyLayout", detail: "" } }), NOW),
      send,
    );
    standalone(root);
    expect(root.querySelector(".conn")!.textContent).toContain("仓库还是旧格式，先搬家");
    [...root.querySelectorAll<HTMLButtonElement>(".conn button")].find((b) => b.textContent === "重试")!.click();
    expect(send).toHaveBeenCalledWith({ v: 1, type: "connect" });
  });

  it("已连接、没有首次采集 → 原样：三个 tab + 设置行，没有 K", () => {
    const root = document.createElement("div");
    renderPanel(root, viewFor(at({}), NOW), () => {});
    expect([...root.querySelectorAll(".pnav button")].map((b) => b.textContent)).toEqual(["今天", "笔记", "设置"]);
    expect(root.querySelector(".plogo")).toBeNull();
    expect(root.querySelector(".row")).not.toBeNull();
    expect(root.querySelector(".conn")).toBeNull();
    expect(root.classList.contains("onboarding")).toBe(false);
  });

  it("首次采集中 → 不是整屏：正常界面，设置页「回溯」下面写「正在迁移最近 3 天 · 3 / 5 道」", () => {
    const root = document.createElement("div");
    renderPanel(root, viewFor(at({ tab: "settings", firstCapture: { total: 5, done: 3, finished: false } }), NOW), () => {});
    expect(root.querySelector(".first-capture")).toBeNull();
    expect(root.querySelector(".plogo")).toBeNull();
    expect(root.querySelectorAll(".pnav button")).toHaveLength(3);
    expect(root.querySelector(".backfill-progress")!.textContent).toBe("正在迁移最近 3 天 · 3 / 5 道");
  });
});

describe("连上过的用户授权失效：不出整屏，照旧主界面", () => {
  beforeEach(() => resetUiState());
  it("今天 tab：三个 tab + 「去重新授权」，没有 K", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    renderPanel(
      root,
      viewFor({ ...settingsBase(), tab: "today", connectedBefore: true, connection: { kind: "needsAuth", reason: "expired" } }, 1000),
      send,
    );
    expect(root.querySelectorAll(".pnav button")).toHaveLength(3);
    expect(root.querySelector(".plogo")).toBeNull();
    [...root.querySelectorAll<HTMLButtonElement>(".note button")].find((b) => b.textContent === "去重新授权")!.click();
    expect(send).toHaveBeenCalledWith({ v: 1, type: "reauth" });
  });
});

describe("回溯：分段 + 底下一行进度", () => {
  it("小字在分段下面；点 30天 发 setBackfill 30", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    renderPanel(
      root,
      viewFor({ ...settingsBase(), backfill: { target: "all", label: "", inRepo: 312, solvedTotal: 500, status: "running" } }, 1000),
      send,
    );
    expect(root.querySelector(".backfill-progress")!.textContent).toBe("已迁移 312 / 500 道 · 正在补");
    expect(root.querySelector(".meter")).toBeNull();
    const seg = [...root.querySelectorAll(".row")].find((r) => r.querySelector(".ttl")?.textContent === "回溯")!;
    [...seg.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "30天")!.click();
    expect(send).toHaveBeenCalledWith({ v: 1, type: "setBackfill", value: "30" });
  });
});

describe("授权码：点码本身就复制（不开 GitHub），下面那行闪一下「已复制」", () => {
  const authorizing = (): PanelView =>
    viewFor(
      {
        ...settingsBase(),
        connection: { kind: "authorizing", userCode: "B93B-7856", verificationUri: "https://github.com/login/device", expiresAt: 1000 + 720, interval: 5, error: null },
      },
      1000,
    );
  it("写剪贴板、不发消息；1.5 秒内是「已复制」，之后回到「等待确认… 还剩 N 分钟」", async () => {
    vi.useFakeTimers();
    try {
      const writeText = vi.fn(async () => {});
      Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
      const root = document.createElement("div");
      const send = vi.fn();
      renderPanel(root, authorizing(), send);
      const code = root.querySelector<HTMLElement>(".conn .auth-code")!;
      expect(code.title).toBe("点一下复制");
      const status = root.querySelector<HTMLElement>(".conn-wait")!;
      expect(status.textContent).toBe("等待确认… 还剩 12 分钟");
      code.click();
      expect(writeText).toHaveBeenCalledWith("B93B-7856");
      expect(send).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(0);
      expect(status.textContent).toBe("已复制");
      await vi.advanceTimersByTimeAsync(1500);
      expect(status.textContent).toBe("等待确认… 还剩 12 分钟");
      // 倒计时那一截还是原来那个节点，tickCountdowns 照样改得到
      tickCountdowns(root, 1000 + 90);
      expect(status.textContent).toBe("等待确认… 还剩 11 分钟");
    } finally {
      vi.useRealTimers();
    }
  });
  it("「在 GitHub 输入这串码」不是标题：和下面「等待确认…」同一种居中小字（.conn-line，稿子 .sub），码才是主角", () => {
    const root = document.createElement("div");
    renderPanel(root, authorizing(), () => {});
    expect(root.querySelector(".conn .conn-title")).toBeNull();
    const lead = root.querySelector<HTMLElement>(".conn .conn-lead")!;
    expect(lead.textContent).toBe("在 GitHub 输入这串码");
    expect(lead.classList.contains("conn-line")).toBe(true);
    expect(lead.nextElementSibling!.classList.contains("conn-code")).toBe(true);
    expect(root.querySelector(".conn-wait")!.classList.contains("conn-line")).toBe(true);
  });

  it("写不进去 → 说一句「没复制上」", async () => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: vi.fn(async () => { throw new Error("x"); }) }, configurable: true });
    const root = document.createElement("div");
    renderPanel(root, authorizing(), () => {});
    root.querySelector<HTMLElement>(".conn .auth-code")!.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(root.querySelector(".conn")!.textContent).toContain("没复制上");
  });
});

describe("设置页属性卡：整行可点、右下角 ✎ / ↻（spec 2026-12-03-kerno-generic-ui §5）", () => {
  beforeEach(() => resetUiState());
  const withAttrs = (scope: Partial<PanelState["scope"]> = {}): PanelState => {
    const s = settingsBase();
    return {
      ...s,
      scope: {
        ...s.scope,
        ...scope,
        attrs: { order: ["@platform", "公司", "题型", "难度", "@lists"], hidden: [], names: {}, values: {}, titles: {} },
      },
    };
  };

  it("属性卡是 #box-attrs，最后一条 .sf-tools 里 ✎ 再 ↻；什么都没选时 ↻ 不能点；没有「重置 / 清空」「编辑 ›」", () => {
    const root = document.createElement("div");
    renderPanel(root, viewFor(withAttrs(), 1000), () => {});
    const box = root.querySelector("#box-attrs")!;
    const tools = box.lastElementChild!;
    expect(tools.className).toBe("row sf-tools");
    expect([...tools.querySelectorAll("button")].map((b) => [b.id, b.getAttribute("aria-label")])).toEqual([
      ["attr-open", "编辑属性"],
      ["clear-scope", "清空属性筛选"],
    ]);
    expect(root.querySelector<HTMLButtonElement>("#clear-scope")!.disabled).toBe(true);
    expect(root.textContent).not.toMatch(/重置|清空(?!属性)|编辑 ›|选择 ›/);
  });

  it("↻ 发 clearScope attrs；✎ 开编辑属性页（本地，不发消息）", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    const view = viewFor(withAttrs({ byAttr: { 难度: ["Hard"] } }), 1000);
    renderPanel(root, view, send);
    root.querySelector<HTMLButtonElement>("#clear-scope")!.click();
    expect(send).toHaveBeenCalledWith({ v: 1, type: "clearScope", attrs: true });
    send.mockClear();
    root.querySelector<HTMLButtonElement>("#attr-open")!.click();
    expect(send).not.toHaveBeenCalled();
    expect(root.querySelector("#scope-overview, #attr-editor, .attr-editor, #attr-list")).not.toBeNull();
  });

  it("行：点空白 / Enter / 空格开选择页；点值的 × 只删那个值；灰着的行不可点、不进 Tab 顺序", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    const state = withAttrs({ tags: ["题型/回溯"], options: { ...settingsBase().scope.options, tags: { values: ["题型", "题型/回溯"], counts: {}, reason: null } } });
    renderPanel(root, viewFor(state, 1000), send);
    const row = (dim: string) => root.querySelector<HTMLElement>(`.sf-row[data-dimension="${dim}"]`)!;
    expect(row("companies").getAttribute("aria-disabled")).toBe("true");
    expect(row("companies").tabIndex).toBe(-1);
    row("companies").click();
    expect(root.querySelector("#scope-picker")).toBeNull();
    row("techniques").querySelector<HTMLButtonElement>(".chip-x")!.click();
    expect(send).toHaveBeenCalledWith({ v: 1, type: "setScope", target: { kind: "tags" }, values: [] });
    expect(root.querySelector("#scope-picker")).toBeNull();
    row("techniques").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(root.querySelector("#scope-picker h3")!.textContent).toBe("选择题型");
  });

  it("选择页开着就切 tab：先发攒着的选择，再切", () => {
    const root = document.createElement("div");
    const send = vi.fn();
    const state = withAttrs({ options: { ...settingsBase().scope.options, tags: { values: ["题型", "题型/回溯"], counts: {}, reason: null } } });
    renderPanel(root, viewFor(state, 1000), send);
    root.querySelector<HTMLElement>('.sf-row[data-dimension="techniques"]')!.click();
    const box = root.querySelector<HTMLInputElement>('#scope-picker input[value="题型/回溯"]')!;
    box.checked = true;
    box.dispatchEvent(new Event("change", { bubbles: true }));
    expect(send).not.toHaveBeenCalled();
    root.querySelectorAll<HTMLButtonElement>(".pnav button")[0]!.click();
    expect(send.mock.calls.map((c) => c[0].type)).toEqual(["setScope", "setTab"]);
    expect(send.mock.calls[0]![0]).toEqual({ v: 1, type: "setScope", target: { kind: "tags" }, values: ["题型/回溯"] });
  });
});
