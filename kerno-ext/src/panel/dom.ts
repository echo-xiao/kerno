import { countChars, extForMime } from "./editor.js";
import { DIFFICULTY_ATTR } from "../domain/attrNames.js";
import { t } from "../i18n/index.js";
import { platformLabel } from "../practice/platformLabel.js";
import { pickImportFiles } from "../content/importRecaps.js";
import { browserLabel, feedbackUrl, feedbackWritten, FEEDBACK_REPO, feedbackTemplate } from "./feedback.js";
import {
  attrNameOf,
  difficultyOf,
  importResultText,
  importPrompt,
  listPrompt,
  installUrl,
  minutesLeft,
  NEW_REPO_URL,
  FORMAT_URL,
  REPO_LOCAL_DEFAULT,
  repoCard,
  roundPreviewText,
  type RepoLocal,
} from "./view.js";
import type {
  ConnectionAction,
  ConnectionCardView,
  MenuAction,
  MenuItemView,
  NewCardView,
  PanelView,
  RecapEditorView,
  ToolMark,
  RecapView,
  RowView,
  ScopeListRef,
  ScopeView,
  SettingRow,
  SettingsView,
  Tab,
} from "./view.js";
import { paintTags, renderBlocks, SAFE_HREF } from "./markdownDom.js";
import { stepStates, toggleStep } from "../practice/ladder.js";
import { domToMarkdown } from "./domToMarkdown.js";
import {
  blockAtCaret,
  clearBlock,
  codeButton,
  enterInCode,
  filterSlash,
  parseFence,
  parseSlash,
  startHighlight,
  toCodeBlock,
  type SlashCommand,
} from "./slashCommands.js";
import { parseMarkdown } from "../content/markdown.js";
import { DETACH, reconcile, type Block } from "./reconcile.js";
import { renderAttrEditor, resetAttrEditor } from "./attrEditor.js";
import { attrChip, resetAttrPop } from "./attrPop.js";
import { browserShareDeps, dailyCard, recapShareCard, sharePreview, updateSharePreview } from "./share.js";

/**
 * 发一条消息给后台。面板的 send（main.ts）回后台的回应（Promise）；多数调用方不看它。
 * 要看的（建卡：建成了才撤等着的草稿）拿到 undefined 就当送达了（测试里的 send 不回东西）
 */
export type Send = (msg: Record<string, unknown>) => unknown;

/**
 * 后台回的是「被拒」（{ ok: false, reason }），或路由抛了错（{ error }，index.ts onMessage 的 catch）——
 * 两样都是没建成：等着的那半秒字得照落（fix round 2）
 */
const refusedReply = (res: unknown): boolean =>
  res !== null && typeof res === "object" && ((res as { ok?: unknown }).ok === false || "error" in res);

const tabs = (): Array<{ id: Tab; label: string }> => [
  { id: "today", label: t("tab.today") },
  { id: "problem", label: t("tab.problem") },
  { id: "settings", label: t("tab.settings") },
];

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function nav(view: PanelView, send: Send): HTMLElement {
  const n = el("nav", "pnav");
  for (const tb of tabs()) {
    const b = el("button", undefined, tb.label);
    // 点 tab 不在本地切 —— 该显示哪个 tab 由后台算（它要看当前标签页）。
    if (tb.id === view.tab) b.setAttribute("aria-current", "true");
    b.addEventListener("click", () => {
      // 点 tab = 离开反馈 / 搜索
      ui.feedbackOpen = false;
      ui.searchOpen = false;
      ui.search = { q: "", results: null };
      // 选择页开着就切走 = 关页：攒着的选择先发
      flushPicker();
      send({ v: 1, type: "setTab", tab: tb.id });
    });
    n.append(b);
  }
  return n;
}

/**
 * 标题栏的三个槽。右槽按 tab 变：「本题」那一屏放 ··· 菜单（稿子 02 屏就在这个
 * 位置），「今天」放它自己的 `···`（只有「分享」一项），「设置」留位不留按钮 —— 位置是固定的，否则切 tab 时导航会跳。
 *
 * **右槽是这一层唯一有瞬时状态的块**：菜单开没开是 `menu.hidden`，只在 DOM 里。
 * `menu:<cardId>` 和 `slot` 是两个不同的 key，这是故意的 —— 从题目页切走时
 * key 变了，老那棵连同它开着的菜单一起被清掉，正是想要的。
 */
function barBlocks(view: PanelView, send: Send): Block[] {
  // 引导整屏：没有顶栏（2026-12-02 用户：K 和卡里的 logo 重复，删掉；CSS 把空的 .pbar 藏起来）
  if (view.onboarding) return [];
  const recap = view.recap;
  const today = view.todayMenu ?? null;
  const slot: Block = recap
    ? {
        key: `menu:${recap.cardId}`,
        build: () => actionMenu(recap.menu, recapHandlers(recap, send)),
        update: (node) => updateActionMenu(node, recap.menu, recapHandlers(recap, send)),
      }
    : today
      ? {
          // 和题解菜单不同的 key：从「今天」切到「本题」时老那棵连同开着的菜单一起清掉
          key: "menu:today",
          build: () => actionMenu(today, todayHandlers(send)),
          update: (node) => updateActionMenu(node, today, todayHandlers(send)),
        }
      : { key: "slot", build: () => el("span", "pslot") };
  // 搜索开着：整条标题栏就是搜索框（用户 2026-12-02 选的 A 方案）。
  // 只在「今天」—— 点放大镜时在别的 tab 会先切过来。
  if (ui.searchOpen && view.search) {
    return [{ key: "barsearch", build: () => barSearch(send), update: (n) => syncSearchBox(n) }];
  }
  return [
    // 原来的「K」去掉了：Chrome 侧栏自己的标题栏已经写着 Kerno 和图标
    { key: "mag", build: () => magButton(view, send) },
    { key: "nav", build: () => nav(view, send) },
    slot,
  ];
}

const MAG_SVG =
  '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.6"/><path d="M10.4 10.4 14 14"/></svg>';

/** 放大镜：点开把标题栏换成搜索框。不在「今天」就先切过去（搜到的题是加到今天的） */
function magButton(view: PanelView, send: Send): HTMLElement {
  const b = el("button", "mag");
  b.type = "button";
  b.innerHTML = MAG_SVG;
  b.setAttribute("aria-label", t("search.mag"));
  b.title = t("search.mag");
  b.addEventListener("click", () => {
    ui.searchOpen = true;
    ui.feedbackOpen = false;
    flushPicker();
    if (view.tab !== "today") send({ v: 1, type: "setTab", tab: "today" });
    else repaintLatest();
  });
  return b;
}

/**
 * 打开反馈卡。入口在 Chrome 自己的界面上：工具栏 Kerno 图标右键 →「反馈…」
 * （用户 2026-12-02 定，不在我们的标题栏上占位）。后台开侧栏，面板调这里。
 */
export function openFeedback(): void {
  ui.feedbackOpen = true;
  ui.searchOpen = false;
  repaintLatest();
}

/**
 * **build 自己就走 reconcile**，这不是绕路。
 *
 * 手搓 append 的话孩子身上没有 `data-key`，下一次重画走 `update` →
 * 对一棵没有 key 的树跑 reconcile → 什么都对不上 → 三个孩子全重建 →
 * 菜单又被关掉。build 和 update 共用一条路，这个坑从结构上就不存在。
 */
function bar(view: PanelView, send: Send): HTMLElement {
  const pbar = el("div", "pbar");
  reconcile(pbar, barBlocks(view, send));
  return pbar;
}

function list(view: PanelView, send: Send): HTMLElement {
  const wrap = el("div", "qlist");
  for (const r of view.rows) {
    const a = el("a", `q ${r.cls}${r.alt ? " alt" : ""}`.trim());
    // 有网页的行（LeetCode、网页卡）新标签页打开；笔记行没有网页（稿子 1986 href="#card-note"、
    // 不带 target）—— 点了让后台在笔记页显示这张卡，面板跟着回来的状态切 tab（spec 2026-12-03-kerno-generic-ui §2）
    if (r.href !== null) {
      a.href = r.href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
    } else {
      a.href = "#";
    }
    // 从今天的队列点开：记下是哪天的计划（§7.2 跨午夜的 origin）。
    // 有网页的行不拦默认行为 —— 照常在新标签页打开，这一条只是顺带告诉后台。
    const opened = r.opened;
    const show = r.show;
    if (opened || show) {
      a.addEventListener("click", (e) => {
        if (opened) send({ v: 1, type: "openedFromQueue", cardId: opened.cardId, date: opened.date });
        if (show) {
          e.preventDefault();
          send({ v: 1, type: "showCard", cardId: show });
        }
      });
    }
    a.append(el("span", "flag", r.flag));

    const main = el("div", "qmain");
    main.append(el("b", undefined, r.title));

    const sub = el("span", "qsub");
    if (r.difficulty) {
      const em = el("em", `difficulty ${r.difficulty.cls}`, r.difficulty.label);
      if (r.difficulty.title) em.title = r.difficulty.title;
      sub.append(em);
    }
    // 属性显示位（··· › 属性）：多个值并排，放不下截断，悬停看全（稿子 .qattr）
    if (r.attr) {
      const at = el("em", "qattr", r.attr);
      at.title = r.attr;
      sub.append(at);
    }
    // 间隔点只在两边都有东西时才出现 —— 否则行尾会留一个孤立的「·」。空难度格子不算有东西
    if ((r.difficulty?.label || r.attr) && r.due) sub.append(document.createTextNode(" · "));
    if (r.due) sub.append(el("span", "due", r.due));
    main.append(sub);

    a.append(main);

    // 没做完的行：悬停时右边出一个 ×，从今天移出（用户 2026-12-02）。
    // 在 <a> 里面，所以要拦住默认行为 —— 点 × 不该顺带打开题目
    if (r.drag != null && view.search) {
      const pid = r.drag;
      const rm = el("button", "rm", "×");
      rm.type = "button";
      rm.title = t("today.remove");
      rm.setAttribute("aria-label", t("today.removeRow", { title: r.title }));
      rm.draggable = false;
      rm.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        send({ v: 1, type: "removeFromToday", cardId: pid });
      });
      a.append(rm);
    }
    if (r.drag != null) makeDraggable(a, r.drag, view.rows, send);
    // 已完成的行：链接默认是能拖的（拖出去一个 URL），在这个能拖拽排序的列表里
    // 看着像能排却排不了 —— 关掉
    else if (r.drag === null) a.draggable = false;
    wrap.append(a);
  }
  return wrap;
}

/**
 * 「今天」里没做完的行可以拖（spec 今天搜索加题：只管今天）。
 *
 * 落点只认同样能拖的行；放在目标行的上半 = 插到它前面，下半 = 插到它后面。
 * 发出去的是**没做完的全部题号**的新顺序 —— 后台对着自己手上的计划排，
 * 拖的那一下刚好被抵扣掉的项它自己会处理（todayEdit.reorderPlan）。
 */
let dragging: string | null = null;

function makeDraggable(a: HTMLElement, id: string, rows: readonly RowView[], send: Send): void {
  a.draggable = true;
  a.dataset.drag = String(id);
  const clear = (): void => {
    for (const n of a.parentElement?.querySelectorAll(".drop-before, .drop-after") ?? []) {
      n.classList.remove("drop-before", "drop-after");
    }
  };
  const before = (e: MouseEvent): boolean => {
    const box = a.getBoundingClientRect();
    return e.clientY < box.top + box.height / 2;
  };
  a.addEventListener("dragstart", (e) => {
    dragging = id;
    const dt = (e as DragEvent).dataTransfer;
    if (dt) {
      dt.effectAllowed = "move";
      dt.setData("text/plain", String(id));
    }
    a.classList.add("dragging");
  });
  a.addEventListener("dragend", () => {
    dragging = null;
    a.classList.remove("dragging");
    clear();
  });
  a.addEventListener("dragover", (e) => {
    if (dragging === null || dragging === id) return;
    e.preventDefault(); // 不拦就不是合法落点，drop 不会来
    clear();
    a.classList.add(before(e as MouseEvent) ? "drop-before" : "drop-after");
  });
  a.addEventListener("dragleave", () => a.classList.remove("drop-before", "drop-after"));
  a.addEventListener("drop", (e) => {
    e.preventDefault();
    const from = dragging;
    dragging = null;
    clear();
    if (from === null || from === id) return;
    const order = rows.flatMap((r) => (r.drag != null && r.drag !== from ? [r.drag] : []));
    const at = order.indexOf(id) + (before(e as MouseEvent) ? 0 : 1);
    order.splice(at, 0, from);
    send({ v: 1, type: "reorderToday", cardIds: order });
  });
}

function notes(view: PanelView, send: Send): HTMLElement[] {
  return view.notes.map((n) => {
    const p = el("p", `note${n.bad ? " bad" : ""}`);
    p.append(el("span", undefined, n.text));
    for (const a of n.actions) {
      const b = el("button", "link", a.label);
      b.addEventListener("click", () => send({ ...a.payload, v: 1, type: a.type }));
      p.append(b);
    }
    return p;
  });
}

/** 行名 + 说明（spec any-content §9）：悬停或键盘聚焦行名才出，CSS 画（.has-tip::after） */
function ttlWithTip(title: string, tip: string | undefined): HTMLElement {
  const t = el("span", "ttl", title);
  if (tip) {
    t.classList.add("has-tip");
    t.tabIndex = 0;
    t.dataset.tip = tip;
  }
  return t;
}

function rowShell(r: { title: string; disabled: boolean; note: string | null; sub?: string; tip?: string }): HTMLElement {
  const el_ = el("div", `row${r.disabled ? " off" : ""}`);
  if (r.sub) {
    const t = el("span", "ttl ttl-sub");
    t.append(el("span", undefined, r.title), el("small", undefined, r.sub));
    el_.append(t);
  } else {
    el_.append(ttlWithTip(r.title, r.tip));
  }
  // 禁用的行必须说得出原因。悬停能看到，不占那 330px 的宽。
  if (r.note) el_.title = r.note;
  return el_;
}

function control(r: SettingRow, send: Send): HTMLElement {
  switch (r.kind) {
    case "switch": {
      const b = el("button", "kswitch");
      b.type = "button";
      b.setAttribute("role", "switch");
      b.setAttribute("aria-checked", String(r.on));
      b.setAttribute("aria-label", r.title);
      b.append(el("i"));
      b.disabled = r.disabled;
      if (!r.disabled) b.addEventListener("click", () => send({ v: 1, type: r.action, value: !r.on }));
      return b;
    }
    case "seg": {
      const seg = el("div", "seg");
      // 「复习方式」点了还没应用时，按下态跟着草稿走（和梯子同一个规矩）
      const shown = r.action === "pickMethod" ? (ui.methodDraft ?? r.current) : r.current;
      for (const o of r.options) {
        const b = el("button", undefined, o.label);
        b.setAttribute("aria-pressed", String(o.value === shown));
        b.disabled = r.disabled || o.disabled;
        // 没有 action 的行（语言 / 外观）不绑 —— 它们禁用着，也没有消息可发
        const act = r.action;
        if (!b.disabled && act) b.addEventListener("click", () => send({ v: 1, type: act, value: o.value }));
        seg.append(b);
      }
      return seg;
    }
    case "num": {
      const wrap = el("span", "val");
      const input = el("input", "num");
      input.type = "number";
      input.min = "0";
      input.max = "200";
      input.value = String(r.value);
      input.disabled = r.disabled;
      if (!r.disabled) {
        input.addEventListener("change", () =>
          send({ v: 1, type: r.action, value: Number(input.value) }),
        );
      }
      wrap.append(input, el("em", undefined, r.unit));
      return wrap;
    }
    case "select": {
      const sel = el("select", "sel");
      sel.disabled = r.disabled;
      for (const o of r.options) {
        const opt = el("option", undefined, o.label);
        opt.value = o.value;
        sel.append(opt);
      }
      sel.value = r.value;
      // 2A 写这个控件时主线题单和时间都禁着，它只要画出来；2B-3 解禁了两行
      // 却没补这三行 —— 于是选了之后什么都不发生。
      if (!r.disabled) {
        sel.addEventListener("change", () => send({ v: 1, type: r.action, value: sel.value }));
      }
      return sel;
    }
    case "pills": {
      const wrap = el("span", "val pills");
      // 2A 这里写死了 "true"：那时它只是把梯子画出来，不表示任何选择。
      for (const st of stepStates(ladderOf(r.current))) {
        const b = el("button", "pill", t("pill.days", { n: st.days }));
        b.setAttribute("aria-pressed", String(st.on));
        // 点下去会得到一条不合法的梯子 → 这一档直接禁掉（稿子第 2241 行）
        b.disabled = r.disabled || st.disabled;
        // 稿子第 2260 行也写了这句 —— 药丸上只有「3天」两个字，
        // 读屏的人听不出它是选中还是候选。
        b.setAttribute(
          "aria-label",
          t("pill.days", { n: st.days }) +
            t(st.on ? "pill.on" : "pill.off") +
            t(b.disabled ? "pill.locked" : st.on ? "pill.remove" : "pill.add"),
        );
        if (!b.disabled) {
          b.addEventListener("click", () => send({ v: 1, type: `toggleLadder:${st.days}` }));
        }
        wrap.append(b);
      }
      return wrap;
    }
    case "tags": {
      // 已选项**全部**渲染；放不下时这一行横向滚动（CSS 里的 .selected-tags），
      // 不折叠成 +N —— 被折进计数里的恰好是「我这次筛了什么」（§7）。
      // 行尾的 › 是 .selected-tags 的**兄弟节点**，不在它里面（横向滚动时会被滚没）。
      const wrap = el("span", "val tags-cell");
      const tags = el("span", "selected-tags");
      r.tags.forEach((tag, i) => {
        const chip = el("span", "selected-tag");
        chip.append(el("span", undefined, tag));
        const msg = r.removes?.[i];
        // 稿子：每个已选值带 ×，点了只去掉这一个
        if (msg) {
          const x = el("button", "chip-x", "×");
          x.type = "button";
          x.disabled = r.disabled;
          x.setAttribute("aria-label", t("chip.remove", { name: tag }));
          x.addEventListener("click", () => send(msg));
          chip.append(x);
        }
        tags.append(chip);
      });
      if (r.tags.length === 0 && r.empty) tags.append(el("span", "scope-unlimited", r.empty));
      wrap.append(tags);
      // 「选择 ›」没了（稿子 2077、2128）：整行可点，见 card() 的 openRow
      return wrap;
    }
    case "tools":
      return toolsRow(r, send);
    case "link": {
      const b = el("button", "link", r.label);
      b.disabled = r.disabled;
      // 「新建题单 · 复制」：面板里直接写剪贴板（剪贴板要用户手势，不能绕后台）
      if (!r.disabled && r.action === "copyListPrompt") b.addEventListener("click", () => copyText(b, r.label, listPrompt()));
      else if (!r.disabled) b.addEventListener("click", () => send({ v: 1, type: r.action }));
      return b;
    }
    case "file": {
      const wrap = el("span", "val");
      const input = el("input") as HTMLInputElement;
      input.type = "file";
      input.multiple = true;
      input.accept = ".md";
      input.hidden = true;
      const b = el("button", "link", r.label);
      b.disabled = r.disabled;
      if (!r.disabled) b.addEventListener("click", () => input.click());
      input.addEventListener("change", () => {
        const all = [...(input.files ?? [])];
        input.value = "";
        void importFiles(all, send);
      });
      wrap.append(b, input);
      if (r.prompt) {
        // 纯本地：写剪贴板，按钮上说一声，不发消息；没连上也能点
        const label = r.prompt.label;
        const p = el("button", "link", label);
        p.type = "button";
        p.addEventListener("click", () => copyPrompt(p, label));
        wrap.append(p);
      }
      if (ui.importNote) wrap.append(el("span", "note import-note", ui.importNote));
      return wrap;
    }
    case "text": {
      const wrap = el("span", "val");
      if (r.dot) wrap.append(el("i", `dot ${r.dot}`));
      wrap.append(el("span", undefined, r.value));
      return wrap;
    }
  }
}

