import { titleLineOf } from "./cardTitle.js";

/**
 * 导入题解：Notion 导出的 Markdown → 某道题的 card.md。
 *
 * 纯函数。文件怎么读（File.text()）在面板，写进仓库在 commitPlan。
 * 看得出题号的：只写「题库里已经有的题」，不为它新建 LeetCode 卡。题库里还没有的
 * （新用户刚连上，回溯还没补到）、本机题目清单认得是那题的，进本地等待队列，等那题的卡有了再写（drainPending）。
 * 不是题卡的：建成自己的笔记卡（spec 2026-12-03-kerno-onboarding-import-daily §4.1，noteFromFile）。
 */

/** 一次导入的上限。防的是误选一整个文件夹 / 一个几十 MB 的东西。 */
export const IMPORT_MAX_FILES = 500;
export const IMPORT_MAX_BYTES = 200 * 1024;
/** 面板→后台一条消息的总量上限（也是 tree 请求体的大小：文本内联进一次 POST /git/trees） */
export const IMPORT_MAX_TOTAL_BYTES = 5 * 1024 * 1024;

// 哪些算 LeetCode 题卡（2026-12-03 fix round 2，controller 定：最稳的赢 —— 写错卡比少认一篇严重得多）。
// 只有三种：
//   (a) 文件名（去目录、去 .md）就是题号「22」，且题号在题库里；第一行要是也写了「M. 题名」，得 M=22、题名对得上（fix round 3）；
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

/** 本机已存的 LeetCode 题目清单（kv `lc:catalog`，只读、不为它发请求）：题号 → slug。null = 本机还没有 */
export type CatalogSlugs = ReadonlyMap<number, string> | null;

/** 一篇导入的去向：写进题卡 / 等那题的卡（等待队列）/ 建成自己的笔记 */
export type RecapVerdict =
  | { kind: "card"; problemId: number; slug: string }
  | { kind: "wait"; ids: number[] }
  | { kind: "note" };

/**
 * (a)(b)(c) 依次看（fix round 3）：
 * - 题号在题库（known）里、题名对得上 → card；
 * - 题号不在题库里：本机有题目清单（catalog）→ 清单里有这题、题名也对得上（或就是「N.md」没写题名）才 wait，
 *   否则 note（「# 3. Results」不会为一道也许永远不做的题一直等）；本机没有清单 → (a)(b) 的形状先 wait，
 *   清单有了之后每次 drain 再认一遍；(c) 文件名带题名的确认不了，note。
 * - 「N.md」第一行又写了「M. 题名」且 M≠N → note，不当 LeetCode 文件。
 *   「N.md」第一行是「N. 任意题名」（含中文题名）或没写题号 → 照旧是 (a)，题名不比。
 */
export function classifyRecap(
  fileName: string,
  text: string,
  known: ReadonlyMap<number, string>,
  catalog: CatalogSlugs = null,
): RecapVerdict {
  const base = baseName(fileName);
  // rest undefined = 没写题名（只有题号的文件名），不比题名；blind = 本机没清单时能不能只凭形状排队
  const judge = (id: number, rest: string | undefined, blind: boolean): RecapVerdict | null => {
    const slug = known.get(id);
    if (slug !== undefined) return rest === undefined || titleMatches(rest, slug) ? { kind: "card", problemId: id, slug } : null;
    if (catalog) {
      const s = catalog.get(id);
      return s !== undefined && (rest === undefined || titleMatches(rest, s)) ? { kind: "wait", ids: [id] } : null;
    }
    return blind ? { kind: "wait", ids: [id] } : null;
  };
  const bare = NAME_BARE.exec(base);
  const line = TITLE_LINE.exec(firstLineOf(text));
  if (bare) {
    const n = Number(bare[1]);
    if (line && Number(line[1]) !== n) return { kind: "note" };
    // 「N.md」+ 第一行「N. 题名」：文件名和第一行两处题号一致 = prompt 教的格式，题名不比
    //（AI 常写中文题名「22. 括号生成」，题库只有英文 slug，比了就成笔记了）
    return judge(n, undefined, true) ?? { kind: "note" };
  }
  const named = NAME_TITLED.exec(base);
  const vs = [
    line ? judge(Number(line[1]), line[2] ?? "", true) : null,
    named ? judge(Number(named[1]), named[2] ?? "", false) : null,
  ].filter((v): v is RecapVerdict => v !== null);
  const card = vs.find((v) => v.kind === "card");
  if (card) return card;
  const ids = [...new Set(vs.flatMap((v) => (v.kind === "wait" ? v.ids : [])))];
  return ids.length > 0 ? { kind: "wait", ids } : { kind: "note" };
}

/** 对上题库里的一题就是它；不是 → null（笔记，或等那题的卡） */
export function matchRecap(
  fileName: string,
  text: string,
  known: ReadonlyMap<number, string>,
): { problemId: number; slug: string } | null {
  const v = classifyRecap(fileName, text, known);
  return v.kind === "card" ? { problemId: v.problemId, slug: v.slug } : null;
}

/** 等那题的卡再写的一篇：题号候选 + 原文。一个文件一条（同一题号可以有好几篇） */
export interface PendingRecap {
  ids: number[];
  /** 补到时按同一套规则再认一遍要用（旧版本排进来的没有：只按第一行认） */
  fileName?: string;
  text: string;
}

