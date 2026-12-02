// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderPanel, resetUiState } from "../../src/panel/dom.js";
import { browserShareDeps, dailyCard, sharePreview, updateSharePreview, type ShareDeps } from "../../src/panel/shareDaily.js";
import type { PanelView, ShareDailyView } from "../../src/panel/view.js";

const card: ShareDailyView = {
  name: "echo-lc",
  dateLabel: "2026.12.02 · 今天的练习",
  rows: [
    { id: "42", time: "21:43", title: "42. Trapping Rain Water", difficulty: { label: "Hard", cls: "hard" }, result: "Accepted", accepted: true, attempts: "3" },
    { id: "2909", time: "18:11", title: "2909. Minimum Sum of Mountain Triplets II", difficulty: { label: "Med.", cls: "medium" }, result: "Wrong Answer", accepted: false, attempts: "4" },
  ],
  doneText: "今天完成 1 道题",
  splitText: "Easy 0 · Medium 0 · Hard 1",
  fileName: "kerno-2026-12-02.png",
};

const deps = (over: Partial<ShareDeps> = {}): ShareDeps => ({
  loadCss: async () => ":root{}",
  theme: () => "light",
  toPng: async () => new Blob(["png"], { type: "image/png" }),
  download: vi.fn(),
  copy: vi.fn(async () => undefined),
  close: vi.fn(),
  ...over,
});

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("每日清单卡", () => {
  it("卡头：名字和日期；没有名字就只有日期", () => {
    expect(dailyCard(card).querySelector(".daily-card-head b")!.textContent).toBe("echo-lc");
    const anon = dailyCard({ ...card, name: null });
    expect(anon.querySelector(".daily-card-head b")).toBeNull();
    expect(anon.querySelector(".daily-card-head span")!.textContent).toBe("2026.12.02 · 今天的练习");
  });

  it("四列表头，一题一行", () => {
    const c = dailyCard(card);
    expect([...c.querySelectorAll("th")].map((t) => t.textContent)).toEqual(["最近提交", "题目", "最近结果", "提交次数"]);
    const rows = [...c.querySelectorAll("tbody tr")];
    expect(rows.map((r) => [...r.querySelectorAll("td")].map((td) => td.textContent))).toEqual([
      ["21:43", "✓42. Trapping Rain WaterHard", "Accepted", "3"],
      ["18:11", "2909. Minimum Sum of Mountain Triplets IIMed.", "Wrong Answer", "4"],
    ]);
  });

  it("✓ 只在最近一次是 AC 的行上；难度带颜色 class", () => {
    const rows = [...dailyCard(card).querySelectorAll("tbody tr")];
    expect(rows[0]!.querySelector(".daily-check")!.getAttribute("aria-label")).toBe("已通过");
    expect(rows[1]!.querySelector(".daily-check")!.getAttribute("aria-hidden")).toBe("true");
    expect(rows[1]!.querySelector(".difficulty")!.className).toBe("difficulty medium");
  });

  it("卡尾：完成数和按难度分", () => {
    expect([...dailyCard(card).querySelectorAll(".daily-card-foot span")].map((s) => s.textContent)).toEqual([
      "今天完成 1 道题",
      "Easy 0 · Medium 0 · Hard 1",
    ]);
  });
});

