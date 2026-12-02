import type { ShareDailyView } from "./view.js";
import { EXPORT_WIDTH, nodeToPng, type ExportTheme } from "./export/png.js";

/**
 * 每日清单卡（§12 第 2 种）和它的预览层。
 *
 * 卡的 DOM 照设计稿 `.share-daily`：卡头（LeetCode 用户名 + 日期 + Kerno 标）、
 * 四列表格、卡尾。预览层盖住整个面板，下面一排「保存图片 / 复制图片 / 关闭」。
 *
 * 外部能力（读 CSS、出图、下载、剪贴板、关）全部从 `ShareDeps` 进来 ——
 * 测试里换成假的，生产里是 `browserShareDeps`。
 */

export interface ShareDeps {
  loadCss: () => Promise<string>;
  theme: () => ExportTheme;
  toPng: (node: HTMLElement, o: { css: string; theme: ExportTheme }) => Promise<Blob>;
  download: (blob: Blob, fileName: string) => void;
  /** null = 浏览器没有 ClipboardItem，复制按钮不出现（§12「能力不足时只留保存图片」） */
  copy: ((png: Promise<Blob>) => Promise<void>) | null;
  close: () => void;
}

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

export function dailyCard(v: ShareDailyView): HTMLElement {
  const card = h("article", "share-daily");
  card.setAttribute("aria-label", "每日做题清单分享卡");

  const head = h("div", "daily-card-head");
  const who = h("div");
  if (v.name) who.append(h("b", undefined, v.name));
  who.append(h("span", undefined, v.dateLabel));
  const mark = h("span", "share-mark");
  mark.setAttribute("role", "img");
  mark.setAttribute("aria-label", "Kerno");
  head.append(who, mark);

  const table = h("table", "daily-submissions");
  const cols = h("colgroup");
  for (const c of ["daily-col-time", "", "daily-col-result", "daily-col-attempts"]) cols.append(h("col", c || undefined));
  const thead = h("thead");
  const hr = h("tr");
  for (const t of ["最近提交", "题目", "最近结果", "提交次数"]) {
    const th = h("th", undefined, t);
    th.scope = "col";
    hr.append(th);
  }
  thead.append(hr);

  const tbody = h("tbody");
  for (const r of v.rows) {
    const tr = h("tr");
    tr.dataset.id = r.id;
    const cell = h("td", "daily-problem-cell");
    const check = h("span", "daily-check", r.accepted ? "✓" : "");
    if (r.accepted) check.setAttribute("aria-label", "已通过");
    else check.setAttribute("aria-hidden", "true");
    const q = h("div", "daily-question");
    q.append(h("b", undefined, r.title), h("em", `difficulty ${r.difficulty.cls}`, r.difficulty.label));
    cell.append(check, q);
    tr.append(h("td", "daily-time", r.time), cell, h("td", "daily-accepted", r.result), h("td", "daily-attempts", r.attempts));
    tbody.append(tr);
  }
  table.append(cols, thead, tbody);

  const foot = h("div", "daily-card-foot");
  foot.append(h("span", undefined, v.doneText), h("span", undefined, v.splitText));

  card.append(head, table, foot);
  return card;
}

/**
 * 卡按导出宽度（700）排版；预览里用 zoom 缩到面板宽。zoom 只施在预览这一份上，
 * png.ts 克隆时会去掉它。挂进文档之前 clientWidth 是 0，什么都不做。
 */
function fitPreview(stage: HTMLElement): void {
  const c = stage.firstElementChild as HTMLElement | null;
  if (!c) return;
  // clientWidth 含 .share-stage 的 padding；卡只能用去掉 padding 的内容宽
  const cs = getComputedStyle(stage);
  const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
  const w = stage.clientWidth - pad;
  c.style.zoom = w > 0 && w < EXPORT_WIDTH ? String(w / EXPORT_WIDTH) : "";
}