/** `attr:<名>` = 用户建的属性那一行（和公司 / 题型同一套分层标签筛选） */
export type PickerDimension = "companies" | "techniques" | "difficulties" | "tags" | "platforms" | "lists" | "mainList" | "attrEditor" | `attr:${string}`;

const pickerNames = (): Record<Exclude<PickerDimension, `attr:${string}`>, string> => ({
  companies: t("attr.company"),
  techniques: t("attr.topic"),
  tags: t("set.tags"),
  difficulties: t("attr.difficulty"),
  platforms: t("attr.source"),
  attrEditor: t("set.attrs"),
  lists: t("attr.lists"),
  mainList: t("set.plan"),
});

/** 「N 张」：这一项有几张卡。数是后台从本机题库算好的（scopeView），零请求 */
const cardsText = (n: number | undefined): string => t("picker.cards", { n: n ?? 0 });

/**
 * 「全选」行（稿子 .sp-all，spec 2026-12-03-kerno-generic-ui §5）：在选项最上面，同一个左边勾选框。
 * 看得见的可勾项全勾 = 勾，勾了一部分 = 半选（indeterminate），一个没勾 = 空；
 * 点了全勾 / 全清。搜着时只管搜出来的，叫「全选搜索结果」。
 */
function allRow(searching: boolean): { row: HTMLElement; box: HTMLInputElement; count: HTMLElement } {
  const row = el("label", "picker-option po-all");
  const box = el("input");
  box.type = "checkbox";
  const count = el("small", "po-count");
  row.append(box, el("span", "po-label", t(searching ? "picker.allResults" : "picker.all")), count);
  return { row, box, count };
}

/** 全选框跟着看得见的那几项的勾走 */
function syncAllBox(box: HTMLInputElement, count: HTMLElement, visible: readonly string[], on: (v: string) => boolean): void {
  const n = visible.filter(on).length;
  box.checked = visible.length > 0 && n === visible.length;
  box.indeterminate = n > 0 && n < visible.length;
  count.textContent = t("picker.items", { n: visible.length });
}

/**
 * 选择页勾了还没发的那一条（setScope / setReviewPlatforms）。
 *
 * **勾一下只改选择页自己，关页时才发一条**（spec 2026-12-03-kerno-generic-ui §5，fix round 1）：
 * 后台每收一条都重排一版计划、停手 5 秒推一个 commit —— 勾得慢一点就是一勾一个 commit，
 * 勾了又取消也照推。所以攒着，到这几个时候发：返回 / Esc、切 tab、侧栏藏起来或关掉
 * （pagehide / hidden），以及开着不动 30 秒（兜底：人走开了，选择总得落下）。
 * 发之前比一次：和打开时（或上次发的）一样就不发 —— 勾了又取消零消息；后台 putScope 再挡一道。
 *
 * 关页前「今天」不跟着变：选择页盖住整个面板，看得见的反馈是每行的勾、全选框和「N 张」
 * （稿子 updateScope 每勾一下改的也只是被盖住的设置行和 ↻ 的灰态）。
 */
let pickerStaged: (() => void) | null = null;
let pickerIdle: ReturnType<typeof setTimeout> | null = null;
export const PICKER_IDLE_MS = 30_000;

/** 攒着的那一条现在发（没有就什么都不做） */
export function flushPicker(): void {
  if (pickerIdle !== null) clearTimeout(pickerIdle);
  pickerIdle = null;
  const f = pickerStaged;
  pickerStaged = null;
  f?.();
}

/** 记下「关页时发什么」；开着不动 30 秒也发 */
function stagePicker(f: () => void): void {
  pickerStaged = f;
  watchPageHide();
  if (pickerIdle !== null) clearTimeout(pickerIdle);
  pickerIdle = setTimeout(flushPicker, PICKER_IDLE_MS);
}

/** 只在值真变了时发：比的是上次发出去（或打开时）的那一组 */
function changedOnly(initial: readonly string[], send: (values: string[]) => void): (values: string[]) => void {
  let sent = JSON.stringify(initial);
  return (values) => {
    const key = JSON.stringify(values);
    if (key === sent) return;
    sent = key;
    send(values);
  };
}

/**
 * 属性卡「来源」的选择页（spec any-content §9、2026-12-03-kerno-generic-ui §5）：勾上 = 进复习。
 * 选项按题库里实际有的来源生成；固定的一维，不能新建、不能删。
 * 没有「完成」：勾选攒着，关页时发一条 setReviewPlatforms（见 stagePicker）。点名字的字就地改名：只改显示名，
 * 存 journey.json 的 platformNames（attrChange platformName，和属性排列同一条草稿路），点行别处才是勾选。
 */
function renderPlatformPicker(scope: ScopeView, send: Send, onClose: () => void): HTMLElement {
  const p = scope.platforms ?? { selected: ["leetcode"], options: { values: [], counts: {}, reason: null } };
  const picked = new Set(p.selected);
  const names: Record<string, string> = { ...(p.names ?? {}) };
  const section = el("section", undefined);
  section.id = "scope-picker";
  section.setAttribute("role", "dialog");
  section.setAttribute("aria-modal", "true");
  const head = el("div", "picker-head");
  const back = el("button", "link", t("picker.back"));
  back.id = "picker-back";
  back.addEventListener("click", () => {
    flushPicker();
    onClose();
  });
  head.append(back, el("h3", undefined, t("picker.sourceTitle")));

  const search = el("label", "picker-search");
  search.innerHTML = MAG_SVG;
  const query = el("input");
  query.id = "picker-query";
  query.type = "search";
  query.autocomplete = "off";
  query.placeholder = t("picker.search", { name: t("attr.source") });
  query.setAttribute("aria-label", query.placeholder);
  search.append(query);

  const options = el("div", "picker-options");
  options.id = "picker-options";
  const empty = el("p", "picker-none", t("picker.noMatch"));
  empty.id = "picker-no-results";
  empty.hidden = true;
  const nameError = el("p", "picker-none");
  nameError.id = "picker-name-error";
  nameError.setAttribute("role", "alert");
  nameError.hidden = true;

  // 顺序照选项顺序，不照勾选顺序（同 renderPicker）；不在题库里的旧选择原样留着
  const keep = p.selected.filter((v) => !p.options.values.includes(v));
  const valuesNow = (): string[] => [...keep, ...p.options.values.filter((v) => picked.has(v))];
  const sendIfChanged = changedOnly(valuesNow(), (values) => send({ v: 1, type: "setReviewPlatforms", values }));
  /** 勾了只记下，关页时发（见 stagePicker） */
  const commit = (): void => stagePicker(() => sendIfChanged(valuesNow()));

  /** 名字那几个字：点了换成输入框；Enter / 离开 = 存，Esc = 不存。空 = 恢复默认 */
  const nameSpan = (v: string): HTMLElement => {
    const span = el("span", "po-label po-name", platformLabel(v, { names }));
    span.title = t("picker.renameTip");
    span.tabIndex = 0;
    span.setAttribute("role", "button");
    span.setAttribute("aria-label", t("picker.rename", { name: span.textContent ?? v }));
    const start = (e: Event): void => {
      // 在 <label> 里：不拦的话这一下会顺带切换勾选框
      e.preventDefault();
      e.stopPropagation();
      const was = platformLabel(v, { names });
      const input = el("input", "po-name-input");
      input.value = was;
      input.maxLength = 40;
      input.setAttribute("aria-label", t("picker.sourceName"));
      span.replaceWith(input);
      input.focus();
      input.select();
      let done = false;
      const finish = (save: boolean): void => {
        if (done) return;
        done = true;
        const next = input.value.trim();
        // 和别的来源现在的名字撞了就不改（后台同一条规则，bg.platformNameTaken）：不然两行同名分不出
        const taken =
          next !== "" &&
          next !== platformLabel(v) &&
          p.options.values.some((o) => o !== v && platformLabel(o, { names }).toLocaleLowerCase() === next.toLocaleLowerCase());
        nameError.textContent = taken ? t("bg.platformNameTaken") : "";
        nameError.hidden = !taken;
        // 改了才发：原样回车 / 点开又走开都不发（后台也会再比一次，不变不写）
        if (save && next !== was && !taken) {
          send({ v: 1, type: "attrChange", change: { op: "platformName", platform: v, name: next } });
          if (next === "" || next === platformLabel(v)) delete names[v];
          else names[v] = next;
        }
        const fresh = nameSpan(v);
        input.replaceWith(fresh);
        if (!save) fresh.focus();
      };
      input.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
      });
      input.addEventListener("keydown", (ev) => {
        ev.stopPropagation();
        if (ev.key === "Enter") {
          ev.preventDefault();
          finish(true);
        } else if (ev.key === "Escape") {
          ev.preventDefault();
          finish(false);
        }
      });
      input.addEventListener("blur", () => finish(true));
    };
    span.addEventListener("click", start);
    span.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") start(e);
    });
    return span;
  };

  const paint = (): void => {
    const q = query.value.trim().toLocaleLowerCase();
    options.replaceChildren();
    const shown = p.options.values.filter((v) => q === "" || platformLabel(v, { names }).toLocaleLowerCase().includes(q));
    const all = allRow(q !== "");
    const boxes: HTMLInputElement[] = [];
    const sync = (): void => syncAllBox(all.box, all.count, shown, (v) => picked.has(v));
    all.box.addEventListener("change", () => {
      const on = !shown.every((v) => picked.has(v));
      for (const v of shown) (on ? picked.add(v) : picked.delete(v));
      for (const b of boxes) b.checked = picked.has(b.value);
      sync();
      commit();
    });
    if (shown.length > 0) options.append(all.row);
    for (const v of shown) {
      const label = el("label", "picker-option");
      const box = el("input");
      box.type = "checkbox";
      box.value = v;
      box.checked = picked.has(v);
      box.addEventListener("change", () => {
        if (box.checked) picked.add(v);
        else picked.delete(v);
        sync();
        commit();
      });
      boxes.push(box);
      label.append(box, nameSpan(v), el("small", "po-count", cardsText(p.options.counts[v])));
      options.append(label);
    }
    sync();
    empty.hidden = shown.length > 0;
  };
  query.addEventListener("input", paint);
  section.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    flushPicker();
    onClose();
  });
  paint();
  section.append(head, search, options, empty, nameError);
  return section;
}

/**
 * 新题卡的「选择题单」页（2026-12-02 用户）。和复习范围的选择页同一套外观，但是**单选**：
 * 点一行就发 setMainList 并回设置（主线题单只有一份）。「不选」= 今天不排新题。
 * 最后一行「新建题单」和题单并列，开 FORMAT.md（格式 + 建题单 prompt 都在那里）。
 */
function renderMainListPicker(scope: ScopeView, send: Send, onClose: () => void): HTMLElement {
  const section = el("section", undefined);
  section.id = "scope-picker";
  section.setAttribute("role", "dialog");
  section.setAttribute("aria-modal", "true");

  const head = el("div", "picker-head");
  const back = el("button", "link", t("picker.back"));
  back.id = "picker-back";
  back.addEventListener("click", onClose);
  head.append(back, el("h3", undefined, t("picker.planTitle")));

  const search = el("label", "picker-search");
  search.innerHTML = MAG_SVG;
  const query = el("input");
  query.id = "picker-query";
  query.type = "search";
  query.autocomplete = "off";
  query.placeholder = t("picker.searchLists");
  query.setAttribute("aria-label", t("picker.searchLists"));
  search.append(query);

  const options = el("div", "picker-options main-list-options");
  options.id = "picker-options";
  const empty = el("p", "picker-none", t("picker.noList"));
  empty.id = "picker-no-results";
  empty.hidden = true;

  const choose = (listId: string): void => {
    for (const b of options.querySelectorAll("button")) b.disabled = true;
    if ((scope.mainListId ?? "") !== listId) send({ v: 1, type: "setMainList", value: listId });
    onClose();
  };

  const row = (label: string, meta: string, pressed: boolean | null, onClick: () => void, cls = "") => {
    const b = el("button", `row main-list-row${cls}`);
    b.type = "button";
    if (pressed !== null) b.setAttribute("aria-pressed", String(pressed));
    // 左边方框（稿子 1378：所有挑值页都换成左边的 .sp-box，含学习计划）；「新建清单」那行占位不画
    const box = el("i", pressed === null ? "sp-box is-blank" : "sp-box");
    box.setAttribute("aria-hidden", "true");
    b.append(box, el("span", "po-label", label), el("small", "po-count", meta));
    b.addEventListener("click", onClick);
    return b;
  };

  const paint = (): void => {
    const q = query.value.trim().toLocaleLowerCase();
    options.replaceChildren();
    const shown = scope.options.lists.values.filter((l) => q === "" || l.title.toLocaleLowerCase().includes(q));
    for (const l of shown) {
      options.append(row(l.title, l.size === undefined ? "" : t("picker.size", { n: l.size }), scope.mainListId === l.listId, () => choose(l.listId)));
    }
    if (q === "") options.append(row(t("picker.none"), t("picker.noneSub"), scope.mainListId === null, () => choose("")));
    options.append(row(t("picker.newList"), t("picker.newListSub"), null, () => send({ v: 1, type: "openUrl", url: FORMAT_URL }), " main-list-new"));
    empty.hidden = shown.length > 0 || q === "";
  };
  query.addEventListener("input", paint);
  section.addEventListener("keydown", (e) => {
    if (e.key === "Escape") onClose();
  });
  paint();
  section.append(head, search, options, empty);
  return section;
}

/**
 * 面板内的搜索多选页（§7，2026-12-03-kerno-generic-ui §5 改）。
 *
 * - 没有「完成」：勾一下只改这一页，关页（返回 / Esc / 切 tab / 侧栏关掉，或开着不动 30 秒）
 *   时发一条 setScope（整组替换），没变就不发 —— 见 stagePicker（Task 6 fix round 1）。
 * - 最上面一行「全选」（有半选态）；每行「N 张」。
 * - 返回 / Esc 只是回设置；在分层标签的下一层里，返回先回上一层。
 * - **列表自身滚动。** 这是 §7 给 picker 的明确例外 —— 它盖住整个 .pbody，
 *   同一时刻屏幕上只有它一个滚动容器，不会出现今日队列那种双滚动条。
 *   **不要**照「面板不许套滚动容器」把它改掉。
 *
 * 结构（label + 真 checkbox + span + small）是量设计稿量出来的，不是推的：
 * 稿子的 `.picker-option` 样式按 label 写，而真 checkbox 自带键盘语义。
 */
