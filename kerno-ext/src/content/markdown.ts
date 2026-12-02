/**
 * Markdown 的一个**最小子集**，只认 336 份真实 `card.md` 里出现过的结构，
 * 外加 2C-2 的工具条将要产出的那几种。
 *
 * 实测（2026-12-01，当时还是旧格式 `kerno-data/problems/*​/review.md`，现为 card.md）：336 份全部有 `# 标题`、
 * 101 份有 `**粗体**`、13 份有行内代码、2 处有序列表、**图片 / 表格 / 裸 HTML 各 0**，
 * 外加一个标准 Markdown 没有的 `==高亮==`（用户的 Notion 习惯，和粗体嵌套）。
 *
 * 两条铁律：
 * - **永不抛异常。** 乱码、未闭合的围栏、截断的 `![](` 都要有个去处。
 * - **永不丢内容。** 认不出来的块原样进 `raw`，渲染成源文本 —— 用户看得见内容，
 *   也一眼看得出「这个还没支持」。悄悄不显示是最糟的做法。
 */

export type Inline =
  | { kind: "text"; text: string }
  | { kind: "strong"; children: Inline[] }
  | { kind: "mark"; children: Inline[] }
  | { kind: "code"; text: string }
  | { kind: "link"; href: string; children: Inline[] }
  | { kind: "image"; src: string; alt: string };

export type Block =
  | { kind: "heading"; level: 1 | 2 | 3; inline: Inline[] }
  | { kind: "paragraph"; inline: Inline[] }
  | { kind: "list"; ordered: boolean; items: Inline[][] }
  | { kind: "codeBlock"; lang: string | null; text: string }
  /** `---`。42 份真题解在用，而它原先落进段落 —— 屏幕上就是三个横杠 */
  | { kind: "hr" }
  /** 认不出来的原样留着：渲染成一段源文本，不吞掉 */
  | { kind: "raw"; text: string };

const HEADING = /^(#{1,6})\s+(.*)$/;
const UL = /^[-*+]\s+(.*)$/;
const OL = /^\d+[.)]\s+(.*)$/;
const FENCE = /^```\s*(\S*)\s*$/;
/** 单独一行三个以上的 `-`。`-- -` 不算，`- 甲` 也不算（UL 那条先匹配不到它） */
const HR = /^-{3,}\s*$/;
/**
 * 认不出来的那两类：表格行、**块级**裸 HTML 行。
 *
 * **不能写成 `/^<[a-zA-Z]/`。** 高亮从 `==` 换成 `<mark>` 之后，101 份题解的
 * 第一段就是 `<mark>**分析一，**</mark>…` 开头 —— 那条宽正则会把它们全判成
 * raw，整段变成源文本显示，而且按「落到 raw 就拒绝打开编辑器」的规矩，
 * 它们的编辑器会跟着一起锁死。
 *
 * 所以这里只列**块级**标签。行内那几个（mark / b / strong / code / a / img）
 * 交给 `parseInline`。
 */
const UNSUPPORTED =
  /^(\||<\/?(div|table|thead|tbody|tfoot|tr|td|th|ul|ol|li|p|blockquote|h[1-6]|pre|section|article|details|summary|figure|iframe|script|style)\b)/i;

export function parseMarkdown(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const out: Block[] = [];
  const para: string[] = [];
  let i = 0;

  const flushParagraph = (): void => {
    const text = para.join("\n").trim();
    if (text !== "") out.push({ kind: "paragraph", inline: parseInline(text) });
    para.length = 0;
  };

  while (i < lines.length) {
    const line = lines[i]!;

    if (line.trim() === "") {
      flushParagraph();
      i += 1;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      flushParagraph();
      const lang = fence[1] === "" ? null : fence[1]!;
      const body: string[] = [];
      i += 1;
      // 没闭合就一直读到文件末尾 —— 不抛，也不把剩下的正文当普通段落
      while (i < lines.length && !/^```/.test(lines[i]!)) {
        body.push(lines[i]!);
        i += 1;
      }
      i += 1; // 跳过收尾的 ```；没有也无所谓，循环已经到头
      out.push({ kind: "codeBlock", lang, text: body.join("\n") });
      continue;
    }

    if (HR.test(line.trim())) {
      flushParagraph();
      out.push({ kind: "hr" });
      i += 1;
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      flushParagraph();
      const level = Math.min(heading[1]!.length, 3) as 1 | 2 | 3;
      out.push({ kind: "heading", level, inline: parseInline(heading[2]!) });
      i += 1;
      continue;
    }

    if (UNSUPPORTED.test(line.trim())) {
      flushParagraph();
      // 连续的「认不出来」归成一块：表格那三行是一个整体，拆开更难看
      const body: string[] = [];
      while (i < lines.length && lines[i]!.trim() !== "" && UNSUPPORTED.test(lines[i]!.trim())) {
        body.push(lines[i]!);
        i += 1;
      }
      out.push({ kind: "raw", text: body.join("\n") });
      continue;
    }

    const ordered = OL.test(line);
    if (ordered || UL.test(line)) {
      flushParagraph();
      const items: Inline[][] = [];
      while (i < lines.length) {
        const m = ordered ? OL.exec(lines[i]!) : UL.exec(lines[i]!);
        if (!m) break;
        items.push(parseInline(m[1]!));
        i += 1;
      }
      out.push({ kind: "list", ordered, items });
      continue;
    }

    para.push(line);
    i += 1;
  }
  flushParagraph();
  return out;
}

