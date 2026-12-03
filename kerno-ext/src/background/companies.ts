import { LC_KV } from "../platforms/leetcode/keys.js";
import {
  allLibrary,
  commitCapture,
  getKv,
  lcEntries,
  setKv,
  putLibrary,
  type KernoDb,
  type LcLibraryEntry,
  type LibraryEntry,
  type OutboxEntry,
} from "../store/db.js";
import { COMPANY_ATTR, DIFFICULTY_ATTR, TECHNIQUE_ATTR } from "../domain/attrNames.js";
import type { CardId, CompanyUpdate, UnixSeconds } from "../domain/types.js";
import type { QuestionTags } from "../platforms/leetcode/lcClient.js";

/**
 * 一轮填多少道。414 道全部串行是约 54 秒的 LeetCode 请求（探针实测一次 ~130ms），
 * 一次打完既容易撞限流，也会让一次心跳卡在那里。按批走，心跳每响一次补一批。
 */
export const COMPANY_BATCH = 20;
/** 两个请求之间停多久（用户 2026-12-03：「慢一点，不要撞到限流」；和回溯翻页同一个间隔） */
export const LC_TAGS_GAP_MS = 1500;
/**
 * 问失败的题：题号 → 失败时刻。24 小时内不再问。
 * 不这样的话，一道总问不到的题（会员题、改了 slug 的题）每次心跳都被重问一遍 ——
 * 白打请求，而且回溯会因为「这一轮问过 LeetCode 了」被永远挡住（2026-12-02）。
 */
export const COMPANY_FAILED_KEY = LC_KV.companyFailedAt;
const RETRY_AFTER = 86_400;

/**
 * 问过 LeetCode 标签（公司 + 题型 + 难度，一个请求）的卡：cardId 列表。
 *
 * 2026-12-03 起 题型 = LeetCode 的 topicTags，存量 605 张要各问一次。「问过没有」
 * **不能**看 techniques 空不空 —— LeetCode 本来就没有题型的题会被每轮重问、永远填不完。
 * 所以单独记一份：进了这里的卡，回填再也不问。采集时新建卡问过的也记进来。
 * 只存本机：换一台电脑会各问一遍（同样受每轮 40 道的闸）。
 */
export const LC_TAGS_DONE_KEY = LC_KV.topicsDone;
/** 问失败的次数（题号 → 次数）。到 MAX_FAILURES 就记成「问过了」，不再问 */
export const LC_TAGS_FAILS_KEY = LC_KV.topicsFailCount;
/** 会员题 / 下架题会一直问不到：24 小时一次、最多 3 次，然后放弃 */
export const MAX_FAILURES = 3;

export async function lcTagsDone(db: KernoDb): Promise<Set<CardId>> {
  return new Set((await getKv<CardId[]>(db, LC_TAGS_DONE_KEY)) ?? []);
}

export async function markLcTagsDone(db: KernoDb, cardIds: readonly CardId[]): Promise<void> {
  if (cardIds.length === 0) return;
  const done = await lcTagsDone(db);
  for (const id of cardIds) done.add(id);
  await setKv(db, LC_TAGS_DONE_KEY, [...done]);
}

