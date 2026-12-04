/**
 * 导入题解：Notion 导出的 Markdown → 某道题的 card.md。
 *
 * 纯函数。文件怎么读（File.text()）在面板，写进仓库在 commitPlan。
 * 看得出题号的：只写「题库里已经有的题」，不为它新建 LeetCode 卡。题库里还没有的
 * （新用户刚连上，回溯还没补到）进本地等待队列，回溯补到那题时再写（drainPending）。
 * 看不出题号的：建成自己的笔记卡（spec 2026-12-03-kerno-onboarding-import-daily §4.1，noteFromFile）。
 */

/** 一次导入的上限。防的是误选一整个文件夹 / 一个几十 MB 的东西。 */
export const IMPORT_MAX_FILES = 500;
export const IMPORT_MAX_BYTES = 200 * 1024;
/** 面板→后台一条消息的总量上限（也是 tree 请求体的大小：文本内联进一次 POST /git/trees） */
export const IMPORT_MAX_TOTAL_BYTES = 5 * 1024 * 1024;

// 题号只认两种写法（2026-12-03 修：「2024 回顾」不能写进 LeetCode 2024 的卡）：
//   第一行「22. 题名」「22、题名」「22：题名」「22．题名」，可带开头的 #；
//   文件名（去目录、去 .md）只有题号「22」，或题号后紧跟同一组分隔符「22. 题名」。
// 只用空格隔开的（「2024 回顾」「# 2024 回顾」）不算 —— 除非题库里有这题、后面就是它的英文题名（looseIds）。
const SEP = "[.．、:：](?!\\d)"; // 后面紧跟数字的不算：2024.11.02 是日期
/** 只看第一个非空行（调用方切好）；不带 m 标志，# 后的空白不跨行 */
const TITLE_NUMBER = new RegExp(`^(?:#+[^\\S\\n]*)?(\\d{1,5})${SEP}`);
const NAME_NUMBER = new RegExp(`^\\s*(\\d{1,5})(?:\\s*$|${SEP})`);
/** 空格隔开的候选：题号 + 空白 + 其余（要对上题库的 slug 才算） */
const TITLE_LOOSE = /^(?:#+[^\S\n]*)?(\d{1,5})[^\S\n]+(\S.*)$/;
const NAME_LOOSE = /^\s*(\d{1,5})\s+(\S.*)$/;
/** 日期型文件名（2024-05-01 …、20240501 …）开头的数字不是题号 */
const DATE_NAME = /^(\d{4}-\d{2}|\d{8}(?!\d))/;

const baseName = (fileName: string): string => fileName.replace(/^.*[\\/]/, "").replace(/\.md$/i, "");
const firstLineOf = (text: string): string =>
  (text.replace(/^\uFEFF/, "").split("\n").find((l) => l.trim() !== "") ?? "").trimEnd();

/** 看得出来的题号候选，按优先级：文件名，其次第一行标题。不查题库。 */
export function recapIds(fileName: string, text: string): number[] {
  const base = baseName(fileName);
  const ids = [
    DATE_NAME.test(base) ? undefined : NAME_NUMBER.exec(base)?.[1],
    TITLE_NUMBER.exec(firstLineOf(text))?.[1],
  ];
  return [...new Set(ids.filter((x): x is string => x !== undefined).map(Number))];
}

const slugOf = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/**
 * 「22 Generate Parentheses 1a2b3c.md」这种只用空格隔开的（Notion 导出：页面标题 + 可能的 id）：
 * 题号在题库里、其余部分转成 slug 后就是这题的 slug（或以它开头）才认。中文题名对不上英文 slug → 不认。
 */
function looseIds(fileName: string, text: string, known: ReadonlyMap<number, string>): number[] {
  const base = baseName(fileName);
  const out: number[] = [];
  for (const m of [DATE_NAME.test(base) ? null : NAME_LOOSE.exec(base), TITLE_LOOSE.exec(firstLineOf(text))]) {
    if (!m) continue;
    const id = Number(m[1]);
    const slug = known.get(id);
    const rest = slugOf(m[2]!);
    if (slug !== undefined && (rest === slug || rest.startsWith(`${slug}-`))) out.push(id);
  }
  return out;
}

/** 先看文件名（对不上题库再看第一行标题）；题号必须在题库里（known），否则 null。 */
export function matchRecap(
  fileName: string,
  text: string,
  known: ReadonlyMap<number, string>,
): { problemId: number; slug: string } | null {
  for (const id of [...recapIds(fileName, text), ...looseIds(fileName, text, known)]) {
    const slug = known.get(id);
    if (slug !== undefined) return { problemId: id, slug };
  }
  return null;
}

/** 等题库补到再写的一篇：题号候选 + 原文 */
export interface PendingRecap {
  ids: number[];
  text: string;
}

/** 等待队列的上限：和一次导入同一个总量，防止本地越攒越大 */
export const PENDING_MAX = IMPORT_MAX_FILES;

/** 把新排队的并进旧队列：同一题号只留先来的；超出上限的丢掉（返回丢了几篇） */
export function mergePending(
  old: ReadonlyArray<PendingRecap>,
  add: ReadonlyArray<PendingRecap>,
): { pending: PendingRecap[]; dropped: number } {
  const out = [...old];
  const taken = new Set(old.flatMap((p) => p.ids));
  let bytes = old.reduce((n, p) => n + new TextEncoder().encode(p.text).length, 0);
  let dropped = 0;
  for (const p of add) {
    if (p.ids.some((id) => taken.has(id))) continue;
    const b = new TextEncoder().encode(p.text).length;
    if (out.length >= PENDING_MAX || bytes + b > IMPORT_MAX_TOTAL_BYTES) {
      dropped++;
      continue;
    }
    out.push(p);
    p.ids.forEach((id) => taken.add(id));
    bytes += b;
  }
  return { pending: out, dropped };
}

/** 题库变了：队列里对得上的拿出来写，其余留着。纯函数，不发请求。 */
export function drainPending(
  pending: ReadonlyArray<PendingRecap>,
  known: ReadonlyMap<number, string>,
): { items: Array<{ problemId: number; slug: string; text: string }>; rest: PendingRecap[] } {
  const items: Array<{ problemId: number; slug: string; text: string }> = [];
  const rest: PendingRecap[] = [];
  for (const p of pending) {
    const id = p.ids.find((i) => known.has(i));
    if (id === undefined) rest.push(p);
    else items.push({ problemId: id, slug: known.get(id)!, text: p.text });
  }
  return { items, rest };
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

/** 笔记标题的上限：和建卡（background/cards.ts TITLE_MAX）同一个数 */
const NOTE_TITLE_MAX = 200;

/** 一篇看不出题号的笔记：建成 note 卡的标题和正文 */
export interface NoteImport {
  title: string;
  text: string;
}

const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();

/**
 * 看不出题号的一篇 → 自己的笔记（spec §4.1.2）。
 * 标题 = 第一行去掉开头的 # 和空白；第一行空或超过 200 字 → 文件名（去路径、去 .md）；再不行 null（跳过）。
 * 正文 = 去掉标题那一行后的原文（紧跟着的空行一起去掉，其余一字不改）；标题取自文件名时正文是全文。
 */
export function noteFromFile(fileName: string, text: string): NoteImport | null {
  const body = text.replace(/^\uFEFF/, "");
  const nl = body.indexOf("\n");
  const first = oneLine((nl < 0 ? body : body.slice(0, nl)).replace(/^[#\s]+/, ""));
  const dropBlank = (s: string): string => s.replace(/^(?:[ \t]*\r?\n)+/, "");
  if (first !== "" && first.length <= NOTE_TITLE_MAX) {
    return { title: first, text: nl < 0 ? "" : dropBlank(body.slice(nl + 1)) };
  }
  const name = oneLine(fileName.replace(/^.*[\\/]/, "").replace(/\.md$/i, ""));
  if (name === "" || name.length > NOTE_TITLE_MAX) return null;
  return { title: name, text: first === "" ? dropBlank(body) : body };
}

/**
 * 后台再认一遍：匹配、同一题只取第一份。文本原样不动。
 * 看不出题号的建笔记（notes）；本机已有同标题的笔记卡（noteTitles）→ 跳过，防的是同一份导出导两次（§4.1.3）。
 */
export function buildImport(
  files: ReadonlyArray<{ fileName: string; text: string }>,
  known: ReadonlyMap<number, string>,
  noteTitles: ReadonlySet<string> = new Set(),
): {
  items: Array<{ problemId: number; slug: string; text: string }>;
  /** 看得出题号、题库里还没有：等回溯补到再写 */
  pending: PendingRecap[];
  /** 看不出题号：新建自己的笔记卡 */
  notes: NoteImport[];
  skipped: number;
} {
  const items: Array<{ problemId: number; slug: string; text: string }> = [];
  const pending: PendingRecap[] = [];
  const notes: NoteImport[] = [];
  const seen = new Set<number>();
  let total = 0;
  for (const f of files.slice(0, IMPORT_MAX_FILES)) {
    if (typeof f.text !== "string" || f.text.trim() === "") continue;
    // 上限是字节：中文一个字 3 字节，按 .length 比会放进 3 倍大的文件
    const bytes = new TextEncoder().encode(f.text).length;
    if (bytes > IMPORT_MAX_BYTES || total + bytes > IMPORT_MAX_TOTAL_BYTES) continue;
    const m = matchRecap(String(f.fileName), f.text, known);
    if (!m) {
      const ids = recapIds(String(f.fileName), f.text);
      if (ids.length > 0 && !ids.some((id) => seen.has(id))) {
        ids.forEach((id) => seen.add(id));
        total += bytes;
        pending.push({ ids, text: f.text });
      } else if (ids.length === 0) {
        const note = noteFromFile(String(f.fileName), f.text);
        if (note && !noteTitles.has(note.title)) {
          total += bytes;
          notes.push(note);
        }
      }
      continue;
    }
    if (seen.has(m.problemId)) continue;
    seen.add(m.problemId);
    total += bytes;
    items.push({ ...m, text: f.text });
  }
  return { items, pending, notes, skipped: files.length - items.length - pending.length - notes.length };
}