export function renderPicker(
  dimension: PickerDimension,
  scope: ScopeView,
  send: Send,
  onClose: () => void,
): HTMLElement {
  if (dimension === "mainList") return renderMainListPicker(scope, send, onClose);
  if (dimension === "platforms") return renderPlatformPicker(scope, send, onClose);
  // 「公司」「题型」「标签」三行是**同一维**分层标签的三份（spec any-content §7–§8）：
  // 公司 = 公司/…；题型 = 题型/…；标签 = 其余（正文标签、用户建的属性）。
  // 选择页只管自己这一份，完成时另外两份原样带上。
  const attrKey = dimension.startsWith("attr:") ? dimension.slice(5) : null;
  const tagRow = dimension === "companies" || dimension === "techniques" || dimension === "tags" || attrKey !== null;
  const GROUP = attrKey ?? (dimension === "companies" ? "公司" : dimension === "techniques" ? "题型" : "");
  // 属性的值不算标签：公司 / 题型 + 用户建的属性（scope.attrs 里非 @ 的键）
  const attrKeys = new Set(["公司", "题型", ...(scope.attrs?.order ?? []).filter((k) => !k.startsWith("@"))]);
  const isAttr = (v: string): boolean => attrKeys.has(v.split("/")[0]!);
  const mine = (v: string): boolean =>
    !tagRow ? true : GROUP === "" ? !isAttr(v) : v.startsWith(`${GROUP}/`);
  /** 显示用的路径：去掉本行那个组名 */
  const disp = (v: string): string => (GROUP && v.startsWith(`${GROUP}/`) ? v.slice(GROUP.length + 1) : v);
  const NO_OPTIONS = { values: [] as string[], counts: {} as Record<string, number>, reason: null };
  const group: { values: Array<string | ScopeListRef>; counts: Record<string, number>; reason: string | null } = tagRow
    ? scope.options.tags
    : dimension === "difficulties"
      ? (scope.attrOptions[DIFFICULTY_ATTR] ?? NO_OPTIONS)
      : scope.options.lists;
  const valueOf = (v: string | ScopeListRef): string => (typeof v === "string" ? v : v.listId);
  const labelOf = (v: string | ScopeListRef): string => (typeof v === "string" ? disp(v) : v.title);

  const selectedNow =
    dimension === "lists"
      ? scope.lists.map((l) => l.listId)
      : tagRow
        ? scope.tags
        : dimension === "difficulties"
          ? (scope.byAttr[DIFFICULTY_ATTR] ?? [])
          : [];
  const keep = selectedNow.filter((v) => !mine(v));
  const picked = new Set(selectedNow.filter(mine));

  const section = el("section", undefined);
  section.id = "scope-picker";
  section.setAttribute("role", "dialog");
  section.setAttribute("aria-modal", "true");

  const head = el("div", "picker-head");
  const back = el("button", "link", t("picker.back"));
  back.id = "picker-back";
  const title = el("h3", undefined, t("picker.title", { name: pickerName(dimension, scope) }));
  // 分层标签一次只展开一层（spec §13）：prefix = 现在在哪一组里，"" = 顶层。
  // 在组里时「‹」先回上一层；在顶层才回设置
  let prefix = "";
  const layered = tagRow;
  back.addEventListener("click", () => {
    if (prefix === "") {
      flushPicker();
      return onClose();
    }
    prefix = prefix.includes("/") ? prefix.slice(0, prefix.lastIndexOf("/")) : "";
    paint();
  });
  head.append(back, title);

  const search = el("label", "picker-search");
  // 和标题栏搜索框同一个放大镜（2026-12-02 真机：原来那个小 ⌕ 几乎看不见）
  search.innerHTML = MAG_SVG;
  const query = el("input");
  query.id = "picker-query";
  query.type = "search";
  query.autocomplete = "off";
  query.placeholder = t("picker.search", { name: pickerName(dimension, scope) });
  query.setAttribute("aria-label", t("picker.search", { name: pickerName(dimension, scope) }));
  search.append(query);

  const options = el("div", "picker-options");
  options.id = "picker-options";
  const empty = el("p", "picker-none", t("picker.noMatch"));
  empty.id = "picker-no-results";
  empty.hidden = true;

  // 进入时按「已选 → 未选」定序，**之后不再重排**：搜索时行跳动会点错。
  const ordered = [...(group.values as Array<string | ScopeListRef>)].filter((v) => mine(valueOf(v))).sort(
    (a, b) => Number(picked.has(valueOf(b))) - Number(picked.has(valueOf(a))),
  );

  /**
   * 勾选只改这一页，关页时发整组（见 stagePicker）。顺序照 ordered，不照勾选顺序 ——
   * 同一组选择每次提交出同一个数组，勾了又取消就和打开时一模一样、不发。
   */
  const valuesNow = (): string[] => [...keep, ...ordered.map(valueOf).filter((v) => picked.has(v))];
  const target = tagRow ? { kind: "tags" } : dimension === "difficulties" ? { kind: "attr", attr: DIFFICULTY_ATTR } : { kind: "lists" };
  const sendIfChanged = changedOnly(valuesNow(), (values) => send({ v: 1, type: "setScope", target, values }));
  const commit = (): void => stagePicker(() => sendIfChanged(valuesNow()));

  /**
   * 重画选项列表。**只在搜索词 / 层变化时调**，不在勾选时调。
   *
   * 勾选时重画有两个代价：一是列表滚到哪儿就丢在哪儿（勾第 20 项会跳回顶部），
   * 二是把 change 事件的目标节点换掉，于是 label 的激活行为落在一个已经脱离
   * 文档的 checkbox 上 —— 表现为「点一下等于没点」。勾选只就地改勾和全选框。
   */
  const all = new Set(ordered.map((v) => disp(valueOf(v))));
  const hasChildren = (shown: string): boolean => [...all].some((x) => x.startsWith(`${shown}/`));
  const parentOf = (value: string): string => (value.includes("/") ? value.slice(0, value.lastIndexOf("/")) : "");

  const paint = (): void => {
    const q = query.value.trim().toLocaleLowerCase();
    options.replaceChildren();
    // 搜索时不分层，直接列匹配的完整标签；不搜时只列当前这一层
    const browsing = layered && q === "";
    back.textContent = browsing && prefix !== "" ? `‹ ${parentOf(prefix) === "" ? pickerName(dimension, scope) : parentOf(prefix)}` : t("picker.back");
    title.textContent = browsing && prefix !== "" ? prefix : t("picker.title", { name: pickerName(dimension, scope) });
    const shownValues: string[] = [];
    const boxes: HTMLInputElement[] = [];
    const allRowEl = allRow(q !== "");
    const sync = (): void => syncAllBox(allRowEl.box, allRowEl.count, shownValues, (v) => picked.has(v));
    allRowEl.box.addEventListener("change", () => {
      const on = !shownValues.every((v) => picked.has(v));
      for (const v of shownValues) (on ? picked.add(v) : picked.delete(v));
      for (const b of boxes) b.checked = picked.has(b.value);
      sync();
      commit();
    });
    options.append(allRowEl.row);
    for (const v of ordered) {
      const label = labelOf(v);
      const value = valueOf(v);
      if (q !== "" && !label.toLocaleLowerCase().includes(q)) continue;
      if (browsing && parentOf(disp(value)) !== prefix) continue;
      shownValues.push(value);

      const row = el("label", "picker-option");
      const box = el("input");
      box.type = "checkbox";
      box.checked = picked.has(value);
      box.value = value;
      box.addEventListener("change", () => {
        if (box.checked) picked.add(value);
        else picked.delete(value);
        sync();
        commit();
      });
      boxes.push(box);
      // 「N 张」= 选它会筛出多少张。选之前就知道，省掉「选完回去看总数再退回来改」
      row.append(
        box,
        el("span", "po-label", browsing ? label.slice(prefix === "" ? 0 : prefix.length + 1) : label),
        el("small", "po-count", cardsText(group.counts[value])),
      );
      // 有下一层的组：右边「›」进去（勾选框本身 = 选整组）
      if (browsing && hasChildren(disp(value))) {
        const into = el("button", "link po-into", "›");
        into.type = "button";
        into.setAttribute("aria-label", t("picker.open", { name: label }));
        into.addEventListener("click", (e) => {
          e.preventDefault();
          prefix = disp(value);
          paint();
        });
        row.append(into);
      }
      options.append(row);
    }
    if (shownValues.length === 0) allRowEl.row.remove();
    sync();
    empty.hidden = shownValues.length > 0;
  };

  query.addEventListener("input", paint);
  section.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    flushPicker();
    onClose();
  });

  paint();
  // 搜索框下面那行说明删了（2026-12-02 用户）
  section.append(head, search, options, empty);
  return section;
}

function card(rows: readonly SettingRow[], send: Send, dragId?: string): HTMLElement {
  const c = el("div", "card");
  for (const r of rows) {
    // 预览「轮次复习」时梯子先藏起来：它属于阶梯复习，两行同时在像是两套一起生效
    // （真机 2026-12-02：「轮次复习里面，为啥还有间隔阶梯？」）。取消就回来。
    if (r.kind === "pills" && ui.methodDraft === "round") continue;
    if (r.kind === "tools") {
      c.append(toolsRow(r, send));
      continue;
    }
    const shell = rowShell(r);
    shell.append(control(r, send));
    if (r.kind === "tags") openRow(shell, r, send);
    if (dragId && r.rowKey) makeRowDraggable(c, shell, r.rowKey, dragId, send);
    c.append(shell);
    // 梯子拧过但还没应用时，行底下长出一句预览 —— 只在有改动时出现，
    // 所以默认形态和稿子一模一样。
    if (r.kind === "pills" && !r.disabled) {
      const p = ladderPreview(r, send);
      if (p) c.append(p);
    }
    if (r.kind === "seg" && r.action === "pickMethod" && !r.disabled) {
      const p = methodPreview(r, send);
      if (p) c.append(p);
    }
    // 轮次进度那句说明（读不到几道 / 范围改过了）要**看得见**：悬停才出来的话，
    // 「改了范围为什么今天没变」就没人知道答案在哪。
    if (r.kind === "text" && r.title === t("set.roundProgress") && r.note) {
      c.append(el("p", "note policy-preview", r.note));
    }
    // LeetCode 关着：开关下面一句说明（稿子 .lc-off）
    if (r.kind === "switch" && r.note) c.append(el("p", "note backfill-progress", r.note));
    // 回溯进度：「已迁移 x / 总数 道 · 正在补」写在分段下面（稿子 .backfill-progress）
    if (r.kind === "seg" && r.action === "setBackfill" && r.note) {
      c.append(el("p", "note backfill-progress", r.note));
    }
  }
  return c;
}

/**
 * 设置页挑值的行整行可点（稿子 .sf-row，spec 2026-12-03-kerno-generic-ui §5）：点 / Enter / 空格进选择页，
 * 行尾一个 ›；点在值的 × 上只删那个值。灰着的行不可点、不进 Tab 顺序（行上 title 说原因）。
 */
function openRow(row: HTMLElement, r: Extract<SettingRow, { kind: "tags" }>, send: Send): void {
  row.classList.add("sf-row");
  // 哪一维写在 DOM 上（稿子也这么写）：比对脚本要能精确点开某一维
  row.dataset.dimension = r.action.replace("openPicker:", "");
  const chev = el("span", "sf-chev", "›");
  chev.setAttribute("aria-hidden", "true");
  row.append(chev);
  if (r.disabled) {
    row.setAttribute("aria-disabled", "true");
    return;
  }
  row.tabIndex = 0;
  row.setAttribute("role", "button");
  row.setAttribute("aria-haspopup", "dialog");
  row.setAttribute("aria-label", t("picker.title", { name: r.title }));
  const open = () => send({ v: 1, type: r.action });
  row.addEventListener("click", (e) => {
    if ((e.target as Element).closest("button, input, select, a")) return;
    open();
  });
  row.addEventListener("keydown", (e) => {
    if (e.target !== row || (e.key !== "Enter" && e.key !== " ") || e.altKey) return;
    e.preventDefault();
    open();
  });
}

const PEN_SVG =
  '<svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.8 2.7l2.5 2.5L6 12.5l-3 .5.5-3z"/><path d="M9.3 4.2l2.5 2.5"/></svg>';
const REFRESH_SVG =
  '<svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.46-3.54"/><path d="M11.8 1.9v2.8H9"/></svg>';

/**
 * 属性卡右下角 ✎ / ↻（稿子 2092、.sf-tools）：平时高度 0，悬停属性卡 / 焦点在卡里才滑出（CSS）。
 * ↻ 发 clearScope attrs —— 只清属性卡那几维，标签、时间、模式不动（spec 2026-12-03-kerno-generic-ui §5）。
 */
function toolsRow(r: Extract<SettingRow, { kind: "tools" }>, send: Send): HTMLElement {
  const row = el("div", "row sf-tools");
  const tool = (id: string, svg: string, label: string): HTMLButtonElement => {
    const b = el("button", "sf-reset");
    b.type = "button";
    b.id = id;
    b.innerHTML = svg;
    b.setAttribute("aria-label", label);
    b.dataset.tip = label;
    return b;
  };
  const edit = r.edit;
  if (edit) {
    const b = tool("attr-open", PEN_SVG, t("set.editAttrs"));
    b.setAttribute("aria-haspopup", "dialog");
    b.addEventListener("click", () => send({ v: 1, type: edit }));
    row.append(b);
  }
  const clear = tool("clear-scope", REFRESH_SVG, t("set.clearAttrs"));
  clear.disabled = r.clearDisabled;
  clear.addEventListener("click", () => send({ v: 1, type: "clearScope", attrs: true }));
  row.append(clear);
  return row;
}

/**
 * 卡内拖动排序（spec 2026-12-03 §1）：悬停出 ⋮⋮，同一张卡里拖；行聚焦时 Alt+↑/↓ 同效。
 * 放下发一次 layout（属性卡 = scopeRows，其余 = cardRows），后台停手 3 秒才推。
 * 只在同一张卡内：拖到别的卡上没反应。
 */
let rowDrag: { card: HTMLElement; row: HTMLElement } | null = null;
function makeRowDraggable(cardEl: HTMLElement, row: HTMLElement, key: string, dragId: string, send: Send): void {
  row.dataset.rowKey = key;
  row.draggable = true;
  row.classList.add("draggable");
  row.tabIndex = row.tabIndex >= 0 ? row.tabIndex : -1;
  const handle = el("span", "drag-handle", "⋮⋮");
  handle.setAttribute("aria-hidden", "true");
  row.prepend(handle);
  const commit = () => {
    const keys = [...cardEl.querySelectorAll<HTMLElement>(":scope > [data-row-key]")].map((r) => r.dataset.rowKey!);
    send({ v: 1, type: "attrChange", change: { op: "layout", cardRows: { [dragId]: keys } } });
  };
  row.addEventListener("dragstart", (e) => {
    rowDrag = { card: cardEl, row };
    row.classList.add("rowDrag");
    e.dataTransfer?.setData("text/plain", key);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
  });
  row.addEventListener("dragover", (e) => {
    if (!rowDrag || rowDrag.card !== cardEl || rowDrag.row === row) return;
    e.preventDefault();
    const box = row.getBoundingClientRect();
    const after = e.clientY > box.top + box.height / 2;
    cardEl.insertBefore(rowDrag.row, after ? row.nextSibling : row);
  });
  row.addEventListener("drop", (e) => {
    if (rowDrag?.card === cardEl) e.preventDefault();
  });
  row.addEventListener("dragend", () => {
    const was = rowDrag;
    rowDrag = null;
    row.classList.remove("rowDrag");
    if (was?.card === cardEl) commit();
  });
  row.addEventListener("keydown", (e) => {
    if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    const keyed = [...cardEl.querySelectorAll<HTMLElement>(":scope > [data-row-key]")];
    const i = keyed.indexOf(row);
    const j = e.key === "ArrowUp" ? i - 1 : i + 1;
    if (j < 0 || j >= keyed.length) return;
    e.preventDefault();
    cardEl.insertBefore(row, e.key === "ArrowUp" ? keyed[j]! : keyed[j]!.nextSibling);
    row.focus();
    commit();
  });
}

/**
 * 「复习方式」的预览行。和间隔阶梯同一套时序（§5.3 a）：点选项不落盘，
 * 预览 → 应用 → 后台写 PolicyActivated、开 / 停轮次、重建今天。
 */
function methodPreview(r: Extract<SettingRow, { kind: "seg" }>, send: Send): HTMLElement | null {
  const draft = ui.methodDraft;
  if (!r.apply || draft === null || draft === r.current) return null;
  const a = r.apply;
  const p = el("p", "note policy-preview");
  p.append(
    el(
      "span",
      undefined,
      draft === "round"
        ? roundPreviewText(a.roundSize, a.dailyCap, a.nextNumber)
        : t("policy.toLadder"),
    ),
  );
  const cancel = el("button", "link", t("common.cancel"));
  cancel.addEventListener("click", () => send({ v: 1, type: "resetMethod" }));
  const apply = el("button", "link apply", t("policy.apply"));
  apply.addEventListener("click", () => {
    ui.methodDraft = null;
    // 完整快照，不是 diff（§8.1）：梯子、额度、时区原样带上
    send({
      v: 1,
      type: "applyPolicy",
      params: { method: draft, intervals: a.intervals, dailyCap: a.dailyCap, timezone: a.timezone },
    });
  });
  p.append(cancel, apply);
  return p;
}

/**
 * 「此后生效」那一行。
 *
 * 为什么点药丸不直接落盘：§5.3 (a) 的时序是**生成新 policyVersion → 预览
 * → 用户应用 → 同一事务写 PolicyActivated + outbox**。稿子那边点一下
 * `ladder` 变量就变了，那是原型不是事务。
 *
 * 文案的重点是第二句：人最容易误会的是「我把 7 天改成 5 天，明天那 12 道
 * 会不会全提前」—— 不会，新参数只影响此后的完成。
 */
function ladderPreview(
  r: Extract<SettingRow, { kind: "pills" }>,
  send: Send,
): HTMLElement | null {
  const draft = ladderOf(r.current);
  if (sameLadder(draft, r.current)) return null;

  const p = el("p", "note policy-preview");
  p.append(el("span", undefined, t("policy.newRule")));

  const undo = el("button", "link", t("policy.undo"));
  undo.addEventListener("click", () => send({ v: 1, type: "resetLadder" }));

  const apply = el("button", "link apply", t("policy.apply"));
  apply.addEventListener("click", () =>
    send({
      v: 1,
      type: "applyPolicy",
      // 完整快照，不是 diff（§8.1）
      params: { method: "interval", intervals: draft, ...r.apply },
    }),
  );

  p.append(undo, apply);
  return p;
}

/**
 * 设置页：练习内容 → 复习卡 → 新题卡 → 应用偏好。
 *
 * 用不上的那张卡**不渲染**，而不是渲染出来压暗：压暗说的是「能改但今天
 * 不生效」，这里说的是「这一档根本没有这组设置」。
 *
 * 底部那条绿汇总没有了：它和「今天」tab 报的是同一件事，而那边列的是
 * 具体哪几道题。范围筛窄了的反馈由 picker 里每个选项后面的计数给。
 */
function settings(s: SettingsView, send: Send): HTMLElement[] {
  // 没连上时连接卡排最前（spec §五）：别的设置都要等它。
  // 选仓库那几屏走到哪一屏是面板本地的（ui.repo），在这里换卡
  const out = onboardingCards(s, send);
  out.push(card([s.mode], send));

  // 属性卡 → 标签卡 → 旧卡 → 新卡（稿子 03 屏）
  // 属性卡、旧卡、新卡的行能拖（连着仓库时；顺序写 journey.json）
  const drag = (id: string) => (s.draggable ? id : undefined);
  if (s.attrs) {
    // id 同稿子 #box-attrs：右下角 ✎ / ↻ 悬停 / 聚焦这张卡才滑出（CSS）
    const box = card(s.attrs.rows, send, drag("attrs"));
    box.id = "box-attrs";
    out.push(box);
  }
  if (s.tags) out.push(card(s.tags.rows, send));
  if (s.review) out.push(card(s.review.rows, send, drag("review")));
  if (s.fresh) {
    out.push(card(s.fresh.rows, send, drag("fresh")));
    if (s.fresh.note) out.push(el("p", "card-note", s.fresh.note));
  }
  for (const group of s.prefs) out.push(card(group.rows, send));

  // 连接卡在的时候它已经把这句话说了（failed 那一态的正文就是它）—— 不说两遍
  if (s.connectionNote && !s.connection) {
    const note = el("p", "note bad");
    note.append(el("span", undefined, s.connectionNote));
    out.push(note);
  }
  return out;
}

