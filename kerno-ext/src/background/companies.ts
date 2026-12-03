import {
  allLibrary,
  commitCapture,
  getKv,
  setKv,
  putLibrary,
  type KernoDb,
  type LibraryEntry,
  type OutboxEntry,
} from "../store/db.js";
import type { CompanyUpdate, UnixSeconds } from "../domain/types.js";

/**
 * 一轮填多少道。414 道全部串行是约 54 秒的 LeetCode 请求（探针实测一次 ~130ms），
 * 一次打完既容易撞限流，也会让一次心跳卡在那里。按批走，心跳每响一次补一批。
 */
export const COMPANY_BATCH = 40;
/**
 * 问失败的题：题号 → 失败时刻。24 小时内不再问。
 * 不这样的话，一道总问不到的题（会员题、改了 slug 的题）每次心跳都被重问一遍 ——
 * 白打请求，而且回溯会因为「这一轮问过 LeetCode 了」被永远挡住（2026-12-02）。
 */
export const COMPANY_FAILED_KEY = "companyFailedAt";
const RETRY_AFTER = 86_400;

export interface BackfillDeps {
  db: KernoDb;
  companyTags: (slug: string) => Promise<string[]>;
  writerId: string;
  now: () => UnixSeconds;
  newId: (prefix: string) => string;
  limit: number;
}

/**
 * 还没问过公司的题，按题号升序取前 `limit` 道。
 *
 * 判据是 `companies` 为 null **或者压根没有这个字段**。索引按 blob SHA 增量，
 * 2B-3 加这个字段之前写进去的条目（414 条）里没有它 —— 写成 `=== null` 的那版
 * 一道都挑不出来，回填静悄悄地什么都不做。「没有这个字段」就是「没问过」。
 *
 * **空数组不算**：那是「问过了，LeetCode 说这题没有标签」—— 把它也算进来，
 * 每一轮都会把这些题重新问一遍，永远填不完。
 */
export function pendingCompanies(entries: readonly LibraryEntry[], limit: number): LibraryEntry[] {
  return entries
    // 公司标签是 LeetCode 的：笔记 / 网页卡片没有题号，不问
    .filter((e) => e.companies == null && e.problemId !== null)
    .sort((a, b) => a.problemId! - b.problemId!)
    .slice(0, limit);
}

/**
 * 给没有公司标签的题补上（§7 的公司维度；探针结果见 acceptance.md 2B-3 #27）。
 *
 * 问失败的留着 `null`，下一轮再来 —— 不写进 meta，因为「问不到」和「没有标签」
 * 在筛选里是两种行为：前者该重试，后者是结论。
 */
export async function backfillCompanies(
  deps: BackfillDeps,
): Promise<{ asked: number; failed: number; remaining: number }> {
  const all = await allLibrary(deps.db);
  const failedAt = (await getKv<Record<number, UnixSeconds>>(deps.db, COMPANY_FAILED_KEY)) ?? {};
  const resting = (e: LibraryEntry): boolean => {
    const at = e.problemId === null ? undefined : failedAt[e.problemId];
    return at !== undefined && deps.now() - at < RETRY_AFTER;
  };
  const batch = pendingCompanies(all.filter((e) => !resting(e)), deps.limit);
  if (batch.length === 0) return { asked: 0, failed: 0, remaining: 0 };

  const updates: CompanyUpdate[] = [];
  const filled: LibraryEntry[] = [];
  let failed = 0;
  for (const e of batch) {
    try {
      const companies = await deps.companyTags(e.slug);
      updates.push({ cardId: e.cardId, problemId: e.problemId!, slug: e.slug, companies });
      filled.push({ ...e, companies });
    } catch (err) {
      failed += 1;
      failedAt[e.problemId!] = deps.now();
      console.log("[kerno] 公司标签没问到（24 小时内不再问）:", e.slug, String(err));
    }
  }
  if (failed > 0) await setKv(deps.db, COMPANY_FAILED_KEY, failedAt);

  const pendingAfter = all.filter((e) => e.companies == null && e.problemId !== null).length - updates.length;

  if (updates.length === 0) return { asked: batch.length, failed, remaining: pendingAfter };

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
  // 本地索引当场写回。不写的话，这一批在 commit 落地、HEAD 变化、索引重读之前
  // 一直还是 null —— 下一次心跳会把同一批再问一遍，每五分钟 40 个请求。
  await putLibrary(deps.db, filled);

  return { asked: batch.length, failed, remaining: pendingAfter };
}
