import { BATCH } from "../library/client.js";
import type { Round } from "../practice/round.js";
import { listPathsOf, orphanCards, staleMetas, type TreeEntry } from "../library/index.js";
import { parseCardTags } from "../content/cardTags.js";
import { cardIdFor } from "../domain/paths.js";
import { encodeMeta } from "../domain/metaCodec.js";
import { parseList, type ParsedList } from "../library/lists.js";
import { planToday, type DailyPlan, type PracticeMode } from "../practice/planToday.js";
import type { Scope } from "../practice/candidates.js";
import type { Limits } from "../practice/quota.js";
import {
  allLibrary,
  getKv,
  librarySHAs,
  putLibrary,
  setKv,
  commitCapture,
  validEventsOn,
  type KernoDb,
  type LibraryEntry,
} from "../store/db.js";
import type { CardId, CivilDate, ProblemMeta, Schedule, UnixSeconds } from "../domain/types.js";
import { decodeMeta } from "../domain/metaCodec.js";
import { PREVIOUS_PLAN_KEY } from "./pipeline.js";

export interface LibraryDeps {
  db: KernoDb;
  head: () => Promise<string>;
  tree: (commitSha: string) => Promise<TreeEntry[]>;
  /** 按路径批量读 blob。名字里的 meta 是历史 —— 题单也走这条路 */
  readMetas: (commitSha: string, paths: string[]) => Promise<Record<string, string | null>>;
  /** 读完一批报一次（第一次连上时「正在导入你的笔记 x / y」用） */
  onProgress?: (done: number, total: number) => Promise<void>;
}

export interface StoredList extends ParsedList {
  /** 缓存键：和仓库 tree 里的 blob SHA 一致就不用重读 */
  blobSha: string;
}

/**
 * 把题单刷进本地（kv `lists`）。
 *
 * 和题库走同一条路：一次 tree 拿到全部 blob SHA，只重读变了的那几份。
 * 不新建 object store —— 题单是几个文件，不是几百条记录。
 *
 * 读不回来的那份**保留上次有效版本**（§8.2：文件错误只隔离该题单，不让其他
 * 内容一起消失）。把它当成空题单，会让「网络抖了一下」表现为「用户的题单空了」，
 * 进而排出一份没有新题的计划。
 */
export async function syncLists(deps: LibraryDeps): Promise<{ read: number; kept: number }> {
  const commitSha = await deps.head();
  const entries = listPathsOf(await deps.tree(commitSha));
  const previous = (await getKv<StoredList[]>(deps.db, "lists")) ?? [];
  const byId = new Map(previous.map((l) => [l.listId, l]));

  const stale = entries.filter((e) => byId.get(e.path)?.blobSha !== e.sha);
  const contents =
    stale.length === 0
      ? {}
      : await deps.readMetas(
          commitSha,
          stale.map((e) => e.path),
        );

  let read = 0;
  let kept = 0;
  const next: StoredList[] = [];
  for (const e of entries) {
    const cached = byId.get(e.path);
    if (cached && cached.blobSha === e.sha) {
      next.push(cached);
      continue;
    }
    const raw = contents[e.path];
    if (raw === null || raw === undefined) {
      if (cached) {
        next.push(cached);
        kept += 1;
      }
      continue;
    }
    next.push({ ...parseList(e.path, raw), blobSha: e.sha });
    read += 1;
  }

  // 整份替换而不是合并：树里没有的题单就是被删了，留着它会让 picker 里
  // 出现一份点下去筛不出任何题的题单。
  await setKv(deps.db, "lists", next);
  return { read, kept };
}

/**
 * `ProblemMeta.companies` 的类型是 `unknown` —— 迁移写进去的是 `null`，
 * 而采集将来写进去的是字符串数组。两种都要能读，脏的要安静地变成「不知道」。
 *
 * 一道题的脏字段不该让整个索引读不出来（§8.2 隔离错误的同一精神），
 * 所以这里**不抛异常**：不是字符串数组就是 null。
 */
function companiesOf(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const strings = value.filter((v): v is string => typeof v === "string");
  // 混了非字符串就整条当没有：半份公司列表会筛出一个解释不了的结果
  return strings.length === value.length ? strings : null;
}

