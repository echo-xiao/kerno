import { titleLineOf } from "./cardTitle.js";

/**
 * 导入题解：Notion 导出的 Markdown → 某道题的 card.md。
 *
 * 纯函数。文件怎么读（File.text()）在面板，写进仓库在 commitPlan。
 * 看得出题号的：只写「题库里已经有的题」，不为它新建 LeetCode 卡。题库里还没有的
 * （新用户刚连上，回溯还没补到）进本地等待队列，回溯补到那题时再写（drainPending）。
 * 不是题卡的：建成自己的笔记卡（spec 2026-12-03-kerno-onboarding-import-daily §4.1，noteFromFile）。
 */

/** 一次导入的上限。防的是误选一整个文件夹 / 一个几十 MB 的东西。 */
export const IMPORT_MAX_FILES = 500;
export const IMPORT_MAX_BYTES = 200 * 1024;
/** 面板→后台一条消息的总量上限（也是 tree 请求体的大小：文本内联进一次 POST /git/trees） */
export const IMPORT_MAX_TOTAL_BYTES = 5 * 1024 * 1024;

// 哪些算 LeetCode 题卡（2026-12-03 fix round 2，controller 定：最稳的赢 —— 写错卡比少认一篇严重得多）。
// 只有三种：
//   (a) 文件名（去目录、去 .md）就是题号「22」，且题号在题库里；
//   (b) 第一行非空行（跳过 front matter）是「22. 题名」（. ． 、 : ：，可带开头的 #），题号在题库里，
//       且题名就是这题的英文题名（titleMatches）；
//   (c) 文件名「22. 题名」「22 题名 <Notion id>」，题名同 (b)。
// 其余都是笔记：「# 1. Introduction」「1、背景」「22. 括号生成」（中文题名对不上英文）「2024 回顾」。
const SEP = "[.．、:：](?!\\d)"; // 后面紧跟数字的不算：2024.11.02 是日期
const TITLE_LINE = new RegExp(`^(?:#+\\s*)?(\\d{1,5})${SEP}\\s*(.*)$`);
const NAME_BARE = /^\s*(\d{1,5})\s*$/;
const NAME_TITLED = new RegExp(`^\\s*(\\d{1,5})(?:${SEP}|\\s)\\s*(\\S.*)$`);
/** Notion 导出在页面标题后面加的 id */
const NOTION_TAIL = /[\s-]+[0-9a-f]{4,32}$/;

const baseName = (fileName: string): string => fileName.replace(/^.*[\\/]/, "").replace(/\.md$/i, "");
/** 标题行（跳过 BOM、front matter、只有 #标签 的行），还带着开头的 # */
const firstLineOf = (text: string): string => titleLineOf(text.replace(/^\uFEFF/, ""))?.line ?? "";
/** 不分大小写、不计标点和空白；中文等别的字母照留（「两数之和 Two Sum」≠「two-sum」） */
const norm = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * rest 就是这题的英文题名：比的是 slug（题库里只有 slug；LeetCode 的 slug 就是题名小写、标点换成 -），
 * 不分大小写、不计标点。可带 Notion id 尾巴。前缀不算（「Reverse Linked List II」≠ 206）。
 */
function titleMatches(rest: string, slug: string): boolean {
  const want = norm(slug);
  if (want === "") return false;
  const r = rest.trim();
  if (norm(r) === want) return true;
  const cut = r.replace(NOTION_TAIL, "");
  return cut !== r && norm(cut) === want;
}

/**
 * 能进等待队列的题号（题库里还没有、确认不了题名的时候）：只认 (a) 文件名就是题号、(b) 第一行「22. 题名」的形状。
 * (c) 文件名带题名的不排队 —— 题名靠题库确认，题库里没有就确认不了。不查题库。
 */
export function recapIds(fileName: string, text: string): number[] {
  const ids = [NAME_BARE.exec(baseName(fileName))?.[1], TITLE_LINE.exec(firstLineOf(text))?.[1]];
  return [...new Set(ids.filter((x): x is string => x !== undefined).map(Number))];
}

