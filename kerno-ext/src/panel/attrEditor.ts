/**
 * 编辑属性页（spec 2026-12-03-kerno-attr-editor §1、§5；稿子 #attr-editor）。
 *
 * 两层：列表（每行 勾选框 + 名字 + 值 + 选择 ›，末尾 ＋ 新属性）→ 一个属性的详情
 * （名称、值 → 展开看笔记，可加可移除，＋ 新值）。来源 / 清单只列不改；难度能改值、不能改名。
 *
 * 每一下改动立刻发 `attrChange`（后台当场改本地、攒草稿，停手 3 秒一个 commit）；
 * 离开这页发 `commitAttrDraft`。数据全来自 `scope.attrs`（本地题库），打开、搜索都零请求。
 *
 * 这一块每次重画都整块重建（不声明 update）：值随后台推回来的状态变。
 * 导航（开着哪个属性 / 哪个值 / 搜索词）放在模块里的 `ui`，重建后照旧。
 */
import { t } from "../i18n/index.js";
import { DIFFICULTY_ATTR } from "../domain/attrNames.js";
import { isReadonlyAttr } from "../practice/attrs.js";
import { attrDisplayName, attrValuesSorted, difficultyLabel, type AttrsView, type ScopeView } from "./view.js";

type Send = (msg: Record<string, unknown>) => void;

/** 只读属性的存的名字（身份）；显示名走 builtinLabel（view.attrDisplayName） */
const FIXED: Record<string, string> = { "@platform": "来源", [DIFFICULTY_ATTR]: "难度", "@lists": "清单" };

interface EditorUi {
  /** 开着哪个属性（键）；null = 列表 */
  open: string | null;
  /** 详情里展开的那个值 */
  openValue: string | null;
  /** 展开的值下面「＋ 添加笔记」的搜索框开着没有、搜的什么 */
  adding: boolean;
  query: string;
  /** 「＋ 新值」输了名字、还没加笔记的值（值只活在 meta 里，一条笔记都没加就不存在） */
  pending: string[];
  /** 上一次后台拒绝的原因（重名等），显示在页底 */
  error: string | null;
  /** 刚新建 / 改名、后台状态还没推回来的那个名字：这期间 order 里还没有它，别把人踢回列表 */
  expecting: string | null;
}

const ui: EditorUi = { open: null, openValue: null, adding: false, query: "", pending: [], error: null, expecting: null };

/** 从设置页进来：回到列表 */
export function resetAttrEditor(): void {
  Object.assign(ui, { open: null, openValue: null, adding: false, query: "", pending: [], error: null, expecting: null });
}

