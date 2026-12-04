/**
 * 笔记页：芯片展开的属性面板（spec 2026-12-03-kerno-generic-ui §3.3）。原在 attrEditor.ts，Task 9 原样搬出来。
 */
import { t } from "../i18n/index.js";
import { valueError } from "./attrEditor.js";
import type { AttrPanelRow, AttrPanelView } from "./view.js";

type Send = (msg: Record<string, unknown>) => void;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

/* ───────────────────────── 笔记页：芯片展开的属性面板 ─────────────────────────
 * spec 2026-12-03-kerno-generic-ui §3.3；稿子 2016–2025（芯片按钮、.attr-pop）、3447–3591（行为）。
 *
 * 和上面的编辑属性页是同一件事的两个入口：改值都发同一条 attrChange{op:"edit"}（后台攒进同一份属性草稿，
 * 停手 3 秒一个 commit），新值的规矩同一个 valueError，候选值同一份 attrValuesSorted。
 * 笔记页只给**这张卡**挑：不改名、不合并、不删值（那些对所有卡生效，只在设置里做）。
 *
 * 不是浮层：芯片下面就地滑开一段，把正文往下推；再点芯片 / Esc 收起，点别处不收（稿子注释）。
 * 开着没开、正在挑哪一行、搜索框里的字放在模块里的 `pop`：后台推回新状态整块重建时照旧，焦点也放回原处。
 */

interface PopUi {
  /** 这份状态是哪张卡的；换卡就收起 */
  cardId: string | null;
  open: boolean;
  /** 正在挑值的那一行（行键）；null = 都收着 */
  editing: string | null;
  /** 底部「＋ 属性」展开着 */
  adding: boolean;
  query: string;
  /** 重建后焦点回到哪（data-af）。人点了什么就记什么 */
  focus: string | null;
}

const pop: PopUi = { cardId: null, open: false, editing: null, adding: false, query: "", focus: null };

/** 面板重置（resetUiState / 测试） */
export function resetAttrPop(): void {
  Object.assign(pop, { cardId: null, open: false, editing: null, adding: false, query: "", focus: null });
}

/**
 * 后台拒了笔记页发的一条 attrChange（main.ts 的 send 回调里调）。拒的是「新建属性…」那条 op:new：
 * 回车时已经把 editing 指到了这个名字，等状态回来开着挑值 —— 被拒了它就永远不会出现，
 * 面板会一直空着。撤掉，「＋ 属性」列表重新展开，焦点回输入框（人多半要改个名字再来）。
 */
export function attrPopRefused(change: unknown): void {
  const c = change as { op?: unknown; name?: unknown } | null;
  if (!c || c.op !== "new" || pop.editing !== c.name) return;
  pop.editing = null;
  pop.adding = true;
  pop.query = "";
  pop.focus = "add-input";
}

const SVG_NS = "http://www.w3.org/2000/svg";
/** path 逐字抄稿子（芯片的下箭头、图钉、放大镜）；不走 innerHTML */
function svg(viewBox: string, paths: string[], cls?: string, size?: number): SVGSVGElement {
  const node = document.createElementNS(SVG_NS, "svg");
  node.setAttribute("viewBox", viewBox);
  node.setAttribute("aria-hidden", "true");
  if (cls) node.setAttribute("class", cls);
  if (size) {
    node.setAttribute("width", String(size));
    node.setAttribute("height", String(size));
  }
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    node.append(path);
  }
  return node;
}
const caret = () => svg("0 0 10 10", ["M2.5 4 5 6.5 7.5 4"], "ac-caret");
const pinIcon = () => svg("0 0 24 24", ["M9 4h6l-1 6 3 3v2H7v-2l3-3-1-6Z", "M12 15v6"]);
function magIcon(): SVGSVGElement {
  const node = svg("0 0 16 16", ["M10.4 10.4 14 14"], undefined, 16);
  for (const [k, v] of [["fill", "none"], ["stroke", "currentColor"], ["stroke-width", "1.6"], ["stroke-linecap", "round"]]) node.setAttribute(k!, v!);
  const c = document.createElementNS(SVG_NS, "circle");
  c.setAttribute("cx", "7");
  c.setAttribute("cy", "7");
  c.setAttribute("r", "4.6");
  node.prepend(c);
  return node;
}

