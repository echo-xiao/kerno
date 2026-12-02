/**
 * 导入题解：Notion 导出的 Markdown → 某道题的 card.md。
 *
 * 纯函数。文件怎么读（File.text()）在面板，写进仓库在 commitPlan。
 * 只认「题库里已经有的题」：对不上的一律跳过，**绝不新建卡片**。
 */

/** 一次导入的上限。防的是误选一整个文件夹 / 一个几十 MB 的东西。 */
export const IMPORT_MAX_FILES = 500;
export const IMPORT_MAX_BYTES = 200 * 1024;
/** 面板→后台一条消息的总量上限（chrome 消息本身有大小上限） */
export const IMPORT_MAX_TOTAL_BYTES = 30 * 1024 * 1024;

const NAME_NUMBER = /^\s*(\d{1,5})\b/;
const TITLE_NUMBER = /^#\s*(\d{1,5})[.\s]/m;

/** 先看文件名，再看第一行标题；题号必须在题库里（known），否则 null。 */
export function matchRecap(
  fileName: string,
  text: string,
  known: ReadonlyMap<number, string>,
): { problemId: number; slug: string } | null {
  const base = fileName.replace(/^.*[\\/]/, "");
  const id = NAME_NUMBER.exec(base)?.[1] ?? TITLE_NUMBER.exec(text)?.[1];
  if (id === undefined) return null;
  const problemId = Number(id);
  const slug = known.get(problemId);
  return slug === undefined ? null : { problemId, slug };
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
  for (const f of files.slice(0, IMPORT_MAX_FILES)) {
    if (typeof f.text !== "string" || f.text.length > IMPORT_MAX_BYTES) continue;
    const m = matchRecap(String(f.fileName), f.text, known);
    if (!m || seen.has(m.problemId)) continue;
    seen.add(m.problemId);
    items.push({ ...m, text: f.text });
  }
  return { items, skipped: files.length - items.length };
}