/** 后台回了 `{ ok: false, reason }`（面板 send 的回调里调）。新建 / 改名没成就别再等那个名字 */
export function attrEditorError(reason: string | null): void {
  ui.error = reason;
  if (reason && ui.expecting !== null) {
    if (ui.open === ui.expecting) ui.open = null;
    ui.expecting = null;
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** 显示名：内置的跟界面语言（改过名的原样），用户建的属性是用户内容（笔记页属性面板同一份） */
const nameOf = attrDisplayName;
const readonly = isReadonlyAttr;
/** 值的显示名：难度按界面语言，其余（含题型）是用户内容，原样 */
const valueLabel = (key: string, v: string): string => (key === DIFFICULTY_ATTR ? difficultyLabel(v) : v);
/** 值按笔记数从多到少（稿子）；难度按 Easy → Hard。笔记页挑值的候选是同一份（view.attrValuesSorted） */
const valuesSorted = attrValuesSorted;

/** 新值名字的规矩（后台 valueErrorCode 也查）：设置 › 编辑属性的「＋ 新值」和笔记页的新建「…」共用 */
export function valueError(v: string): string | null {
  const s = v.trim();
  if (!s) return t("ae.errEmpty");
  if (s.includes("/")) return t("ae.errSlash");
  return null;
}

/**
 * @param canEdit 没连仓库时 false：能看，改动控件灰着（写不进去）
 * @param repaint 只改了面板本地导航时重画
 */
export function renderAttrEditor(
  scope: ScopeView,
  send: Send,
  onClose: () => void,
  repaint: () => void,
  canEdit: boolean,
): HTMLElement {
  const a = scope.attrs!;
  const change = (c: Record<string, unknown>) => {
    ui.error = null;
    send({ v: 1, type: "attrChange", change: c });
  };
  const nav = (f: () => void) => {
    f();
    repaint();
  };

  const section = el("section");
  section.id = "attr-editor";
  section.setAttribute("role", "dialog");
  section.setAttribute("aria-modal", "true");
  section.setAttribute("aria-labelledby", "attr-title");

  // 开着的属性被别处改名 / 删掉了：回列表
  if (ui.expecting !== null && a.order.includes(ui.expecting)) ui.expecting = null;
  if (ui.open !== null && ui.open !== ui.expecting && !a.order.includes(ui.open)) resetAttrEditor();

  const head = el("div", "picker-head");
  const back = el("button", "link", ui.open ? t("ae.back") : t("picker.back"));
  back.id = "attr-back";
  back.type = "button";
  const title = el("h3", undefined, ui.open ? nameOf(a, ui.open) : t("ae.title"));
  title.id = "attr-title";
  head.append(back, title);

  const goBack = () => {
    if (ui.open !== null) return nav(() => Object.assign(ui, { open: null, openValue: null, adding: false, query: "", pending: [] }));
    // 离开编辑页：草稿立刻交（不等 3 秒）
    send({ v: 1, type: "commitAttrDraft" });
    resetAttrEditor();
    onClose();
  };
  back.addEventListener("click", goBack);
  section.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || (e.target as HTMLElement).tagName === "INPUT") return;
    e.preventDefault();
    goBack();
  });

  const list = el("div");
  list.id = "attr-list";
  const note = el("p");
  note.id = "attr-note";

  if (ui.open === null) {
    // ── 列表 ──
    const g1 = el("div", "lists");
    for (const key of a.order) {
      const shown = !a.hidden.includes(key);
      const row = el("div", `row attr-row${shown ? "" : " off"}`);
      const chk = el("input", "attr-check");
      chk.type = "checkbox";
      chk.checked = shown;
      chk.disabled = !canEdit;
      chk.setAttribute("aria-label", t("ae.showAria", { name: nameOf(a, key) }));
      chk.addEventListener("change", () => {
        const hidden = chk.checked ? a.hidden.filter((k) => k !== key) : [...a.hidden, key];
        change({ op: "layout", scopeHidden: hidden });
      });
      const tags = el("span", "selected-tags");
      for (const [v] of valuesSorted(a, key)) {
        const chip = el("span", "selected-tag");
        chip.append(el("span", undefined, valueLabel(key, v)));
        // 难度只能换不能清（practice/attrs.difficultyEditOk）：没有「从所有卡去掉」
        if (!readonly(key) && key !== DIFFICULTY_ATTR) {
          const x = el("button", undefined, "×");
          x.type = "button";
          x.disabled = !canEdit;
          x.setAttribute("aria-label", t("ae.removeAll", { v: valueLabel(key, v) }));
          x.addEventListener("click", () => change({ op: "removeValue", group: key, value: v }));
          chip.append(x);
        }
        tags.append(chip);
      }
      if (tags.children.length === 0) tags.append(el("span", "scope-unlimited", t("ae.noValues")));
      // 稿子的编辑属性行没有「选择 ›」：整行可点（点 / Enter / 空格），行尾一个 ›（同设置页 .sf-row）。
      // 点在勾选框、值的 × 上只做它们自己的事
      const openIt = (): void => nav(() => Object.assign(ui, { open: key, openValue: null, adding: false, query: "", pending: [] }));
      row.classList.add("sf-row");
      row.tabIndex = 0;
      row.setAttribute("role", "button");
      row.setAttribute("aria-label", t("ae.open", { name: nameOf(a, key) }));
      row.addEventListener("click", (e) => {
        if ((e.target as HTMLElement).closest("input, button")) return;
        openIt();
      });
      row.addEventListener("keydown", (e) => {
        if (e.target !== row || (e.key !== "Enter" && e.key !== " ")) return;
        e.preventDefault();
        openIt();
      });
      const chev = el("span", "sf-chev", "›");
      chev.setAttribute("aria-hidden", "true");
      row.append(chk, el("span", "ttl", nameOf(a, key)), tags, chev);
      g1.append(row);
    }
    const g2 = el("div", "lists");
    const add = el("button", "row attr-add", t("ae.new"));
    add.type = "button";
    add.disabled = !canEdit;
    add.addEventListener("click", () => {
      const taken = new Set([...a.order, ...Object.values(FIXED), ...Object.keys(FIXED).map((k) => nameOf(a, k))]);
      let name = t("ae.newName");
      for (let i = 2; taken.has(name); i++) name = t("ae.newNameN", { n: i });
      change({ op: "new", name });
      // 进它的详情，名字在那里改
      ui.open = name;
      ui.expecting = name;
    });
    g2.append(add);
    list.append(g1, g2);
  } else {
    // ── 一个属性的详情 ──
    const key = ui.open;
    const ro = readonly(key);
    const g1 = el("div", "lists");
    const nameRow = el("label", "row");
    nameRow.append(el("span", "ttl", t("ae.name")));
    // 难度是内建名：值能改，名字不能改（后台也拒）
    if (ro || key === DIFFICULTY_ATTR) nameRow.append(el("span", "meta", nameOf(a, key)));
    else {
      const inp = el("input", "attr-name");
      inp.value = nameOf(a, key);
      inp.disabled = !canEdit;
      inp.setAttribute("aria-label", t("ae.nameAria"));
      inp.addEventListener("change", () => {
        const to = inp.value.trim();
        if (!to || to === nameOf(a, key)) return;
        change({ op: "rename", from: key, to });
        // 公司 / 题型只改显示名，键不变；用户属性的键跟着换
        if (key !== "公司" && key !== "题型") {
          ui.open = to;
          ui.expecting = to;
        }
      });
      nameRow.append(inp);
    }
    g1.append(nameRow);
    list.append(g1);

    list.append(el("p", "attr-cap", t("ae.values")));
    const g2 = el("div", "lists");
    const values = valuesSorted(a, key);
    for (const v of ui.pending) if (!values.some(([x]) => x === v)) values.push([v, []]);
    for (const [v, cards] of values) {
      const open = ui.openValue === v;
      const row = el("button", "row attr-row");
      row.type = "button";
      row.setAttribute("aria-expanded", String(open));
      row.append(el("span", "ttl", valueLabel(key, v)), el("span", "meta", t(cards.length === 1 ? "ae.noteCount1" : "ae.noteCount", { n: cards.length })), el("span", "chev", open ? "⌄" : "›"));
      row.addEventListener("click", () => nav(() => Object.assign(ui, { openValue: open ? null : v, adding: false, query: "" })));
      g2.append(row);
      if (!open) continue;
      const notes = el("div", "attr-notes");
      for (const id of cards) {
        const r = el("div", "note");
        r.append(el("span", undefined, a.titles[id] ?? id));
        if (!ro) {
          const x = el("button", undefined, "×");
          x.type = "button";
          x.disabled = !canEdit;
          x.setAttribute("aria-label", t("ae.removeNote", { v: valueLabel(key, v) }));
          x.addEventListener("click", () => change({ op: "edit", cardId: id, group: key, add: [], remove: [v] }));
          r.append(x);
        }
        notes.append(r);
      }
      if (!ro) notes.append(addNotes(a, key, v, new Set(cards), canEdit, change, repaint));
      g2.append(notes);
    }
    if (values.length === 0) g2.append(el("div", "row", t("ae.noValuesYet")));
    if (!ro) {
      const addv = el("div", "row attr-add");
      const inp = el("input", "attr-name");
      inp.placeholder = t("ae.newValue");
      inp.disabled = !canEdit;
      inp.setAttribute("aria-label", t("ae.newValueAria"));
      inp.addEventListener("keydown", (e) => {
        if (e.key !== "Enter") return;
        const v = inp.value.trim();
        const err = valueError(v);
        if (err) {
          ui.error = err;
          return repaint();
        }
        // 输完名字直接进「添加笔记」：值要有笔记才存在
        nav(() => Object.assign(ui, { pending: ui.pending.includes(v) ? ui.pending : [...ui.pending, v], openValue: v, adding: true, query: "", error: null }));
      });
      addv.append(inp);
      g2.append(addv);
    }
    list.append(g2);
    if (!ro) note.textContent = t("ae.commitNote");
  }

  if (!canEdit) note.textContent = t("ae.needRepo");
  if (ui.error) {
    note.textContent = ui.error;
    note.classList.add("bad");
  }
  section.append(head, list, note);
  return section;
}

