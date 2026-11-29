import { activityDay, isOnOrBefore } from "../domain/dates.js";
import { dueAfter, nextStage } from "./policy.js";
import type {
  CivilDate,
  CompletionEvent,
  CompletionType,
  Policy,
  ProblemMeta,
  Schedule,
  SubmissionRecord,
  UnixSeconds,
} from "../domain/types.js";

export interface ClassifyInput {
  record: SubmissionRecord;
  /** null 表示仓库里还没有这道题 */
  meta: ProblemMeta | null;
  captureEpochStartedAt: UnixSeconds | null;
  policy: Policy;
  /** 这道题最近一次推进阶段的当地日，来自本地索引 */
  alreadyAdvancedOn: CivilDate | null;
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
  if (record.problemId === null) return { kind: "unclassified", reason: "unresolvedProblemId" };
  if (!record.accepted) return { kind: "activityOnly", reason: "notAccepted" };
  if (captureEpochStartedAt === null || record.submittedAt < captureEpochStartedAt) {
    return { kind: "backfill" };
  }

  const day = activityDay(record.submittedAt, policy.timezone);
  if (alreadyAdvancedOn !== null && alreadyAdvancedOn === day) {
    return { kind: "activityOnly", reason: "sameDayAlreadyAdvanced" };
  }

  if (meta === null) return complete(input, day, "NewProblemSolved", 0);
  if (meta.schedule.state === "waitingForFirstReview") {
    // §7.4：首次有效复习才产生 ReviewCompleted，其后按阶段 1 的间隔安排
    return complete(input, day, "ReviewCompleted", 1);
  }
  if (meta.schedule.dueAt === null) return { kind: "unclassified", reason: "brokenProjection" };
  if (isOnOrBefore(meta.schedule.dueAt, day)) {
    return complete(
      input,
      day,
      "ReviewCompleted",
      nextStage(meta.schedule.stage ?? 0, policy.intervals),
    );
  }
  return { kind: "activityOnly", reason: "notDue" };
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
  const schedule: Schedule = {
    method: "interval",
    state: "scheduled",
    stage,
    dueAt: dueAfter(activity, stage, i.policy.intervals),
    lastCompletedAt: i.record.submittedAt,
    timezone: i.policy.timezone,
    policyVersion: i.policy.policyVersion,
    projectionVersion: 1,
  };
  return { kind: "completion", event, schedule };
}
