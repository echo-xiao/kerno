// src/platforms/leetcode/history.ts
import { LC_KEY } from "./keys.js";
import {
  afterFailure, afterPage, IDLE, pageToTake, resumeIfDue, retarget,
  type BackfillState, type BackfillTarget,
} from "./backfill.js";
import type { LcClient } from "./lcClient.js";
import type { SourceHost } from "../host.js";
import { lcCardIdOf } from "./cardId.js";
import type { CapturedOp, CardMeta, Coverage, OutboxOp, SubmissionRecord, UnixSeconds } from "../../domain/types.js";
import { storedCatalog } from "./catalog.js";

/**
 * 回溯提交（spec 2026-12-02 history-backfill）。
 *
 * 闸（记忆 never-risk-rate-limits）：调一次最多翻**一页**；只给 AC 查详情；
 * 相邻两次请求之间等 `gapMs`；任何一次失败 → 这一页不算、按退避暂停。
 * 调用方（心跳）再保证：只在定时心跳里、且这一轮公司回填没问过 LeetCode 时调。
 *
 * 只归档：record + AC 代码 + 需要时一份最小 meta。不产生完成事件、不碰阶梯。
 * 进度存在 `lc:historyBackfill`（LC_KEY.historyBackfill，host.kv 加前缀）。
 */
export const PAGE = 20;
export const GAP_MS = 1500;
/**
 * 一次定时心跳最多翻几页、页与页之间等多久（2026-12-03 用户：「你先调快一点可以吗？」）。
 * 原来 1 页 / 5 分钟；现在 5 页 / 5 分钟（平均每分钟 1 个请求），相邻两页隔 3 秒。用户：「只要不撞上限就行了」 —— 仍只在定时心跳里、仍过采集间隔闸、
 * 任何一页失败立刻停并按退避暂停（记忆 never-risk-rate-limits）。
 */
export const PAGES_PER_TICK = 5;
export const PAGE_GAP_MS = 3000;

/** 种一份最小 meta（background/pipeline.ts 的 seedMeta）。任务 5 换成核心收件（intake）之前由调用方注入 */
export type SeedMeta = (
  problemId: number,
  slug: string,
  record: SubmissionRecord,
  known?: { title: string; difficulty: string | null },
) => CardMeta;

export interface HistoryDeps {
  lc: Pick<LcClient, "submissionList" | "submissionDetail">;
  seedMeta: SeedMeta;
  gapMs?: number;
}

export async function backfillState(host: SourceHost): Promise<BackfillState> {
  return (await host.kv.get<BackfillState>(LC_KEY.historyBackfill)) ?? IDLE;
}

export async function setBackfillTarget(
  host: SourceHost,
  target: BackfillTarget | null,
  now: UnixSeconds,
): Promise<BackfillState> {
  const next = retarget(await backfillState(host), target, now);
  await host.kv.put(LC_KEY.historyBackfill, next);
  return next;
}

export type BackfillTickResult =
  | { kind: "skipped"; reason: "idle" | "done" | "paused" }
  | { kind: "failed"; error: string }
  | { kind: "page"; archived: number; requests: number; reachedEnd: boolean };

/** 一页翻出来、还没落盘的东西 */
interface PageOut {
  records: SubmissionRecord[];
  ops: OutboxOp[];
  oldest: UnixSeconds | null;
  pageLength: number;
  reachedEnd: boolean;
  requests: number;
}

/** 翻一页：只读本机 + 发请求，不落盘。抛错 = 这一页不算 */
async function fetchPage(
  host: SourceHost,
  deps: HistoryDeps,
  s: BackfillState,
  offset: number,
  known: Set<string>,
): Promise<PageOut> {
  const gap = deps.gapMs ?? GAP_MS;
  let requests = 0;
  const records: SubmissionRecord[] = [];
  const ops: OutboxOp[] = [];
  let oldest: UnixSeconds | null = null;
  const page = await deps.lc.submissionList(offset);
  requests += 1;
  const picked = pageToTake(page, known, s.cutoff);
  // 「补到哪天」按这一页里目标之内的全部提交算（含已知的）—— 整页都已知时进度也要往前走。
  for (const it of page) {
    const t = Number(it.timestamp);
    if (s.cutoff !== null && t < s.cutoff) continue;
    oldest = oldest === null ? t : Math.min(oldest, t);
  }

  const slugMap = (await host.kv.get<Record<string, number>>(LC_KEY.slugMap)) ?? {};
  const catalog = new Map((await storedCatalog(host)).map((c) => [c.slug, c]));
  // 落到哪张卡：LeetCode 那一条规则（spec 2026-12-03 §5）。slug 改过名的题落回题库里的老文件夹，
  // commitPlan 读到那份 meta 就不会再按新 slug 种第二张。纯本地读
  const cardOf = lcCardIdOf(await host.library());

  for (const item of picked.take) {
    const ts = Number(item.timestamp);
    if (!item.statusDisplay) continue; // 判题没出结果的不归档（同采集）
    const accepted = item.statusDisplay === "Accepted";
    let problemId = slugMap[item.titleSlug] ?? catalog.get(item.titleSlug)?.id ?? null;
    let slug = item.titleSlug;
    // 不存代码（2026-12-02 用户定）：只有题号不知道时才问详情，见过的题不发请求
    const code: CapturedOp["code"] = null;
    if (accepted && problemId === null) {
      await host.sleep(gap);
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
      capturedAt: host.now(),
    };
    records.push(record);
    known.add(item.id);
    // 仓库里已有的 meta 优先（commitPlan：existing ?? seed）；种子只在题还没进库时用上。
    let metaSeed = null;
    if (accepted && problemId !== null) {
      const c = catalog.get(slug);
      metaSeed = deps.seedMeta(problemId, slug, record, c ? { title: c.title, difficulty: c.difficulty } : undefined);
    }
    const cardId = problemId === null ? null : cardOf(problemId, slug);
    ops.push({ kind: "captured", ...(cardId !== null ? { cardId } : {}), record, event: null, schedule: null, code, metaSeed });
  }
  return { records, ops, oldest, pageLength: page.length, reachedEnd: picked.reachedEnd, requests };
}

