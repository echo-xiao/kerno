import { t } from "../i18n/index.js";
import type { ShareDailyView, ShareRecapView } from "./view.js";
import { EXPORT_WIDTH, nodeToPng, type ExportTheme } from "./export/png.js";
import { renderBlocks } from "./markdownDom.js";

/**
 * 两张分享卡（§12）和它们共用的预览层。
 *
 * - 「今天完成」卡 `.share-daily`：卡头（LeetCode 用户名 + 日期 + Kerno 标）、
 *   和「今天」队列行同一套的行（一张完成的卡一行）、卡尾
 * - 单题题解卡 `.share-recap`：「本题」那张题解卡 + 一条页脚（芯片 / 链接 / 难度按来源，spec 2026-12-03-kerno-generic-ui §6）
 *
 * 预览层不认卡种：盖住整个面板，下面一排「保存图片 / 复制图片 / 关闭」，导出 stage 里那张卡。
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
  card.setAttribute("aria-label", t("share.dailyAria"));

  const head = h("div", "daily-card-head");
  const who = h("div");
  if (v.name) who.append(h("b", undefined, v.name));
  who.append(h("span", undefined, v.dateLabel));
  const mark = h("span", "share-mark");
  mark.setAttribute("role", "img");
  mark.setAttribute("aria-label", "Kerno");
  head.append(who, mark);

  // 行和「今天」队列行（dom.ts 的 list）同一套结构和 CSS：旗标、标题、下面一小行，
  // 斑马纹 .alt（spec 2026-12-02 share-recap，用户：「跟插件一样」）。不是 <a>：图片里点不了。
  // 「今天完成」只列完成了的卡（spec 2026-12-03-kerno-onboarding-import-daily §2）：旗标都是 ✓；
  // 有难度画难度格，没有写来源标签（稿子 .qattr：域名 / 笔记）
  const list = h("div", "daily-rows");
  v.rows.forEach((r, i) => {
    const row = h("div", `q ok${i % 2 === 1 ? " alt" : ""}`);
    row.dataset.id = r.id;
    const flag = h("span", "flag", "✓");
    flag.setAttribute("aria-label", r.lc ? t("share.passed") : t("share.done"));
    const main = h("div", "qmain");
    const sub = h("span", "qsub");
    if (r.difficulty) sub.append(h("em", `difficulty ${r.difficulty.cls}`, r.difficulty.label));
    else sub.append(h("em", "qattr", r.source ?? ""));
    main.append(h("b", undefined, r.title), sub);
    row.append(flag, main);
    list.append(row);
  });

  const foot = h("div", "daily-card-foot");
  foot.append(h("span", undefined, v.doneText));
  if (v.splitText) foot.append(h("span", undefined, v.splitText));

  card.append(head, list, foot);
  return card;
}

/**
 * 单题题解卡（spec 2026-12-02 share-recap）：「本题」那张题解卡本身 + 一条页脚。
 * 复用 `.recap` 那套结构和样式，不另写排版 —— 同一段内容两套渲染迟早分叉。
 * 和面板那张的差别只有：没有 1天/3天/7天；正文不收。
 *
 * 点卡打开题目页（网页卡开 source.url；笔记卡没链接，不可点）。不用 `<a>` 包：正文里本来就可能有链接，`<a>` 套 `<a>` 不合法。
 */
export function recapShareCard(v: ShareRecapView, open: (url: string) => void): HTMLElement {
  const card = h("div", "share-recap");
  card.setAttribute("aria-label", t("share.recapAria"));
  // 笔记卡没有链接（spec 2026-12-03-kerno-generic-ui §6）：不是链接、不可聚焦、点了不开
  const url = v.url;
  if (url) {
    card.setAttribute("role", "link");
    card.tabIndex = 0;
    card.addEventListener("click", () => open(url));
    card.addEventListener("keydown", (e) => {
      if (e.key === "Enter") open(url);
    });
  }

  const recap = h("section", "recap");
  const head = h("div", "recap-head");
  // 来源标签，不写死「LeetCode」（§6）
  head.append(h("span", "chip", v.chip));
  recap.append(head);
  if (v.heading) recap.append(renderBlocks([v.heading], v.images));
  const body = h("div", "recap-body");
  body.append(renderBlocks(v.blocks, v.images));
  recap.append(body);

  const foot = h("div", "share-foot");
  const who = h("span", "share-foot-who");
  if (v.name) who.append(h("b", undefined, v.name));
  if (v.difficulty) who.append(h("em", `difficulty ${v.difficulty.cls}`, v.difficulty.label));
  const mark = h("span", "share-mark");
  mark.setAttribute("role", "img");
  mark.setAttribute("aria-label", "Kerno");
  foot.append(who, mark);

  card.append(recap, foot);
  return card;
}

/**
 * 卡按导出宽度（330，= --panel-w）排版；预览里用 zoom 缩到面板宽。zoom 只施在预览这一份上，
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

export function sharePreview(card: HTMLElement, o: { label: string; fileName: string }, deps: ShareDeps): HTMLElement {
  const overlay = h("div", "share-overlay");
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", o.label);
  overlay.dataset.fileName = o.fileName;

  const stage = h("div", "share-stage");
  stage.append(card);

  const actions = h("div", "share-actions");
  const save = h("button", "primary", t("share.save"));
  save.type = "button";
  const copy = deps.copy ? h("button", undefined, t("share.copy")) : null;
  if (copy) copy.type = "button";
  const close = h("button", undefined, t("share.close"));
  close.type = "button";
  const msg = h("span", "share-msg");
  msg.setAttribute("aria-live", "polite");
  actions.append(save, ...(copy ? [copy] : []), close, msg);
  overlay.append(stage, actions);

  // 生成中两个都禁用，防连点；文字只改被点的那个
  const busy = (on: boolean, btn: HTMLButtonElement, label: string): void => {
    save.disabled = on;
    if (copy) copy.disabled = on;
    btn.textContent = on ? t("share.busy") : label;
  };
  const render = async (): Promise<Blob> => {
    const c = stage.firstElementChild as HTMLElement;
    return deps.toPng(c, { css: await deps.loadCss(), theme: deps.theme() });
  };

  save.addEventListener("click", async () => {
    busy(true, save, t("share.save"));
    msg.textContent = "";
    try {
      deps.download(await render(), overlay.dataset.fileName!);
    } catch (err) {
      msg.textContent = t("share.genFail");
      console.log("[kerno] 分享图生成失败：", String(err));
    } finally {
      busy(false, save, t("share.save"));
    }
  });

  copy?.addEventListener("click", async () => {
    busy(true, copy, t("share.copy"));
    msg.textContent = "";
    try {
      // 把 Promise 直接交出去、不先 await：图渲染期间点击的用户手势（transient activation）
      // 才不会过期，clipboard.write 能在拿到 Blob 之前就登记写入
      await deps.copy!(render());
      msg.textContent = t("copy.ok");
    } catch (err) {
      // 常见原因：面板没有焦点时剪贴板拒写。不弹窗 —— 说一句，给出能走通的那条路
      msg.textContent = t("share.copyFail");
      console.log("[kerno] 复制图片失败：", String(err));
    } finally {
      busy(false, copy, t("share.copy"));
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

/** 后台推来新状态（今天又交了一题、题解刚保存）：只换卡，按钮和它们的状态原地不动 */
export function updateSharePreview(overlay: HTMLElement, card: HTMLElement, fileName: string): void {
  const stage = overlay.querySelector<HTMLElement>(".share-stage")!;
  stage.replaceChildren(card);
  overlay.dataset.fileName = fileName;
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
