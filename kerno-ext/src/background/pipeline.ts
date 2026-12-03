import { LC_KEY, LC_KV, LC_PREFIX } from "../platforms/leetcode/keys.js";
import { storedCatalog } from "../platforms/leetcode/catalog.js";
import { markLcTagsDone } from "../platforms/leetcode/tags.js";
import { lcHost } from "./sourceHost.js";
import { intake } from "./intake.js";
import { cardIdFor } from "../domain/paths.js";
import { lcCardIdOf } from "../platforms/leetcode/cardId.js";
import { DIFFICULTY_ATTR } from "../domain/attrNames.js";
import { buildCoverage, type StopReason } from "../platforms/leetcode/cursor.js";
import type { LcClient } from "../platforms/leetcode/lcClient.js";
import { listNewSubmissions, resolveItem } from "../platforms/leetcode/collect.js";
import { daysAgo } from "../domain/dates.js";
import type { Round } from "../practice/round.js";
import { allLibrary, getKv, knownSubmissionIds, setKv, type KernoDb } from "../store/db.js";
import type { IntakeCompletion } from "../domain/intake.js";
import type { CardId, CompanyUpdate, Coverage, OutboxOp, Policy, CardMeta, SubmissionRecord, UnixSeconds } from "../domain/types.js";

export interface PipelineDeps {
  db: KernoDb;
  lc: LcClient;
  now: () => UnixSeconds;
  newId: (prefix: string) => string;
  policy: Policy;
  writerId: string;
  captureEpochStartedAt: UnixSeconds | null;
  /** 读这张卡的 meta。cardId 是本轮按 lcCardIdOf 算好的那个，调用方别再自己算（spec §5） */
  readMeta: (problemId: number, slug: string, cardId: CardId) => Promise<CardMeta | null>;
  firstRun: boolean;
  lookbackDays: number;
  maxPages: number;
  /** 轮次方式下当前 active 的那一轮；阶梯方式 / 没有轮次是 null（缺省） */
  round?: Round | null;
}

export type RunResult =
  | { kind: "signedOut" }
  | { kind: "failure"; detail: string }
  | {
      kind: "ran";
      archived: number;
      completions: number;
      unclassified: number;
      stopReason: StopReason | null;
      opId: string | null;
    };

