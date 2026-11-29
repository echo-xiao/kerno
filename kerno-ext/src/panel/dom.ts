import type { PanelView, SettingsView, Tab } from "./view.js";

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
    main.append(el("b", "qtitle", r.title));
    main.append(el("span", "qsub", r.meta));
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

function row(title: string): HTMLElement {
  const r = el("div", "row");
  r.append(el("span", "ttl", title));
  return r;
}

function settings(s: SettingsView, send: Send): HTMLElement[] {
  const out: HTMLElement[] = [];

  const rules = el("div", "card");

  const method = row("复习方式");
  const seg = el("div", "seg");
  for (const o of s.method.options) {
    const b = el("button", undefined, o.label);
    b.setAttribute("aria-pressed", String(o.value === s.method.current));
    b.disabled = o.disabled;
    if (o.disabled) b.title = s.method.note;
    else b.addEventListener("click", () => send({ v: 1, type: "setMethod", method: o.value }));
    seg.append(b);
  }
  method.append(seg);
  rules.append(method);

  const cap = row("每日复习上限");
  const num = el("input", "num");
  num.type = "number";
  num.min = "1";
  num.max = "200";
  num.value = String(s.dailyCap);
  num.addEventListener("change", () => send({ v: 1, type: "setDailyCap", value: Number(num.value) }));
  cap.append(num);
  rules.append(cap);

  const ladder = row("间隔阶梯");
  const pills = el("div", "val");
  for (const d of s.intervals) {
    const b = el("button", "pill", `${d}天`);
    b.setAttribute("aria-pressed", "true");
    pills.append(b);
  }
  ladder.append(pills);
  rules.append(ladder);

  const tz = row("分日时区");
  tz.append(el("span", "val", s.timezone));
  rules.append(tz);

  const conn = el("div", "card");
  const repo = row("数据仓库");
  repo.append(el("span", "val", s.repo ?? "还没连上"));
  conn.append(repo);
  if (s.connectionNote) {
    const note = el("p", "note bad");
    note.append(el("span", undefined, s.connectionNote));
    conn.append(note);
  }

  // first 决定谁在上面：没连上的时候，规则改了也没地方存。
  out.push(...(s.first === "rules" ? [rules, conn] : [conn, rules]));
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
