/**
 * 导入题解：Notion 导出的 Markdown → 某道题的 card.md。
 *
 * 纯函数。文件怎么读（File.text()）在面板，写进仓库在 commitPlan。
 * 只认「题库里已经有的题」：对不上的一律跳过，**绝不新建卡片**。
 */

/** 一次导入的上限。防的是误选一整个文件夹 / 一个几十 MB 的东西。 */
export const IMPORT_MAX_FILES = 500;
export const IMPORT_MAX_BYTES = 200 * 1024;
/** 面板→后台一条消息的总量上限（也是 tree 请求体的大小：文本内联进一次 POST /git/trees） */
export const IMPORT_MAX_TOTAL_BYTES = 5 * 1024 * 1024;

// 题号后面不能再接数字 / 字母（347abc、34712345 不算），其余都行：空白、. 、 : ： 中文、行尾
const NAME_NUMBER = /^\s*(\d{1,5})(?![\dA-Za-z_])/;
/** 只看第一个非空行（调用方切好）；不带 m 标志，# 后的空白不跨行 */
const TITLE_NUMBER = /^#[^\S\n]*(\d{1,5})(?![\dA-Za-z_])/;
/** 日期型文件名（2024-05-01 …、20240501 …）开头的数字不是题号 */
const DATE_NAME = /^(\d{4}-\d{2}|\d{8}(?!\d))/;

/** 先看文件名（对不上题库再看第一行标题）；题号必须在题库里（known），否则 null。 */
export function matchRecap(
  fileName: string,
  text: string,
  known: ReadonlyMap<number, string>,
): { problemId: number; slug: string } | null {
  const base = fileName.replace(/^.*[\\/]/, "");
  const firstLine = text.replace(/^\uFEFF/, "").split("\n").find((l) => l.trim() !== "") ?? "";
  const ids = [
    DATE_NAME.test(base) ? undefined : NAME_NUMBER.exec(base)?.[1],
    TITLE_NUMBER.exec(firstLine.trimEnd())?.[1],
  ];
  for (const id of ids) {
    if (id === undefined) continue;
    const slug = known.get(Number(id));
    if (slug !== undefined) return { problemId: Number(id), slug };
  }
  return null;
}

/** 选文件那一刻按名字 / 大小筛一遍（还没读内容）。返回通过的下标和被挡掉的数量。 */
export function pickImportFiles(files: ReadonlyArray<{ name: string; size: number }>): {
  accepted: number[];
  skipped: number;
} {
  const accepted: number[] = [];
  let total = 0;
  files.forEach((f, i) => {
    const ok =
      /\.md$/i.test(f.name) &&
      f.size <= IMPORT_MAX_BYTES &&
      accepted.length < IMPORT_MAX_FILES &&
      total + f.size <= IMPORT_MAX_TOTAL_BYTES;
    if (ok) {
      accepted.push(i);
      total += f.size;
    }
  });
  return { accepted, skipped: files.length - accepted.length };
}

/** 后台再认一遍：匹配、同一题只取第一份。文本原样不动。 */
export function buildImport(
  files: ReadonlyArray<{ fileName: string; text: string }>,
  known: ReadonlyMap<number, string>,
): { items: Array<{ problemId: number; slug: string; text: string }>; skipped: number } {
  const items: Array<{ problemId: number; slug: string; text: string }> = [];
  const seen = new Set<number>();
  let total = 0;
  for (const f of files.slice(0, IMPORT_MAX_FILES)) {
    if (typeof f.text !== "string" || f.text.trim() === "") continue;
    // 上限是字节：中文一个字 3 字节，按 .length 比会放进 3 倍大的文件
    const bytes = new TextEncoder().encode(f.text).length;
    if (bytes > IMPORT_MAX_BYTES || total + bytes > IMPORT_MAX_TOTAL_BYTES) continue;
    const m = matchRecap(String(f.fileName), f.text, known);
    if (!m || seen.has(m.problemId)) continue;
    seen.add(m.problemId);
    total += bytes;
    items.push({ ...m, text: f.text });
  }
  return { items, skipped: files.length - items.length };
}
