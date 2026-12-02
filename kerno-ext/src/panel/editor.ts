/**
 * 编辑器里那些**纯**逻辑：字数和图片扩展名，不碰 DOM。
 *
 * 分出来是为了能逐条钉边界，而它们不需要 jsdom。
 */

/** 非空白字符数。中文没有空格分词，按词数算永远是 1（稿子注释里的原话）。 */
export function countChars(text: string): number {
  return text.replace(/\s/g, "").length;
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
