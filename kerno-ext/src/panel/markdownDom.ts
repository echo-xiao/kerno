import type { Block, Inline } from "../content/markdown.js";

/**
 * 节点树 → DOM。只用 `createElement` + `textContent`。
 *
 * 两个理由，缺一不可：MV3 的 CSP 拦住了 innerHTML 那条路；以及
 * **「这是我自己仓库里的内容所以安全」这个假设一次都不该下** ——
 * 题解里写了 `<script>` 就该显示成那几个字。
 * `tests/panel/markdownDom.test.ts` 有一条源码审计钉住这件事。
 */

/** 只放行这几种协议。`javascript:` 之类一律当文字，但不吞掉。 */
export const SAFE_HREF = /^(https?:|mailto:|#|\/|\.{0,2}\/)/i;

function textOf(nodes: Inline[]): string {
  return nodes
    .map((n) => {
      if (n.kind === "text" || n.kind === "code") return n.text;
      if (n.kind === "image") return n.alt;
      return textOf(n.children);
    })
    .join("");
}

/**
 * 正文里的 `#标签`（spec §3：`#` 后跟非空白，`/` 分层）显示成小标签，只是 tag-ink 色的小字，不带底色方框（2026-12-02 用户定）。
 * 只改显示：span 里的字原样是 `#组合`，domToMarkdown 认不出 span 就取里面的字，写回去不变。
 * `#` 前面不能是字母数字、`&`、`/` —— `C#`、`a#b`、`&#39;`、`x.com/#a` 不算（`+1。#组合` 算，真题解里就这么写）；标点结束标签。
 * 代码（行内 / 块）不走这里，所以代码里的 `#` 不会变标签。
 */
export const TAG = /(?<![\w&/])(#[^\s#.,;:!?()\[\]，。；：！？、（）【】「」“”"'`]+)/g;

function appendWithTags(parent: Node, text: string): void {
  let last = 0;
  for (const m of text.matchAll(TAG)) {
    const start = m.index ?? 0;
    const name = m[1] ?? "";
    if (start > last) parent.appendChild(document.createTextNode(text.slice(last, start)));
    const tag = document.createElement("span");
    tag.className = "tag";
    tag.textContent = name;
    parent.appendChild(tag);
    last = start + name.length;
  }
  if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
}

function inlineInto(parent: Node, nodes: Inline[], images: Images, tags: boolean): void {
  for (const n of nodes) {
    switch (n.kind) {
      case "text":
        if (tags) appendWithTags(parent, n.text);
        else parent.appendChild(document.createTextNode(n.text));
        break;
      case "strong": {
        const el = document.createElement("strong");
        inlineInto(el, n.children, images, tags);
        parent.appendChild(el);
        break;
      }
      case "mark": {
        const el = document.createElement("mark");
        inlineInto(el, n.children, images, tags);
        parent.appendChild(el);
        break;
      }
      case "code": {
        const el = document.createElement("code");
        el.textContent = n.text;
        parent.appendChild(el);
        break;
      }
      case "link": {
        if (!SAFE_HREF.test(n.href)) {
          // 不认的协议不给可点的 a —— 但也不吞掉，原样显示成 [文字](协议)
          parent.appendChild(document.createTextNode(`[${textOf(n.children)}](${n.href})`));
          break;
        }
        const el = document.createElement("a");
        el.href = n.href;
        el.target = "_blank";
        el.rel = "noopener noreferrer";
        inlineInto(el, n.children, images, tags);
        parent.appendChild(el);
        break;
      }
      case "image": {
        const el = document.createElement("img");
        el.alt = n.alt;
        if (/^https?:/i.test(n.src)) {
          el.src = n.src;
          // 面板宽度是硬的（330px），点图在新标签页看原图，不在面板内放大（§6.3）
          el.addEventListener("click", () => window.open(n.src, "_blank", "noopener"));
        } else {
          // 仓库里的图：markdown 里写的是相对路径（相对于题目目录），直接当 src 会
          // 相对于 chrome-extension://… 去找，一张都显示不出来（2026-12-02 真机）。
          // 显示用后台读好的 data URL；**原路径留在 data-src**，写回 markdown 用它。
          // 还没读到就不给 src —— 一个必然 404 的请求只会画出一张裂图。
          el.dataset.src = n.src;
          const resolved = images[n.src];
          if (resolved) el.src = resolved;
          else el.classList.add("pending");
        }
        parent.appendChild(el);
        break;
      }
    }
  }
}

/** 相对路径 → data URL（后台读好的，见 background/images.ts） */
export type Images = Readonly<Record<string, string>>;

/**
 * `tags: false` 给编辑器用：contenteditable 里回车会把光标所在 span 的样式抄到新行，
 * 标签 span 会变成一个个空壳（2026-12-02 真机）。编辑时 `#组合` 就是普通文字。
 */
/**
 * 编辑器里的标签上色：不插 span（回车会抄出空壳），用 CSS Custom Highlight API
 * 只给那几段文字上色（`::highlight(kerno-tag)`），DOM 一点不动。代码里的 `#` 不算。
 * 没有这个 API（jsdom、老浏览器）就什么都不做 —— 只是不上色。
 */
export function paintTags(root: HTMLElement): void {
  const reg = (globalThis as { CSS?: { highlights?: Map<string, unknown> } }).CSS?.highlights;
  const Hl = (globalThis as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
  if (!reg || !Hl) return;
  const ranges: Range[] = [];
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.parentElement?.closest("code, pre")) continue;
    const text = n.textContent ?? "";
    for (const m of text.matchAll(TAG)) {
      const r = root.ownerDocument.createRange();
      r.setStart(n, m.index ?? 0);
      r.setEnd(n, (m.index ?? 0) + (m[1] ?? "").length);
      ranges.push(r);
    }
  }
  reg.set("kerno-tag", new Hl(...ranges));
}

export function renderBlocks(
  blocks: Block[],
  images: Images = {},
  { tags = true }: { tags?: boolean } = {},
): DocumentFragment {
  const frag = document.createDocumentFragment();
  for (const b of blocks) {
    switch (b.kind) {
      case "heading": {
        // 标签跟着层级走，**字阶只有一档**（--t-title，CSS 里 h1/h2/h3 同样式）。
        // 原先一律渲染成 h3 —— 那把层级丢在了 DOM 里，而 `domToMarkdown`
        // 要靠标签名把 `# / ## / ###` 还原回去，丢了就往返不相等。
        // 「面板里只有一档标题字阶」是个**样式**决定，不该由标记来承担。
        const el = document.createElement(`h${b.level}`);
        inlineInto(el, b.inline, images, tags);
        frag.appendChild(el);
        break;
      }
      case "paragraph": {
        const el = document.createElement("p");
        inlineInto(el, b.inline, images, tags);
        frag.appendChild(el);
        break;
      }
      case "list": {
        const el = document.createElement(b.ordered ? "ol" : "ul");
        for (const item of b.items) {
          const li = document.createElement("li");
          inlineInto(li, item, images, tags);
          el.appendChild(li);
        }
        frag.appendChild(el);
        break;
      }
      case "codeBlock": {
        const pre = document.createElement("pre");
        const code = document.createElement("code");
        // 语言放 class 上（`language-js`，highlight.js 那套约定）——
        // 不放的话 `domToMarkdown` 还原不出 ```js 那一行
        if (b.lang !== null && b.lang !== "") code.className = `language-${b.lang}`;
        code.textContent = b.text;
        pre.appendChild(code);
        frag.appendChild(pre);
        break;
      }
      case "hr": {
        frag.appendChild(document.createElement("hr"));
        break;
      }
      case "raw": {
        // 认不出来的原样显示：看得见内容，也看得出「这个还没支持」
        const pre = document.createElement("pre");
        pre.className = "md-raw";
        pre.textContent = b.text;
        frag.appendChild(pre);
        break;
      }
    }
  }
  return frag;
}