/** 展开的值下面：「＋ 添加笔记」→ 本地搜索（标题 / 卡片 id），只列还没有这个值的卡，点一下加上 */
function addNotes(
  a: AttrsView,
  key: string,
  value: string,
  has: ReadonlySet<string>,
  canEdit: boolean,
  change: (c: Record<string, unknown>) => void,
  repaint: () => void,
): HTMLElement {
  const wrap = el("div", "attr-add-notes");
  if (!ui.adding) {
    const row = el("div", "note");
    const b = el("button", "link add", t("ae.addNote"));
    b.type = "button";
    b.disabled = !canEdit;
    b.addEventListener("click", () => {
      ui.adding = true;
      ui.query = "";
      repaint();
    });
    row.append(b);
    wrap.append(row);
    return wrap;
  }
  const search = el("input", "attr-search");
  search.type = "search";
  search.placeholder = t("ae.searchNotes");
  search.setAttribute("aria-label", t("ae.searchAria"));
  search.value = ui.query;
  const results = el("div", "attr-results");
  const paint = () => {
    const q = ui.query.trim().toLowerCase();
    results.replaceChildren();
    const hits = Object.entries(a.titles)
      .filter(([id, ttl]) => !has.has(id) && (q === "" || ttl.toLowerCase().includes(q) || id.toLowerCase().includes(q)))
      .slice(0, 20);
    for (const [id, ttl] of hits) {
      const r = el("button", "attr-pick", ttl);
      r.type = "button";
      r.addEventListener("click", () => {
        change({ op: "edit", cardId: id, group: key, add: [value], remove: [] });
      });
      results.append(r);
    }
    if (hits.length === 0) results.append(el("div", "note", t("ae.noHit")));
  };
  search.addEventListener("input", () => {
    ui.query = search.value;
    paint();
  });
  paint();
  wrap.append(search, results);
  // 重画之后焦点回到搜索框（后台推状态时整块重建）
  queueMicrotask(() => {
    if (wrap.isConnected) {
      search.focus();
      search.setSelectionRange(search.value.length, search.value.length);
    }
  });
  return wrap;
}
