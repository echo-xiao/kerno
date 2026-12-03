// src/platforms/leetcode/collect.ts
import { COMPANY_ATTR } from "../../domain/attrNames.js";
import type { CardId, CompanyUpdate, CardMeta, SubmissionRecord, UnixSeconds } from "../../domain/types.js";
import { advance, startCapture, type CaptureState, type RawSubmission } from "./cursor.js";
import type { LcClient } from "./lcClient.js";

/**
 * LeetCode 这一侧的采集：登录态、往回翻到见过的提交、按稳定顺序排好。
 * 只发 LeetCode 请求，不碰本地库 —— 已知 ID 由调用方读好传进来（spec §3 依赖方向）。
 */
export type ListResult =
  | { kind: "signedOut" }
  | { kind: "failure"; detail: string }
  | { kind: "listed"; username: string; state: CaptureState; ordered: RawSubmission[] };

export async function listNewSubmissions(
  lc: Pick<LcClient, "userStatus" | "submissionList">,
  opts: { knownIds: Set<string>; lookbackFrom: UnixSeconds | null; maxPages: number },
): Promise<ListResult> {
  const login = await lc.userStatus();
  if (login.kind === "signedOut") return { kind: "signedOut" };
  if (login.kind === "failure") return { kind: "failure", detail: login.detail };

  let state = startCapture(opts);
  while (!state.done) {
    state = advance(state, await lc.submissionList(state.offset));
  }

  // §6.1：同一批按提交时间和提交 ID 的稳定顺序处理。
  const ordered = [...state.collected].sort(
    (a, b) => Number(a.timestamp) - Number(b.timestamp) || a.id.localeCompare(b.id),
  );
  return { kind: "listed", username: login.username, state, ordered };
}

export interface ResolveCtx {
  lc: Pick<LcClient, "submissionDetail" | "questionTags">;
  /** 原地补：AC 了、没见过的 slug 问到题号后写进去 */
  slugMap: Record<string, number>;
  /** 原地补：同一轮同一道题只问一次（key 是题号） */
  companies: Map<number, CompanyUpdate>;
  /**
   * 题号 + slug → cardId：调用方给的那一条规则（cardId.ts 的 lcCardIdOf，题库优先）。
   * 读 meta、公司更新、调用方的事件都用这里算出的同一个值 —— 各算各的会在 slug 改名后
   * 让公司更新落到没有 meta 的新文件夹、被 commitPlan 静默丢掉，下次 AC 又问一遍（spec §5）。
   */
  cardOf: (problemId: number, slug: string) => CardId;
  /** problemId / slug 只给日志和测试看；读哪个文件以 cardId 为准 */
  readMeta: (problemId: number, slug: string, cardId: CardId) => Promise<CardMeta | null>;
  now: () => UnixSeconds;
}

export interface ResolvedItem {
  record: SubmissionRecord;
  meta: CardMeta | null;
  /** 题号没解析出来 → null */
  cardId: CardId | null;
}

/**
 * 一条提交：补题号、读 meta、需要时问公司。判题还没出结果的返回 null。
 * 请求和顺序与原 runCapture 循环体完全一样（tests/platforms/requestLock 锁着）。
 */
export async function resolveItem(item: RawSubmission, ctx: ResolveCtx): Promise<ResolvedItem | null> {
  // §6.1 要归档的是**终态**提交。判题还没出结果时 statusDisplay 是空的，
  // 这既不是 AC 也不是失败，是「还不知道」。把它归档会记下一个假的失败，
  // 而且它的 ID 一旦进本地已知集合，下一轮采集就会停在它这里 ——
  // 真正的判定结果从此再也采不到。
  if (!item.statusDisplay) return null;

  const accepted = item.statusDisplay === "Accepted";
  let problemId = ctx.slugMap[item.titleSlug] ?? null;
  let slug = item.titleSlug;
  // 不存代码（2026-12-02 用户定）：详情查询只剩一件事 —— AC 了、slug 还没见过时问题号。
  // 见过的 slug 一个请求都不发；非 AC 且没见过就留待分类。
  if (accepted && problemId === null) {
    const detail = await ctx.lc.submissionDetail(item.id);
    problemId = detail.problemId;
    slug = detail.slug;
    ctx.slugMap[slug] = detail.problemId;
  }

  const record: SubmissionRecord = {
    submissionId: item.id,
    problemId,
    slug,
    lang: item.lang,
    status: item.statusDisplay, // 列表的 statusDisplay，原样
    accepted,
    submittedAt: Number(item.timestamp), // 列表的时间戳，唯一权威
    capturedAt: ctx.now(),
  };

  const cardId = problemId === null ? null : ctx.cardOf(problemId, slug);
  const meta = problemId === null || cardId === null ? null : await ctx.readMeta(problemId, slug, cardId);

  // 公司标签只在「做出来了、而且这道题还没问过」时问一次（§7 的 companies 三值：
  // null 没问过 / [] 问过了没有 / 数组是真数据）。不做全库刷新 —— 已经是数组的
  // 一律不再问，哪怕它是空的。问失败就留着 null，下次 AC 再碰运气，
  // 但**不能因此丢掉这一条归档**：完成事件比公司标签重要得多。
  if (accepted && problemId !== null && cardId !== null && (meta?.attrs[COMPANY_ATTR] ?? null) === null && !ctx.companies.has(problemId)) {
    try {
      // 同一个请求顺带拿题型（LeetCode topicTags）和难度：新卡零额外请求（2026-12-03）
      const tags = await ctx.lc.questionTags(slug);
      ctx.companies.set(problemId, {
        cardId,
        problemId,
        slug,
        companies: tags.companies,
        techniques: tags.topics,
        difficulty: tags.difficulty,
        title: tags.title,
      });
    } catch (err) {
      console.log("[kerno] 公司标签没问到:", slug, String(err));
    }
  }

  return { record, meta, cardId };
}
