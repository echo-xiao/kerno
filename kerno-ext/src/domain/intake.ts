// src/domain/intake.ts
import type { CardId, CardMeta, CompletionEvent, OutboxOp, SubmissionRecord, UnixSeconds } from "./types.js";

/**
 * 来源交给核心收件的一批东西（spec 2026-12-03-kerno-adapters-pipeline §5）。
 * 来源只管取数：翻提交、补题号、读 meta；分类、抵扣计划、阶梯、写 events / advances / outbox 都在收件
 * （background/intake.ts），一次 commitCapture。
 *
 * 和 spec §5 的差别（任务 5 报告里逐条记了）：
 * - completion 多一个 `meta`：来源取数时经 `host.readMeta` 读好。读 meta 是 GitHub 请求，和 LeetCode
 *   请求按条交错（requestLock 快照锁着顺序），所以只能由来源在取数循环里读，收件不再读一遍。
 * - completion 的 `cardId` 可以是 null：来源认不出是哪张卡（LeetCode：题号没解析出来）。照样归档，算待分类。
 * - `seed` 是整份 CardMeta（captured op 的 metaSeed 本来就是整份），不是 Partial。
 * - `record` 是 SubmissionRecord，不是 unknown：它原样进 captured op 和 submissions store（都是这个类型）。
 * - `eventFields`：来源要原样写进完成事件的字段（LeetCode 的 problemId / slug / submissionId），事件格式不变。
 * - `archiveOnly`：只归档（历史回溯）—— 不分类、不产生完成事件、不碰阶梯和计划。
 */
export interface IntakeCompletion {
  cardId: CardId | null;
  /** 来源里的凭据（LeetCode = submissionId） */
  externalId: string;
  at: UnixSeconds;
  accepted: boolean;
  /** 仓库里这张卡现在的 meta；null = 还没有这张卡（或者认不出卡、不用读）。只归档的批不看 */
  meta: CardMeta | null;
  /**
   * 仓库里还没有这张卡时新建 meta 用的种子。分类的批：只在这条算完成时用上；
   * 只归档的批：给了就带上（commitPlan 是 existing ?? seed，仓库里已有的优先）
   */
  seed?: CardMeta;
  eventFields?: Pick<CompletionEvent, "problemId" | "slug" | "submissionId">;
  /** 来源自己的原始记录，原样进 captured op 和 submissions store */
  record: SubmissionRecord;
}

export interface IntakeBatch {
  platform: string;
  /** 只归档：不分类、不产生完成事件、不碰阶梯和计划（历史回溯） */
  archiveOnly?: boolean;
  completions: IntakeCompletion[];
  /** 来源自己的 op（coverage、companies…），排在 captured 后面，同一个 commit */
  ops?: OutboxOp[];
  /**
   * 来源 kv（键不带前缀，host 加），和 commit 同一个事务落盘。
   * 这一批什么都不用排（没有 completion、没有 op）时照样写 —— 比如 coverage 只有 lastCaptureAt 变了
   */
  kvAfter?: Record<string, unknown>;
}

export interface IntakeResult {
  /** 排进 outbox 的那一条；什么都没排是 null */
  opId: string | null;
  /** 产生了几条完成事件 */
  completions: number;
  /** 待分类几条（认不出卡、投影坏了） */
  unclassified: number;
}
