// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderPanel, resetUiState } from "../../src/panel/dom.js";
import { parseMarkdown } from "../../src/content/markdown.js";
import { cardIdFor } from "../../src/domain/paths.js";
import {
  browserShareDeps,
  dailyCard,
  recapShareCard,
  sharePreview,
  updateSharePreview,
  type ShareDeps,
} from "../../src/panel/share.js";
import { recapFor, type PanelView, type ShareDailyView, type ShareRecapView } from "../../src/panel/view.js";

const card: ShareDailyView = {
  name: "echo-lc",
  dateLabel: "2026.12.02 · 今天完成",
  rows: [
    { id: "lc-0042-x", title: "42. Trapping Rain Water", difficulty: { label: "Hard", cls: "hard" }, source: null, lc: true },
    { id: "n-web", title: "如何理解动态规划中的「状态」？", difficulty: null, source: "zhihu.com", lc: false },
    { id: "n-note", title: "间隔重复", difficulty: null, source: "笔记", lc: false },
  ],
  doneText: "今天完成 3 条",
  splitText: "Easy 0 · Medium 0 · Hard 1",
  fileName: "kerno-2026-12-02.png",
};

const daily = { label: "分享今天完成", fileName: card.fileName };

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
    expect(anon.querySelector(".daily-card-head span")!.textContent).toBe("2026.12.02 · 今天完成");
  });

  it("行和「今天」队列行同一套：旗标 ✓、标题、下面一小行（有难度画难度格，没有写来源标签）；斑马纹用 .alt", () => {
    const c = dailyCard(card);
    expect(c.getAttribute("aria-label")).toBe("今天完成分享卡");
    expect(c.querySelector("table, thead")).toBeNull();
    const rows = [...c.querySelectorAll(".q")];
    expect(rows.map((r) => [r.querySelector(".flag")!.textContent, r.querySelector(".qmain > b")!.textContent, r.querySelector(".qsub")!.textContent])).toEqual([
      ["✓", "42. Trapping Rain Water", "Hard"],
      ["✓", "如何理解动态规划中的「状态」？", "zhihu.com"],
      ["✓", "间隔重复", "笔记"],
    ]);
    expect(rows.map((r) => r.classList.contains("alt"))).toEqual([false, true, false]);
    expect(rows.every((r) => r.classList.contains("ok"))).toBe(true);
    expect(rows[0]!.querySelector(".difficulty")!.className).toBe("difficulty hard");
    expect(rows[1]!.querySelector(".qsub em")!.className).toBe("qattr");
    expect(rows.map((r) => r.querySelector(".flag")!.getAttribute("aria-label"))).toEqual(["已通过", "已完成", "已完成"]);
  });

  it("行不是链接 —— 图片里点不了", () => {
    expect(dailyCard(card).querySelector("a")).toBeNull();
  });

  it("卡尾：完成数和按难度分", () => {
    expect([...dailyCard(card).querySelectorAll(".daily-card-foot span")].map((s) => s.textContent)).toEqual([
      "今天完成 3 条",
      "Easy 0 · Medium 0 · Hard 1",
    ]);
    // 全没有难度：右边不写
    expect([...dailyCard({ ...card, splitText: null }).querySelectorAll(".daily-card-foot span")].map((s) => s.textContent)).toEqual(["今天完成 3 条"]);
  });
});