/**
 * 连接卡。引导整屏（view.onboarding）只画这个；设置页（老夹具里
 * settings 自己带着连接卡时）排在最前。
 * 选仓库那几屏走到哪一屏是面板本地的（ui.repo），在这里换卡
 */
function onboardingCards(
  s: Pick<SettingsView, "connection" | "repoChoice">,
  send: Send,
): HTMLElement[] {
  const conn = s.repoChoice ? repoCard(s.repoChoice, ui.repo) : s.connection;
  const out: HTMLElement[] = conn ? [connectionCard(conn, send)] : [];
  return out;
}

/** 「复制 prompt」：成功按钮写「已复制」1.5 秒，失败写「没复制上」 */
function copyPrompt(b: HTMLButtonElement, label: string): void {
  copyText(b, label, importPrompt());
}

/** 点了把字放进剪贴板，按钮上「已复制」/「没复制上」1.5 秒再换回 label */
function copyText(b: HTMLButtonElement, label: string, value: string): void {
  const show = (text: string): void => {
    b.textContent = text;
    setTimeout(() => (b.textContent = label), 1500);
  };
  const clip = navigator.clipboard;
  if (!clip) return show(t("copy.fail"));
  void clip.writeText(value).then(
    () => show(t("copy.ok")),
    (err: unknown) => {
      console.log("[kerno] 复制 prompt 失败:", String(err));
      show(t("copy.fail"));
    },
  );
}

/**
 * 点授权码复制。成功：状态行换成「已复制」1.5 秒再原样放回（倒计时那个节点不换，
 * tickCountdowns 照样改得到它）。失败：和「复制」按钮同一句。
 */
function copyCode(text: string, status: HTMLElement, hint: HTMLElement): void {
  const failed = (err: unknown): void => {
    console.log("[kerno] 复制授权码失败:", String(err));
    hint.textContent = t("copy.manual");
  };
  const ok = (): void => {
    if (status.dataset.copied === "1") return;
    status.dataset.copied = "1";
    const kids = [...status.childNodes];
    status.textContent = t("copy.ok");
    setTimeout(() => {
      status.replaceChildren(...kids);
      delete status.dataset.copied;
    }, 1500);
  };
  try {
    const clip = navigator.clipboard;
    if (!clip) failed("navigator.clipboard 不可用");
    else void clip.writeText(text).then(ok, failed);
  } catch (err) {
    failed(err);
  }
}

/**
 * 设置页顶部那张「连接」卡（spec §五）。形状全由视图模型给，这里只画。
 *
 * 链接都走 `openUrl` 让后台开标签页，不用 `<a target=_blank>`：后台那边只放行
 * github.com，一条路好守；而且 `copyOpen` 要在同一次点击里先写剪贴板再开页，
 * 两种链接走同一条路更不容易漏。
 */
/** 点一行就用它：发 chooseRepo（2026-12-02 用户：不要「用这个」）。pressed = 后台认出来的那个，压着给人看 */
function repoPickList(c: ConnectionCardView, send: Send): HTMLElement | null {
  if (!c.repos || c.repos.length === 0) return null;
  const pick = el("div", "pick");
  for (const r of c.repos) {
    const b = el("button", undefined);
    b.type = "button";
    b.setAttribute("aria-pressed", String(r.pressed === true));
    b.append(el("span", undefined, r.label));
    if (r.tag) b.append(el("small", "conn-tag", r.tag));
    b.addEventListener("click", () => {
      // 连点不连发：回话一来整张卡重画
      for (const x of pick.querySelectorAll("button")) x.disabled = true;
      send({ v: 1, type: "chooseRepo", owner: r.owner, repo: r.repo, branch: r.branch });
    });
    pick.append(b);
  }
  return pick;
}

/** 主按钮一整条（.cta），次要的是一排文字按钮跟在下面 */
function actionsBar(actions: readonly ConnectionAction[], send: Send, hint: HTMLElement): HTMLElement | null {
  if (actions.length === 0) return null;
  const bar = el("div", "conn-actions");
  const links = el("div", "conn-links");
  for (const a of actions) {
    const b = connectionButton(a, send, hint);
    if (a.primary) bar.append(b);
    else links.append(b);
  }
  if (links.childElementCount > 0) bar.append(links);
  return bar;
}

function connectionCard(c: ConnectionCardView, send: Send): HTMLElement {
  // 版面照设计稿「迁移」一节的 .mig：标题、一句话、（选项 / 列表 / 码）、一个主按钮
  const wrap = el("div", `card conn mig${c.bad ? " bad" : ""}`);
  // 授权中（码 + 等待确认）：「在 GitHub 输入这串码」不当标题，是码上面一行居中小字，码才是主角
  wrap.append(c.code?.label ? el("p", "conn-line conn-lead", c.title) : el("p", "conn-title", c.title));
  // 选仓库那一屏：那几句（正在列 / 出错 / 一个都没有）画在第 1 步滑出来的那块里
  const reposSlot = c.steps?.some((st) => st.more?.kind === "repos") ?? false;
  if (!reposSlot) for (const line of c.lines) wrap.append(el("p", "conn-line", line));

  // 剪贴板失败时说一句的地方。平时是空的
  const hint = el("p", "conn-line conn-hint");

  if (c.code) {
    const box = el("div", c.code.label ? "conn-code solo" : "conn-code");
    // 等宽、整串可选（user-select: all）：复制按钮之外，手选也要一下就选全；
    // 点码本身也复制（只复制，不开 GitHub —— 稿子 .auth-code 的 cursor: copy）
    const text = c.code.text;
    const codeEl = el("span", "code auth-code", text);
    codeEl.title = t("copy.code");
    box.append(codeEl);
    const left = el("span", "conn-left", c.code.left);
    left.dataset.expiresAt = String(c.code.expiresAt);
    if (c.code.label) {
      // 「等待确认… 还剩 N 分钟」：剩余时间那一截由 tickCountdowns 原地改
      wrap.append(box);
      const wait = el("p", "conn-line conn-wait", `${c.code.label} `);
      wait.append(left);
      wrap.append(wait);
      codeEl.addEventListener("click", () => copyCode(text, wait, hint));
    } else {
      codeEl.addEventListener("click", () => copyCode(text, hint, hint));
      box.append(left);
      wrap.append(box);
    }
  }



  if (c.steps) {
    const ol = el("ol", "conn-steps");
    // 有仓库被压着（自己点过 / 后台认出来一个）而还没人点开过哪一步：第 1 步默认展开，看得见压着的是谁
    const autoOpen = ui.stepOpen === null && (c.repos ?? []).some((r) => r.pressed) ? 0 : null;
    c.steps.forEach((step, i) => {
      const li = el("li");
      li.append(el("span", "step-no", String(i + 1)));
      const body = el("span", "step-body");
      body.append(el("b", undefined, step.text));
      if (step.sub) body.append(el("small", undefined, step.sub));
      li.append(body);
      const more = step.more;
      const open = more !== undefined && (ui.stepOpen === i || autoOpen === i);
      if (more !== undefined) {
        // 点这一步：下面滑出来，再点收起（面板本地，不发消息）
        li.classList.add("has-more");
        li.setAttribute("aria-expanded", String(open));
        body.addEventListener("click", () => {
          ui.stepOpen = open ? -1 : i;
          repaintLatest();
        });
      }
      const link = step.link;
      if (link) {
        const b = el("button", "link", link.label);
        b.type = "button";
        if ("copy" in link) {
          const text = link.copy;
          b.addEventListener("click", () => copyText(b, link.label, text));
        } else if (link.url === NEW_REPO_URL) {
          // 第 1 步「打开 ›」：开建仓页 + 开始等新仓库 + 稍后补开安装页（面板本地动作 repoNew）
          b.addEventListener("click", () => send({ v: 1, type: "repoNew" }));
        } else {
          b.addEventListener("click", () => send({ v: 1, type: "openUrl", url: link.url }));
        }
        li.append(b);
      }
      ol.append(li);
      if (more !== undefined && open) {
        const slot = el("li", "step-more slide-in");
        if (more.kind === "repos") {
          for (const line of c.lines) slot.append(el("p", `conn-line${c.bad ? " bad" : ""}`, line));
          const list = repoPickList(c, send);
          if (list) slot.append(list);
          const bar = actionsBar(c.actions, send, hint);
          if (bar) slot.append(bar);
        } else {
          // 只放 prompt 全文（2026-12-02 用户：不要「选文件导入」，转好的笔记用户自己放进仓库）
          slot.append(el("pre", "prompt-text", more.text));
        }
        ol.append(slot);
      }
    });
    wrap.append(ol);
  }

  if (c.entering) {
    // 「进入」那个位置：同样大小的一块，写进度那句话，下面一条进度条
    const box = el("button", "cta conn-enter", c.entering.text);
    box.type = "button";
    box.disabled = true;
    wrap.append(box);
    if (c.entering.progress !== null) {
      const meter = el("div", "meter conn-enter-meter");
      meter.setAttribute("role", "progressbar");
      meter.setAttribute("aria-label", t("import.progress"));
      const bar = el("i");
      bar.style.width = `${Math.round(c.entering.progress * 100)}%`;
      meter.append(bar);
      wrap.append(meter);
    }
  }

  if (c.enter) {
    const go = el("button", "cta conn-enter", t("conn.enter"));
    go.type = "button";
    go.addEventListener("click", () => {
      const repos = c.repos ?? [];
      const pick =
        repos.find((r) => r.pressed === true) ??
        repos.find((r) => r.repo.toLowerCase() === "kerno-data") ??
        (repos.length === 1 ? repos[0] : undefined);
      if (pick) {
        go.disabled = true; // 回话一来整张卡重画
        go.textContent = t("conn.entering");
        send({ v: 1, type: "chooseRepo", owner: pick.owner, repo: pick.repo, branch: pick.branch });
        return;
      }
      // 认不出该用哪个：重新列一遍，把第 1 步的仓库列表打开让人点
      ui.stepOpen = 0;
      send({ v: 1, type: "listRepos" });
      repaintLatest();
    });
    wrap.append(go);
  }

  // 等新仓库时不画进度条（2026-12-02 用户删了）：后台照样在等，出现了就自己往下走

  if (!reposSlot) {
    if (c.repos && c.repos.some((r) => r.pressed !== undefined)) {
      const list = repoPickList(c, send);
      if (list) wrap.append(list);
    } else if (c.repos) {
      const list = el("div", "conn-repos");
      for (const r of c.repos) {
        const b = el("button", "row conn-repo");
        b.type = "button";
        b.append(el("span", "ttl", r.label));
        if (r.tag) b.append(el("em", "conn-tag", r.tag));
        b.addEventListener("click", () =>
          send({ v: 1, type: "chooseRepo", owner: r.owner, repo: r.repo, branch: r.branch }),
        );
        list.append(b);
      }
      wrap.append(list);
    }
  }

  if (c.footnote) wrap.append(el("p", "conn-line conn-foot", c.footnote));
  wrap.append(hint);
  if (!reposSlot) {
    const bar = actionsBar(c.actions, send, hint);
    if (bar) wrap.append(bar);
  }
  return wrap;
}

function connectionButton(a: ConnectionAction, send: Send, hint: HTMLElement): HTMLButtonElement {
  const b = el("button", a.primary ? "cta" : "link", a.label);
  b.type = "button";
  if (a.kind === "choose" && a.repo === null) b.disabled = true;
  b.addEventListener("click", () => {
    // 发给后台的（重试 / 刷新 / 连接 / 开始迁移…）点一下就禁用：回话一来整张卡重画，按钮自己回来。
    // 连点不该变成连发 —— 每一下都是好几个 GitHub 请求（后台也有一道并发复用，这里是第一道）
    if (a.kind === "send" || a.kind === "choose") b.disabled = true;
    switch (a.kind) {
      case "send":
        return send({ v: 1, type: a.type });
      case "choose":
        if (!a.repo) return;
        return send({ v: 1, type: "chooseRepo", ...a.repo });
      case "open":
        return send({ v: 1, type: "openUrl", url: a.url });
      case "copyOpen": {
        // 剪贴板要用户手势 —— 所以就在这一下点击里写，不经后台。
        // 写不进去不拦着开页：码就摆在卡上，照着输也行；但要说一句，
        // 否则人在 GitHub 上粘贴出一串别的东西，不知道是哪儿错了。
        const failed = (err: unknown): void => {
          console.log("[kerno] 复制授权码失败:", String(err));
          hint.textContent = t("copy.manual");
        };
        try {
          const clip = navigator.clipboard;
          if (!clip) failed("navigator.clipboard 不可用");
          else void clip.writeText(a.code).catch(failed);
        } catch (err) {
          failed(err);
        }
        return send({ v: 1, type: "openUrl", url: a.url });
      }
    }
  });
  return b;
}

/**
 * 把卡上「还剩 N 分钟」原地改掉。面板的授权轮询表每跳一次调它。
 *
 * 不整屏重画：人可能正用鼠标选着那串码，重画一次选区就没了。
 */
export function tickCountdowns(root: ParentNode, now: number): void {
  for (const node of root.querySelectorAll<HTMLElement>("[data-expires-at]")) {
    node.textContent = minutesLeft(Number(node.dataset.expiresAt), now);
  }
}

/**
 * picker 开着的是哪一维。**纯界面状态**，不经后台 ——
 * 「我正在挑标签」不是一条需要落盘、需要跨端共享的事实（数据流 §4.3 管的是
 * 业务状态，这不是业务状态）。
 */
let openPicker: PickerDimension | null = null;

const PICKER_ACTION = /^openPicker:(companies|techniques|difficulties|tags|platforms|lists|mainList|attrEditor|attr:[^/]+)$/;

/**
 * 面板本地的瞬时状态，收在一处。
 *
 * 规矩：**重画只负责从 `PanelState + ui` 还原。任何既不在 `ui`、
 * 又不在某个声明了 `update` 的块里的瞬时状态，都是 bug。**
 *
 * - `ladderDraft`：拧了还没应用的那条规则。和节点无关，所以不靠 reconcile。
 *   带着 `base`（拧之前那条规则）而不只是结果：规则在底下换掉了
 *   （应用成功、或者别处改了推过来），这份草稿就**作废**——
 *   它是「相对那一版规则的改动」，不是一条独立的梯子。
 * - `ladderScroll`：那一行横向滚到哪儿了。`settings` 那一块没有 `update`，
 *   照旧整块重建，新那个 `.pills` 的 `scrollLeft` 自然是 0 —— 真机上表现为
 *   「滑得动，但一点药丸就溜回最左边」。12 档在 330px 的面板里只露得出
 *   5 档半，所以这不是锦上添花：不记着它，右边那几档点一次就得重新滑一次。
 *   **在重画前当场读，不靠 scroll 事件**（scroll 事件是异步派发的，下一帧
 *   才到，「滑一下紧接着点一下」这个序列里它可能根本还没来得及跑 ——
 *   那正是要救的那个序列，见 renderPanel）。
 */
const ui: {
  ladderDraft: { base: number[]; steps: number[] } | null;
  ladderScroll: number;
  /** 开着哪张分享卡的预览。面板本地的瞬时状态 —— 不进后台，关了侧栏就没了，正合适 */
  shareOpen: "daily" | "recap" | null;
  /** 「复习方式」点了还没应用的那一档。应用 / 取消 / 切 tab 都清掉 */
  methodDraft: "interval" | "round" | null;
  /** 「今天」搜索框：框里的字和最近一次的结果。框空 = 显示队列 */
  search: { q: string; results: SearchResultsView | null };
  /** 放大镜点开了：标题栏换成搜索框 */
  searchOpen: boolean;
  /** 「反馈」卡开着，和打到一半的字 */
  feedbackOpen: boolean;
  /** 等新仓库那几步里展开着哪一步（第 3 步的 prompt）。null = 都收着 */
  stepOpen: number | null;
  feedback: { title: string; body: string };
  /**
   * 选仓库那几屏走到哪一屏（题存在哪 → 新建 / 用已有的）、问题那屏压着哪个、列表里点中了哪个。
   * 面板本地：「我正在选」不是业务状态。离开 needsRepo 就回到默认（见 renderPanel）
   */
  repo: RepoLocal;
  /** 导入题解后那一行短结果（面板本地） */
  importNote: string | null;
  importPendingSkipped: number;
  /** 还没卡的网页上点了「写一条」：那一页的网址（有草稿的页直接是编辑区，不靠它） */
  newCardWrite: string | null;
} = {
  newCardWrite: null,
  importPendingSkipped: 0,
  importNote: null,
  ladderDraft: null, ladderScroll: 0, shareOpen: null, methodDraft: null,
  search: { q: "", results: null }, searchOpen: false,
  feedbackOpen: false, stepOpen: null, feedback: { title: "", body: "" },
  repo: { ...REPO_LOCAL_DEFAULT },
};

/**
 * 「新建」之后 2 秒补开安装页的那一下。**只开一次**：建好仓库之后 GitHub 那一页上
 * 有没有「装 App」的入口我们管不了，所以自己补开；开在后面，不抢人正在填的建仓页。
 */
let installTimer: ReturnType<typeof setTimeout> | null = null;
const INSTALL_AFTER_MS = 2000;

function clearInstallTimer(): void {
  if (installTimer !== null) clearTimeout(installTimer);
  installTimer = null;
}

