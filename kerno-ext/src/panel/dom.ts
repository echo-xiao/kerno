import type { PanelView, SettingRow, SettingsView, Tab } from "./view.js";

export type Send = (msg: Record<string, unknown>) => void;

const TABS: Array<{ id: Tab; label: string }> = [
  { id: "today", label: "今天" },
  { id: "problem", label: "本题" },
  { id: "settings", label: "设置" },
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

function bar(view: PanelView, send: Send): HTMLElement {
  const pbar = el("div", "pbar");
  pbar.append(el("span", "plogo", "K"));

  const nav = el("nav", "pnav");
  for (const t of TABS) {
    const b = el("button", undefined, t.label);
    // 点 tab 不在本地切 —— 该显示哪个 tab 由后台算（它要看当前标签页）。
    if (t.id === view.tab) b.setAttribute("aria-current", "true");
    b.addEventListener("click", () => send({ v: 1, type: "setTab", tab: t.id }));
    nav.append(b);
  }
  pbar.append(nav);
  // 右槽按 tab 变；本片三个 tab 都还没有右槽动作，留位不留按钮。
  pbar.append(el("span", "pslot"));
  return pbar;
}

function list(view: PanelView): HTMLElement {
  const wrap = el("div", "qlist");
  for (const r of view.rows) {
    const a = el("a", `q ${r.cls}${r.alt ? " alt" : ""}`.trim());
    a.href = r.href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.append(el("span", "flag", r.flag));

    const main = el("div", "qmain");
    main.append(el("b", undefined, r.title));

    const sub = el("span", "qsub");
    if (r.difficulty) sub.append(el("em", `difficulty ${r.difficulty.cls}`, r.difficulty.label));
    // 间隔点只在两边都有东西时才出现 —— 否则行尾会留一个孤立的「·」。
    if (r.difficulty && r.due) sub.append(document.createTextNode(" · "));
    if (r.due) sub.append(el("span", "due", r.due));
    main.append(sub);

    a.append(main);
    wrap.append(a);
  }
  return wrap;
}

function notes(view: PanelView, send: Send): HTMLElement[] {
  return view.notes.map((n) => {
    const p = el("p", `note${n.bad ? " bad" : ""}`);
    p.append(el("span", undefined, n.text));
    if (n.action) {
      const b = el("button", "link", n.action.label);
      b.addEventListener("click", () => send({ v: 1, type: n.action!.type }));
      p.append(b);
    }
    return p;
  });
}

function rowShell(r: { title: string; disabled: boolean; note: string | null }): HTMLElement {
  const el_ = el("div", `row${r.disabled ? " off" : ""}`);
  el_.append(el("span", "ttl", r.title));
  // 禁用的行必须说得出原因。悬停能看到，不占那 330px 的宽。
  if (r.note) el_.title = r.note;
  return el_;
}

function control(r: SettingRow, send: Send): HTMLElement {
  switch (r.kind) {
    case "seg": {
      const seg = el("div", "seg");
      for (const o of r.options) {
        const b = el("button", undefined, o.label);
        b.setAttribute("aria-pressed", String(o.value === r.current));
        b.disabled = r.disabled || o.disabled;
        if (!b.disabled) b.addEventListener("click", () => send({ v: 1, type: r.action, value: o.value }));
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
      const opts = r.options.length > 0 ? r.options : [r.value];
      for (const o of opts) sel.append(el("option", undefined, o));
      sel.value = r.value;
      return sel;
    }
    case "pills": {
      const wrap = el("span", "val pills");
      for (const d of r.values) {
        const b = el("button", "pill", `${d}天`);
        b.setAttribute("aria-pressed", "true");
        b.disabled = r.disabled;
        wrap.append(b);
      }
      return wrap;
    }
    case "tags": {
      const wrap = el("span", "val");
      for (const t of r.tags) wrap.append(el("span", "chip", t));
      const b = el("button", "link", r.label);
      b.disabled = r.disabled;
      wrap.append(b);
      return wrap;
    }
    case "link": {
      const b = el("button", "link", r.label);
      b.disabled = r.disabled;
      if (!r.disabled) b.addEventListener("click", () => send({ v: 1, type: r.action }));
      return b;
    }
    case "text": {
      const wrap = el("span", "val");
      if (r.dot) wrap.append(el("i", `dot ${r.dot}`));
      wrap.append(el("span", undefined, r.value));
      return wrap;
    }
  }
}

function settings(s: SettingsView, send: Send): HTMLElement[] {
  const out: HTMLElement[] = [];

  for (const card of s.cards) {
    const c = el("div", "card");
    for (const r of card.rows) {
      const shell = rowShell(r);
      shell.append(control(r, send));
      c.append(shell);
    }
    out.push(c);
  }

  if (s.connectionNote) {
    const note = el("p", "note bad");
    note.append(el("span", undefined, s.connectionNote));
    out.push(note);
  }

  // 稿子底部那条绿 bar。队列没做出来之前它说的是实话，不是「匹配 N 题」。
  out.push(el("div", "summary", s.summary));
  return out;
}

export function renderPanel(root: HTMLElement, view: PanelView, send: Send): void {
  // 替换不是追加：面板会被重画很多次。
  root.textContent = "";
  root.append(bar(view, send));

  const body = el("div", "pbody");
  if (view.settings) body.append(...settings(view.settings, send));
  if (view.rows.length > 0) body.append(list(view));
  if (view.empty) body.append(el("p", "empty", view.empty));
  body.append(...notes(view, send));

  root.append(body);
}
