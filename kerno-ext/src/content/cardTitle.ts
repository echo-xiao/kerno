/**
 * card.md 的标题行：跳过开头的 YAML front matter 和只有 `#标签` 的行，取第一行非空的（去掉 Markdown 标题的 #）。
 * 题库补 meta（background/library.ts titleOfCard）和导入（content/importRecaps.ts）共用这一条规则。纯函数。
 */
export const FRONT_MATTER = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;
const TAGS_ONLY = /^#[^\s#]+(?:\s+#[^\s#]+)*$/;

/**
 * 标题那一行。line = 去掉首尾空白的原行（还带着 #）；title = 去掉开头 # 之后的；
 * [start, end) = 那一行在 md 里的位置（end 含行尾的 \n / \r\n）。没有 → null。
 */
export function titleLineOf(md: string): { line: string; title: string; start: number; end: number } | null {
  let pos = FRONT_MATTER.exec(md)?.[0].length ?? 0;
  while (pos < md.length) {
    const nl = md.indexOf("\n", pos);
    const end = nl < 0 ? md.length : nl + 1;
    const line = md.slice(pos, nl < 0 ? md.length : nl).trim();
    if (line !== "" && !TAGS_ONLY.test(line)) {
      const title = line.replace(/^#+\s*/, "").trim();
      if (title !== "") return { line, title, start: pos, end };
    }
    pos = end;
  }
  return null;
}

export function titleOfCard(md: string): string | undefined {
  return titleLineOf(md)?.title;
}