describe("预览层", () => {
  it("卡 + 保存 / 复制 / 关闭", () => {
    const o = sharePreview(dailyCard(card), daily, deps());
    expect(o.querySelector(".share-stage .share-daily")).not.toBeNull();
    expect([...o.querySelectorAll(".share-actions button")].map((b) => b.textContent)).toEqual(["保存图片", "复制图片", "关闭"]);
  });

  it("浏览器没有 ClipboardItem（copy 为 null）时不出现复制按钮（§12）", () => {
    const o = sharePreview(dailyCard(card), daily, deps({ copy: null }));
    expect([...o.querySelectorAll(".share-actions button")].map((b) => b.textContent)).toEqual(["保存图片", "关闭"]);
  });

  it("保存：用当前主题和 CSS 出图，按卡的文件名下载", async () => {
    const d = deps({ theme: () => "dark" });
    const toPng = vi.spyOn(d, "toPng");
    const o = sharePreview(dailyCard(card), daily, d);
    (o.querySelector(".share-actions .primary") as HTMLButtonElement).click();
    await flush();
    expect(toPng).toHaveBeenCalledWith(o.querySelector(".share-daily"), { css: ":root{}", theme: "dark" });
    expect(d.download).toHaveBeenCalledWith(expect.any(Blob), "kerno-2026-12-02.png");
  });

  it("出图时两个按钮都禁用、写「生成中…」，完了恢复", async () => {
    let finish!: (b: Blob) => void;
    const o = sharePreview(dailyCard(card), daily, deps({ toPng: () => new Promise<Blob>((r) => (finish = r)) }));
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
    const o = sharePreview(dailyCard(card), daily, deps({ copy }));
    (o.querySelectorAll<HTMLButtonElement>(".share-actions button")[1]!).click();
    expect(copy).toHaveBeenCalledTimes(1);
    expect(copy.mock.calls[0]![0]).toBeInstanceOf(Promise);
    await flush();
    await flush();
    expect(o.querySelector(".share-msg")!.textContent).toBe("已复制");
  });

  it("预览缩放按去掉 padding 的可用宽度算", () => {
    const o = sharePreview(dailyCard(card), daily, deps());
    const stage = o.querySelector<HTMLElement>(".share-stage")!;
    Object.defineProperty(stage, "clientWidth", { value: 324, configurable: true });
    stage.style.padding = "12px";
    updateSharePreview(o, dailyCard(card), card.fileName);
    expect((stage.firstElementChild as HTMLElement).style.zoom).toBe(String(300 / 330));
  });

  it("复制失败：说一句，不弹窗", async () => {
    const o = sharePreview(dailyCard(card), daily, deps({ copy: async () => Promise.reject(new Error("not focused")) }));
    (o.querySelectorAll<HTMLButtonElement>(".share-actions button")[1]!).click();
    await flush();
    await flush();
    expect(o.querySelector(".share-msg")!.textContent).toBe("没复制成，用保存吧");
  });

  it("关闭按钮和 Esc 都调 close", () => {
    const d = deps();
    const o = sharePreview(dailyCard(card), daily, d);
    document.body.append(o);
    (o.querySelectorAll<HTMLButtonElement>(".share-actions button")[2]!).click();
    expect(d.close).toHaveBeenCalledTimes(1);

    const d2 = deps();
    const o2 = sharePreview(dailyCard(card), daily, d2);
    document.body.append(o2);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(d2.close).toHaveBeenCalledTimes(1);
    o.remove();
    o2.remove();
  });

  it("update：换卡的内容，按钮节点原地不动", () => {
    const o = sharePreview(dailyCard(card), daily, deps());
    const save = o.querySelector(".share-actions .primary");
    updateSharePreview(o, dailyCard({ ...card, rows: card.rows.slice(0, 1) }), card.fileName);
    expect(o.querySelectorAll(".share-daily .q")).toHaveLength(1);
    expect(o.querySelector(".share-actions .primary")).toBe(save);
  });
});

it("源码审计：share.ts 里不出现 innerHTML / outerHTML / insertAdjacentHTML", () => {
  const src = readFileSync("src/panel/share.ts", "utf8").replace(
    /\/\*[\s\S]*?\*\/|\/\/.*$/gm,
    "",
  );
  expect(src).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML/);
});