/**
 * 左上芯片（按钮）+ 它下面的属性面板。两个节点由调用方按稿子放：芯片进 .recap-head，面板紧跟在 .recap-head 后面。
 * @param chipText 芯片上的字（钉住的属性的值；没值退回来源）
 */
export function attrChip(
  panel: AttrPanelView,
  chipText: string,
  chipTip: string,
  send: Send,
): { chip: HTMLButtonElement; region: HTMLElement } {
  if (pop.cardId !== panel.cardId) {
    resetAttrPop();
    pop.cardId = panel.cardId;
  }
  const chip = el("button", "chip attr-chip");
  chip.type = "button";
  chip.id = "recap-chip";
  chip.dataset.af = "chip";
  chip.setAttribute("aria-controls", "attr-pop");
  if (chipTip) chip.title = chipTip;
  chip.append(el("span", "ac-text", chipText), caret());

  const region = el("div", "attr-pop");
  region.id = "attr-pop";
  region.setAttribute("role", "region");
  region.setAttribute("aria-label", t("ap.region"));
  const inner = el("div", "ap-inner");
  const box = el("div", "lists ap-box");
  inner.append(box);
  region.append(inner);

  const setOpen = (open: boolean): void => {
    pop.open = open;
    region.classList.toggle("is-open", open);
    inner.toggleAttribute("inert", !open);
    chip.setAttribute("aria-expanded", String(open));
  };
  /** 焦点放回人刚才在的地方：节点重建过，按 data-af 找；找不到（那一行没了）回芯片 */
  const refocus = (): void => {
    const key = pop.focus;
    if (!key || !chip.isConnected) return;
    const target = key === "chip" ? chip : [...box.querySelectorAll<HTMLElement>("[data-af]")].find((n) => n.dataset.af === key) ?? chip;
    target.focus();
    if (target instanceof HTMLInputElement && target.type === "search") target.setSelectionRange(target.value.length, target.value.length);
  };
  const fill = (): void => {
    box.replaceChildren(...(pop.open ? popRows(panel, send, fill, refocus) : []));
  };

  chip.addEventListener("click", () => {
    const open = !pop.open;
    pop.editing = null;
    pop.adding = false;
    pop.query = "";
    pop.focus = "chip";
    // 先填再开：grid-template-rows 0fr → 1fr 才滑得出来（稿子 .attr-pop）
    if (open) {
      pop.open = true;
      fill();
    }
    // 收起时内容留着（inert）跟着滑回去；下次重建才清
    setOpen(open);
  });
  // Esc：先收正在挑的值 /「＋ 属性」，再收整段；焦点回芯片（稿子 3577）
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== "Escape" || e.isComposing || !pop.open) return;
    e.preventDefault();
    e.stopPropagation();
    if (pop.editing !== null || pop.adding) {
      pop.editing = null;
      pop.adding = false;
      pop.query = "";
      fill();
    } else {
      setOpen(false);
    }
    pop.focus = "chip";
    chip.focus();
  };
  chip.addEventListener("keydown", onKey);
  region.addEventListener("keydown", onKey);

  setOpen(pop.open);
  fill();
  // 后台推回新状态时整块是新建的（这时旧节点还在文档里）：人刚才在芯片 / 面板里，就把焦点放回去 ——
  // 旧节点一拿掉焦点就没了。焦点在别处（标题框、编辑区）不抢
  const was = document.activeElement;
  const ours = was instanceof HTMLElement && (was.id === "recap-chip" || was.closest(".attr-pop") !== null);
  if (pop.open && pop.focus && ours) {
    queueMicrotask(() => {
      const a = document.activeElement;
      if (!a || a === document.body || !a.isConnected || a === was) refocus();
    });
  }
  return { chip, region };
}

