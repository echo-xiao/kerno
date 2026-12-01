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
  for (const node of root.childNodes) {
    const md = blockOf(node);
    if (md !== null && md !== "") blocks.push(md);
  }
  return blocks.join("\n\n");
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
      return `\`\`\`${lang}\n${code?.textContent ?? node.textContent ?? ""}\n\`\`\``;
    }
    case "UL":
    case "OL": {
      const ordered = node.tagName === "OL";
      return [...node.querySelectorAll(":scope > li")]
        .map((li, i) => `${ordered ? `${i + 1}. ` : "- "}${inlineOf(li)}`)
        .join("\n");
    }
    // 浏览器按回车插进来的就是 DIV。当段落 —— 它确实是用户眼里的一段。
    default:
      return inlineOf(node);
  }
}

function inlineOf(el: ParentNode): string {
  let out = "";
  for (const node of el.childNodes) {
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
        out += `![${node.getAttribute("alt") ?? ""}](${node.getAttribute("src") ?? ""})`;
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
