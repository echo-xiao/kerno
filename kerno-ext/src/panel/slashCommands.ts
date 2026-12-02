/**
 * 编辑器的斜杠命令和代码块（2026-12-02 用户定，spec §9.1「斜杠命令」）。
 *
 * - 行首打 `/` 弹菜单，接着打字筛选，回车 / Tab 执行，Esc 关。
 * - 一行只有 ```` ``` ```` 或 ```` ```py ```` 时回车 → 代码块。
 * - 代码块里回车插换行；在空的最后一行再回车 → 跳出代码块。
 *
 * 代码块 DOM 和渲染那侧一样：`<pre><code class="language-x">`，所以 domToMarkdown
 * 原样认得。代码文字**末尾总留一个 `\n` 当光标落脚点**：pre 里末尾的换行不显示，
 * 没有它，光标到不了「最后一行的下一行」。存的时候 domToMarkdown 去掉这一个。
 *
 * 全部用 DOM 操作，不用 execCommand（列表除外）：jsdom 里测得到，行为也可控。
 * 纯本地编辑，不发任何请求。
 */

export type SlashCommand = "code" | "ul" | "ol" | "hl";

export const SLASH_COMMANDS: ReadonlyArray<{ id: SlashCommand; label: string; hint: string }> = [
  { id: "code", label: "代码块", hint: "/code py" },
  { id: "ul", label: "无序列表", hint: "/ul" },
  { id: "ol", label: "有序列表", hint: "/ol" },
  { id: "hl", label: "高亮", hint: "/hl" },
];