/** 面板里的行 + 底部「＋ 属性」。fill = 只改了面板本地导航时就地重画（不等后台） */
function popRows(panel: AttrPanelView, send: Send, fill: () => void, refocus: () => void): HTMLElement[] {
  const out: HTMLElement[] = [];
  const local = (f: () => void): void => {
    f();
    fill();
    refocus();
  };
  const edit = (key: string, add: string[], remove: string[]): void =>
    send({ v: 1, type: "attrChange", change: { op: "edit", cardId: panel.cardId, group: key, add, remove } });
  const openPicker = (row: AttrPanelRow): void =>
    local(() => {
      pop.adding = false;
      pop.editing = pop.editing === row.key ? null : row.key;
      pop.query = "";
      const first = row.options.find((o) => o.checked && !o.disabled) ?? row.options.find((o) => !o.disabled);
      pop.focus = pop.editing === null ? `plus:${row.key}` : row.kind === "multi" ? `search:${row.key}` : first ? `opt:${row.key}:${first.value}` : null;
    });

  for (const row of panel.rows) {
    // 这张卡上没值的属性不出行（正在给它挑值时除外）：去掉最后一个值 = 这一行消失（稿子 3489）
    if (row.values.length === 0 && pop.editing !== row.key) continue;
    const r = el("div", "row");
    r.dataset.k = row.key;
    r.append(el("span", "ttl", row.name));
    const tags = el("span", "selected-tags");
    for (const v of row.values) {
      const tag = el("span", "selected-tag");
      tag.dataset.v = v.value;
      tag.append(el("span", undefined, v.label));
      if (v.removable) {
        // 只从这张卡拿掉这个值；值本身还在，改名 / 删去设置
        const x = el("button", "ap-x", "×");
        x.type = "button";
        x.setAttribute("aria-label", t("ap.remove", { v: v.label }));
        x.addEventListener("click", (e) => {
          e.stopPropagation();
          pop.focus = `plus:${row.key}`;
          edit(row.key, [], [v.value]);
        });
        tag.append(x);
      }
      tags.append(tag);
    }
    // ＋ 紧跟最后一个值；单选（来源 / 难度）有值时没有 ＋，点这一行换
    if (row.editable && (row.kind === "multi" || row.values.length === 0)) {
      const plus = el("button", "ap-plus", "＋");
      plus.type = "button";
      plus.dataset.af = `plus:${row.key}`;
      plus.setAttribute("aria-label", t("ap.plus", { name: row.name }));
      plus.setAttribute("aria-expanded", String(pop.editing === row.key));
      plus.addEventListener("click", (e) => {
        e.stopPropagation();
        openPicker(row);
      });
      tags.append(plus);
    }
    r.append(tags);
    // 图钉 = 芯片显示哪个属性（取代原 ··· 里的单选）；钉住不挪行
    const pin = el("button", "ap-pin");
    pin.type = "button";
    pin.dataset.af = `pin:${row.key}`;
    pin.setAttribute("aria-pressed", String(row.pinned));
    pin.setAttribute("aria-label", t(row.pinned ? "ap.pinOn" : "ap.pinOff", { name: row.name }));
    pin.append(pinIcon());
    pin.addEventListener("click", (e) => {
      e.stopPropagation();
      pop.focus = `pin:${row.key}`;
      if (!row.pinned) send({ v: 1, type: "setAttrSlot", where: "note", value: row.slot });
    });
    r.append(pin);
    // 单击一行 = 挑值（笔记页没有双击改名）
    if (row.editable) r.addEventListener("click", () => openPicker(row));
    out.push(r);
    if (pop.editing === row.key && row.editable) out.push(picker(row, edit, send, panel.cardId, local));
  }

  // 底部「＋ 属性」：这张卡上还没值的属性 +「新建属性…」（悬停这块才滑出，开着时一直在）
  const add = el("button", `row ap-add-row${pop.adding ? " is-open" : ""}`);
  add.type = "button";
  add.dataset.af = "add";
  add.setAttribute("aria-expanded", String(pop.adding));
  add.append(el("span", "ttl", t("ap.addAttr")));
  add.addEventListener("click", () =>
    local(() => {
      pop.adding = !pop.adding;
      pop.editing = null;
      pop.focus = pop.adding ? "add-input" : "add";
    }));
  out.push(add);
  if (pop.adding) {
    const ed = el("div", "ap-edit ap-add-list");
    const list = el("div", "picker-options");
    for (const row of panel.rows) {
      if (row.values.length > 0 || !row.editable || row.kind === "source") continue;
      const o = el("button", "picker-option ap-new ap-attr-opt", row.name);
      o.type = "button";
      o.dataset.af = `attr:${row.key}`;
      o.addEventListener("click", () => openPicker(row));
      list.append(o);
    }
    const inp = el("input", "ap-add-input");
    inp.placeholder = t("ap.newAttr");
    inp.dataset.af = "add-input";
    inp.setAttribute("aria-label", t("ap.newAttrAria"));
    inp.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing) return;
      e.preventDefault();
      const name = inp.value.trim();
      if (!name) return;
      const known = panel.rows.find((r) => r.key === name || r.name === name);
      if (known) return openPicker(known);
      // 新属性只进排列（后台 op:new 查重名 / 斜杠）；有了值才出现在卡上。状态回来这一行就开着挑值
      pop.adding = false;
      pop.editing = name;
      pop.query = "";
      pop.focus = `search:${name}`;
      send({ v: 1, type: "attrChange", change: { op: "new", name } });
    });
    ed.append(list, inp);
    out.push(ed);
  }
  return out;
}

