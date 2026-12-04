import { LC_KV } from "../platforms/leetcode/keys.js";
import { BATCH } from "../library/client.js";
import type { Round } from "../practice/round.js";
import { listPathsOf, orphanCards, staleMetas, type TreeEntry } from "../library/index.js";
import { parseCardTags } from "../content/cardTags.js";
import { cardIdFor, cardIdOfMetaPath } from "../domain/paths.js";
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
import { UNSCHEDULED, type CardId, type CivilDate, type CardMeta, type UnixSeconds } from "../domain/types.js";
import { decodeMeta, decodeMetaAt } from "../domain/metaCodec.js";
import { DIFFICULTY_ATTR } from "../domain/attrNames.js";
import { PREVIOUS_PLAN_KEY } from "./intake.js";
import { idTakenCards } from "../sync/outbox.js";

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

/** 第一次读题库的进度 { done, total }（state.ts 读；读完清掉） */
export const LIBRARY_PROGRESS_KEY = "libraryProgress";

/** 一次读多少份 meta：和 GraphQL 那一批一样大，一批一个请求 */
const LIBRARY_CHUNK = BATCH;

/** meta.source = { url, platform }（spec any-content §5）。旧 meta 没有：LeetCode 按 slug 拼，其余算笔记 */
function sourceOf(meta: CardMeta): { platform: string; url: string | null } {
  const s = meta.source;
  const given = s && typeof s === "object" ? (s as Record<string, unknown>) : {};
  const platform = typeof given.platform === "string" && given.platform ? given.platform : meta.lc ? "leetcode" : "note";
  const url =
    typeof given.url === "string" && given.url
      ? given.url
      : meta.lc && typeof meta.lc.slug === "string"
        ? `https://leetcode.com/problems/${meta.lc.slug}/`
        : null;
  return { platform, url };
}

export function entryFrom(path: string, sha: string, raw: string): LibraryEntry | null {
  // v1–v4 都读成 CardMeta（core-generic §3.1）。身份 = 文件夹名（spec any-content §4）；
  // 不是 cards/<x>/meta.json 的路径就退回 meta 里写的 / 题号算的
  const dirId = cardIdOfMetaPath(path);
  const meta = dirId ? decodeMetaAt(raw, dirId) : decodeMeta(raw);
  if (!meta) return null;
  const cardId = dirId ?? meta.cardId;
  const { platform, url } = sourceOf(meta);
  return {
    cardId,
    kind: meta.kind,
    path,
    blobSha: sha,
    title: typeof meta.title === "string" && meta.title ? meta.title : cardId,
    // LeetCode 卡没写 source 的，网址按 slug 拼（点卡片 = 打开它）
    ...(url ? { source: { url, platform } } : {}),
    attrs: meta.attrs,
    tags: meta.tags,
    schedule: meta.schedule && typeof meta.schedule === "object" ? meta.schedule : UNSCHEDULED,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    lastCompletedAt: meta.lastCompletedAt,
    cardSha: typeof meta.cardSha === "string" ? meta.cardSha : null,
    ...(meta.review === false ? { skip: true as const } : {}),
    ...(meta.lc ? { lc: { problemId: meta.lc.problemId, slug: typeof meta.lc.slug === "string" ? meta.lc.slug : "" } } : {}),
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
  // 撞号隔离中的卡（outbox.ID_TAKEN_KEY）：远端那份 meta 是别人的卡，不拿它盖本机这条（也就不读，少请求）。
  // resolveIdTaken 删掉本机这条之后，下一次同步按「本机没有」读进来 —— 那时它才是题库里的一张
  const taken = await idTakenCards(deps.db);
  const fetch = staleMetas(entries, known).fetch.filter((e) => {
    const id = cardIdOfMetaPath(e.path);
    return id === null || !taken.has(id);
  });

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

/** 只放了 card.md 的 LeetCode 卡片补出来的 meta（spec §13）：建立 = 更新 = 插件看到它那一刻 */
export function seedMetaFromCard(
  problemId: number,
  slug: string,
  md: string,
  at: UnixSeconds,
  /** 本机 leetcode.com 清单里查到的（题名一律用 leetcode.com 的英文名，2026-12-03）；查不到就用 slug，等补标签时 LeetCode 给 */
  known?: { title: string; difficulty: string | null },
): CardMeta {
  return {
    schemaVersion: 3,
    cardId: cardIdFor(problemId, slug),
    kind: "leetcode",
    lc: { problemId, slug },
    title: known?.title || slug,
    // 题型 / 公司键不放 = 还没填，补标签时 LeetCode 给（§3 attrs 注释）
    attrs: known?.difficulty ? { [DIFFICULTY_ATTR]: [known.difficulty] } : {},
    firstCompletedAt: null,
    lastCompletedAt: null,
    createdAt: at,
    updatedAt: at,
    tags: parseCardTags(md),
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

const FRONT_MATTER = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;
const TAGS_ONLY = /^#[^\s#]+(?:\s+#[^\s#]+)*$/;

/** card.md 的题名：跳过开头的 front matter 和只有 `#标签` 的行，取第一行非空的（去掉 Markdown 标题的 #） */
function titleOfCard(md: string): string | undefined {
  for (const raw of md.replace(FRONT_MATTER, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || TAGS_ONLY.test(line)) continue;
    const title = line.replace(/^#+\s*/, "").trim();
    if (title !== "") return title;
  }
  return undefined;
}

/**
 * 只放了 card.md 的非 LeetCode 卡片补出来的 meta（core-generic §8）：kind note，
 * 题名见 titleOfCard，没有就用 cardId。cardSha = 树里那份 card.md 的 blob sha：
 * 不记的话同一次同步的 recordNoteEdits 会把它当「改过」，多排一条 outbox、多一次提交。
 */
export function seedNoteMetaFromCard(cardId: CardId, md: string, at: UnixSeconds, cardSha: string): CardMeta {
  return {
    schemaVersion: 4,
    cardId,
    kind: "note",
    title: titleOfCard(md) ?? cardId,
    cardSha,
    attrs: {},
    firstCompletedAt: null,
    lastCompletedAt: null,
    createdAt: at,
    updatedAt: at,
    tags: parseCardTags(md),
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
 * 只放了 card.md 的 `cards/<id>/` 文件夹：读 card.md，补一份 meta 排进 outbox（spec §13）。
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
  const catalog = (await getKv<{ items?: Array<{ id: number; title: string; difficulty: string | null }> }>(deps.db, LC_KV.catalog))?.items ?? [];
  const byId = new Map(catalog.map((i) => [i.id, i]));
  const cards = batch
    .filter((o) => typeof texts[o.cardPath] === "string")
    .map((o) => {
      const md = texts[o.cardPath]!;
      return o.lc
        ? { ...o.lc, dir: o.dir, meta: seedMetaFromCard(o.lc.problemId, o.lc.slug, md, at, byId.get(o.lc.problemId)) }
        : { dir: o.dir, meta: seedNoteMetaFromCard(o.cardId, md, at, o.cardSha) };
    });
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
          cards: cards.map(({ dir, meta, ...lc }) => ({ cardId: dir.slice("cards/".length), ...lc, meta })),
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