export interface SearchResultsView {
  kind: "searchResults";
  q: string;
  /** 后台 background/search.ts 的 SearchRow：本机卡在前，各来源清单里还没卡的接在后面 */
  results: Array<{
    cardId: string; title: string; source: string | null; difficulty: string | null;
    paidOnly: boolean; solved: boolean; inToday: boolean; href: string | null;
  }>;
  note: string | null;
}

/**
 * 后台回来的搜索结果（main.ts 收到 `kind: "searchResults"` 时调）。
 * 不是框里现在那个词的就扔掉 —— 打字快时后发先至，旧结果会盖掉新结果。
 */
/** 选完文件：按名字 / 大小筛，读内容，一条消息发给后台（匹配和入队在那边） */
async function importFiles(all: File[], send: Send): Promise<void> {
  const { accepted, skipped } = pickImportFiles(all);
  const files: Array<{ fileName: string; text: string }> = [];
  for (const i of accepted) files.push({ fileName: all[i]!.name, text: await all[i]!.text() });
  ui.importNote = null;
  if (files.length === 0) {
    ui.importNote = importResultText(0, skipped);
    repaintLatest();
    return;
  }
  ui.importPendingSkipped = skipped;
  send({ v: 1, type: "importRecaps", files });
}

export function acceptImportResult(res: { imported: number; skipped: number; queued?: number; notes?: number }): void {
  const skipped = res.skipped + ui.importPendingSkipped;
  ui.importPendingSkipped = 0;
  ui.importNote = importResultText(res.imported, skipped, res.queued ?? 0, res.notes ?? 0);
  repaintLatest();
}

export function acceptSearchResults(res: SearchResultsView): void {
  if (res.q !== ui.search.q) return;
  ui.search.results = res;
  repaintLatest();
}

/**
 * 最近一次 renderPanel 的重画。预览的「关闭」是在 build 那一刻闭包住的，
 * 而 build 之后状态可能已经推过好几轮 —— 闭包住当时那份 view 去重画，会把屏幕
 * 退回旧状态。所以关闭走这里，永远用最新那份。
 */
let repaintLatest: () => void = () => undefined;

const LADDER_ACTION = /^toggleLadder:(\d+)$/;

const sameLadder = (a: number[], b: number[]): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * 把模块级的界面状态清掉。**给测试用的** —— 真机上侧栏一关这个模块就重新求值，
 * 没有「上一个用例留下的草稿」这种事；但在一个进程里连跑几十个用例就有。
 */
export function resetUiState(): void {
  ui.newCardWrite = null;
  resetAttrPop();
  ui.importNote = null;
  ui.importPendingSkipped = 0;
  ui.ladderDraft = null;
  ui.ladderScroll = 0;
  ui.shareOpen = null;
  ui.methodDraft = null;
  ui.search = { q: "", results: null };
  ui.searchOpen = false;
  ui.feedbackOpen = false;
  ui.feedback = { title: "", body: "" };
  ui.repo = { ...REPO_LOCAL_DEFAULT };
  clearInstallTimer();
  dragging = null;
  openPicker = null;
  // 重置是丢掉面板本地状态，不是关页：攒着的不发
  pickerStaged = null;
  if (pickerIdle !== null) clearTimeout(pickerIdle);
  pickerIdle = null;
}

function ladderOf(current: number[]): number[] {
  if (ui.ladderDraft && !sameLadder(ui.ladderDraft.base, current)) ui.ladderDraft = null;
  return ui.ladderDraft?.steps ?? current;
}

/**
 * 往 contenteditable 里插一段我们自己造的片段。
 *
 * **为什么走 execCommand 而不是自己改 DOM：撤销栈。** 手工改 DOM 会把浏览器
 * 自己那本账弄废，⌘Z 就不灵了 —— 一个编辑器撤不了销，比少一个加粗按钮
 * 严重得多。execCommand 标着 deprecated，但它是唯一和原生撤销栈对得上的路，
 * Chrome 里没有替代品。
 *
 * 插进去的 HTML 是**我们自己构造的、只含一个白名单标签**，里面的文字先转义。
 * 这和「把外来字符串塞进 innerHTML」不是一回事。
 */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** 粘贴时留得下来的标签。和 `domToMarkdown` 认得的那一套对齐 —— 多留一个，
    写回文件时也只会被当成普通文字，等于白留。 */
const PASTE_KEEP = new Set(["B", "STRONG", "MARK", "CODE", "A", "BR", "P", "DIV", "LI", "UL", "OL"]);

/**
 * 洗一段外来 HTML：只留白名单标签，其余要里面的字。
 *
 * **用 DOMParser 不用 innerHTML**：前者产出的文档是惰性的（不执行脚本、
 * 不加载远端资源），而且面板里有源码审计禁 innerHTML。
 */
function cleanHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const walk = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return escapeHtml(node.textContent ?? "");
    if (!(node instanceof Element)) return "";
    const inner = [...node.childNodes].map(walk).join("");
    if (!PASTE_KEEP.has(node.tagName)) return inner;
    if (node.tagName === "BR") return "<br>";
    if (node.tagName === "A") {
      const href = node.getAttribute("href") ?? "";
      // 不安全的 href 只留文字 —— 和渲染那侧同一条白名单
      return SAFE_HREF.test(href) ? `<a href="${escapeHtml(href)}">${inner}</a>` : inner;
    }
    // 属性一律丢掉：style / class / data-* 没有一个是我们认得的
    return `<${node.tagName.toLowerCase()}>${inner}</${node.tagName.toLowerCase()}>`;
  };
  return [...doc.body.childNodes].map(walk).join("");
}

/**
 * 编辑态（稿子 #recap-editor）。阅读态和编辑态**共用同一张卡**，只换中间那一块。
 *
 * 草稿的落盘由后台做，面板只负责防抖后发 `saveDraft` —— 面板不碰 IndexedDB（§4.3）。
 */
/**
 * 还在 500ms 防抖里、没落盘的草稿（两种编辑器都算）。侧栏一关 / 藏起来，定时器可能就跟着页面没了 ——
 * 那半秒里打的字就丢了。所以 pagehide、visibilitychange(hidden) 时把它们马上落掉（fix round 1）。
 */
const pendingDrafts = new Set<() => void>();
let pageHideWatched = false;
export function flushPendingDrafts(): void {
  for (const flush of [...pendingDrafts]) flush();
  // 选择页攒着的选择同理：侧栏一关就没人点「返回」了
  flushPicker();
}
function watchPageHide(): void {
  if (pageHideWatched) return;
  pageHideWatched = true;
  window.addEventListener("pagehide", flushPendingDrafts);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushPendingDrafts();
  });
}

interface EditorOpts {
  /** 存草稿（停字 500ms / 粘图 / Esc）。images = 这一下新粘的。缺省 = 这张卡的 saveDraft */
  draft?: (text: string, images: Array<{ path: string; base64: string }>) => void;
  /**
   * 保存（✓ / ⌘Enter）。root = 编辑区（建卡要从里面取图）。false = 没发；发了回后台的回应（或 true）——
   * 回应是「被拒」时等着的草稿照落。缺省 = 这张卡的 saveRecap
   */
  save?: (text: string, root: HTMLElement) => unknown;
  /** 粘图的路径前缀。题解草稿是 `<卡片目录>/`；建卡之前没有目录 → ""（createCard 要 `assets/…`） */
  imagePrefix?: string;
  /** 编辑区空着时那句灰字（稿子 data-ph「写点自己的…」） */
  placeholder?: string;
  label?: string;
  /** 卡片顶上那一行（芯片，展开的属性面板跟在它后面）。网页 / 笔记卡才有 —— LeetCode 的编辑态和原来一样只有编辑区 */
  top?: HTMLElement[];
  /** 编辑区上面、同一个 .note-card 里的东西（标题框、来源链接）。有它才套 .note-card */
  lead?: HTMLElement[];
  /** 编辑器建好之后把「记一笔草稿」交出去（标题框改了也要落盘，和正文同一个防抖） */
  onReady?: (api: { dirty: () => void }) => void;
}

function recapEditorCard(view: RecapEditorView, send: Send, opts: EditorOpts = {}): HTMLElement {
  const card = el("section", "recap");
  const wrapEl = el("div", "recap-editor");
  const draft =
    opts.draft ?? ((text: string, images: Array<{ path: string; base64: string }>) =>
      send({ v: 1, type: "saveDraft", cardId: view.cardId, text, images }));
  const saveNow = (): void => {
    // 建卡带的是编辑区里的全文：等着的那一下防抖草稿撤掉 —— 不然它在 createCard 清掉 newDraft 之后
    // 又落一份旧的回去（fix round 1）。题解那条（saveRecap）后台从草稿里取正文，不撤，照旧
    if (opts.save) {
      const sent = opts.save(md(), ta);
      if (sent === false) return;
      // 等着的那一下先压住（不在建卡途中又落一份），**建成了才撤**：被拒（标题不对、不是网页…）的话
      // 那半秒的字还得落进草稿 —— 不然侧栏一关就没了
      const held = timer !== undefined;
      clearTimeout(timer);
      timer = undefined;
      saving = true;
      void Promise.resolve(sent).then((res) => {
        saving = false;
        // ✓ 之后、回应之前又打了字（fix round 2）：只撤**保存那一刻**等着的那一下（上面已撤），新的那一下得留着 ——
        // 它落的是编辑区全文，建成了后台 adoptNewDraft 把它并进新卡的草稿，被拒了它就是这页的草稿
        if (deferred !== null) return fire(true); // 新的那一下途中到点了、压着没发：现在发
        if (timer !== undefined) return; // 新的那一下还没到点：照常到点落
        if (!refusedReply(res)) cancelDraft();
        else if (held) fire();
      });
    } else if (timer !== undefined || md() !== opened) {
      // 500ms 防抖里还有没落盘的字：撤掉那一下，全文跟着 saveRecap 一起走（后台先换草稿再推）。
      // 不能先 flush 再发 —— saveDraft / saveRecap 是两条并发消息，后台不保证先写完草稿。
      // 子项目 3 之前（✓ 和 ⌘Enter 都只发 saveRecap）就丢最后半秒的字（Task 4 审查）。
      // 防抖**刚**落过也一样（Task 9）：那条 saveDraft 可能还在路上 —— 只要字和打开时后台给的那份不同，就带上全文
      cancelDraft();
      send({ v: 1, type: "saveRecap", cardId: view.cardId, text: md() });
    } else {
      send({ v: 1, type: "saveRecap", cardId: view.cardId });
    }
  };
  const imagePrefix = opts.imagePrefix ?? `${view.dir}/`;
  /**
   * 所见即所得：编辑区就是**渲染后的样子**，和阅读态同一套渲染
   * （`renderBlocks(parseMarkdown(...))`）。
   *
   * 2C-2 这里是个 textarea，框里直接显示 `==**分析一，**==` —— 真机上第一眼
   * 就被否了，而且**那本来就是偏离稿子**：稿子那个编辑器是 contenteditable，
   * 存的时候才把 `<mark>` 转回去（第 2298 行的 toMarkdown）。
   */
  const ta = el("div", "recap-input");
  ta.id = "recap-draft";
  // 写属性不写属性值对应的那个 property：jsdom 没实现 `contentEditable`，
  // 赋给 property 不会反映到属性上，于是测试里量不到它。
  ta.setAttribute("contenteditable", "true");
  ta.spellcheck = false;
  ta.setAttribute("role", "textbox");
  ta.setAttribute("aria-multiline", "true");
  ta.setAttribute("aria-label", opts.label ?? t("ed.edit"));
  if (opts.placeholder) ta.dataset.ph = opts.placeholder;
  ta.append(renderBlocks(parseMarkdown(view.text), view.images, { tags: false }));

  /** 当前内容的 markdown。存的是它，不是 DOM。 */
  const md = (): string => domToMarkdown(ta);
  /** 打开时后台给的那份（按同一个 md() 算，免得渲染往返的差异被当成改过）。字和它不同，保存就带全文 */
  const opened = md();

  const foot = el("div", "editor-foot");
  const tools = el("div", "editor-tools");
  tools.setAttribute("role", "toolbar");
  const stateEl = el("span", "draft-state", view.stateText);
  const countEl = el("span", "draft-count", t("ed.chars", { n: view.count }));
  const save = el("button", "save-dot");
  save.setAttribute("aria-label", t("ed.save"));
  save.title = t("ed.saveTip");
  save.append(icon("saveRecap"));

  /** 打字停下 500ms 才落盘：每个字符一次 IndexedDB 写会卡，只在关闭时存又会被
      MV3 杀掉的 worker 吃掉（§6.3 要的恰恰是「不静默丢失」）。 */
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** 建卡还在路上（✓ 发了、回应没到） */
  let saving = false;
  /** 建卡途中到点的那一下：先压着 —— 这时落 newDraft 会被 createCard 收尾的 clearNewDraft 清掉。回应一到就发 */
  let deferred: string | null = null;
  /** now = 不等建卡回应（面板藏起来 / 关掉：回应可能永远等不到，先落下再说） */
  const fire = (now = false): void => {
    timer = undefined;
    if (saving && !now) {
      deferred = md();
      return; // pendingDrafts 留着 flush：途中关面板照样落
    }
    deferred = null;
    pendingDrafts.delete(flush);
    delete card.dataset.saving;
    // 这 500ms 里如果后台推过一份新 view，updateEditorFoot 没敢直接盖 footer，
    // 把它存在了 card 上（见 takePendingFoot）—— 闸刚打开，先把它应用掉，
    // 不然它就跟着这次 setTimeout 一起被吃掉，永远不会显示。
    const pending = takePendingFoot(card);
    if (pending) {
      stateEl.textContent = pending.stateText;
      countEl.textContent = t("ed.chars", { n: pending.count });
    } else {
      stateEl.textContent = t("ed.saved");
    }
    draft(md(), []);
  };
  /** 等着的那一下马上落（面板藏起来 / 关掉，见 flushPendingDrafts） */
  const flush = (): void => {
    if (timer === undefined && deferred === null) return;
    clearTimeout(timer);
    fire(true);
  };
  const cancelDraft = (): void => {
    clearTimeout(timer);
    timer = undefined;
    pendingDrafts.delete(flush);
    delete card.dataset.saving;
  };
  const dirty = (): void => {
    // 存着的这一下别让后台的旧 footer 盖回来（见 updateEditorFoot）
    card.dataset.saving = "1";
    // 字数按**看得见的字**算，不是按 markdown 源码 —— `**粗体**` 是 2 不是 6
    countEl.textContent = t("ed.chars", { n: countChars(ta.textContent ?? "") });
    stateEl.textContent = t("ed.saving");
    clearTimeout(timer);
    timer = setTimeout(fire, 500);
    pendingDrafts.add(flush);
    watchPageHide();
  };
  ta.addEventListener("input", dirty);
  opts.onReady?.({ dirty });

  /** 用一个标签把选中的那段包起来。没有原生命令的那两个（mark / code）走这条。 */
  const wrapSelection = (tag: "mark" | "code"): void => {
    const picked = window.getSelection()?.toString() ?? "";
    document.execCommand("insertHTML", false, `<${tag}>${escapeHtml(picked)}</${tag}>`);
  };

  const runTool = (mark: ToolMark): void => {
    // **编辑器不可见时一律不生效。** 稿子注释点名过这个坑：「看不见的 textarea ——
    // 用户点了没反应，而数据已经被改了」。
    if (!ta.isConnected || wrapEl.hidden) return;
    // 链接要问地址：选区在 focus / 对话框之前先拿下来（focus 之后有的环境会把它收起）
    const picked = mark === "link" ? takeSelection() : null;
    ta.focus();
    // 不置这一下，浏览器出的是 `<span style="font-weight:bold">` 而不是 `<b>`
    document.execCommand("styleWithCSS", false, "false");
    switch (mark) {
      case "bold":
        document.execCommand("bold");
        break;
      case "ul":
        document.execCommand("insertUnorderedList");
        break;
      case "ol":
        document.execCommand("insertOrderedList");
        break;
      case "hl":
        wrapSelection("mark");
        break;
      case "code":
        // 跨行 / 空行 → 代码块；选中一段字 → 行内代码（照旧）
        if (!codeButton(ta)) wrapSelection("code");
        break;
      case "link":
        // 取消了就什么都没改：不记草稿
        if (!insertLink(ta, picked!)) return;
        break;
    }
    dirty();
  };

  /* ── 斜杠命令（spec §9.1）：行首打 / 弹菜单 ── */
  const menu = el("div", "slash-menu");
  menu.setAttribute("role", "listbox");
  menu.setAttribute("aria-label", t("ed.insert"));
  menu.hidden = true;
  let menuItems: Array<{ id: SlashCommand }> = [];
  let active = 0;
  let menuLang = "";
  const closeMenu = (): void => {
    menu.hidden = true;
    menuItems = [];
  };
  const paintMenu = (): void => {
    menu.replaceChildren();
    menuItems.forEach((c, i) => {
      const item = filterSlash("").find((x) => x.id === c.id)!;
      const row = el("div", "slash-item");
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(i === active));
      row.append(el("span", undefined, t(`slash.${item.id}`)), el("small", undefined, item.hint));
      // mousedown 不抢焦点：点菜单时光标还留在编辑区那一行
      row.addEventListener("mousedown", (e) => {
        e.preventDefault();
        runSlash(c.id);
      });
      menu.append(row);
    });
  };
  const refreshMenu = (): void => {
    const block = ta.isConnected ? blockAtCaret(ta) : null;
    const parsed = block && /^(P|DIV)$/.test(block.tagName) ? parseSlash(block.textContent ?? "") : null;
    const found = parsed ? filterSlash(parsed.query) : [];
    if (!parsed || found.length === 0) {
      closeMenu();
      return;
    }
    menuLang = parsed.lang;
    menuItems = found.map((c) => ({ id: c.id }));
    active = Math.min(active, menuItems.length - 1);
    menu.hidden = false;
    paintMenu();
  };
  const runSlash = (id: SlashCommand): void => {
    const block = blockAtCaret(ta);
    closeMenu();
    active = 0;
    if (!block) return;
    if (id === "code") {
      toCodeBlock(block, menuLang);
      dirty();
    } else if (id === "hl") {
      startHighlight(block);
      dirty();
    } else {
      clearBlock(block);
      runTool(id);
    }
  };
  ta.addEventListener("input", refreshMenu);
  // #标签 实时上色（不改 DOM，见 paintTags）
  ta.addEventListener("input", () => paintTags(ta));
  queueMicrotask(() => paintTags(ta));
  ta.addEventListener("keydown", (e) => {
    if (!menu.hidden && menuItems.length > 0) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const n = menuItems.length;
        active = (active + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
        paintMenu();
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        e.stopImmediatePropagation();
        runSlash(menuItems[active]!.id);
        return;
      }
      if (e.key === "Escape") {
        // 只关菜单，不关编辑器
        e.preventDefault();
        e.stopImmediatePropagation();
        closeMenu();
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.isComposing) {
      const block = blockAtCaret(ta);
      const lang = block && block.tagName !== "PRE" ? parseFence(block.textContent ?? "") : null;
      if (block && lang !== null) {
        e.preventDefault();
        toCodeBlock(block, lang);
        dirty();
        return;
      }
      if (enterInCode(ta)) {
        e.preventDefault();
        dirty();
      }
    }
  });

  for (const t of view.tools) {
    const b = el("button", undefined, t.label);
    b.type = "button";
    b.title = t.title;
    b.dataset.md = t.md;
    // 链接是图标按钮（稿子 2043）：没字，读屏读 title
    if (t.md === "link") {
      b.append(linkIcon());
      b.setAttribute("aria-label", t.title);
    }
    b.addEventListener("click", () => runTool(t.md));
    tools.append(b);
  }

  save.addEventListener("click", saveNow);

  ta.addEventListener("keydown", (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key === "Enter") {
      e.preventDefault();
      saveNow();
      return;
    }
    if (mod && e.key.toLowerCase() === "k") {
      e.preventDefault();
      runTool("link");
      return;
    }
    if (mod && e.key.toLowerCase() === "b") {
      e.preventDefault();
      runTool("bold");
      return;
    }
    if (mod && e.key.toLowerCase() === "e") {
      e.preventDefault();
      runTool("hl");
      return;
    }
    if (e.key === "Escape") {
      // 关掉编辑器，**但不丢草稿**（§6.3：离开不静默丢失未保存内容）
      e.preventDefault();
      draft(md(), []);
    }
  });

  /** 粘贴与拖拽是同一段逻辑，差别只在从哪取 File（稿子注释） */
  const takeImages = async (files: File[]): Promise<void> => {
    const images: Array<{ path: string; base64: string }> = [];
    for (const f of files) {
      const ext = extForMime(f.type);
      if (!ext) {
        stateEl.textContent = t("ed.badImage", { type: f.type || t("ed.unknownType") });
        continue;
      }
      const bytes = new Uint8Array(await f.arrayBuffer());
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      const hash = [...new Uint8Array(digest)]
        .slice(0, 8)
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      let bin = "";
      for (const b of bytes) bin += String.fromCharCode(b);
      const rel = `assets/${hash}${ext}`;
      const base64 = btoa(bin);
      images.push({ path: `${imagePrefix}${rel}`, base64 });
      // alt 留空：文件名是时间戳，当图注是纯噪音（稿子注释）。
      // 所见即所得了，所以插的是**一张真的图**，不是一行 `![](…)`。
      //
      // **显示用 data URL，路径记在 data-src**（2026-12-02）。原先插的是相对路径，
      // 而它相对的是 chrome-extension://… —— 粘进去当场就是一张裂图，
      // 看起来像「加不了图」。domToMarkdown 写回时认 data-src。
      const dataUrl = `data:${f.type};base64,${base64}`;
      ta.focus();
      document.execCommand("insertImage", false, dataUrl);
      for (const img of ta.querySelectorAll<HTMLImageElement>("img:not([data-src])")) {
        if (img.getAttribute("src") === dataUrl) img.dataset.src = rel;
      }
    }
    if (images.length > 0) {
      countEl.textContent = t("ed.chars", { n: countChars(ta.textContent ?? "") });
      draft(md(), images);
    }
  };

  ta.addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
    if (files.length > 0) {
      e.preventDefault();
      void takeImages(files);
      return;
    }
    // 从网页上粘一段过来会带一大坨 HTML（`<span style>`、`<div class>`、表格…）。
    // 所见即所得之后这些东西会**原样长在编辑区里**，所以必须洗 ——
    // 2C-2 那会儿是 textarea，浏览器只会把纯文本塞进去，没有这个问题。
    const html = e.clipboardData?.getData("text/html") ?? "";
    const text = e.clipboardData?.getData("text/plain") ?? "";
    if (html === "" && text === "") return;
    e.preventDefault();
    document.execCommand("insertHTML", false, html === "" ? escapeHtml(text) : cleanHtml(html));
  });
  /**
   * 拖拽态：**整块压一层淡绿 + 虚线框，不弹遮罩层**（稿子注释：330px 的面板里
   * 一个盖住正文的提示框，比它要提示的那件事更打断人）。
   *
   * dragover 必须 preventDefault，否则浏览器会按默认行为「在新标签页打开这张图」，
   * drop 根本不会触发。
   */
  const dropping = (on: boolean): void => {
    wrapEl.classList.toggle("dropping", on);
  };
  ta.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropping(true);
  });
  ta.addEventListener("dragleave", () => dropping(false));
  ta.addEventListener("drop", (e) => {
    dropping(false);
    const files = [...(e.dataTransfer?.files ?? [])].filter((f) => f.type.startsWith("image/"));
    if (files.length === 0) return;
    e.preventDefault();
    void takeImages(files);
  });

  foot.append(tools, stateEl, countEl, save);
  wrapEl.append(ta, menu, foot);
  if (opts.top) card.append(...opts.top);
  if (opts.lead) {
    const noteCard = el("div", "note-card");
    noteCard.append(...opts.lead, wrapEl);
    card.append(noteCard);
  } else {
    card.append(wrapEl);
  }
  return card;
}