/** 等待队列的上限：和一次导入同一个总量，防止本地越攒越大 */
export const PENDING_MAX = IMPORT_MAX_FILES;

/**
 * 把新排队的并进旧队列，一个文件一条。只丢两种，都算进 dropped（界面报「跳过」）：
 * 和队列里某一篇一字不差的（同一份导出导两次）；超出上限的。
 */
export function mergePending(
  old: ReadonlyArray<PendingRecap>,
  add: ReadonlyArray<PendingRecap>,
): { pending: PendingRecap[]; dropped: number } {
  const out = [...old];
  const texts = new Set(old.map((p) => p.text));
  let bytes = old.reduce((n, p) => n + new TextEncoder().encode(p.text).length, 0);
  let dropped = 0;
  for (const p of add) {
    const b = new TextEncoder().encode(p.text).length;
    if (texts.has(p.text) || out.length >= PENDING_MAX || bytes + b > IMPORT_MAX_TOTAL_BYTES) {
      dropped++;
      continue;
    }
    out.push(p);
    texts.add(p.text);
    bytes += b;
  }
  return { pending: out, dropped };
}

/** 从队列里出来要建成笔记的一篇：带着它在队列里那一条（建成了才从队列里摘） */
export interface DrainedNote extends NoteImport {
  fileName?: string;
  from: PendingRecap;
}

/**
 * 题库或本机题目清单变了：队列里的按 classifyRecap 再认一遍（题名要对得上，不是题号到了就写）。
 * 对上的写进题卡（items，同一题只取第一篇）；认定不是那题的、或同一题的第二篇 → 建成笔记（notes，字不丢、也不写错卡）；
 * 其余留着（rest）。纯函数，不发请求。
 */
export function drainPending(
  pending: ReadonlyArray<PendingRecap>,
  known: ReadonlyMap<number, string>,
  catalog: CatalogSlugs = null,
): { items: Array<{ problemId: number; slug: string; text: string }>; notes: DrainedNote[]; rest: PendingRecap[] } {
  const items: Array<{ problemId: number; slug: string; text: string }> = [];
  const notes: DrainedNote[] = [];
  const rest: PendingRecap[] = [];
  const claimed = new Set<number>();
  for (const p of pending) {
    const v = classifyRecap(p.fileName ?? "", p.text, known, catalog);
    if (v.kind === "wait") {
      rest.push(p);
      continue;
    }
    if (v.kind === "card" && !claimed.has(v.problemId)) {
      claimed.add(v.problemId);
      items.push({ problemId: v.problemId, slug: v.slug, text: p.text });
      continue;
    }
    const note = noteFromFile(p.fileName ?? "", p.text) ?? { title: titleFromText(p.text) ?? "Untitled", text: p.text };
    notes.push({ ...note, ...(p.fileName !== undefined ? { fileName: p.fileName } : {}), from: p });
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
 * 兜底标题：正文第一行非空的前 80 个字（不从一个字中间截断）。没有 → null。
 * 标题被拒（太长、空）时用它，笔记不因为标题就被丢掉（fix round 3）。
 */
export function titleFromText(text: string): string | null {
  const first = text.replace(/^\uFEFF/, "").split(/\r?\n/).map(oneLine).find((l) => l !== "");
  if (first === undefined) return null;
  let out = "";
  for (const ch of first) {
    if (out.length + ch.length > 80) break;
    out += ch;
  }
  return out.trim() || null;
}

/**
 * 后台再认一遍（classifyRecap）：同一题只取第一份。文本原样不动。
 * 等那题的卡的进 pending（一个文件一条）；其余建笔记（notes）；本机已有同标题的笔记卡（noteTitles）→ 跳过，
 * 防的是同一份导出导两次（§4.1.3）。catalog = 本机已存的题目清单（只读本机，null = 还没有）。
 */
export function buildImport(
  files: ReadonlyArray<{ fileName: string; text: string }>,
  known: ReadonlyMap<number, string>,
  noteTitles: ReadonlySet<string> = new Set(),
  catalog: CatalogSlugs = null,
): {
  items: Array<{ problemId: number; slug: string; text: string }>;
  /** LeetCode 题解、题库里还没有那题的卡：等那张卡有了再写 */
  pending: PendingRecap[];
  /** 不是 LeetCode 题解：新建自己的笔记卡 */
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
    const v = classifyRecap(fileName, f.text, known, catalog);
    if (v.kind === "wait") {
      // 一个文件一条：同一题号的两篇都留着（一字不差的在 mergePending 去重、算跳过）
      total += bytes;
      pending.push({ ids: v.ids, fileName, text: f.text });
      continue;
    }
    if (v.kind === "note") {
      const note = noteFromFile(fileName, f.text);
      if (note && !noteTitles.has(note.title)) {
        total += bytes;
        notes.push(note);
      }
      continue;
    }
    if (seen.has(v.problemId)) continue;
    seen.add(v.problemId);
    total += bytes;
    items.push({ problemId: v.problemId, slug: v.slug, text: f.text });
  }
  return { items, pending, notes, skipped: files.length - items.length - pending.length - notes.length };
}
