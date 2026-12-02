/**
 * 编辑器里那些**纯**逻辑：改一段文本和一对光标位置，不碰 DOM。
 *
 * 分出来是为了能逐条钉：包选中、行首前缀、字数、粘链接、扩展名，
 * 每一条的边界都值一条用例，而它们不需要 jsdom。
 */

export interface Edit {
  text: string;
  start: number;
  end: number;
}

/**
 * 用 `mark` 包住选中的那段；**已经包着的再点一次就去掉**（和 flomo 的 ⌘B 一样是开关）。
 *
 * 没选中时插入一对标记并把光标放中间 —— 接着打字就在里面，不用再挪一次光标。
 */
export function wrap(text: string, start: number, end: number, mark: string): Edit {
  const before = text.slice(0, start);
  const inner = text.slice(start, end);
  const after = text.slice(end);

  // 再点一次去掉：看选区两侧是不是正好那对标记
  if (before.endsWith(mark) && after.startsWith(mark)) {
    return {
      text: before.slice(0, -mark.length) + inner + after.slice(mark.length),
      start: start - mark.length,
      end: end - mark.length,
    };
  }

  const wrapped = `${before}${mark}${inner}${mark}${after}`;
  return start === end
    ? { text: wrapped, start: start + mark.length, end: start + mark.length }
    : { text: wrapped, start: start + mark.length, end: end + mark.length };
}

/**
 * 给选区覆盖到的**每一行**行首加前缀（列表）。已经有前缀的那行不重复加。
 *
 * 光标在行中间时作用于整行 —— 「把这一行变成列表项」是按行的操作，
 * 不该要求先把整行选中。
 */
export function prefixLines(text: string, start: number, end: number, prefix: string): Edit {
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const lineEndRaw = text.indexOf("\n", end);
  const lineEnd = lineEndRaw === -1 ? text.length : lineEndRaw;

  const touched = text
    .slice(lineStart, lineEnd)
    .split("\n")
    .map((line) => (line.startsWith(prefix) ? line : prefix + line))
    .join("\n");

  const grew = touched.length - (lineEnd - lineStart);
  return {
    text: text.slice(0, lineStart) + touched + text.slice(lineEnd),
    start: start + prefix.length,
    end: end + grew,
  };
}

/** 非空白字符数。中文没有空格分词，按词数算永远是 1（稿子注释里的原话）。 */
export function countChars(text: string): number {
  return text.replace(/\s/g, "").length;
}

/**
 * 粘一个 URL 进来：选中了文字就包成 `[选中](url)`，没选中就原样插。
 *
 * 不编标题 —— 没选中时我们不知道这个链接该叫什么，`[链接](url)` 这种占位
 * 还得让人回头改一遍。
 */
export function pasteLink(text: string, start: number, end: number, url: string): Edit {
  const label = text.slice(start, end);
  const inserted = label === "" ? url : `[${label}](${url})`;
  const next = text.slice(0, start) + inserted + text.slice(end);
  const caret = start + inserted.length;
  return { text: next, start: caret, end: caret };
}

/** 认得的图片类型。认不出的**拒收**，不猜 —— 猜错了仓库里就多一个打不开的文件。 */
const EXT_BY_MIME: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
};

export function extForMime(mime: string): string | null {
  // 剪贴板有时会带参数（`image/png; charset=binary`），只取前面那一截
  const bare = mime.split(";")[0]!.trim().toLowerCase();
  return EXT_BY_MIME[bare] ?? null;
}