/** 属性值里的引号也要转：链接地址放进 href="…" */
function escapeAttr(text: string): string {
  return escapeHtml(text).replace(/"/g, "&quot;");
}

/**
 * 「链接 ⌘K」（稿子 2043）：选中的字变成链接。选中的本身是个网址 → 链到它自己；否则问一次地址。
 * 地址过同一条白名单（SAFE_HREF，渲染和粘贴两侧用的那条）—— javascript: 之类不进正文。
 * 返回 false = 没插（取消了 / 地址不合格）。
 */
function takeSelection(): { text: string; range: Range | null } {
  const sel = window.getSelection();
  return { text: sel?.toString() ?? "", range: sel && sel.rangeCount > 0 ? sel.getRangeAt(0).cloneRange() : null };
}

function insertLink(ta: HTMLElement, { text: picked, range }: { text: string; range: Range | null }): boolean {
  const own = picked.trim();
  const href = SAFE_HREF.test(own) && !/\s/.test(own) ? own : (window.prompt(t("ed.linkPrompt"), "https://") ?? "").trim();
  if (!href || href === "https://" || !SAFE_HREF.test(href)) return false;
  // 问地址那一下焦点去了对话框：把选区放回去再插
  ta.focus();
  const sel = window.getSelection();
  if (sel && range) {
    sel.removeAllRanges();
    sel.addRange(range);
  }
  document.execCommand("insertHTML", false, `<a href="${escapeAttr(href)}">${escapeHtml(picked || href)}</a>`);
  return true;
}

/** 链接按钮的图标，path 抄稿子 2043 */
function linkIcon(): SVGSVGElement {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  for (const [k, v] of [["width", "14"], ["height", "14"], ["viewBox", "0 0 16 16"], ["fill", "none"], ["stroke", "currentColor"],
    ["stroke-width", "1.6"], ["stroke-linecap", "round"], ["aria-hidden", "true"]]) svg.setAttribute(k!, v!);
  const path = document.createElementNS(NS, "path");
  path.setAttribute("d", "M6.5 9.5l3-3M7 4.5l1-1a2.8 2.8 0 0 1 4 4l-1 1M9 11.5l-1 1a2.8 2.8 0 0 1-4-4l1-1");
  svg.append(path);
  return svg;
}

/**
 * 题解卡（稿子 02 屏）的阅读态。
 */
function recapCard(recap: RecapView, send: Send): HTMLElement {
  if (recap.note) return noteRecapCard(recap, recap.note, send);
  const card = el("section", "recap");

  // 内容标记用 .chip（蓝），不是 .selected-tag（绿，那是「这个值被选中了」）
  // 卡片左上的属性显示位（图钉选，缺省来源）；点开就地改属性（spec §3.3）
  const [head, ...pop] = attrHead(recap, send, "LeetCode");
  // 三颗药丸：当前档 ± 1。**必须有预选项** —— 一排没有选中项的按钮就是一个问句，
  // 那是我们不做的 Anki 打分条（稿子 #nextup-ladder 旁边的注释）。
  const nextup = el("span", "val pills nextup");
  for (const p of recap.nextup) {
    const b = el("button", "pill", p.label);
    b.setAttribute("aria-pressed", String(p.current));
    b.addEventListener("click", () =>
      send({ v: 1, type: "setNextDue", cardId: recap.cardId, days: p.days }),
    );
    nextup.append(b);
  }
  if (recap.nextup.length > 0) head!.append(nextup);
  card.append(head!, ...pop);

  // 文档标题在正文**外面**：留在里面会把收起的三行吃掉大半（§6.3 收的是正文）
  if (recap.heading) card.append(renderBlocks([recap.heading], recap.images));

  if (recap.blocks) {
    const body = el("div", "recap-body");
    body.append(renderBlocks(recap.blocks, recap.images));
    card.append(body);
  } else if (recap.emptyText) {
    // 稿子 B 屏：居中一句话 + 整宽主按钮（.empty.note-empty + .cta）
    const empty = el("div", "empty note-empty");
    empty.append(el("p", "", recap.emptyText));
    const write = el("button", "cta", recap.write.label);
    write.disabled = recap.write.disabled;
    if (recap.write.note) write.title = recap.write.note;
    if (!recap.write.disabled) {
      write.addEventListener("click", () =>
        send({ v: 1, type: "openEditor", cardId: recap.cardId }),
      );
    }
    empty.append(write);
    card.append(empty);
  }

  return card;
}

/**
 * 左上芯片 + 它展开的属性面板（spec §3.3；稿子 2016–2025）：[.recap-head, .attr-pop]。
 * 题库里还没这张卡（attrPanel 缺）→ 只有一个不能点的芯片（chipHead），和原来一样
 */
function attrHead(recap: RecapView, send: Send, fallback = ""): HTMLElement[] {
  const text = recap.chip ?? fallback;
  if (!recap.attrPanel || !text) return [chipHead(text)];
  const head = el("div", "recap-head");
  const { chip, region } = attrChip(recap.attrPanel, text, recap.chipTip ?? "", send);
  head.append(chip);
  return [head, region];
}

/**
 * 编辑态的卡（块有 update，不整块重建）：芯片和属性面板跟着后台的新状态换掉，编辑区不动。
 * 只换卡的直接子节点 .recap-head / .attr-pop
 */
function refreshAttrHead(node: HTMLElement, recap: RecapView, send: Send): void {
  const fresh = attrHead(recap, send);
  const old = [...node.children].filter((c) => c.classList.contains("recap-head") || c.classList.contains("attr-pop"));
  if (old.length === 0) return;
  old[0]!.before(...fresh);
  for (const o of old) o.remove();
}

/** 不能点的芯片：还没卡的网页（「写一条」那一屏）、题库里还没这张卡 */
function chipHead(text: string): HTMLElement {
  const head = el("div", "recap-head");
  if (text) {
    const chip = el("span", "chip", text);
    chip.id = "recap-chip";
    chip.title = text;
    head.append(chip);
  }
  return head;
}

/**
 * 网页 / 自己笔记的标题框（稿子 input.note-title）。**改了只在离开框或回车时提交一次**（setTitle）——
 * 每次提交都是一个 commit，不能跟着按键发。空的 / 没变的不发；Esc 放弃改动。
 * 后台最新的标题记在 data-base 上（updateNoteRecap 改它），比对用它，不用建框那一刻的闭包。
 */
function noteTitleInput(cardId: string, title: string, label: string, send: Send): HTMLInputElement {
  const input = el("input", "note-title");
  input.type = "text";
  input.value = title;
  input.dataset.base = title;
  input.setAttribute("aria-label", label);
  const commit = (): void => {
    pendingDrafts.delete(commit);
    const base = input.dataset.base ?? "";
    const next = input.value.replace(/\s+/g, " ").trim();
    if (next === "" || next === base) {
      input.value = base;
      return;
    }
    // 拿掉节点时提交过一次、浏览器又补发一个 blur：同一个值不发第二次（再打字就作废这个记号）
    if (input.dataset.sent === next) return;
    input.dataset.sent = next;
    send({ v: 1, type: "setTitle", cardId, title: next });
  };
  input.addEventListener("blur", commit);
  // 改着没提交时侧栏一关 / 藏起来，blur 不一定来 —— 和草稿一样挂进 pendingDrafts，pagehide / hidden 时提交
  // （flushPendingDrafts）。没改（和 data-base 一样）commit 自己会跳过
  watchPageHide();
  input.addEventListener("input", () => {
    delete input.dataset.sent;
    pendingDrafts.add(commit);
  });
  // 整块被换掉（点了编辑、换了卡…）：被拿掉的节点上 blur 不一定发 —— reconcile 拿掉之前先喊一声（DETACH）
  input.dataset.detach = "";
  input.addEventListener(DETACH, commit);
  input.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      input.blur();
    } else if (e.key === "Escape") {
      e.preventDefault();
      input.value = input.dataset.base ?? "";
      input.blur();
    }
  });
  return input;
}

/** 来源链接（稿子 a.note-src）：保存过的那个网址，新标签页打开 */
function noteSrc(src: { href: string; label: string }): HTMLAnchorElement {
  const a = el("a", "note-src", src.label);
  a.href = src.href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.title = src.href;
  return a;
}

/**
 * 网页卡 / 自己的笔记（稿子 2195–2215）：域名芯片、标题框、保存过的链接、正文，**没有**下一档的胶囊。
 * 编辑走原来那套（··· › 编辑 → openEditor，编辑态见 bodyBlocks）。
 */
function noteRecapCard(recap: RecapView, note: NonNullable<RecapView["note"]>, send: Send): HTMLElement {
  const card = el("section", "recap");
  card.append(...attrHead(recap, send));
  const body = el("div", "note-card");
  // 2026-12-03 用户：「原网页放标题前面吧，然后隔一点距离」
  if (note.src) body.append(noteSrc(note.src));
  body.append(noteTitleInput(recap.cardId, note.title, note.titleLabel, send));
  if (recap.heading) body.append(renderBlocks([recap.heading], recap.images));
  if (recap.blocks) {
    const text = el("div", "recap-body web-body");
    text.append(renderBlocks(recap.blocks, recap.images));
    body.append(text);
  } else if (recap.emptyText) {
    const empty = el("div", "empty note-empty");
    empty.append(el("p", "", recap.emptyText));
    const write = el("button", "cta", recap.write.label);
    write.disabled = recap.write.disabled;
    if (recap.write.note) write.title = recap.write.note;
    if (!recap.write.disabled) write.addEventListener("click", () => send({ v: 1, type: "openEditor", cardId: recap.cardId }));
    empty.append(write);
    body.append(empty);
  }
  card.append(body);
  return card;
}

/**
 * 网页卡的重画：别的照旧整块换新，**标题框留着原来那个**（人可能正在改，光标 / 输入法组合在它身上）。
 * 只把后台的新标题记到 data-base；框没在用时顺手把字也换成新的。
 */
function updateNoteRecap(node: HTMLElement, recap: RecapView, send: Send): void {
  const fresh = recapCard(recap, send);
  const old = node.querySelector<HTMLInputElement>("input.note-title");
  const neu = fresh.querySelector<HTMLInputElement>("input.note-title");
  // 挪节点会让它失焦：正在改的框挪完把焦点和光标放回去
  const typing = old !== null && document.activeElement === old;
  const caret = typing ? [old.selectionStart, old.selectionEnd] as const : null;
  if (old && neu && recap.note) {
    old.dataset.base = recap.note.title;
    if (!typing) old.value = recap.note.title;
    neu.replaceWith(old);
  }
  node.replaceChildren(...fresh.childNodes);
  if (typing && old.isConnected && document.activeElement !== old) {
    old.focus();
    if (caret) old.setSelectionRange(caret[0], caret[1]);
  }
}

/**
 * 还没卡的网页（稿子 #web-empty / #web-new，2218–2242）。没写过：一句话 +「写一条」按钮；
 * 点了（或这页已有草稿）：芯片 + 标题框 + 链接 + 编辑器。草稿按这一页的网址落盘（saveNewDraft），
 * 保存 = createCard（来源 = 这一页，图是编辑区里那几张的 `assets/…`）。
 */