/** 一行下面就地展开的挑值：多选（搜索 + 勾选 + 新建「…」）；难度 / 来源单选、不搜 */
function picker(
  row: AttrPanelRow,
  edit: (key: string, add: string[], remove: string[]) => void,
  send: Send,
  cardId: string,
  local: (f: () => void) => void,
): HTMLElement {
  const ed = el("div", "ap-edit");
  ed.dataset.k = row.key;
  const multi = row.kind === "multi";
  let q: HTMLInputElement | null = null;
  if (multi) {
    const lab = el("label", "picker-search");
    q = el("input");
    q.type = "search";
    q.placeholder = t("ap.search", { name: row.name });
    q.setAttribute("aria-label", t("ap.searchAria", { name: row.name }));
    q.autocomplete = "off";
    q.value = pop.query;
    q.dataset.af = `search:${row.key}`;
    lab.append(magIcon(), q);
    ed.append(lab);
  }
  const list = el("div", "picker-options");
  ed.append(list);
  const more = (): void => {
    list.classList.toggle("is-more", list.scrollTop + list.clientHeight < list.scrollHeight - 1);
  };
  list.addEventListener("scroll", more);

  const paint = (): void => {
    list.replaceChildren();
    const term = pop.query.trim();
    const lt = term.toLocaleLowerCase();
    for (const o of row.options) {
      if (lt && !o.label.toLocaleLowerCase().includes(lt)) continue;
      const opt = el("label", "picker-option");
      const i = el("input");
      i.type = multi ? "checkbox" : "radio";
      i.name = `ap-${cardId}-${row.key}`;
      i.checked = o.checked;
      i.disabled = o.disabled === true;
      i.dataset.af = `opt:${row.key}:${o.value}`;
      if (o.disabled && row.kind === "source") opt.title = t("bg.sourceLocked");
      i.addEventListener("change", () => {
        if (!multi) {
          // 单选挑完就收起（稿子 3523），不等后台
          local(() => {
            pop.editing = null;
            pop.focus = `pin:${row.key}`;
          });
          // 来源不是 attrChange：网页 ↔ 笔记走 setSource（LeetCode 卡和改成 LeetCode 都没有这条路）；
          // 难度单值：加一个，后台换掉旧的（attrDraft.applyAttrChange）
          if (row.kind === "source") send({ v: 1, type: "setSource", cardId, kind: o.value });
          else edit(row.key, [o.value], []);
        } else {
          pop.focus = `search:${row.key}`;
          edit(row.key, i.checked ? [o.value] : [], i.checked ? [] : [o.value]);
        }
      });
      opt.append(i, el("span", undefined, o.label));
      if (o.hint) opt.append(el("small", undefined, o.hint));
      list.append(opt);
    }
    // 新建「…」：值只能靠用一次来加（稿子 3524），规矩同设置页的「＋ 新值」
    if (multi && term && !row.options.some((o) => o.label.toLocaleLowerCase() === lt)) {
      const n = el("button", "picker-option ap-new", t("ap.newValue", { v: term }));
      n.type = "button";
      n.dataset.af = `new:${row.key}`;
      const err = valueError(term);
      if (err) {
        n.disabled = true;
        n.title = err;
      }
      n.addEventListener("click", () => {
        if (valueError(pop.query)) return;
        const v = pop.query.trim();
        pop.query = "";
        pop.focus = `search:${row.key}`;
        edit(row.key, [v], []);
      });
      list.append(n);
    }
    more();
  };
  paint();
  if (q) {
    const input = q;
    input.addEventListener("input", () => {
      pop.query = input.value;
      paint();
    });
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing) return;
      e.preventDefault();
      list.querySelector<HTMLElement>(".ap-new:not(:disabled), .picker-option input:not(:checked):not(:disabled)")?.click();
    });
  }
  return ed;
}