/** (a)(b)(c) 依次看，对上题库里的一题就是它；都不是 → null（笔记，或等题库补到） */
export function matchRecap(
  fileName: string,
  text: string,
  known: ReadonlyMap<number, string>,
): { problemId: number; slug: string } | null {
  const base = baseName(fileName);
  const hit = (id: string | undefined, rest?: string): { problemId: number; slug: string } | null => {
    if (id === undefined) return null;
    const slug = known.get(Number(id));
    if (slug === undefined || (rest !== undefined && !titleMatches(rest, slug))) return null;
    return { problemId: Number(id), slug };
  };
  const bare = NAME_BARE.exec(base);
  const line = TITLE_LINE.exec(firstLineOf(text));
  const named = NAME_TITLED.exec(base);
  return hit(bare?.[1]) ?? hit(line?.[1], line?.[2] ?? "") ?? hit(named?.[1], named?.[2] ?? "");
}

/** 等题库补到再写的一篇：题号候选 + 原文 */
export interface PendingRecap {
  ids: number[];
  /** 补到时按同一套规则再认一遍要用（旧版本排进来的没有：只按第一行认） */
  fileName?: string;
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

/**
 * 题库变了：队列里的按 matchRecap 再认一遍（题名要对得上，不是题号到了就写）。
 * 对上的写进题卡（items）；题号都到了却对不上的 → 建成笔记（notes，字不丢、也不写错卡）；其余留着。纯函数，不发请求。
 */
export function drainPending(
  pending: ReadonlyArray<PendingRecap>,
  known: ReadonlyMap<number, string>,
): { items: Array<{ problemId: number; slug: string; text: string }>; notes: NoteImport[]; rest: PendingRecap[] } {
  const items: Array<{ problemId: number; slug: string; text: string }> = [];
  const notes: NoteImport[] = [];
  const rest: PendingRecap[] = [];
  for (const p of pending) {
    const m = matchRecap(p.fileName ?? "", p.text, known);
    if (m) {
      items.push({ ...m, text: p.text });
      continue;
    }
    const note = p.ids.every((i) => known.has(i)) ? noteFromFile(p.fileName ?? "", p.text) : null;
    if (note) notes.push(note);
    else rest.push(p);
  }
  return { items, notes, rest };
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
 * 标题 = 标题行（content/cardTitle：跳过 front matter 和只有 #标签 的行，第一行非空的，去掉开头的 #）；
 * 超过 200 字或没有 → 文件名（去路径、去 .md），正文是全文；再不行 null（跳过）。
 * 正文 = 去掉标题那一行（和紧跟着的空行）后的原文，front matter 留着，其余一字不改。
 * 去掉之后什么都不剩（只有一行标题）→ 正文就是标题那一行：字不丢，也不推空文件（空文件要单独建 blob）。
 */
export function noteFromFile(fileName: string, text: string): NoteImport | null {
  const body = text.replace(/^\uFEFF/, "");
  const dropBlank = (s: string): string => s.replace(/^(?:[ \t]*\r?\n)+/, "");
  const line = titleLineOf(body);
  if (line) {
    const title = oneLine(line.title);
    if (title !== "" && title.length <= NOTE_TITLE_MAX) {
      const rest = dropBlank(body.slice(0, line.start)) + dropBlank(body.slice(line.end));
      return { title, text: rest.trim() === "" ? dropBlank(body) : rest };
    }
  }
  const name = oneLine(baseName(fileName));
  if (name === "" || name.length > NOTE_TITLE_MAX) return null;
  return { title: name, text: dropBlank(body) };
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
    const fileName = String(f.fileName);
    const m = matchRecap(fileName, f.text, known);
    if (!m) {
      // 题库里已经有的题号认过了、对不上 → 不排队（排了也不会变）；只有题库里还没有的才等
      const ids = recapIds(fileName, f.text).filter((id) => !known.has(id));
      if (ids.length > 0 && !ids.some((id) => seen.has(id))) {
        ids.forEach((id) => seen.add(id));
        total += bytes;
        pending.push({ ids, fileName, text: f.text });
      } else if (ids.length === 0) {
        const note = noteFromFile(fileName, f.text);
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
