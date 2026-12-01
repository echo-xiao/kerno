// 题单是**用户的 Markdown 文件，顺便被我们读**（数据流 §6.5 的总原则），
// 不是我们的数据文件顺便给用户看。所以这里：
//   - 只取题号列，其余列一个都不信（§8.2：右侧进度列可能过时）
//   - 不碰表格外的正文
//   - 不访问任何 URL，不执行任何 HTML / 脚本（§8.2）
//   - 永不抛异常：坏行进 errors，整份仍然可用（§6.5）

export interface ListItem {
  problemId: number;
  /** Markdown 里的行号（1 起）。错误提示要用 */
  line: number;
  /**
   * 题目列的文字、第三列的难度、题号链接里的 slug —— 都是**只为显示**。
   *
   * 身份永远只认题号（§8.2：题号与行顺序是权威输入）。留它们的唯一原因是
   * 新题还没入库、题库里没有它的标题和链接，而用户自己写的这几列是唯一来源。
   * 对已入库的题，这几个值一概不用 —— 题目元数据才是准的。
   */
  label?: string;
  difficulty?: string;
  slug?: string;
}

export interface ListError {
  line: number;
  kind: "unparsable" | "duplicate";
}

export interface ParsedList {
  /** 文件路径 —— §8.2「题单按文件路径稳定识别」 */
  listId: string;
  title: string;
  /** 按行顺序；重复题号只留首次出现 */
  items: ListItem[];
  errors: ListError[];
}

/** `| --- | :--: |` 这种分隔行。它不是数据行，也不是错误 */
const SEPARATOR = /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/;

/** 第一列里的题号：`1`、`1.`、`[1](url)`。URL 落在捕获组外面，拿不走也不用 */
const ID = /^(?:\[\s*(\d+)\s*\]\([^)]*\)|(\d+))\s*\.?$/;

/** 一行拆成单元格。"| 1 | x |" split 出来首尾是空串，去掉。 */
function cellsOf(line: string): string[] {
  const parts = line.split("|");
  if (parts[0]!.trim() === "") parts.shift();
  if (parts.length > 0 && parts[parts.length - 1]!.trim() === "") parts.pop();
  return parts.map((c) => c.trim());
}

function firstCell(line: string): string | null {
  if (!line.includes("|")) return null;
  for (const t of cellsOf(line)) if (t !== "") return t;
  return null;
}

/** 题号列写成链接时，从 leetcode 题目地址里取 slug。别的站点一律不认。 */
const LC_SLUG = /^https?:\/\/(?:www\.)?leetcode\.(?:com|cn)\/problems\/([^/?#]+)/;

function slugFrom(cell: string): string | undefined {
  const m = /\]\(([^)]*)\)/.exec(cell);
  if (!m) return undefined;
  return LC_SLUG.exec(m[1] as string)?.[1];
}

/**
 * 显示列认的是**列名**，不是列序（§6.5：列名不同或缺列，只有题号是必需的）。
 *
 * 按列序取会把「| 题号 | 已做 | 复习次数 |」里的 ✓ 当成标题、99 当成难度。
 * 认不出来就当没有 —— 宁可一行只有题号，也不要一行胡说。
 */
const LABEL_NAMES = ["题目", "标题", "name", "title", "problem"];
const DIFFICULTY_NAMES = ["难度", "difficulty", "level"];

function columnIndex(header: readonly string[], names: readonly string[]): number | null {
  const i = header.findIndex((h) => names.includes(h.toLowerCase()));
  return i >= 0 ? i : null;
}

function titleOf(listId: string, lines: readonly string[]): string {
  for (const l of lines) {
    const m = /^#\s+(.+?)\s*$/.exec(l);
    if (m) return m[1] as string;
  }
  // 编一个「未命名题单」会让两份都没标题的题单在 picker 里长得一样
  return (listId.split("/").pop() ?? listId).replace(/\.md$/, "");
}

/**
 * 这一行是不是表头 —— 判据是**下一行非空行是分隔行**。
 *
 * 不能只靠「第一张表的分隔行出现过没有」：一份题单完全可以按分类分成好几张表，
 * 那样第二张表往后的表头会被当成数据行，然后报一堆「第 N 行读不懂」。
 * 真实的 NeetCode 250 题单就是这个形状。
 */
function isHeaderRow(lines: readonly string[], i: number): boolean {
  for (let j = i + 1; j < lines.length; j += 1) {
    const next = (lines[j] as string).trim();
    if (next === "") continue;
    return SEPARATOR.test(next);
  }
  return false;
}

export function parseList(listId: string, markdown: string): ParsedList {
  const lines = markdown.split(/\r?\n/);
  const items: ListItem[] = [];
  const errors: ListError[] = [];
  const seen = new Set<number>();
  let headerSeen = false;
  /** 表头在哪一列写了题目 / 难度。没有表头或没写就一直是 null */
  let labelAt: number | null = null;
  let difficultyAt: number | null = null;

  lines.forEach((raw, i) => {
    const line = i + 1;
    const text = raw.trim();
    if (!text.includes("|")) return; // 表格外的正文，不碰
    if (SEPARATOR.test(text)) {
      headerSeen = true;
      return;
    }
    if (isHeaderRow(lines, i)) {
      // 每张表各自认一遍：一份题单里的两张表可以有不同的列
      const header = cellsOf(text);
      labelAt = columnIndex(header, LABEL_NAMES);
      difficultyAt = columnIndex(header, DIFFICULTY_NAMES);
      return;
    }

    const cell = firstCell(text);
    if (cell === null) return; // "|||" 这种空行

    const m = ID.exec(cell);
    const id = m ? Number(m[1] ?? m[2]) : NaN;

    if (!Number.isInteger(id) || id <= 0) {
      // 分隔行之前的那一行是表头（「题号」/「id」），不算错误
      if (!headerSeen) return;
      errors.push({ line, kind: "unparsable" });
      return;
    }
    if (seen.has(id)) {
      errors.push({ line, kind: "duplicate" }); // 首次出现的那条留着（§8.2）
      return;
    }
    seen.add(id);
    // 显示列只为显示（见 ListItem 的注释）。空字串当没有，不留空壳。
    const cells = cellsOf(text);
    const label = labelAt === null ? undefined : cells[labelAt] || undefined;
    const difficulty = difficultyAt === null ? undefined : cells[difficultyAt] || undefined;
    items.push({ problemId: id, line, label, difficulty, slug: slugFrom(cell) });
  });

  return { listId, title: titleOf(listId, lines), items, errors };
}