/** 第一次读题库的进度 { done, total }（state.ts 读；读完清掉） */
export const LIBRARY_PROGRESS_KEY = "libraryProgress";

/** 一次读多少份 meta：和 GraphQL 那一批一样大，一批一个请求 */
const LIBRARY_CHUNK = BATCH;

const CARD_DIR = /^cards\/([^/]+)\/meta\.json$/;

/** 卡片还没排过期时的投影（笔记 / 网页卡片的 meta 可能压根没写 schedule） */
const UNSCHEDULED: Schedule = {
  method: null,
  state: "waitingForFirstReview",
  stage: null,
  dueAt: null,
  lastCompletedAt: null,
  timezone: null,
  policyVersion: null,
  projectionVersion: 1,
};

/** meta.source = { url, platform }（spec any-content §5）。旧 meta 没有：LeetCode 按 slug 拼，其余算笔记 */
function sourceOf(meta: ProblemMeta, isLc: boolean): { platform: string; url: string | null } {
  const s = meta.source;
  const given = s && typeof s === "object" ? (s as Record<string, unknown>) : {};
  const platform = typeof given.platform === "string" && given.platform ? given.platform : isLc ? "leetcode" : "note";
  const url =
    typeof given.url === "string" && given.url
      ? given.url
      : isLc && typeof meta.slug === "string"
        ? `https://leetcode.com/problems/${meta.slug}/`
        : null;
  return { platform, url };
}

export function entryFrom(path: string, sha: string, raw: string): LibraryEntry | null {
  // v1 / v2 / v3 都读成扁平的（spec §13）
  const meta = decodeMeta(raw);
  if (!meta) return null;
  const isLc = typeof meta.problemId === "number";
  // 身份 = 文件夹名（spec any-content §4）。不是 cards/<x>/meta.json 的路径就退回 meta 里写的
  const cardId = CARD_DIR.exec(path)?.[1] ?? meta.cardId ?? (isLc ? cardIdFor(meta.problemId, meta.slug) : null);
  if (!cardId) return null;
  const { platform, url } = sourceOf(meta, isLc);
  return {
    cardId,
    problemId: isLc ? meta.problemId : null,
    platform,
    url,
    ...(meta.review === false ? { skip: true as const } : {}),
    cardSha: typeof meta.cardSha === "string" ? meta.cardSha : null,
    path,
    blobSha: sha,
    slug: typeof meta.slug === "string" ? meta.slug : "",
    title: typeof meta.title === "string" && meta.title ? meta.title : cardId,
    difficulty: typeof meta.difficulty === "string" ? meta.difficulty : null,
    techniques: Array.isArray(meta.techniques) ? meta.techniques : null,
    companies: companiesOf(meta.companies),
    lastAcceptedAt: typeof meta.lastAcceptedAt === "number" ? meta.lastAcceptedAt : null,
    schedule: meta.schedule && typeof meta.schedule === "object" ? meta.schedule : UNSCHEDULED,
    noteTags: meta.noteTags ?? [],
    ...(meta.groups && Object.keys(meta.groups).length > 0 ? { groups: meta.groups } : {}),
    createdAt: meta.createdAt ?? null,
    updatedAt: meta.updatedAt ?? null,
  };
}

/**
 * 把题库刷进本地索引。
 *
 * 一次 tree（实测 975ms）拿到全部 blob SHA，只重读变了的那几个 —— 全量 414 道题
 * 逐个读 blob 是 78 秒和 414 个请求，而这条路平时是 0 个请求。
 */