export interface BackfillDeps {
  db: KernoDb;
  /** 一个 LeetCode 请求：公司 + 题型 + 难度 */
  questionTags: (slug: string) => Promise<QuestionTags>;
  writerId: string;
  now: () => UnixSeconds;
  newId: (prefix: string) => string;
  limit: number;
  /** 请求之间的停顿；不给 = 不停（测试用） */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * 还没问过 LeetCode 标签的题，按题号升序取前 `limit` 道。
 * 判据是「不在 done 里」—— 不看 techniques / companies 的值（理由见 LC_TAGS_DONE_KEY）。
 * 笔记 / 网页卡片没有题号，不问。
 */
export function pendingLcTags(
  entries: readonly LibraryEntry[],
  done: ReadonlySet<CardId>,
  limit: number,
): LcLibraryEntry[] {
  return lcEntries(entries)
    .filter((e) => !done.has(e.cardId))
    .sort((a, b) => a.lc.problemId - b.lc.problemId)
    .slice(0, limit);
}

/**
 * 给每张 LeetCode 卡问一次标签：题型**整个替换**成 LeetCode 的 topicTags（用户 2026-12-03 定），
 * 公司换成新答案（LeetCode 回 [] 时不抹掉已有的，见 commitPlan），难度以 LeetCode 为准。
 *
 * 闸：一轮最多 `limit`（40）个请求；一批写成一条 outbox = 一个 commit；问失败的 24 小时内
 * 不再问，失败满 3 次记成问过（不再问）；问成功的进 done，再也不问。
 */
export async function backfillLcTags(
  deps: BackfillDeps,
): Promise<{ asked: number; failed: number; remaining: number }> {
  const all = await allLibrary(deps.db);
  const done = await lcTagsDone(deps.db);
  const failedAt = (await getKv<Record<number, UnixSeconds>>(deps.db, COMPANY_FAILED_KEY)) ?? {};
  const failCount = (await getKv<Record<number, number>>(deps.db, LC_TAGS_FAILS_KEY)) ?? {};
  const resting = (e: LibraryEntry): boolean => {
    const at = e.lc === undefined ? undefined : failedAt[e.lc.problemId];
    return at !== undefined && deps.now() - at < RETRY_AFTER;
  };
  const batch = pendingLcTags(all.filter((e) => !resting(e)), done, deps.limit);
  if (batch.length === 0) return { asked: 0, failed: 0, remaining: 0 };

  const updates: CompanyUpdate[] = [];
  const filled: LibraryEntry[] = [];
  const newlyDone: CardId[] = [];
  let failed = 0;
  for (const [i, e] of batch.entries()) {
    if (i > 0 && deps.sleep) await deps.sleep(LC_TAGS_GAP_MS);
    try {
      const tags = await deps.questionTags(e.lc.slug);
      updates.push({
        cardId: e.cardId,
        problemId: e.lc.problemId,
        slug: e.lc.slug,
        companies: tags.companies,
        techniques: tags.topics,
        difficulty: tags.difficulty,
        title: tags.title,
      });
      const companies = e.attrs[COMPANY_ATTR];
      filled.push({
        ...e,
        attrs: {
          ...e.attrs,
          [COMPANY_ATTR]: tags.companies.length > 0 || !companies ? tags.companies : companies,
          [TECHNIQUE_ATTR]: tags.topics,
          ...(tags.difficulty ? { [DIFFICULTY_ATTR]: [tags.difficulty] } : {}),
        },
        title: tags.title ?? e.title,
      });
      newlyDone.push(e.cardId);
    } catch (err) {
      failed += 1;
      const n = (failCount[e.lc.problemId] ?? 0) + 1;
      failCount[e.lc.problemId] = n;
      failedAt[e.lc.problemId] = deps.now();
      // 问了 3 次（每次隔 24 小时以上）都问不到：会员题 / 下架题，放弃，不再问
      if (n >= MAX_FAILURES) newlyDone.push(e.cardId);
      console.log("[kerno] LeetCode 标签没问到（24 小时内不再问）:", e.lc.slug, n, String(err));
    }
  }
  if (failed > 0) {
    await setKv(deps.db, COMPANY_FAILED_KEY, failedAt);
    await setKv(deps.db, LC_TAGS_FAILS_KEY, failCount);
  }

  if (updates.length > 0) {
    const entry: Omit<OutboxEntry, "seq"> = {
      opId: deps.newId("op"),
      writerId: deps.writerId,
      ops: [{ kind: "companies", updates }],
      status: "pending",
      attempts: 0,
      nextAttemptAt: null,
      lastError: null,
      createdAt: deps.now(),
    };
    await commitCapture(deps.db, { records: [], events: [], advances: [], entry });
    // 本地索引当场写回（界面马上看到英文题型；commit 落地后索引重读会再对一遍）
    await putLibrary(deps.db, filled);
  }
  // done 在 outbox 落库之后才记：中途被杀的话下一轮重问，不会丢一批
  await markLcTagsDone(deps.db, newlyDone);
  for (const id of newlyDone) done.add(id);

  const remaining = lcEntries(all).filter((e) => !done.has(e.cardId)).length;
  return { asked: batch.length, failed, remaining };
}