describe("预览层", () => {
  it("卡 + 保存 / 复制 / 关闭", () => {
    const o = sharePreview(card, deps());
    expect(o.querySelector(".share-stage .share-daily")).not.toBeNull();
    expect([...o.querySelectorAll(".share-actions button")].map((b) => b.textContent)).toEqual(["保存图片", "复制图片", "关闭"]);
  });

  it("浏览器没有 ClipboardItem（copy 为 null）时不出现复制按钮（§12）", () => {
    const o = sharePreview(card, deps({ copy: null }));
    expect([...o.querySelectorAll(".share-actions button")].map((b) => b.textContent)).toEqual(["保存图片", "关闭"]);
  });

  it("保存：用当前主题和 CSS 出图，按卡的文件名下载", async () => {
    const d = deps({ theme: () => "dark" });
    const toPng = vi.spyOn(d, "toPng");
    const o = sharePreview(card, d);
    (o.querySelector(".share-actions .primary") as HTMLButtonElement).click();
    await flush();
    expect(toPng).toHaveBeenCalledWith(o.querySelector(".share-daily"), { css: ":root{}", theme: "dark" });
    expect(d.download).toHaveBeenCalledWith(expect.any(Blob), "kerno-2026-12-02.png");
  });

  it("出图时两个按钮都禁用、写「生成中…」，完了恢复", async () => {
    let finish!: (b: Blob) => void;
    const o = sharePreview(card, deps({ toPng: () => new Promise<Blob>((r) => (finish = r)) }));
    const [save, copy] = [...o.querySelectorAll<HTMLButtonElement>(".share-actions button")];
    save!.click();
    await flush();
    expect(save!.disabled && copy!.disabled).toBe(true);
    expect(save!.textContent).toBe("生成中…");
    finish(new Blob());
    await flush();
    expect(save!.disabled || copy!.disabled).toBe(false);
    expect(save!.textContent).toBe("保存图片");
  });

  it("复制把 Promise 交给 deps.copy（保住点击的用户手势）", async () => {
    const copy = vi.fn(async (_p: Promise<Blob>) => undefined);
    const o = sharePreview(card, deps({ copy }));
    (o.querySelectorAll<HTMLButtonElement>(".share-actions button")[1]!).click();
    expect(copy).toHaveBeenCalledTimes(1);
    expect(copy.mock.calls[0]![0]).toBeInstanceOf(Promise);
    await flush();
    await flush();
    expect(o.querySelector(".share-msg")!.textContent).toBe("已复制");
  });

  it("预览缩放按去掉 padding 的可用宽度算", () => {
    const o = sharePreview(card, deps());
    const stage = o.querySelector<HTMLElement>(".share-stage")!;
    Object.defineProperty(stage, "clientWidth", { value: 374, configurable: true });
    stage.style.padding = "12px";
    updateSharePreview(o, card);
    expect((stage.firstElementChild as HTMLElement).style.zoom).toBe(String(350 / 700));
  });

  it("复制失败：说一句，不弹窗", async () => {
    const o = sharePreview(card, deps({ copy: async () => Promise.reject(new Error("not focused")) }));
    (o.querySelectorAll<HTMLButtonElement>(".share-actions button")[1]!).click();
    await flush();
    await flush();
    expect(o.querySelector(".share-msg")!.textContent).toBe("没复制成，用保存吧");
  });

  it("关闭按钮和 Esc 都调 close", () => {
    const d = deps();
    const o = sharePreview(card, d);
    document.body.append(o);
    (o.querySelectorAll<HTMLButtonElement>(".share-actions button")[2]!).click();
    expect(d.close).toHaveBeenCalledTimes(1);

    const d2 = deps();
    const o2 = sharePreview(card, d2);
    document.body.append(o2);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(d2.close).toHaveBeenCalledTimes(1);
    o.remove();
    o2.remove();
  });

  it("update：换卡的内容，按钮节点原地不动", () => {
    const o = sharePreview(card, deps());
    const save = o.querySelector(".share-actions .primary");
    updateSharePreview(o, { ...card, rows: card.rows.slice(0, 1) });
    expect(o.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(o.querySelector(".share-actions .primary")).toBe(save);
  });
});

it("源码审计：shareDaily.ts 里不出现 innerHTML / outerHTML / insertAdjacentHTML", () => {
  const src = readFileSync("src/panel/shareDaily.ts", "utf8").replace(
    /\/\*[\s\S]*?\*\/|\/\/.*$/gm,
    "",
  );
  expect(src).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML/);
});