export async function syncLibrary(
  deps: LibraryDeps,
): Promise<{ read: number; skipped: number; broken: string[] }> {
  const commitSha = await deps.head();
  const entries = await deps.tree(commitSha);
  const known = await librarySHAs(deps.db);
  const { fetch } = staleMetas(entries, known);

  if (fetch.length === 0) return { read: 0, skipped: known.size, broken: [] };

  // 一批一批读、一批一批存：第一次连上时面板能报进度（2026-12-02 用户），
  // 中途断了已读的那几批也留着，下次只补剩下的（按 blob SHA）
  const good: LibraryEntry[] = [];
  const broken: string[] = [];
  await deps.onProgress?.(0, fetch.length);
  for (let i = 0; i < fetch.length; i += LIBRARY_CHUNK) {
    const chunk = fetch.slice(i, i + LIBRARY_CHUNK);
    const contents = await deps.readMetas(commitSha, chunk.map((e) => e.path));
    const batch: LibraryEntry[] = [];
    for (const e of chunk) {
      const raw = contents[e.path];
      // 读不回来就跳过：宁可索引里少一道题，也不要一条「存在但没有内容」的记录 ——
      // 后者会被当成一道没有调度的题排进队列。
      if (raw === null || raw === undefined) continue;
      const entry = entryFrom(e.path, e.sha, raw);
      if (entry) batch.push(entry);
      else broken.push(e.path);
    }
    if (batch.length > 0) await putLibrary(deps.db, batch);
    good.push(...batch);
    await deps.onProgress?.(Math.min(i + LIBRARY_CHUNK, fetch.length), fetch.length);
  }
  return { read: good.length, skipped: known.size - broken.length, broken };
}

/** 一次同步最多补几份：读 card.md 走 GraphQL 批量读，10 份是一个请求（防限流） */
export const SEED_LIMIT = 10;
const SEEDED_KEY = "seededCards";

/** card.md 首行「# 22. 括号生成」→ 括号生成；没有就用 slug */
export function titleFromCard(md: string, slug: string): string {
  const first = md.split("\n").find((l) => l.trim() !== "") ?? "";
  const m = /^#\s+(?:\d{1,5}[.．、:：]\s*)?(.+?)\s*$/.exec(first);
  return m ? m[1]! : slug;
}

/** 只放了 card.md 的 LeetCode 卡片补出来的 meta（spec §13）：建立 = 更新 = 插件看到它那一刻 */
export function seedMetaFromCard(
  problemId: number,
  slug: string,
  md: string,
  at: UnixSeconds,
  /** 本机 leetcode.com 清单里查到的（题名一律用 leetcode.com 的英文名，2026-12-03）；查不到就用 slug，等补标签时 LeetCode 给 */
  known?: { title: string; difficulty: string | null },
): ProblemMeta {
  return {
    schemaVersion: 3,
    domain: "leetcode",
    cardId: cardIdFor(problemId, slug),
    kind: "leetcode",
    problemId,
    slug,
    title: known?.title || slug,
    difficulty: known?.difficulty ?? null,
    techniques: null,
    companies: null,
    firstAcceptedAt: null,
    lastAcceptedAt: null,
    createdAt: at,
    updatedAt: at,
    noteTags: parseCardTags(md),
    schedule: {
      method: null,
      state: "waitingForFirstReview",
      stage: null,
      dueAt: null,
      lastCompletedAt: null,
      timezone: null,
      policyVersion: null,
      projectionVersion: 1,
    },
  };
}

/**
 * 只放了 card.md 的 `cards/lc-…/` 文件夹：读 card.md，补一份 meta 排进 outbox（spec §13）。
 *
 * - 一次最多 SEED_LIMIT 份，剩下的下次同步再补。
 * - 排过队的记在 kv（seededCards），推上去之前不会重复排；推上去之后树里就有 meta 了。
 * - 同时写进本地索引（blobSha 留空，下次同步按远端那份重读），用户马上就能在面板里看到。
 */
