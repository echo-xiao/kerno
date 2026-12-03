import { activityDay, isOnOrBefore } from "../domain/dates.js";
import { dueAfter, nextStage } from "./policy.js";
import type {
  CardId,
  CivilDate,
  CompletionEvent,
  CompletionType,
  Policy,
  CardMeta,
  Schedule,
  SubmissionRecord,
  UnixSeconds,
} from "../domain/types.js";

export interface ClassifyInput {
  record: SubmissionRecord;
  /**
   * 这条提交落在哪张卡 —— 调用方按 LeetCode 适配器那一条规则算好（spec 2026-12-03 §5），
   * 这里不再自己按题号 + slug 算。题号没解析出来 → null
   */
  cardId: CardId | null;
  /** null 表示仓库里还没有这道题 */
  meta: CardMeta | null;
  captureEpochStartedAt: UnixSeconds | null;
  policy: Policy;
  /** 这道题最近一次推进阶段的当地日，来自本地索引 */
  alreadyAdvancedOn: CivilDate | null;
  /**
   * 这道题在「排着队」：轮次里本轮还没做（isRoundPending），或者今天的计划里还没做
   * （包括「加入今天」加的）。排着队的题一 AC 就算完成，不看到期。缺省 false
   */
  queued?: boolean;
  now: UnixSeconds;
  writerId: string;
  newEventId: string;
}

export type Classification =
  | { kind: "backfill" }
  | { kind: "activityOnly"; reason: "notAccepted" | "notDue" | "sameDayAlreadyAdvanced" }
  | { kind: "unclassified"; reason: "unresolvedProblemId" | "brokenProjection" }
  | { kind: "completion"; event: CompletionEvent; schedule: Schedule };

export function classify(input: ClassifyInput): Classification {
  const { record, meta, captureEpochStartedAt, policy, alreadyAdvancedOn } = input;

  // 判定顺序本身就是规格：题号 → 终态 → 接入时间 → 同日去重 → 题的状态。
  if (record.problemId === null || input.cardId === null) return { kind: "unclassified", reason: "unresolvedProblemId" };
  if (!record.accepted) return { kind: "activityOnly", reason: "notAccepted" };
  if (captureEpochStartedAt === null || record.submittedAt < captureEpochStartedAt) {
    return { kind: "backfill" };
  }

  const day = activityDay(record.submittedAt, policy.timezone);
  if (alreadyAdvancedOn !== null && alreadyAdvancedOn === day) {
    return { kind: "activityOnly", reason: "sameDayAlreadyAdvanced" };
  }

  if (meta === null) return complete(input, day, "NewProblemSolved", stageAfter(null, policy.intervals));
  // 排着队的题一 AC 就算，不看到期：轮次里本轮没做完的（§6 表格第 181 行），
  // 或者人手「加入今天」的（spec 2026-12-02 今天搜索加题）。
  // 阶段照样推进 —— 切回阶梯复习时日期已经是新的，不用再重算一遍（轮次 spec「已定的决定」）。
  if (input.queued) {
    return complete(input, day, "ReviewCompleted", stageAfter(meta.schedule, policy.intervals));
  }
  if (meta.schedule.state === "waitingForFirstReview") {
    return complete(input, day, "ReviewCompleted", stageAfter(meta.schedule, policy.intervals));
  }
  if (meta.schedule.dueAt === null) return { kind: "unclassified", reason: "brokenProjection" };
  if (isOnOrBefore(meta.schedule.dueAt, day)) {
    return complete(input, day, "ReviewCompleted", stageAfter(meta.schedule, policy.intervals));
  }
  return { kind: "activityOnly", reason: "notDue" };
}

/**
 * 一次有效完成之后的阶段。**推进规则只有这一份** —— 以后任何「拿完成历史重算阶段」
 * 的地方都必须走它，不另写一份（撤销入口 2026-12-02 去掉之前，它的重算就走这里）。
 *
 * - 仓库里还没有这道题（prev 为 null）→ 阶段 0
 * - 待开始池 → 阶段 1（§7.4：首次有效复习才产生 ReviewCompleted，其后按阶段 1 的间隔安排）
 * - 其余 → 推进一级（末档重复）
 */
export function stageAfter(prev: Schedule | null, intervals: number[]): number {
  if (prev === null) return 0;
  if (prev.state === "waitingForFirstReview") return 1;
  return nextStage(prev.stage ?? 0, intervals);
}

/** 完成之后的投影。下次日期从**活动日**按日历日算（§5.2，不是 +N*86400）。 */
export function scheduleAfter(
  stage: number,
  activity: CivilDate,
  completedAt: UnixSeconds,
  policy: { intervals: number[]; timezone: string; policyVersion: string },
): Schedule {
  return {
    method: "interval",
    state: "scheduled",
    stage,
    dueAt: dueAfter(activity, stage, policy.intervals),
    lastCompletedAt: completedAt,
    timezone: policy.timezone,
    policyVersion: policy.policyVersion,
    projectionVersion: 1,
  };
}

function complete(
  i: ClassifyInput,
  activity: CivilDate,
  type: CompletionType,
  stage: number,
): Classification {
  const event: CompletionEvent = {
    eventId: i.newEventId,
    type,
    occurredAt: i.record.submittedAt,
    recordedAt: i.now,
    cardId: i.cardId as CardId,
    problemId: i.record.problemId as number,
    slug: i.record.slug,
    submissionId: i.record.submissionId,
    source: "free",
    attemptId: null,
    originPlanId: null,
    creditedPlanItems: [],
    policyVersion: i.policy.policyVersion,
    timezone: i.policy.timezone,
    activityDay: activity,
    writerId: i.writerId,
  };
  const schedule = scheduleAfter(stage, activity, i.record.submittedAt, i.policy);
  return { kind: "completion", event, schedule };
}