describe("预览层的生命周期与 CSS 读取", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("预览被别的路径拿掉后，Esc 不再调 close", () => {
    const d = deps();
    const o = sharePreview(card, d);
    document.body.append(o);
    o.remove();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(d.close).not.toHaveBeenCalled();
  });

  it("CSS 读失败不缓存：下一次重新读，成功才缓存", async () => {
    vi.stubGlobal("chrome", { runtime: { getURL: (p: string) => p } });
    const f = vi
      .fn()
      .mockRejectedValueOnce(new Error("net"))
      .mockResolvedValueOnce({ ok: true, text: async () => "css" });
    vi.stubGlobal("fetch", f);
    const { loadCss } = browserShareDeps(() => undefined);
    await expect(loadCss()).rejects.toThrow();
    await expect(loadCss()).resolves.toBe("css");
    await expect(loadCss()).resolves.toBe("css");
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("CSS 读到非 2xx：当失败处理", async () => {
    vi.stubGlobal("chrome", { runtime: { getURL: (p: string) => p } });
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 404, text: async () => "css" })));
    await expect(browserShareDeps(() => undefined).loadCss()).rejects.toThrow();
  });
});

describe("dom 接线：「今天」的 ··· → 分享 → 预览", () => {
  beforeEach(() => resetUiState());

  const todayView = (over: Partial<PanelView> = {}): PanelView => ({
    tab: "today",
    appearance: "system",
    rows: [],
    empty: null,
    notes: [],
    settings: null,
    recap: null,
    recapEditor: null,
    todayMenu: [{ label: "分享", action: "shareDaily", disabled: false, note: null }],
    shareDaily: card,
    ...over,
  });

  const mount = (v: PanelView) => {
    const root = document.createElement("div");
    document.body.append(root);
    renderPanel(root, v, () => undefined);
    return root;
  };
  const openMenuAndShare = (root: HTMLElement) => {
    (root.querySelector(".pbar .recap-menu") as HTMLButtonElement).click();
    (root.querySelector('.recap-actions button[data-action="shareDaily"]') as HTMLButtonElement).click();
  };

  it("「今天」标题栏右边是 ···，里面一项「分享」", () => {
    const root = mount(todayView());
    const items = [...root.querySelectorAll(".pbar .recap-actions button")];
    expect(items.map((b) => b.textContent)).toEqual(["分享"]);
    root.remove();
  });

  it("禁用时带原因，点了不开预览", () => {
    const root = mount(
      todayView({ todayMenu: [{ label: "分享", action: "shareDaily", disabled: true, note: "今天还没有提交" }], shareDaily: null }),
    );
    const b = root.querySelector('.recap-actions button[data-action="shareDaily"]') as HTMLButtonElement;
    expect(b.disabled).toBe(true);
    expect(b.title).toBe("今天还没有提交");
    b.click();
    expect(root.querySelector(".share-overlay")).toBeNull();
    root.remove();
  });

  it("点「分享」开预览；关闭后预览消失", () => {
    const root = mount(todayView());
    openMenuAndShare(root);
    expect(root.querySelector(".share-overlay .share-daily")).not.toBeNull();
    (root.querySelector(".share-actions button:last-of-type") as HTMLButtonElement).click();
    expect(root.querySelector(".share-overlay")).toBeNull();
    root.remove();
  });

  it("预览开着时新状态进来：卡跟着变，预览不关", () => {
    const root = mount(todayView());
    openMenuAndShare(root);
    const overlay = root.querySelector(".share-overlay");
    renderPanel(root, todayView({ shareDaily: { ...card, rows: card.rows.slice(0, 1) } }), () => undefined);
    expect(root.querySelector(".share-overlay")).toBe(overlay);
    expect(root.querySelectorAll(".share-overlay tbody tr")).toHaveLength(1);
    root.remove();
  });

  it("切到别的 tab（shareDaily 变 null）预览就关，回来不会自己再开", () => {
    const root = mount(todayView());
    openMenuAndShare(root);
    renderPanel(root, todayView({ tab: "settings", todayMenu: null, shareDaily: null }), () => undefined);
    expect(root.querySelector(".share-overlay")).toBeNull();
    renderPanel(root, todayView(), () => undefined);
    expect(root.querySelector(".share-overlay")).toBeNull();
    root.remove();
  });
});