/**
 * 一次心跳：连翻至多 `pages` 页（页间隔 PAGE_GAP_MS）；翻到底、没在跑、或失败就停。
 *
 * **这一轮翻到的全部并成一条 outbox（一个 commit）**，状态也只在最后落盘一次 ——
 * 2026-12-03 一页一条时，5 条连着推，GitHub 刚改完分支读回来的 HEAD 偶尔还是旧的，
 * 撞成 notFastForward（用户看到「仓库上有别的改动，正在重新合并」），写请求也多了好几倍。
 * 中途一页失败：前面翻到的照样入库，状态按失败退避。
 */
export async function backfillRun(
  host: SourceHost,
  deps: HistoryDeps,
  pages = PAGES_PER_TICK,
): Promise<BackfillTickResult[]> {
  let s = resumeIfDue(await backfillState(host), host.now());
  if (s.status !== "running") {
    await host.kv.put(LC_KEY.historyBackfill, s);
    return [{ kind: "skipped", reason: s.status as "idle" | "done" | "paused" }];
  }
  const known = await host.submissions.knownIds();
  const out: BackfillTickResult[] = [];
  const records: SubmissionRecord[] = [];
  const ops: OutboxOp[] = [];
  let runOldest: UnixSeconds | null = null;
  let reachedEnd = false;

  for (let i = 0; i < pages; i++) {
    if (i > 0) await host.sleep(PAGE_GAP_MS);
    // 第一页从「已知条数往前退一页」开始：新提交插在列表最前会把旧的往后挤，
    // 退一页只会多看几条已知的（按 ID 跳过），不会漏。
    const offset = s.offset ?? Math.max(0, known.size - PAGE);
    if (s.offset === null) s = { ...s, offset };
    let page: PageOut;
    try {
      page = await fetchPage(host, deps, s, offset, known);
    } catch (err) {
      const error = String(err instanceof Error ? err.message : err);
      console.log("[kerno] 回溯这一页没取到，暂停:", error);
      s = afterFailure(s, error, host.now());
      out.push({ kind: "failed", error });
      break;
    }
    records.push(...page.records);
    ops.push(...page.ops);
    if (page.oldest !== null) runOldest = runOldest === null ? page.oldest : Math.min(runOldest, page.oldest);
    s = afterPage(s, { pageLength: page.pageLength, archived: page.records.length, oldest: page.oldest, reachedEnd: page.reachedEnd });
    out.push({ kind: "page", archived: page.records.length, requests: page.requests, reachedEnd: page.reachedEnd });
    if (page.reachedEnd) {
      reachedEnd = true;
      break;
    }
  }

  const prev = await host.kv.get<Coverage>(LC_KEY.coverage);
  let coverage: Coverage | null = null;
  if (prev) {
    const older = runOldest !== null && (prev.oldestCoveredAt === null || runOldest < prev.oldestCoveredAt);
    const complete = reachedEnd && s.target === "all";
    if (older || (complete && prev.incomplete)) {
      coverage = {
        ...prev,
        oldestCoveredAt: older ? runOldest : prev.oldestCoveredAt,
        ...(complete ? { incomplete: false, incompleteReason: null } : {}),
      };
      ops.push({ kind: "coverage", coverage });
    }
  }

  if (ops.length > 0) {
    await host.queueOps({ records, ops });
    if (coverage) await host.kv.put(LC_KEY.coverage, coverage);
  }
  await host.kv.put(LC_KEY.historyBackfill, s);
  return out;
}

/** 只翻一页（= backfillRun 翻 1 页），给测试和单页调用用 */
export async function backfillTick(host: SourceHost, deps: HistoryDeps): Promise<BackfillTickResult> {
  return (await backfillRun(host, deps, 1))[0]!;
}