function newCardBlock(nc: NewCardView, send: Send): HTMLElement {
  if (!nc.started && ui.newCardWrite !== nc.url) {
    const empty = el("div", "note-card note-empty");
    empty.id = "web-empty";
    empty.append(el("p", undefined, nc.emptyText));
    // 2026-12-03 用户：「应该是有一个写一条的按钮」—— 稿子 .write-btn：铅笔 + 字，浅绿圆角；还没写就不摆链接
    const write = el("button", "write-btn");
    write.type = "button";
    write.insertAdjacentHTML("beforeend", '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 16-1 5 5-1L21 7l-4-4L4 16Z"/></svg>');
    write.append(nc.write);
    write.id = "web-write";
    write.addEventListener("click", () => {
      ui.newCardWrite = nc.url;
      repaintLatest();
      document.querySelector<HTMLElement>("#web-draft")?.focus();
    });
    empty.append(write);
    return empty;
  }
  const title = el("input", "note-title");
  title.type = "text";
  title.value = nc.title;
  title.setAttribute("aria-label", nc.titleLabel);
  let dirty: (() => void) | null = null;
  // 标题也是草稿的一部分：和正文同一个防抖落盘
  title.addEventListener("input", () => dirty?.());
  const card = recapEditorCard(nc.editor, send, {
    imagePrefix: "",
    placeholder: nc.placeholder,
    label: t("note.writeLabel"),
    top: [chipHead(nc.chip)],
    lead: [noteSrc(nc.src), title],
    onReady: (api) => {
      dirty = api.dirty;
    },
    draft: (text, images) =>
      send({ v: 1, type: "saveNewDraft", url: nc.url, title: title.value, text, images }),
    save: (text, root) => {
      // 编辑区里还在的图（粘了又删的不带）：src 是 data URL，data-src 是 createCard 要的 assets/… 路径
      const images = [...root.querySelectorAll<HTMLImageElement>("img[data-src]")]
        .map((img) => ({ path: img.dataset.src ?? "", src: img.getAttribute("src") ?? "" }))
        .filter((x) => x.path.startsWith("assets/") && x.src.startsWith("data:") && x.src.includes(","))
        .map((x) => ({ path: x.path, base64: x.src.slice(x.src.indexOf(",") + 1) }))
        .filter((x, i, all) => all.findIndex((y) => y.path === x.path) === i);
      // 什么都没写不建卡（稿子 #web-save：空的不存）
      if (text.trim() === "" && images.length === 0) return false;
      return (
        send({
          v: 1,
          type: "createCard",
          url: nc.url,
          title: title.value.replace(/\s+/g, " ").trim() || nc.title,
          text,
          images,
        }) ?? true
      );
    },
  });
  card.id = "web-new";
  card.querySelector<HTMLElement>(".recap-input")!.id = "web-draft";
  card.querySelector<HTMLElement>(".save-dot")!.id = "web-save";
  return card;
}

/**
 * 菜单项的线性图标。path 逐字抄自稿子（`kerno-ui.html` 的 .recap-actions）。
 *
 * 用 createElementNS 一个节点一个节点地建 —— SVG 不在 HTML 命名空间里，
 * createElement("svg") 建出来的东西浏览器不认；而 innerHTML 那条路这个项目不走
 * （markdownDom.ts 有一条审计盯着同一件事）。
 */
const ICON_PATH: Record<MenuAction | "saveRecap", string> = {
  saveRecap: "m5 13 4 4L19 7",
  shareRecap: "M8 8H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10a2 2 0 0 0-2-2h-2M12 15V2m-4 4 4-4 4 4",
  // 和「本题」的分享同一个图标：两边的「分享」是同一件事，只是分享的东西不同
  shareDaily: "M8 8H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10a2 2 0 0 0-2-2h-2M12 15V2m-4 4 4-4 4 4",
  editRecap: "m4 16-1 5 5-1L21 7l-4-4L4 16Zm11-11 4 4M3 23h18",
  // 稿子 #recap-noreview：一个圈 + 一道斜线
  toggleSkip: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18ZM5.6 5.6l12.8 12.8",
  // 稿子 #today-attrs：一个标签
  pickAttr: "M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9-9-9ZM8 6.5a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3Z",
};

function icon(action: MenuAction | "saveRecap"): SVGSVGElement {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(NS, "path");
  path.setAttribute("d", ICON_PATH[action]);
  svg.append(path);
  return svg;
}

/** 标题栏右槽那个 ··· 菜单。**默认收着**，点 ··· 才展开（稿子就是这样）。 */
/**
 * 挂在 wrap 上这一轮（build 或某次 update）该用的 AbortController。
 *
 * **两份活都归它管**：
 * 1. 每个菜单项按钮的点击监听 —— 这些监听闭包住这一轮的菜单项和处理器（题解菜单或「今天」菜单，
 *    如 recap 的 `source` 内容、`cardId`），菜单节点现在会被 `update` 原地复用，不摘旧的就会在同一个
 *    按钮上叠出一层又一层旧监听，点一下同时触发好几个版本的 recap（复制复制出
 *    编辑前的原文，就是这条路径没摘干净）。
 * 2. 挂在 `document` 上的「点别处 / 按 Esc 关掉」—— 这是原来就有的理由：
 *    面板一天重画几百次，不摘的话就有几百个监听等同一个 click。
 *
 * 单份、模块级，前提和原来一样：同一时刻只有一个面板、一棵菜单在用它。
 * 两棵菜单同时开着会互相摘对方的监听 —— 这不是这次改的新问题，是原来就有的
 * 假设，这里没有放大它。
 */
let menuListeners: AbortController | null = null;

/**
 * ··· 里的「属性」展开了没有（稿子 #today-attrs / #recap-attrs-open：点「属性」才露出下面那排勾选框）。
 * 菜单一关就收回去 —— 下次打开还是只有「属性」一行。模块级，理由同 menuListeners。
 */
let attrsMenuOpen = false;

/** 菜单里属性选项前那一行「属性」。它不是 MenuItemView：不发消息，只开合 */
function paintAttrHeader(b: HTMLButtonElement, signal: AbortSignal): void {
  b.replaceChildren(icon("pickAttr"), el("span", undefined, t("menu.attrs")));
  b.disabled = false;
  b.removeAttribute("title");
  b.className = "attr-head";
  b.dataset.action = "attrHead";
  delete b.dataset.value;
  b.setAttribute("role", "menuitem");
  b.removeAttribute("aria-checked");
  b.setAttribute("aria-expanded", String(attrsMenuOpen));
  b.addEventListener(
    "click",
    (e) => {
      e.stopPropagation(); // 不让菜单的「选了就关」把它关掉
      attrsMenuOpen = !attrsMenuOpen;
      b.setAttribute("aria-expanded", String(attrsMenuOpen));
      for (const o of b.parentElement!.querySelectorAll<HTMLElement>(".attr-opt")) o.hidden = !attrsMenuOpen;
    },
    { signal },
  );
}

/** 每个动作点下去做什么。没有处理器的项（或禁用的项）点了什么都不发生 */
type MenuHandlers = Partial<Record<MenuAction, (value?: string) => void>>;

/**
 * 给一个菜单项按钮刷一遍该有的样子：图标、文案、disabled、title，和它的点击
 * 监听。**build 和 update 共用这一份**，不管这个按钮是刚建出来的空壳（build）
 * 还是已经在页面上挂过一轮旧监听的老节点（update），都从头走这同一条路径去填 ——
 * 不枚举「这次到底哪个字段变了」，整组重新来一遍，旧监听在调用前已经被
 * `signal` 的那个 controller 摘掉了（见 `attachMenuListeners`）。
 */
function paintMenuItem(
  b: HTMLButtonElement,
  item: MenuItemView,
  handlers: MenuHandlers,
  signal: AbortSignal,
): void {
  b.removeAttribute("aria-expanded");
  // 属性选项（稿子 .attr-show）：勾选框 + 名字，缩进在「属性」下面，收着时不出
  if (item.checked !== undefined) {
    const box = el("span", "attr-box");
    box.setAttribute("aria-hidden", "true");
    b.replaceChildren(box, el("span", undefined, item.label));
    b.className = "attr-opt";
    b.hidden = !attrsMenuOpen;
  } else {
    b.replaceChildren(icon(item.action), el("span", undefined, item.label));
    b.className = "";
    b.hidden = false;
  }
  b.disabled = item.disabled;
  if (item.note) b.title = item.note;
  else b.removeAttribute("title");
  b.dataset.action = item.action;
  // 单选项（属性显示位）：role / aria-checked 说清楚哪一个是当前的
  if (item.checked !== undefined) {
    b.setAttribute("role", "menuitemradio");
    b.setAttribute("aria-checked", String(item.checked));
  } else {
    b.setAttribute("role", "menuitem");
    b.removeAttribute("aria-checked");
  }
  if (item.value !== undefined) b.dataset.value = item.value;
  else delete b.dataset.value;
  const handler = item.disabled ? undefined : handlers[item.action];
  if (handler) b.addEventListener("click", () => handler(item.value), { signal });
}

function setMenuOpen(wrap: HTMLElement, open: boolean): void {
  const toggle = wrap.querySelector<HTMLButtonElement>(".recap-menu")!;
  const menu = wrap.querySelector<HTMLElement>(".recap-actions")!;
  if (!open && attrsMenuOpen) {
    attrsMenuOpen = false;
    for (const o of menu.querySelectorAll<HTMLElement>(".attr-opt")) o.hidden = true;
    menu.querySelector(".attr-head")?.setAttribute("aria-expanded", "false");
  }
  menu.hidden = !open;
  toggle.setAttribute("aria-expanded", String(open));
}

/**
 * 给 wrap 里的菜单挂这一轮该有的监听。build 和 update 都调它 ——
 * 菜单项和处理器不管在两次调用之间怎么变，监听永远是**当下**这一份的，
 * 不会有「挂的时候是旧数据」这件事（见上面 `menuListeners` 的注释）。
 *
 * 不碰 `menu.hidden`：开没开不是这个函数的事，是 `setMenuOpen` 的事 ——
 * 这正是「菜单在 update 里原地不动」的全部含义：这里没有任何一行会把
 * 已经开着的菜单关掉。
 */
function attachMenuListeners(wrap: HTMLElement, items: MenuItemView[], handlers: MenuHandlers): void {
  const menu = wrap.querySelector<HTMLElement>(".recap-actions")!;
  // 属性选项前插一行「属性」（稿子）。null = 那一行
  const first = items.findIndex((x) => x.checked !== undefined);
  const rows: Array<MenuItemView | null> = first < 0 ? items : [...items.slice(0, first), null, ...items.slice(first)];
  // 按钮数量跟着行数走；通常不会变，但不假设它不会变。
  while (menu.children.length < rows.length) menu.append(el("button", undefined));
  while (menu.children.length > rows.length) menu.lastElementChild?.remove();

  menuListeners?.abort();
  menuListeners = new AbortController();
  const { signal } = menuListeners;

  rows.forEach((item, i) => {
    const b = menu.children[i] as HTMLButtonElement;
    if (item === null) paintAttrHeader(b, signal);
    else paintMenuItem(b, item, handlers, signal);
  });

  // **点别处要关。** 不做这件事的后果不是「菜单一直开着」这么轻 —— 它绝对定位在
  // 药丸上方，开着的时候你点药丸实际点在菜单的空白上，表现为「药丸没反应」。
  // 真机上就是这么撞出来的。
  document.addEventListener(
    "click",
    () => {
      if (!menu.hidden) setMenuOpen(wrap, false);
    },
    { signal },
  );
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape" && !menu.hidden) setMenuOpen(wrap, false);
    },
    { signal },
  );
}

function actionMenu(items: MenuItemView[], handlers: MenuHandlers): HTMLElement {
  const wrap = el("div", "recap-menu-wrap");
  const toggle = el("button", "recap-menu", "···");
  toggle.setAttribute("aria-haspopup", "menu");
  const menu = el("div", "recap-actions");
  menu.hidden = true;
  wrap.append(toggle, menu);

  // 开关这两个监听不认菜单项，挂一次就够 —— 不走 attachMenuListeners 那条
  // 「每轮都摘了重挂」的路，否则 update 几次之后同一个 toggle 上会叠好几份。
  toggle.addEventListener("click", (e) => {
    e.stopPropagation(); // 否则下面那个 document 监听会立刻把它关掉
    setMenuOpen(wrap, menu.hidden);
  });
  // 选了一项也关：留着它盖住正文没有任何意义
  menu.addEventListener("click", () => setMenuOpen(wrap, false));

  attachMenuListeners(wrap, items, handlers);
  return wrap;
}

/**
 * 菜单的 `update`：重新走一遍 `attachMenuListeners`，**不枚举哪个字段变了**。
 *
 * 之前这里只拷 disabled / title 两样，漏了监听本身 —— `source`、`cardId`
 * 都可能在两次重画之间换掉，而「复制」「编辑」的点击处理器闭包住的是
 * build 那一刻的值。只拷字段治不好这个病：`source` 从一段文字变成另一段
 * 文字，null 性没变，没有任何字段表示「这个闭包该报废了」。
 *
 * 所以不枚举：把 build 用的同一条路径（`attachMenuListeners`）原样跑一遍，
 * 旧监听随旧的 `signal` 一起摘掉，新的监听闭包住这一轮的处理器。
 *
 * 不碰 `menu.hidden`：`attachMenuListeners` 本身就不碰它，这正是「开着就还
 * 开着」的全部理由——不需要这里再单独保一下。
 */
function updateActionMenu(wrap: HTMLElement, items: MenuItemView[], handlers: MenuHandlers): void {
  attachMenuListeners(wrap, items, handlers);
}

/** 题解菜单的处理器。「跳过」↔「恢复复习」发 setSkip；没有卡片时（skip 为 null）不发 */
function recapHandlers(recap: RecapView, send: Send): MenuHandlers {
  return {
    toggleSkip:
      recap.skip == null ? undefined : () => send({ v: 1, type: "setSkip", cardId: recap.cardId, skip: !recap.skip }),
    editRecap: () => send({ v: 1, type: "openEditor", cardId: recap.cardId }),
    shareRecap: () => {
      ui.shareOpen = "recap";
      repaintLatest();
    },
  };
}

function todayHandlers(send: Send): MenuHandlers {
  return {
    shareDaily: () => {
      ui.shareOpen = "daily";
      repaintLatest();
    },
    pickAttr: (value) => {
      if (value) send({ v: 1, type: "setAttrSlot", value });
    },
  };
}

/** 当前规则那条梯子在哪一行上。没有那一行（轮次复习）时是 null。 */
function ladderIn(view: PanelView): number[] | null {
  const row = view.settings?.review?.rows.find((r) => r.kind === "pills");
  return row?.kind === "pills" ? row.current : null;
}

/** 选择页标题里那个名字：公司 / 题型看显示名，用户属性就是它自己 */
function pickerName(dimension: PickerDimension, scope: ScopeView): string {
  if (dimension.startsWith("attr:")) return dimension.slice(5);
  const base = pickerNames()[dimension as Exclude<PickerDimension, `attr:${string}`>];
  const key = dimension === "companies" ? "公司" : dimension === "techniques" ? "题型" : null;
  return (key && scope.attrs && attrNameOf(key, scope.attrs.names)) || base;
}

/**
 * 设置页那一串行的消息要先过一道本地闸：「选择 ›」「拧梯子」「还原」都不是
 * 后台消息，是本地开一页 / 攒一份草稿（§5.3 (a) 要求先预览、由人应用）。
 *
 * 从 renderPanel 里原样搬出来的，行为不变。
 */
function settingsSend(view: PanelView, send: Send, repaint: () => void): Send {
  return (msg) => {
    const type = String(msg.type);
    const picker = PICKER_ACTION.exec(type);
    if (picker) {
      openPicker = picker[1] as PickerDimension;
      if (openPicker === "attrEditor") resetAttrEditor();
      return repaint();
    }
    const step = LADDER_ACTION.exec(type);
    if (step) {
      const current = ladderIn(view);
      if (current) {
        ui.ladderDraft = { base: current, steps: toggleStep(ladderOf(current), Number(step[1])) };
      }
      return repaint();
    }
    if (type === "resetLadder") {
      ui.ladderDraft = null;
      return repaint();
    }
    if (type === "pickMethod") {
      ui.methodDraft = msg.value === "round" ? "round" : "interval";
      return repaint();
    }
    if (type === "resetMethod") {
      ui.methodDraft = null;
      return repaint();
    }
    if (type === "openFeedback") {
      ui.feedbackOpen = true;
      return repaint();
    }
    if (type === "repoPick") {
      ui.repo = { ...ui.repo, picked: String(msg.key) };
      return repaint();
    }
    if (type === "repoNew") {
      // 第 1 步「打开 ›」：开建仓页、叫后台开始等；2 秒后补开一次安装页（开在后面）
      ui.repo = { ...ui.repo, watching: true };
      send({ v: 1, type: "openUrl", url: NEW_REPO_URL });
      send({ v: 1, type: "watchNewRepo", on: true });
      if (installTimer === null) {
        installTimer = setTimeout(() => {
          installTimer = null;
          send({ v: 1, type: "openUrl", url: installUrl(), background: true });
        }, INSTALL_AFTER_MS);
      }
      return;
    }
    send(msg);
  };
}