export async function runCapture(deps: PipelineDeps): Promise<RunResult> {
  const listed = await listNewSubmissions(deps.lc, {
    knownIds: await knownSubmissionIds(deps.db),
    lookbackFrom: deps.firstRun ? daysAgo(deps.now(), deps.lookbackDays) : null,
    maxPages: deps.maxPages,
  });
  if (listed.kind !== "listed") return listed;
  const { state, ordered } = listed;

  const slugMap = (await getKv<Record<string, number>>(deps.db, LC_KV.slugMap)) ?? {};
  // 新建卡片的标题 / 难度：本机那份 LeetCode 清单（已缓存，零请求）。没有就退回 slug
  const catalogBySlug = new Map((await storedCatalog(lcHost(deps.db))).map((c) => [c.slug, c]));
  // 题号 → 仓库里真实的文件夹名（cardId）。题库里没有的（新题）按题号 + slug 算。纯本地读。
  const cardOf = lcCardIdOf(await allLibrary(deps.db));

  const completions: IntakeCompletion[] = [];
  // 公司标签：一道题只问一次（key 是题号），所以同一轮里同题多次 AC 不会多花请求。
  const companies = new Map<number, CompanyUpdate>();

  // 首轮「最近 3 天」进度屏要的数（纯本地 kv，不发请求）。首轮 = deps.firstRun，
  // 和决定回看 3 天的是同一个信号，卡片描述的正是那一轮。单位是题（屏上写「x / N 道」），不是提交：
  // 同一道题的几条提交处理完才算 +1，所以一道题只写一次。
  const trackFirst = deps.firstRun;
  const remaining = new Map<string, number>();
  if (trackFirst) {
    for (const it of ordered) {
      if (it.statusDisplay) remaining.set(it.titleSlug, (remaining.get(it.titleSlug) ?? 0) + 1);
    }
  }
  const firstTotal = remaining.size;
  let firstDone = 0;
  // 一道都没采到就不写（卡片没东西可显示，也就没东西要清）
  const showFirst = trackFirst && firstTotal > 0;
  if (showFirst) {
    await setKv(deps.db, LC_KV.firstCapture, { total: firstTotal, done: 0, finished: false });
  }

  for (const item of ordered) {
    const got = await resolveItem(item, {
      lc: deps.lc,
      slugMap,
      companies,
      cardOf,
      readMeta: deps.readMeta,
      now: deps.now,
    });
    if (!got) continue;
    const { record, meta, cardId } = got;
    completions.push(completionOf(record, cardId, meta, catalogBySlug.get(record.slug)));

    if (showFirst) {
      const left = (remaining.get(item.titleSlug) ?? 1) - 1;
      remaining.set(item.titleSlug, left);
      if (left === 0) {
        firstDone += 1;
        await setKv(deps.db, LC_KV.firstCapture, { total: firstTotal, done: firstDone, finished: false });
      }
    }
  }

  const prevCoverage = await getKv<Coverage>(deps.db, LC_KV.coverage);
  // 账号来自登录态，不是某个从没被写过的配置项。
  const coverage = buildCoverage(prevCoverage, state, listed.username, deps.now());
  // coverage 里只有 lastCaptureAt 变了不算新事实 —— 那只是「我刚才看过了」。这一轮什么都没采到、
  // 又只有它的话不排 op：收件见到空批就不排队（否则心跳每响一次就推一个空 commit），本机照样记下。
  const coverageChanged =
    prevCoverage === null ||
    canonicalCoverage(prevCoverage) !== canonicalCoverage(coverage);
  const ops: OutboxOp[] = [];
  if (completions.length > 0 || coverageChanged) ops.push({ kind: "coverage", coverage });
  // 公司标签和这一轮的归档进同一个 commit：它改的也是 meta.json，
  // 分两条 outbox 推就是对同一个文件连写两次，第二次必然撞上「别人改过了」。
  if (companies.size > 0) ops.push({ kind: "companies", updates: [...companies.values()] });

  const kvAfter: Record<string, unknown> = {
    // slugMap 只在采到东西时写：没采到它就没变，也不凭空建这个键（拆分前就是这样）
    ...(completions.length > 0 ? { [LC_KEY.slugMap]: slugMap } : {}),
    [LC_KEY.coverage]: coverage,
    ...(showFirst ? { [LC_KEY.firstCapture]: { total: firstTotal, done: firstDone, finished: true } } : {}),
  };

  const got = await intake(
    deps.db,
    LC_PREFIX,
    {
      now: deps.now,
      newId: deps.newId,
      writerId: deps.writerId,
      classify: { policy: deps.policy, captureEpochStartedAt: deps.captureEpochStartedAt, round: deps.round ?? null },
    },
    { platform: "leetcode", completions, ops, kvAfter },
  );
  // 这一轮问过标签的卡：题型回填不再问它（同一张卡只问一次）
  if (companies.size > 0) await markLcTagsDone(lcHost(deps.db), [...companies.values()].map((u) => u.cardId));

  return {
    kind: "ran",
    archived: completions.length,
    completions: got.completions,
    unclassified: got.unclassified,
    stopReason: state.stopReason,
    opId: got.opId,
  };
}

/**
 * 一条 LeetCode 提交 → 收件要的 completion。题号没解析出来的 cardId 是 null（收件记成待分类）；
 * 种子只在仓库里还没有这道题时给（收件只在这条算完成时用上）。
 */
function completionOf(
  record: SubmissionRecord,
  cardId: CardId | null,
  meta: CardMeta | null,
  known: { title: string; difficulty: string | null } | undefined,
): IntakeCompletion {
  const { problemId, slug, submissionId } = record;
  return {
    cardId,
    externalId: submissionId,
    at: record.submittedAt,
    accepted: record.accepted,
    meta,
    ...(meta === null && problemId !== null ? { seed: seedMeta(problemId, slug, record, known) } : {}),
    ...(problemId !== null ? { eventFields: { problemId, slug, submissionId } } : {}),
    record,
  };
}

/** 仓库里还没有这道题时的最小 meta。不存代码、不存题面。 */
export function seedMeta(
  problemId: number,
  slug: string,
  record: SubmissionRecord,
  known?: { title: string; difficulty: string | null },
): CardMeta {
  return {
    schemaVersion: 2,
    cardId: cardIdFor(problemId, slug),
    kind: "leetcode",
    lc: { problemId, slug },
    title: known?.title || slug,
    // 题型 / 公司键不放 = 还没填（core-generic §3 attrs）；难度查得到才放
    attrs: known?.difficulty ? { [DIFFICULTY_ATTR]: [known.difficulty] } : {},
    firstCompletedAt: record.submittedAt,
    lastCompletedAt: record.submittedAt,
    createdAt: record.submittedAt,
    updatedAt: record.submittedAt,
    tags: [],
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

/** coverage 里只有 lastCaptureAt 变了，不算新事实 —— 那只说明「我刚才看过了」。 */
function canonicalCoverage(c: Coverage): string {
  const { lastCaptureAt: _ignored, ...rest } = c;
  return JSON.stringify(rest, Object.keys(rest).sort());
}
