import {
  afterFailure, afterPage, IDLE, pageToTake, resumeIfDue, retarget,
  type BackfillState, type BackfillTarget,
} from "../platforms/leetcode/backfill.js";
import type { LcClient } from "../platforms/leetcode/lcClient.js";
import { commitCapture, getKv, knownSubmissionIds, setKv, type KernoDb, type OutboxEntry } from "../store/db.js";
import type { CapturedOp, Coverage, OutboxOp, SubmissionRecord, UnixSeconds } from "../domain/types.js";
import { storedCatalog } from "./catalog.js";
import { seedMeta } from "./pipeline.js";

/**
 * 回溯提交（spec 2026-12-02 history-backfill）。
 *
 * 闸（记忆 never-risk-rate-limits）：调一次最多翻**一页**；只给 AC 查详情；
 * 相邻两次请求之间等 `gapMs`；任何一次失败 → 这一页不算、按退避暂停。
 * 调用方（心跳）再保证：只在定时心跳里、且这一轮公司回填没问过 LeetCode 时调。
 *
 * 只归档：record + AC 代码 + 需要时一份最小 meta。不产生完成事件、不碰阶梯。
 */
export const BACKFILL_KEY = "historyBackfill";
export const PAGE = 20;
export const GAP_MS = 1500;
/**
 * 一次定时心跳最多翻几页、页与页之间等多久（2026-12-03 用户：「你先调快一点可以吗？」）。
 * 原来 1 页 / 5 分钟；现在 5 页 / 5 分钟（平均每分钟 1 个请求），相邻两页隔 3 秒。用户：「只要不撞上限就行了」 —— 仍只在定时心跳里、仍过采集间隔闸、
 * 任何一页失败立刻停并按退避暂停（记忆 never-risk-rate-limits）。
 */
export const PAGES_PER_TICK = 5;
export const PAGE_GAP_MS = 3000;

export interface BackfillDeps {
  db: KernoDb;
  lc: Pick<LcClient, "submissionList" | "submissionDetail">;
  now: () => UnixSeconds;
  newId: (prefix: string) => string;
  writerId: string;
  sleep: (ms: number) => Promise<void>;
  gapMs?: number;
}

export async function backfillState(db: KernoDb): Promise<BackfillState> {
  return (await getKv<BackfillState>(db, BACKFILL_KEY)) ?? IDLE;
}

export async function setBackfillTarget(
  db: KernoDb,
  target: BackfillTarget | null,
  now: UnixSeconds,
): Promise<BackfillState> {
  const next = retarget(await backfillState(db), target, now);
  await setKv(db, BACKFILL_KEY, next);
  return next;
}

export type BackfillTickResult =
  | { kind: "skipped"; reason: "idle" | "done" | "paused" }
  | { kind: "failed"; error: string }
  | { kind: "page"; archived: number; requests: number; reachedEnd: boolean };

