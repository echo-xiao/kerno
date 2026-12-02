import { SAFE_HREF } from "./markdownDom.js";

/**
 * DOM → markdown。`markdownDom.ts` 的反方向。
 *
 * **为什么必须是一对、而且必须钉住**：稿子注释点名过这个风险 ——
 * 「两个方向都走这里，不能一边手写一边正则，否则反复编辑几轮高亮就丢了」。
 * 保证这件事的不是小心，是 `tests/panel/roundtrip.test.ts`：336 份真题解
 * 逐份跑 `md → 节点树 → DOM → md`，逐字节比。
 *
 * 和 `parseMarkdown` 共用两条铁律：**永不抛异常、永不丢内容**。
 * 认不出来的标签取里面的字（粘贴进来的 `<span style>` 就走这条）。
 */
export function domToMarkdown(root: ParentNode): string {
  const blocks: string[] = [];
  // 最外层连着的行内节点合成**一段**。contenteditable 里 execCommand 插图、
  // 在空编辑区里打字，节点会直接长在最外层而不是包在 <p> 里。原先它们各自
  // 走 blockOf：一张 <img> 走默认分支取「里面的字」—— 它没有字，于是
  // **整张图被写成空、悄悄丢了**（2026-12-02 真机「加不了图」的另一半）。
  let run: ChildNode[] = [];
  const flush = (): void => {
    const md = inlineNodes(run).trim();
    if (md !== "") blocks.push(md);
    run = [];
  };
  for (const node of root.childNodes) {
    if (isInline(node)) {
      run.push(node);
      continue;
    }
    flush();
    const md = blockOf(node);
    if (md !== null && md !== "") blocks.push(md);
  }
  flush();
  // 零宽空格是 /hl 在空行里留给光标的落脚点（slashCommands.ts），不是内容
  return blocks.join("\n\n").replace(/\u200b/g, "");
}

const INLINE_TAGS = new Set(["IMG", "B", "STRONG", "MARK", "CODE", "A", "SPAN", "EM", "I", "BR"]);

function isInline(node: ChildNode): boolean {
  if (node.nodeType === Node.TEXT_NODE) return true;
  return node instanceof Element && INLINE_TAGS.has(node.tagName);
}

function blockOf(node: ChildNode): string | null {
  if (node.nodeType === Node.TEXT_NODE) {
    const t = (node.textContent ?? "").trim();
    return t === "" ? null : t;
  }
  if (!(node instanceof Element)) return null;

  switch (node.tagName) {
    case "H1":
      return `# ${inlineOf(node)}`;
    case "H2":
      return `## ${inlineOf(node)}`;
    case "H3":
      return `### ${inlineOf(node)}`;
    case "HR":
      return "---";
    case "PRE": {
      const code = node.querySelector("code");
      // 语言写在 class 上（`language-js`）—— 渲染那侧就是这么放的
      const lang =
        [...(code?.classList ?? [])].find((c) => c.startsWith("language-"))?.slice(9) ?? "";
      // 编辑器里的代码块末尾总留一个 \n 给光标落脚（slashCommands.ts），存的时候去掉
      const text = (code?.textContent ?? node.textContent ?? "").replace(/\n$/, "");
      return `\`\`\`${lang}\n${text}\n\`\`\``;
    }
    case "UL":
    case "OL": {
      const ordered = node.tagName === "OL";
      return [...node.querySelectorAll(":scope > li")]
        .map((li, i) => `${ordered ? `${i + 1}. ` : "- "}${inlineOf(li)}`)
        .join("\n");
    }
    // 浏览器按回车插进来的就是 DIV。当段落 —— 它确实是用户眼里的一段。
    //
    // 段末的 <br> 不带进文件：Chrome 回车留下的空行是 <div><br></div>，
    // 原先它被写成一个只有 "\n" 的段落，每按一次回车文件里多出两三个空行
    // （2026-12-02 真机：0022 的末尾多了 4 个）。只剩空白的段落直接不要。
    default: {
      const md = inlineOf(node).replace(/\n+$/, "");
      return md.trim() === "" ? null : md;
    }
  }
}

function inlineOf(el: ParentNode): string {
  return inlineNodes(el.childNodes);
}

function inlineNodes(nodes: Iterable<ChildNode>): string {
  let out = "";
  for (const node of nodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.textContent ?? "";
      continue;
    }
    if (!(node instanceof Element)) continue;
    switch (node.tagName) {
      case "B":
      case "STRONG":
        out += `**${inlineOf(node)}**`;
        break;
      // 写的那侧**只出 `<mark>`**：GitHub 认它，`==` 它当文字（实测：POST /markdown）
      case "MARK":
        out += `<mark>${inlineOf(node)}</mark>`;
        break;
      case "CODE":
        out += `\`${node.textContent ?? ""}\``;
        break;
      case "A": {
        const href = node.getAttribute("href") ?? "";
        // 和渲染那侧同一条白名单：它不给不安全的 href 渲染成链接，
        // 这边也不该把它写回文件里。
        out += SAFE_HREF.test(href) ? `[${inlineOf(node)}](${href})` : inlineOf(node);
        break;
      }
      case "IMG":
        // data-src 是仓库里的相对路径；src 可能是显示用的 data URL，不能写回文件
        out += `![${node.getAttribute("alt") ?? ""}](${node.getAttribute("data-src") ?? node.getAttribute("src") ?? ""})`;
        break;
      case "BR":
        out += "\n";
        break;
      default:
        // 认不出来：要里面的字，不要这个壳
        out += inlineOf(node);
    }
  }
  return out;
}