describe("预览层的生命周期与 CSS 读取", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("预览被别的路径拿掉后，Esc 不再调 close", () => {
    const d = deps();
    const o = sharePreview(dailyCard(card), daily, d);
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
    expect(root.querySelectorAll(".share-overlay .share-daily .q")).toHaveLength(1);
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

const blocks = parseMarkdown("# 22. 括号生成 · 复盘\n\n难点在于==条件==");
const recapCard: ShareRecapView = {
  heading: blocks[0]!,
  blocks: blocks.slice(1),
  images: {},
  name: "echo-lc",
  chip: "LeetCode",
  difficulty: { label: "Med.", cls: "medium" },
  url: "https://leetcode.com/problems/generate-parentheses/",
  fileName: "kerno-22-generate-parentheses.png",
};

describe("单题题解卡（spec 2026-12-02 share-recap）", () => {
  it("就是题解卡：chip、标题、正文；没有 1天/3天/7天", () => {
    const c = recapShareCard(recapCard, () => undefined);
    expect(c.classList.contains("share-recap")).toBe(true);
    expect(c.querySelector(".recap .recap-head .chip")!.textContent).toBe("LeetCode");
    expect(c.querySelector(".recap > h1, .recap > h2, .recap > h3")!.textContent).toBe("22. 括号生成 · 复盘");
    expect(c.querySelector(".recap-body")!.textContent).toContain("难点在于");
    expect(c.querySelector(".nextup, .pill")).toBeNull();
  });

  it("页脚：用户名 + 难度 + Kerno 标；缺哪样就不写哪样", () => {
    const c = recapShareCard(recapCard, () => undefined);
    expect(c.querySelector(".share-foot b")!.textContent).toBe("echo-lc");
    expect(c.querySelector(".share-foot .difficulty")!.className).toBe("difficulty medium");
    expect(c.querySelector(".share-foot .share-mark")).not.toBeNull();
    const bare = recapShareCard({ ...recapCard, name: null, difficulty: null }, () => undefined);
    expect(bare.querySelector(".share-foot b")).toBeNull();
    expect(bare.querySelector(".share-foot .difficulty")).toBeNull();
  });

  it("点卡片、或聚焦后回车：打开题目页", () => {
    const open = vi.fn();
    const c = recapShareCard(recapCard, open);
    c.click();
    c.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(open).toHaveBeenCalledTimes(2);
    expect(open).toHaveBeenCalledWith(recapCard.url);
    expect(c.getAttribute("role")).toBe("link");
    expect(c.tabIndex).toBe(0);
  });

  it("芯片写来源标签，不写死 LeetCode（spec 2026-12-03-kerno-generic-ui §6）", () => {
    const c = recapShareCard({ ...recapCard, chip: "zhihu.com" }, () => undefined);
    expect(c.querySelector(".recap-head .chip")!.textContent).toBe("zhihu.com");
  });

  it("没有链接（笔记卡）：卡不是链接，点了也不开", () => {
    const open = vi.fn();
    const c = recapShareCard({ ...recapCard, url: null }, open);
    c.click();
    c.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(open).not.toHaveBeenCalled();
    expect(c.getAttribute("role")).toBeNull();
    expect(c.hasAttribute("tabindex")).toBe(false);
  });

  it("预览导出的是题解卡本身，文件名跟着卡", async () => {
    const d = deps();
    const c = recapShareCard(recapCard, () => undefined);
    const o = sharePreview(c, { label: "分享这道题的题解", fileName: recapCard.fileName }, d);
    (o.querySelector(".share-actions .primary") as HTMLButtonElement).click();
    await flush();
    expect(d.download).toHaveBeenCalledWith(expect.any(Blob), "kerno-22-generate-parentheses.png");
    expect(o.getAttribute("aria-label")).toBe("分享这道题的题解");
  });
});

describe("dom 接线：「本题」的 ··· → 分享 → 预览", () => {
  beforeEach(() => resetUiState());

  const problemView = (): PanelView => ({
    tab: "problem",
    appearance: "system",
    rows: [],
    empty: null,
    notes: [],
    settings: null,
    recap: recapFor({
      cardId: cardIdFor(22, "generate-parentheses"),
      url: "https://leetcode.com/problems/generate-parentheses/",
      shareName: "22-generate-parentheses",
      title: "22. 括号生成",
      difficulty: "Medium",
      blocks,
      images: {},
      source: "x",
      empty: null,
      dueAt: null,
      nextupDays: [1, 3, 7],
      nextupCurrent: 3,
    }),
    recapEditor: null,
    shareRecap: recapCard,
  });

  it("点「分享」开出题解卡预览；切到「今天」就没了", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const v = problemView();
    renderPanel(root, v, () => undefined);
    (root.querySelector(".pbar .recap-menu") as HTMLButtonElement).click();
    (root.querySelector('.recap-actions button[data-action="shareRecap"]') as HTMLButtonElement).click();
    expect(root.querySelector(".share-overlay .share-recap")).not.toBeNull();
    renderPanel(root, { ...v, tab: "today", recap: null, shareRecap: null, todayMenu: [], shareDaily: card }, () => undefined);
    expect(root.querySelector(".share-overlay")).toBeNull();
    root.remove();
  });
});