/**
 * 行内标记。扫一遍字符，遇到起始标记就找配对的收尾标记；找不到就当普通文字 ——
 * **奇数个标记不许吞掉内容**（`a == b` 里那个就是个等号）。
 *
 * 顺序有讲究：`![` 排在 `[` 前面；行内代码排在 `**` / `==` 前面 ——
 * 代码里的 `**` 不是粗体。
 */
function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let buf = "";
  let i = 0;

  const flush = (): void => {
    if (buf !== "") out.push({ kind: "text", text: buf });
    buf = "";
  };

  while (i < text.length) {
    // 图片：![alt](src)。排在链接前面 —— "![" 也以 "[" 结尾的话会被当成链接
    if (text.startsWith("![", i)) {
      const sep = text.indexOf("](", i + 2);
      const end = sep < 0 ? -1 : text.indexOf(")", sep + 2);
      if (sep > 0 && end > 0) {
        flush();
        out.push({ kind: "image", alt: text.slice(i + 2, sep), src: text.slice(sep + 2, end) });
        i = end + 1;
        continue;
      }
    }

    // 链接：[文字](href)
    if (text[i] === "[") {
      const sep = text.indexOf("](", i + 1);
      const end = sep < 0 ? -1 : text.indexOf(")", sep + 2);
      if (sep > 0 && end > 0) {
        flush();
        out.push({
          kind: "link",
          href: text.slice(sep + 2, end),
          children: parseInline(text.slice(i + 1, sep)),
        });
        i = end + 1;
        continue;
      }
    }

    // 行内代码：里面的一切都是字面量，所以它排在 ** 和 == 前面
    if (text[i] === "`") {
      const end = text.indexOf("`", i + 1);
      if (end > 0) {
        flush();
        out.push({ kind: "code", text: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    // 高亮的第二种写法：`<mark>…</mark>`。和 `==…==` 产出**同一个**节点 ——
    // 读的那侧两种都认（旧内容不会因为没迁完就读不出高亮），
    // 写的那侧只出 `<mark>`（GitHub 认它，`==` 它当文字 —— 实测见 spec）。
    if (text.startsWith("<mark>", i)) {
      const end = text.indexOf("</mark>", i + 6);
      if (end > 0) {
        flush();
        out.push({ kind: "mark", children: parseInline(text.slice(i + 6, end)) });
        i = end + 7;
        continue;
      }
      // 没闭合 → 当普通文字，下面那行会把 `<` 追进 buf
    }

    // 粗体与高亮。写成显式两段而不是 for 循环 —— 在循环里 continue 只跳出循环，
    // 外层 while 会接着把这个字符追加进 buf，表现为 `**粗**` 之后多出一个 `*`。
    let matched = false;
    for (const [mark, kind] of [
      ["**", "strong"],
      ["==", "mark"],
    ] as const) {
      if (matched || !text.startsWith(mark, i)) continue;
      const end = text.indexOf(mark, i + mark.length);
      if (end < 0) continue; // 没有配对的收尾 → 当普通文字
      flush();
      out.push({ kind, children: parseInline(text.slice(i + mark.length, end)) });
      i = end + mark.length;
      matched = true;
    }
    if (matched) continue;

    buf += text[i];
    i += 1;
  }
  flush();
  return out;
}