export async function seedOrphanCards(
  deps: LibraryDeps & { now: () => UnixSeconds; writerId: string; newId: (prefix: string) => string },
): Promise<{ seeded: number; left: number }> {
  const commitSha = await deps.head();
  const queued = new Set((await getKv<string[]>(deps.db, SEEDED_KEY)) ?? []);
  const orphans = orphanCards(await deps.tree(commitSha)).filter((o) => !queued.has(o.dir));
  if (orphans.length === 0) return { seeded: 0, left: 0 };
  const batch = orphans.slice(0, SEED_LIMIT);
  const texts = await deps.readMetas(commitSha, batch.map((o) => o.cardPath));
  const at = deps.now();
  // 本机 leetcode.com 清单（零请求）：题名用英文名、顺手带难度
  const catalog = (await getKv<{ items?: Array<{ id: number; title: string; difficulty: string | null }> }>(deps.db, "lcCatalog"))?.items ?? [];
  const byId = new Map(catalog.map((i) => [i.id, i]));
  const cards = batch
    .filter((o) => typeof texts[o.cardPath] === "string")
    .map((o) => ({ problemId: o.problemId, slug: o.slug, dir: o.dir, meta: seedMetaFromCard(o.problemId, o.slug, texts[o.cardPath]!, at, byId.get(o.problemId)) }));
  if (cards.length === 0) return { seeded: 0, left: orphans.length };

  const entries = cards
    .map((c) => entryFrom(`${c.dir}/meta.json`, "", JSON.stringify(encodeMeta(c.meta))))
    .filter((e): e is LibraryEntry => e !== null);
  if (entries.length > 0) await putLibrary(deps.db, entries);
  await commitCapture(deps.db, {
    records: [],
    events: [],
    advances: [],
    entry: {
      opId: deps.newId("op"),
      writerId: deps.writerId,
      ops: [
        {
          kind: "seedCards",
          cards: cards.map(({ dir, problemId, slug, meta }) => ({ cardId: dir.slice("cards/".length), problemId, slug, meta })),
        },
      ],
      status: "pending",
      attempts: 0,
      nextAttemptAt: null,
      lastError: null,
      createdAt: at,
    },
  });
  await setKv(deps.db, SEEDED_KEY, [...queued, ...cards.map((c) => c.dir)]);
  console.log(`[kerno] 补 meta -> ${cards.length} 份，还剩 ${orphans.length - cards.length}`);
  return { seeded: cards.length, left: orphans.length - cards.length };
}

export interface PlanDeps {
  db: KernoDb;
  today: CivilDate;
  timezone: string;
  policyVersion: string;
  limits: Limits;
  mode: PracticeMode;
  /** 范围与题单由调用方取好传进来：这个函数负责排计划，不负责决定范围 */
  scope: Scope;
  listMembers: ReadonlySet<CardId> | null;
  /** 进复习的来源（journey.json）；缺省只有 LeetCode */
  reviewPlatforms?: readonly string[];
  mainList: readonly CardId[];
  mainListId: string | null;
  /** 轮次方式下当前 active 的那一轮；缺省 = 阶梯方式 */
  round?: Round | null;
  now: () => UnixSeconds;
  writerId: string;
  newId: (prefix: string) => string;
}

/**
 * 保证今天有一份计划。已经有了就原样返回 —— §7：前后台重启不重复抽题。
 *
 * 索引为空时**不生成计划**：那会得到一份空队列，而「今天没有要复习的」和
 * 「我还没读到题库」是两个不同的断言，界面必须能分开说。
 */
export async function ensureTodayPlan(deps: PlanDeps): Promise<DailyPlan | null> {
  const existing = await getKv<DailyPlan>(deps.db, "dailyPlan");
  if (existing && existing.date === deps.today) return existing;

  const library = await allLibrary(deps.db);
  if (library.length === 0) return null;

  const events = await validEventsOn(deps.db, deps.today);
  const { plan, version } = planToday({
    library,
    events,
    mode: deps.mode,
    limits: deps.limits,
    mainList: deps.mainList,
    scope: deps.scope,
    listMembers: deps.listMembers,
    reviewPlatforms: deps.reviewPlatforms,
    mainListId: deps.mainListId,
    today: deps.today,
    timezone: deps.timezone,
    policyVersion: deps.policyVersion,
    createdAt: deps.now(),
    round: deps.round ?? null,
  });

  await commitCapture(deps.db, {
    records: [],
    events: [],
    advances: [],
    entry: {
      opId: deps.newId("op"),
      writerId: deps.writerId,
      ops: [{ kind: "plan", plan, version }],
      status: "pending",
      attempts: 0,
      nextAttemptAt: null,
      lastError: null,
      createdAt: deps.now(),
    },
  });
  // 被换下的那份留一份：跨午夜那一发要在它上面标 origin 项（§7.2，pipeline 读）。
  // 只留**前一份**，不攒历史 —— 只认前一个当地日，更早的用不上。
  if (existing && existing.date !== deps.today) await setKv(deps.db, PREVIOUS_PLAN_KEY, existing);
  await setKv(deps.db, "dailyPlan", plan);
  return plan;
}
