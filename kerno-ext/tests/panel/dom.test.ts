// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { renderPanel } from "../../src/panel/dom.js";
import type { PanelView } from "../../src/panel/view.js";

const view: PanelView = {
  tab: "today",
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
  notes: [{ text: "已同步到 GitHub · 刚刚", bad: false, action: null }],
  settings: null,
};

describe("renderPanel", () => {
  it("三个 tab 都在，当前那个有 aria-current", () => {
    const root = document.createElement("div");
    renderPanel(root, view, () => {});
    const tabs = [...root.querySelectorAll(".pnav button")].map((b) => b.textContent);
    expect(tabs).toEqual(["今天", "本题", "设置"]);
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
      { ...view, notes: [{ text: "同步失败", bad: true, action: { label: "重试", type: "retry" } }] },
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

  it("设置页：四张卡逐行渲染，禁用的行带原因，底部有汇总", () => {
    const root = document.createElement("div");
    renderPanel(
      root,
      {
        ...view,
        tab: "settings",
        rows: [],
        settings: {
          first: "rules",
          summary: "今日队列还没做出来（要等今日队列那一片做出来）",
          connectionNote: null,
          appearance: "system",
          cards: [
            {
              rows: [
                {
                  kind: "seg",
                  title: "复习方式",
                  disabled: false,
                  note: "轮次复习要等今日队列那一片做出来",
                  current: "interval",
                  action: "setMethod",
                  options: [
                    { value: "interval", label: "阶梯复习", disabled: false },
                    { value: "round", label: "轮次复习", disabled: true },
                  ],
                },
                {
                  kind: "tags",
                  title: "公司",
                  disabled: true,
                  note: "复习范围要等队列能用了才有意义",
                  tags: [],
                  label: "选择 ›",
                },
              ],
            },
            {
              rows: [
                { kind: "text", title: "GitHub 仓库", disabled: false, note: null, value: "echo-xiao / kerno-data", dot: null },
              ],
            },
          ],
        },
      },
      () => {},
    );

    const rows = [...root.querySelectorAll(".row")];
    expect(rows).toHaveLength(3);

    const round = [...root.querySelectorAll(".seg button")].find((b) => b.textContent === "轮次复习")!;
    expect((round as HTMLButtonElement).disabled).toBe(true);

    const company = rows.find((r) => r.textContent?.startsWith("公司"))!;
    expect(company.classList.contains("off")).toBe(true);
    // 禁用必须说得出原因 —— 悬停看得到
    expect(company.getAttribute("title")).toContain("队列");

    expect(root.querySelector(".summary")!.textContent).toContain("队列");
    expect(root.textContent).toContain("echo-xiao / kerno-data");
  });
});