export function sharePreview(v: ShareDailyView, deps: ShareDeps): HTMLElement {
  const overlay = h("div", "share-overlay");
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", "分享今天的练习");
  overlay.dataset.fileName = v.fileName;

  const stage = h("div", "share-stage");
  stage.append(dailyCard(v));

  const actions = h("div", "share-actions");
  const save = h("button", "primary", "保存图片");
  save.type = "button";
  const copy = deps.copy ? h("button", undefined, "复制图片") : null;
  if (copy) copy.type = "button";
  const close = h("button", undefined, "关闭");
  close.type = "button";
  const msg = h("span", "share-msg");
  msg.setAttribute("aria-live", "polite");
  actions.append(save, ...(copy ? [copy] : []), close, msg);
  overlay.append(stage, actions);

  // 生成中两个都禁用，防连点；文字只改被点的那个
  const busy = (on: boolean, btn: HTMLButtonElement, label: string): void => {
    save.disabled = on;
    if (copy) copy.disabled = on;
    btn.textContent = on ? "生成中…" : label;
  };
  const render = async (): Promise<Blob> => {
    const c = stage.querySelector<HTMLElement>(".share-daily")!;
    return deps.toPng(c, { css: await deps.loadCss(), theme: deps.theme() });
  };

  save.addEventListener("click", async () => {
    busy(true, save, "保存图片");
    msg.textContent = "";
    try {
      deps.download(await render(), overlay.dataset.fileName!);
    } catch (err) {
      msg.textContent = "没生成出来，再试一次";
      console.log("[kerno] 分享图生成失败：", String(err));
    } finally {
      busy(false, save, "保存图片");
    }
  });

  copy?.addEventListener("click", async () => {
    busy(true, copy, "复制图片");
    msg.textContent = "";
    try {
      // 把 Promise 直接交出去、不先 await：图渲染期间点击的用户手势（transient activation）
      // 才不会过期，clipboard.write 能在拿到 Blob 之前就登记写入
      await deps.copy!(render());
      msg.textContent = "已复制";
    } catch (err) {
      // 常见原因：面板没有焦点时剪贴板拒写。不弹窗 —— 说一句，给出能走通的那条路
      msg.textContent = "没复制成，用保存吧";
      console.log("[kerno] 复制图片失败：", String(err));
    } finally {
      busy(false, copy, "复制图片");
    }
  });

  const listeners = new AbortController();
  // 侧栏被拖宽 / 拖窄时重新缩放（jsdom 没有 ResizeObserver）
  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => fitPreview(stage)) : null;
  ro?.observe(stage);
  const shut = (): void => {
    ro?.disconnect();
    listeners.abort();
    deps.close();
  };
  close.addEventListener("click", shut);
  // 预览被别的路径拿掉（切 tab）后这个监听还挂着：下一次按键时发现 overlay 已脱离 DOM，
  // 就只摘掉监听，不再调 deps.close() —— 免得给一个已经不存在的预览发关闭
  document.addEventListener(
    "keydown",
    (e) => {
      if (!overlay.isConnected) {
        ro?.disconnect();
        listeners.abort();
        return;
      }
      if (e.key === "Escape") shut();
    },
    { signal: listeners.signal },
  );

  queueMicrotask(() => fitPreview(stage));
  return overlay;
}

/** 后台推来新状态（今天又交了一题）：只换卡，按钮和它们的状态原地不动 */
export function updateSharePreview(overlay: HTMLElement, v: ShareDailyView): void {
  const stage = overlay.querySelector<HTMLElement>(".share-stage")!;
  stage.replaceChildren(dailyCard(v));
  overlay.dataset.fileName = v.fileName;
  fitPreview(stage);
}

export function browserShareDeps(close: () => void): ShareDeps {
  let css: Promise<string> | null = null;
  return {
    // 扩展包内的文件，不是网络请求（D7 不受影响）。
    // 成功才缓存；失败（含非 2xx）要清掉，下一次重读
    loadCss: () => {
      css ??= fetch(chrome.runtime.getURL("panel.css"))
        .then((r) => {
          if (!r.ok) throw new Error(`panel.css ${r.status}`);
          return r.text();
        })
        .catch((e) => {
          css = null;
          throw e;
        });
      return css;
    },
    theme: () => {
      const t = document.documentElement.dataset.theme;
      if (t === "dark" || t === "light") return t;
      return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    },
    toPng: (node, o) => nodeToPng(node, o),
    download: (blob, fileName) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    },
    copy:
      typeof ClipboardItem === "undefined"
        ? null
        : (png) => navigator.clipboard.write([new ClipboardItem({ "image/png": png })]),
    close,
  };
}