export async function backfillTick(deps: BackfillDeps): Promise<BackfillTickResult> {
  const gap = deps.gapMs ?? GAP_MS;
  let s = resumeIfDue(await backfillState(deps.db), deps.now());
  if (s.status !== "running") {
    await setKv(deps.db, BACKFILL_KEY, s);
    return { kind: "skipped", reason: s.status };
  }

  const known = await knownSubmissionIds(deps.db);
  // 第一页从「已知条数往前退一页」开始：新提交插在列表最前会把旧的往后挤，
  // 退一页只会多看几条已知的（按 ID 跳过），不会漏。
  const offset = s.offset ?? Math.max(0, known.size - PAGE);
  if (s.offset === null) s = { ...s, offset };

  let requests = 0;
  const records: SubmissionRecord[] = [];
  const ops: OutboxOp[] = [];
  let reachedEnd: boolean;
  let pageLength: number;
  let oldest: UnixSeconds | null = null;
  try {
    const page = await deps.lc.submissionList(offset);
    requests += 1;
    pageLength = page.length;
    const picked = pageToTake(page, known, s.cutoff);
    reachedEnd = picked.reachedEnd;
    // 「补到哪天」按这一页里目标之内的全部提交算（含已知的）—— 整页都已知时进度也要往前走。
    for (const it of page) {
      const t = Number(it.timestamp);
      if (s.cutoff !== null && t < s.cutoff) continue;
      oldest = oldest === null ? t : Math.min(oldest, t);
    }

    const slugMap = (await getKv<Record<string, number>>(deps.db, "slugMap")) ?? {};
    const catalog = new Map((await storedCatalog(deps.db)).map((c) => [c.slug, c]));

    for (const item of picked.take) {
      const ts = Number(item.timestamp);
      if (!item.statusDisplay) continue; // 判题没出结果的不归档（同采集）
      const accepted = item.statusDisplay === "Accepted";
      let problemId = slugMap[item.titleSlug] ?? catalog.get(item.titleSlug)?.id ?? null;
      let slug = item.titleSlug;
      // 不存代码（2026-12-02 用户定）：只有题号不知道时才问详情，见过的题不发请求
      const code: CapturedOp["code"] = null;
      if (accepted && problemId === null) {
        await deps.sleep(gap);
        const detail = await deps.lc.submissionDetail(item.id);
        requests += 1;
        problemId = detail.problemId;
        slug = detail.slug;
      }
      const record: SubmissionRecord = {
        submissionId: item.id,
        problemId,
        slug,
        lang: item.lang,
        status: item.statusDisplay,
        accepted,
        submittedAt: ts,
        capturedAt: deps.now(),
      };
      records.push(record);
      // 仓库里已有的 meta 优先（commitPlan：existing ?? seed）；种子只在题还没进库时用上。
      let metaSeed = null;
      if (accepted && problemId !== null) {
        const c = catalog.get(slug);
        metaSeed = { ...seedMeta(problemId, slug, record), ...(c ? { title: c.title, difficulty: c.difficulty } : {}) };
      }
      ops.push({ kind: "captured", record, event: null, schedule: null, code, metaSeed });
    }
  } catch (err) {
    const error = String(err instanceof Error ? err.message : err);
    console.log("[kerno] 回溯这一页没取到，暂停:", error);
    await setKv(deps.db, BACKFILL_KEY, afterFailure(s, error, deps.now()));
    return { kind: "failed", error };
  }

  const next = afterPage(s, { pageLength, archived: records.length, oldest, reachedEnd });

  const prev = await getKv<Coverage>(deps.db, "coverage");
  let coverage: Coverage | null = null;
  if (prev) {
    const older = oldest !== null && (prev.oldestCoveredAt === null || oldest < prev.oldestCoveredAt);
    const complete = reachedEnd && s.target === "all";
    if (older || (complete && prev.incomplete)) {
      coverage = {
        ...prev,
        oldestCoveredAt: older ? oldest : prev.oldestCoveredAt,
        ...(complete ? { incomplete: false, incompleteReason: null } : {}),
      };
      ops.push({ kind: "coverage", coverage });
    }
  }

  if (ops.length > 0) {
    const entry: Omit<OutboxEntry, "seq"> = {
      opId: deps.newId("op"),
      writerId: deps.writerId,
      ops,
      status: "pending",
      attempts: 0,
      nextAttemptAt: null,
      lastError: null,
      createdAt: deps.now(),
    };
    await commitCapture(deps.db, { records, events: [], advances: [], entry });
    if (coverage) await setKv(deps.db, "coverage", coverage);
  }
  await setKv(deps.db, BACKFILL_KEY, next);
  return { kind: "page", archived: records.length, requests, reachedEnd };
}

/** 一次心跳：连翻至多 `pages` 页；翻到底、没在跑、或失败就停。 */
export async function backfillRun(deps: BackfillDeps, pages = PAGES_PER_TICK): Promise<BackfillTickResult[]> {
  const out: BackfillTickResult[] = [];
  for (let i = 0; i < pages; i++) {
    if (i > 0) await deps.sleep(PAGE_GAP_MS);
    const r = await backfillTick(deps);
    out.push(r);
    if (r.kind !== "page" || r.reachedEnd) break;
  }
  return out;
}