/** 这一行是不是在打斜杠命令：`/`、`/co`、`/code py`。返回筛选词和语言。 */
export function parseSlash(line: string): { query: string; lang: string } | null {
  // 中文输入法下按 / 打出来的是「、」（全角时是「／」）—— 真机上 /code 不出代码块就是这个（2026-12-02）。
  // nbsp：contenteditable 里行尾的空格常被存成 \u00a0。
  const m = /^[/、／]([a-z]*)(?:\s+([A-Za-z0-9+#-]*))?$/.exec(line.replace(/\u00a0/g, " "));
  if (!m) return null;
  return { query: m[1]!, lang: m[2] ?? "" };
}

export function filterSlash(query: string): Array<(typeof SLASH_COMMANDS)[number]> {
  return SLASH_COMMANDS.filter((c) => c.id.startsWith(query));
}

/** 一行只有 ``` 或 ```lang → 返回语言；否则 null */
export function parseFence(line: string): string | null {
  const m = /^```([A-Za-z0-9+#-]*)$/.exec(line.trim());
  return m ? m[1]! : null;
}

/**
 * 光标所在的那一块（编辑区的直接子元素）。光标落在编辑区里裸的文字上时，
 * 先把它包进一个 `<p>` —— 后面替换整块时才有东西可换。
 */
export function blockAtCaret(root: HTMLElement): HTMLElement | null {
  const sel = root.ownerDocument.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  let node: Node | null = sel.anchorNode;
  if (!node || !root.contains(node)) return null;
  if (node === root) {
    const child = root.childNodes[sel.anchorOffset] ?? root.childNodes[sel.anchorOffset - 1];
    if (!child) return null;
    node = child;
  }
  while (node.parentNode && node.parentNode !== root) node = node.parentNode;
  if (node.nodeType === Node.TEXT_NODE) {
    const p = root.ownerDocument.createElement("p");
    root.replaceChild(p, node);
    p.append(node);
    placeCaret(node, node.textContent?.length ?? 0);
    return p;
  }
  return node instanceof HTMLElement ? node : null;
}

export function placeCaret(node: Node, offset: number): void {
  const doc = node.ownerDocument ?? document;
  const sel = doc.getSelection();
  if (!sel) return;
  const r = doc.createRange();
  r.setStart(node, offset);
  r.collapse(true);
  sel.removeAllRanges();
  sel.addRange(r);
}

/** 把一块换成代码块，光标放进去。`text` 是要放进去的代码（可空）。 */
export function toCodeBlock(block: HTMLElement, lang: string, text = ""): HTMLElement {
  const doc = block.ownerDocument;
  const pre = doc.createElement("pre");
  const code = doc.createElement("code");
  if (lang !== "") code.className = `language-${lang}`;
  code.textContent = `${text}\n`;
  pre.append(code);
  block.replaceWith(pre);
  ensureParagraphAfter(pre);
  placeCaret(code.firstChild!, text.length);
  return pre;
}

function ensureParagraphAfter(pre: HTMLElement): HTMLElement {
  const next = pre.nextElementSibling;
  if (next instanceof HTMLElement && next.tagName === "P") return next;
  const p = pre.ownerDocument.createElement("p");
  p.append(pre.ownerDocument.createElement("br"));
  pre.after(p);
  return p;
}

/** 光标在这个元素里的文字偏移（从开头数） */
function caretOffsetIn(el: HTMLElement): number | null {
  const sel = el.ownerDocument.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const r = sel.getRangeAt(0);
  if (!el.contains(r.startContainer)) return null;
  const pre = el.ownerDocument.createRange();
  pre.selectNodeContents(el);
  pre.setEnd(r.startContainer, r.startOffset);
  return pre.toString().length;
}

/**
 * 代码块里按了回车。返回 true 表示处理了（调用方要 preventDefault）。
 * 选区不折叠时先删掉选中的字，再插换行。
 */
export function enterInCode(root: HTMLElement): boolean {
  const sel = root.ownerDocument.getSelection();
  if (!sel || sel.rangeCount === 0) return false;
  const start = sel.anchorNode;
  const pre = start && (start.nodeType === Node.ELEMENT_NODE ? (start as Element) : start.parentElement)?.closest("pre");
  if (!pre || !root.contains(pre) || pre.classList.contains("md-raw")) return false;
  const code = (pre.querySelector("code") ?? pre) as HTMLElement;
  if (!sel.isCollapsed) sel.getRangeAt(0).deleteContents();
  const at = caretOffsetIn(code);
  if (at === null) return false;
  let text = code.textContent ?? "";
  if (!text.endsWith("\n")) text += "\n";
  // 空的最后一行再回车：去掉这行，跳到代码块下面
  if (at > 0 && at === text.length - 1 && text[at - 1] === "\n") {
    code.textContent = text.slice(0, at);
    const p = ensureParagraphAfter(pre as HTMLElement);
    placeCaret(p, 0);
    return true;
  }
  code.textContent = `${text.slice(0, at)}\n${text.slice(at)}`;
  placeCaret(code.firstChild!, at + 1);
  return true;
}

/** 删掉这一块里的斜杠命令文字，留个能放光标的空段落 */
export function clearBlock(block: HTMLElement): void {
  block.replaceChildren(block.ownerDocument.createElement("br"));
  placeCaret(block, 0);
}

/**
 * 工具栏 `</>`：选中跨行 / 跨块，或者在空行上点 → 代码块；选中一段字 → 返回 false，
 * 调用方照旧包行内代码。
 */
export function codeButton(root: HTMLElement): boolean {
  const sel = root.ownerDocument.getSelection();
  if (!sel || sel.rangeCount === 0) return false;
  const picked = sel.toString();
  const block = blockAtCaret(root);
  if (!block) return false;
  const emptyLine = picked === "" && (block.textContent ?? "").trim() === "";
  if (!emptyLine && !picked.includes("\n")) return false;
  if (!emptyLine) sel.getRangeAt(0).deleteContents();
  let target = blockAtCaret(root) ?? block;
  // 选区删掉后这一块还剩字：代码块另起一块放在它后面，不吞掉剩下的字
  if ((target.textContent ?? "").trim() !== "") {
    const p = target.ownerDocument.createElement("p");
    target.after(p);
    target = p;
  }
  toCodeBlock(target, "", picked.replace(/\n$/, ""));
  return true;
}

/** /hl：这一行开始高亮。空 <mark> 放不住光标，先放一个零宽空格（存的时候去掉）。 */
export function startHighlight(block: HTMLElement): void {
  const mark = block.ownerDocument.createElement("mark");
  const t = block.ownerDocument.createTextNode("\u200b");
  mark.append(t);
  block.replaceChildren(mark);
  placeCaret(t, 1);
}
