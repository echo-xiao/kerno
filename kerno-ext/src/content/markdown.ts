/**
 * Markdown 的一个**最小子集**，只认 336 份真实 `review.md` 里出现过的结构，
 * 外加 2C-2 的工具条将要产出的那几种。
 *
 * 实测（2026-12-01，`kerno-data/problems/*​/review.md`）：336 份全部有 `# 标题`、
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
  /** 认不出来的原样留着：渲染成一段源文本，不吞掉 */
  | { kind: "raw"; text: string };

const HEADING = /^(#{1,6})\s+(.*)$/;
const UL = /^[-*+]\s+(.*)$/;
const OL = /^\d+[.)]\s+(.*)$/;
const FENCE = /^```\s*(\S*)\s*$/;
/** 认不出来的那两类：表格行、裸 HTML 行 */
const UNSUPPORTED = /^(\||<[a-zA-Z])/;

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

/** Task 2 换成真的实现。现在先原样回一个文字节点。 */
function parseInline(text: string): Inline[] {
  return [{ kind: "text", text }];
}