function bodyBlocks(view: PanelView, send: Send, repaint: () => void): Block[] {
  // 引导整屏：只有那一张卡（反馈从工具栏右键打开时照样能写）。
  // 走 settingsSend：选仓库那几屏的本地动作（repoAsk / repoNext / repoPick）在那里接
  const onboarding = view.onboarding;
  if (onboarding) {
    if (ui.feedbackOpen) return [{ key: "feedback", build: () => feedbackCard(), update: () => undefined }];
    const out: Block[] = onboardingCards(onboarding, settingsSend(view, send, repaint)).map((node, i) => ({
      key: `onboarding:${i}`,
      build: () => node,
    }));
    // 只留「出错了」那种（main.ts 的后台出错、没带按钮的红字）—— 同步状态之类这时没意义
    view.notes.forEach((n, i) => {
      if (!n.bad || n.actions.length > 0) return;
      const [node] = notes({ ...view, notes: [n] }, send);
      out.push({ key: `notes:${i}`, build: () => node! });
    });
    return out;
  }
  // picker 盖住整个 pbody：同一时刻只有它一个滚动容器（§7 的那条例外）。
  // 这一轮的 blocks 就只有它一个 —— 等价于今天那条提前 return，
  // 顺带让「settings 不被白建一遍」这件事也成立。
  // 编辑属性：每次重画整块重建（值随后台推回来的状态变），导航留在 attrEditor.ts 的 ui 里
  if (openPicker === "attrEditor" && view.settings?.scope.attrs) {
    const settingsView = view.settings;
    return [
      {
        key: "attr-editor",
        build: () =>
          renderAttrEditor(
            settingsView.scope,
            send,
            () => {
              openPicker = null;
              repaint();
            },
            repaint,
            settingsView.canEditAttrs !== false,
          ),
      },
    ];
  }
  // 这一轮不画选择页（切走了、后台换了页）：攒着的选择不能留到下次打开
  if (!(openPicker && openPicker !== "attrEditor" && view.settings)) flushPicker();
  if (openPicker && view.settings) {
    const dim = openPicker;
    const scope = view.settings.scope;
    return [
      {
        key: `picker:${dim}`,
        build: () =>
          renderPicker(dim, scope, send, () => {
            openPicker = null;
            repaint();
          }),
        // **什么都不做。** 搜索词、在哪一层、滚动位置只活在 DOM 里，重画一次就丢了
        // （勾选由这一页自己记着、关页时发，后台推回的状态不必重画这一页）。声明空 update = 「这一块我自己管」,
        // 它换掉的是 renderPanel 原先那条 `pickerNode?.isConnected` 早退，
        // 和 main.ts 那条 `#scope-picker` 存在就不重画的豁免。
        update: () => {},
      },
    ];
  }

  const out: Block[] = [];
  // settings 和 notes 返回的是**一串**节点，而一个 block 只产出一个节点,
  // 所以逐个给 key。它们都是「重建」块，所以这里**先建好再包进 build** ——
  // 多建一次的成本和今天一模一样（今天也是每次重画都建），而换成惰性
  // 就得把 settings() 调用拆进 n 个闭包里，那才是绕路。
  if (view.settings) {
    const send2 = settingsSend(view, send, repaint);
    settings(view.settings, send2).forEach((node, i) =>
      out.push({ key: `settings:${i}`, build: () => node }),
    );
  }

  // 阅读态和编辑态共用同一张卡，只换中间那一块（稿子注释）
  const editor = view.recapEditor;
  const recap = view.recap;
  const newCard = view.newCard ?? null;
  if (!newCard) ui.newCardWrite = null;
  else if (ui.newCardWrite !== null && ui.newCardWrite !== newCard.url) ui.newCardWrite = null;
  if (editor) {
    // 网页 / 笔记卡的编辑态：芯片、标题框、链接留在编辑区上面（稿子 web-edit：正文就地可改，标题照旧）
    const note = recap && recap.cardId === editor.cardId ? (recap.note ?? null) : null;
    out.push({
      key: `editor:${editor.cardId}`,
      build: () =>
        note
          ? recapEditorCard(editor, send, {
              top: recap ? attrHead(recap, send) : [chipHead("")],
              lead: [...(note.src ? [noteSrc(note.src)] : []), noteTitleInput(editor.cardId, note.title, note.titleLabel, send)],
            })
          : recapEditorCard(editor, send),
      update: (node) => {
        updateEditorFoot(node, editor);
        // 网页 / 笔记卡编辑时芯片和属性面板也在卡上：属性改了要跟着变（编辑区本身不动）
        if (note && recap) refreshAttrHead(node, recap, send);
      },
    });
  } else if (recap?.note) {
    // 网页卡有一个瞬时状态：标题框（人可能正在改）。它以外照旧整块换新（updateNoteRecap）
    out.push({ key: `recap:${recap.cardId}`, build: () => recapCard(recap, send), update: (node) => updateNoteRecap(node, recap, send) });
  } else if (recap) {
    // 题解卡**没有瞬时状态**：菜单在 bar 里，药丸是 aria-pressed，
    // 正文是渲染出来的。所以不声明 update，照旧重建。
    out.push({ key: `recap:${recap.cardId}`, build: () => recapCard(recap, send) });
  } else if (newCard) {
    // 写了之后编辑区有瞬时状态（光标、输入法、撤销栈）：key 带上「写没写」，换态整块重建，
    // 写着的时候只更新脚注（同题解编辑器）。没写的那一屏没有瞬时状态，照旧重建
    const started = newCard.started || ui.newCardWrite === newCard.url;
    out.push({
      key: `new:${newCard.url}:${started ? "edit" : "empty"}`,
      build: () => newCardBlock(newCard, send),
      ...(started ? { update: (node: HTMLElement) => updateEditorFoot(node, newCard.editor) } : {}),
    });
  }

  if (ui.feedbackOpen) {
    // 反馈开着：内容区只放这张卡。有 update：重画时节点不换，打到一半的字都在
    return [{ key: "feedback", build: () => feedbackCard(), update: () => undefined }];
  }
  const searching = view.search === true && ui.searchOpen && ui.search.q.trim() !== "";
  if (searching) {
    out.push({ key: `results:${ui.search.results?.q ?? ""}`, build: () => searchResults(send) });
  } else if (view.rows.length > 0) {
    out.push({ key: "list", build: () => list(view, send) });
  }
  if (view.empty && !searching) {
    const text = view.empty;
    const action = view.emptyAction ?? null;
    out.push({
      key: "empty",
      build: () => {
        const p = el("p", "empty", text);
        // 没连上时的「去设置」。主界面不再有任何连接 UI，只留这一个入口（spec §五）
        if (action) {
          const b = el("button", "link", action.label);
          b.type = "button";
          b.addEventListener("click", () => send({ ...action.payload, v: 1, type: action.type }));
          p.append(b);
        }
        return p;
      },
    });
  }
  notes(view, send).forEach((node, i) => out.push({ key: `notes:${i}`, build: () => node }));
  return out;
}

/**
 * 「今天」顶上的搜索框（spec 今天搜索加题）。停 150ms 才发 —— 搜索在后台本机做，
 * 但每敲一个字都发一条消息也没必要。Esc 清空回到队列。
 */
let searchTimer: ReturnType<typeof setTimeout> | null = null;

function barSearch(send: Send): HTMLElement {
  const box = el("label", "barsearch");
  box.innerHTML = MAG_SVG;
  const input = el("input");
  input.type = "search";
  input.placeholder = t("search.ph");
  input.setAttribute("aria-label", t("search.aria"));
  input.value = ui.search.q;
  const set = (q: string): void => {
    ui.search.q = q;
    if (searchTimer) clearTimeout(searchTimer);
    if (q.trim() === "") {
      ui.search.results = null;
      repaintLatest();
      return;
    }
    searchTimer = setTimeout(() => send({ v: 1, type: "searchProblems", q }), 150);
    // 第一个字：马上把队列换成「正在搜」，不等结果
    if (ui.search.results === null) repaintLatest();
  };
  const close = (): void => {
    ui.searchOpen = false;
    input.value = "";
    set("");
  };
  input.addEventListener("input", () => set(input.value));
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") close();
  });
  const cancel = el("button", "cancel", t("common.cancel"));
  cancel.type = "button";
  cancel.addEventListener("click", (e) => {
    e.preventDefault(); // 在 label 里：不让点击转去聚焦输入框
    close();
  });
  box.append(input, cancel);
  // 一打开就能打字
  queueMicrotask(() => input.focus());
  return box;
}

/** 重画时节点留着；只有「加完清空」这种后台之外的改动要把框里的字对齐回来。 */
function syncSearchBox(n: HTMLElement): void {
  const input = n.querySelector("input");
  if (input && input.value !== ui.search.q) input.value = ui.search.q;
}

function searchResults(send: Send): HTMLElement {
  const wrap = el("div", "search-results");
  const res = ui.search.results;
  if (!res) {
    wrap.append(el("p", "empty", t("search.loading")));
    return wrap;
  }
  if (res.note) wrap.append(el("p", "note", res.note));
  if (res.results.length === 0) {
    wrap.append(el("p", "empty", t("search.none")));
    return wrap;
  }
  const list_ = el("div", "qlist");
  res.results.forEach((r, idx) => {
    // 长得和队列行一样：旗标（有卡 · / 没卡 +）、标题、难度、来源；右边一个「+」（spec 2026-12-03-kerno-generic-ui §4）
    const row = el("div", `q result${r.solved ? "" : " fresh"}${idx % 2 === 1 ? " alt" : ""}`);
    row.append(el("span", "flag", r.solved ? "·" : "+"));
    const main = el("div", "qmain");
    const link = el("a", undefined, r.title);
    // 链接是后台给的（卡的 source.url / 题目页）；笔记卡没有网页 → 在笔记页显示，和今天的行一样（spec §2）
    if (r.href !== null) {
      link.href = r.href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    } else {
      link.href = "#";
      const cardId = r.cardId;
      link.addEventListener("click", (e) => {
        e.preventDefault();
        ui.search = { q: "", results: null };
        ui.searchOpen = false;
        send({ v: 1, type: "showCard", cardId });
      });
    }
    const b = el("b");
    b.append(link);
    main.append(b);
    const sub = el("span", "qsub");
    // 和队列行同一个映射（view.difficultyOf）：没有难度就不写，不显示「未知」
    if (r.difficulty) {
      const diff = difficultyOf(r.difficulty);
      sub.append(el("em", `difficulty ${diff.cls}`, diff.label));
    }
    // 本机卡的来源（LeetCode / 域名 / 笔记），样子同属性显示位
    if (r.source) {
      const src = el("em", "qattr", r.source);
      src.title = r.source;
      sub.append(src);
    }
    if (r.paidOnly) sub.append(document.createTextNode(t("search.paid")));
    main.append(sub);
    row.append(main);
    if (r.inToday) {
      row.append(el("span", "added", t("search.added")));
    } else {
      const add = el("button", "add", "+");
      add.type = "button";
      add.setAttribute("aria-label", t("search.add", { title: r.title }));
      add.addEventListener("click", () => {
        // 加完回到队列：新加的那行在最前，一眼看得到
        ui.search = { q: "", results: null };
        ui.searchOpen = false;
        send({ v: 1, type: "addToToday", cardId: r.cardId });
      });
      row.append(add);
    }
    list_.append(row);
  });
  wrap.append(list_);
  return wrap;
}

/**
 * 反馈卡（用户 2026-12-02 定）：写完跳到 GitHub 预填好的新建 issue 页，自己点 Submit。
 * 零请求、零新权限 —— 只是开一个网页。
 */
function feedbackCard(): HTMLElement {
  const c = el("div", "card feedback");
  c.append(el("h3", undefined, t("fb.title")));
  const title = el("input", "fb-title");
  title.placeholder = t("fb.titlePh");
  title.setAttribute("aria-label", t("fb.titleAria"));
  title.maxLength = 200;
  title.value = ui.feedback.title;
  const text = el("textarea", "fb-body");
  text.placeholder = t("fb.textPh");
  text.setAttribute("aria-label", t("fb.textAria"));
  text.rows = 9;
  text.value = ui.feedback.body === "" ? feedbackTemplate() : ui.feedback.body;
  const note = el("p", "note", t("fb.note", { repo: FEEDBACK_REPO }));
  const actions = el("div", "fb-actions");
  const go = el("button", "primary", t("fb.go"));
  go.type = "button";
  const cancel = el("button", undefined, t("common.cancel"));
  cancel.type = "button";
  const sync = (): void => {
    ui.feedback = { title: title.value, body: text.value };
    go.disabled = !feedbackWritten(title.value, text.value);
  };
  sync();
  title.addEventListener("input", sync);
  text.addEventListener("input", sync);
  go.addEventListener("click", () => {
    const version = typeof chrome !== "undefined" && chrome.runtime?.getManifest ? chrome.runtime.getManifest().version : "dev";
    window.open(feedbackUrl({ ...ui.feedback, version, browser: browserLabel(navigator.userAgent) }), "_blank", "noopener,noreferrer");
    // 跳过去了就收起、清空：没在 GitHub 点 Submit 的话，内容还在那个页面上
    ui.feedbackOpen = false;
    ui.feedback = { title: "", body: "" };
    repaintLatest();
  });
  cancel.addEventListener("click", () => {
    ui.feedbackOpen = false;
    repaintLatest();
  });
  actions.append(go, cancel);
  c.append(title, text, note, actions);
  return c;
}

function body(view: PanelView, send: Send, repaint: () => void): HTMLElement {
  const node = el("div", "pbody");
  reconcile(node, bodyBlocks(view, send, repaint));
  return node;
}

/**
 * 把这一轮被 `saving` 闸挡住的 footer 记在 `card` 上，等闸打开了再用
 * （见 `updateEditorFoot` 和 `recapEditorCard` 里 `dirty()` 的 timer）。
 *
 * 存在 dataset 上是因为 `updateEditorFoot` 和 `dirty()` 的 timer 回调
 * 活在两个不同的闭包里（一个是模块级函数，一个是 `recapEditorCard` 内部），
 * 唯一共享的就是这个 DOM 节点 —— 和 `card.dataset.saving` 本身是同一个道理。
 */
function stashPendingFoot(card: HTMLElement, view: RecapEditorView): void {
  card.dataset.pendingState = view.stateText;
  card.dataset.pendingCount = String(view.count);
}

/** 取走并清掉 stashPendingFoot 存的那份；没有存过就是 null。 */
function takePendingFoot(card: HTMLElement): { stateText: string; count: number } | null {
  const stateText = card.dataset.pendingState;
  const count = card.dataset.pendingCount;
  if (stateText === undefined || count === undefined) return null;
  delete card.dataset.pendingState;
  delete card.dataset.pendingCount;
  return { stateText, count: Number(count) };
}

/**
 * 编辑区的 `update`：**只有 footer** —— 字数和那句状态文案。
 *
 * 保的是：光标、选区、撤销栈、输入法组合。它们全在 `.recap-input` 那棵里,
 * 而这个函数一个字都不碰它。`view.dir` / `view.tools` 同理不碰 ——
 * 它们只在 build（`recapEditorCard`）时用一次，构成这张卡的固定结构
 * （存图的目录、工具栏按钮），假设对同一个 `cardId` 不会变；
 * 真的变了（额外任务，不在这个函数范围内）也不是靠这里的 `update` 去追。
 *
 * `saving` 那道闸：打字那 500ms 里面板自己写过 footer（见 dirty），后台手上
 * 这份 view 是旧的 —— 拿它盖回去会显示「草稿已保存」而其实还没存。
 * 正在存的那一下不碰 footer，**但不能把这份 view 悄悄吃掉**——如果这是闸打开
 * 之后再也不会有下一轮重画推过来的最后一份 view，不存住它就再也显示不出来。
 * 存住，等 `dirty()` 的 timer 打开闸的那一下取走用。
 */
function updateEditorFoot(card: HTMLElement, view: RecapEditorView): void {
  if (card.dataset.saving === "1") {
    stashPendingFoot(card, view);
    return;
  }
  const state = card.querySelector<HTMLElement>(".draft-state");
  if (state) state.textContent = view.stateText;
  const count = card.querySelector<HTMLElement>(".draft-count");
  if (count) count.textContent = t("ed.chars", { n: view.count });
}

/**
 * 明暗施到 `<html data-theme>` 上。
 *
 * 为什么挂在 renderPanel 里而不是设置页那个回调上：原先「面板从来没有把
 * appearance 应用到 DOM 的代码」，正是因为没有任何一个地方**非施不可**。
 * 放在这里，画一次就施一次，忘不掉。
 *
 * `system` 不写这个属性 —— 交回给 CSS 的 `prefers-color-scheme`，
 * 而不是在 JS 里读一遍系统设置再写死一个值（那样系统中途切换就不跟了）。
 */
function applyTheme(appearance: PanelView["appearance"]): void {
  const html = document.documentElement;
  if (appearance === "system") delete html.dataset.theme;
  else html.dataset.theme = appearance;
}

export function renderPanel(root: HTMLElement, view: PanelView, send: Send): void {
  applyTheme(view.appearance);

  // 离开了选仓库（选上了、连不上、授权丢了…）：本地那一屏的进度作废，下次从头开始。
  // 还在等新仓库的话发一声停 —— 后台认出来时自己已经停了，这一声是空操作；
  // 别的原因离开的，靠它停，不白列到 10 分钟。只在设置页上判：别的 tab 上看不出连接走到哪了
  const conn = view.onboarding ?? view.settings;
  if (conn && !conn.repoChoice && (ui.repo.watching || ui.repo.picked !== null || ui.stepOpen !== null)) {
    if (ui.repo.watching) send({ v: 1, type: "watchNewRepo", on: false });
    ui.stepOpen = null;
    ui.repo = { ...REPO_LOCAL_DEFAULT };
    clearInstallTimer();
  }

  // 清树之前把滚动位置拿下来（见 ui.ladderScroll）。settings 照旧整块重建,
  // 所以这一对「读回来 / 放回去」还得留着。
  const before = root.querySelector<HTMLElement>(".pills:not(.nextup)");
  if (before) ui.ladderScroll = before.scrollLeft;

  const repaint = (): void => renderPanel(root, view, send);
  repaintLatest = repaint;

  // 预览只在当前 tab 有对应的卡时存在。卡没了（切 tab、换到没题解的题、今天的提交被撤空）
  // 就当它关了，免得回来时它自己又冒出来。
  // 点题解卡开题目页：和队列行 <a target=_blank> 同一条路（后台 openUrl 只放行 github.com）
  const openProblem = (url: string): void => void window.open(url, "_blank", "noopener,noreferrer");
  const daily = view.shareDaily ?? null;
  const recap = view.shareRecap ?? null;
  const share = view.onboarding
    ? null
    : ui.shareOpen === "daily" && daily
      ? { key: "share:daily", card: () => dailyCard(daily), label: t("share.dailyLabel"), fileName: daily.fileName }
      : ui.shareOpen === "recap" && recap
        ? {
            key: "share:recap",
            card: () => recapShareCard(recap, openProblem),
            label: t("share.recapLabel"),
            fileName: recap.fileName,
          }
        : null;
  if (!share) ui.shareOpen = null;
  const closeShare = (): void => {
    ui.shareOpen = null;
    repaintLatest();
  };
  // 引导整屏：给 CSS 一个钩子（内容区撑满一屏）
  root.classList.toggle("onboarding", !!view.onboarding);
  reconcile(root, [
    { key: "bar", build: () => bar(view, send), update: (n) => reconcile(n, barBlocks(view, send)) },
    {
      key: "body",
      build: () => body(view, send, repaint),
      update: (n) => reconcile(n, bodyBlocks(view, send, repaint)),
    },
    ...(share
      ? [
          {
            // key 带卡种：从一张切到另一张时整块重建，不拿上一张的按钮状态配这一张
            key: share.key,
            build: () => sharePreview(share.card(), share, browserShareDeps(closeShare)),
            update: (n: HTMLElement) => updateSharePreview(n, share.card(), share.fileName),
          },
        ]
      : []),
  ]);

  // 滚动位置要在**进了文档之后**才放得回去：对一个还没布局的节点写
  // scrollLeft，浏览器会把它夹回 0。
  const ladder = root.querySelector<HTMLElement>(".pills:not(.nextup)");
  if (ladder) ladder.scrollLeft = ui.ladderScroll;
}
