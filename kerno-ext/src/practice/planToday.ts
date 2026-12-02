import { reviewCandidates, type Scope } from "./candidates.js";
import { remainingFor, usedOn, type Limits } from "./quota.js";
import type { CivilDate, CompletionEvent, UnixSeconds } from "../domain/types.js";
import type { LibraryEntry } from "../store/db.js";

/** 练习模式（§5.1）。只复习 / 只做新题 / 复习 + 新题。 */
export type PracticeMode = "review" | "new" | "learn";

export interface PlanItem {
  itemId: string;
  problemId: number;
  kind: "review" | "new";
  status: "pending" | "done";
  /** 抵扣它的那条完成事件；跨午夜时标在原计划项上（§7.2） */
  creditedBy: string | null;
}

export type DailyPlan = {
  schemaVersion: 1;
  planId: string;
  revision: number;
  versionRef: string;
  date: CivilDate;
  timezone: string;
  items: PlanItem[];
};

/**
 * 不可变版本快照。
 *
 * **`schemaVersion` 保持 1。** `settings.scope` 和 `settings.mainListId` 是纯新增
 * 字段：仓库里已有的快照（plan-2026-11-29 的 1.json / 2.json）没有它们，读出来
 * 按「不限 / null」处理就对了（§6.6：仓库版本更旧 → 读得懂）。升 schemaVersion
 * 会把那两份现存快照判成不兼容，而它们并没有不兼容。
 */
export type PlanVersion = {
  schemaVersion: 1;
  planId: string;
  revision: number;
  createdAt: UnixSeconds;
  date: CivilDate;
  timezone: string;
  settings: {
    mode: PracticeMode;
    reviewLimit: number;
    newGoal: number;
    /** §8.1：当时的范围快照。重放历史用这一份，不拿今天的筛选再猜一次 */
    scope: Scope;
    /** 当时的主线题单（文件路径）。没有就是 null */
    mainListId: string | null;
  };
  policyVersion: string;
  itemOrder: string[];
  /** 轮次不在这一片，但字段留着：数据结构要装得下它（§5.2） */
  roundRef: null;
};

export interface PlanInput {
  library: readonly LibraryEntry[];
  events: readonly CompletionEvent[];
  mode: PracticeMode;
  limits: Limits;
  /** 主线题单里的题号，按顺序。没有题单就是空的 —— 那就没有新题可排。 */
  mainList: readonly number[];
  scope: Scope;
  /** 选中题单的成员并集。null = 没选题单 = 不限（见 ScopeContext） */
  listMembers: ReadonlySet<number> | null;
  /** 主线题单的文件路径，只为写进快照。没有就是 null */
  mainListId: string | null;
  today: CivilDate;
  timezone: string;
  policyVersion: string;
  createdAt: UnixSeconds;
}

/** planId 只由日期决定：当天改设置是同一份计划的新 revision，不是换一份计划（§7）。 */
export function planIdFor(date: CivilDate): string {
  return `plan-${date}`;
}

export function itemIdFor(planId: string, kind: PlanItem["kind"], problemId: number): string {
  // 不含随机数、不含时间戳：完成事件要引用它，重放时必须能对上同一个 id。
  return `${planId}:${kind}:${problemId}`;
}

export function versionRefFor(planId: string, revision: number): string {
  return `plans/versions/${planId}/${revision}.json`;
}

export function planToday(input: PlanInput): { plan: DailyPlan; version: PlanVersion } {
  const planId = planIdFor(input.today);
  const used = usedOn(input.events, input.today);
  const remaining = remainingFor(input.limits, used);

  // 今天已经完成过的题不再排 —— 它已经占掉额度了，再排一遍等于让人做两次。
  const doneToday = new Set(
    input.events.filter((e) => e.activityDay === input.today).map((e) => e.problemId),
  );

  const items: PlanItem[] = [];

  if (input.mode !== "new") {
    const ctx = {
      listMembers: input.listMembers,
      today: input.today,
      timezone: input.timezone,
    };
    for (const entry of reviewCandidates(input.library, input.today, input.scope, ctx)) {
      if (items.length >= remaining.review) break;
      if (doneToday.has(entry.problemId)) continue;
      items.push({
        itemId: itemIdFor(planId, "review", entry.problemId),
        problemId: entry.problemId,
        kind: "review",
        status: "pending",
        creditedBy: null,
      });
    }
  }

  if (input.mode !== "review") {
    // 新题只从主线题单按顺序取（§5.1）。没有题单就没有新题 ——
    // 从题库里随便挑一道充数，等于替用户决定他接下来学什么。
    const known = new Set(input.library.map((e) => e.problemId));
    let added = 0;
    for (const problemId of input.mainList) {
      if (added >= remaining.new) break;
      if (known.has(problemId) || doneToday.has(problemId)) continue;
      items.push({
        itemId: itemIdFor(planId, "new", problemId),
        problemId,
        kind: "new",
        status: "pending",
        creditedBy: null,
      });
      added += 1;
    }
  }

  const revision = 1;
  const plan: DailyPlan = {
    schemaVersion: 1,
    planId,
    revision,
    versionRef: versionRefFor(planId, revision),
    date: input.today,
    timezone: input.timezone,
    items,
  };

  // 不可变快照：时区、当时的设置、题目顺序。重放历史用这一份，
  // 不拿今天的参数再猜一次（§8.1）。
  const version: PlanVersion = {
    schemaVersion: 1,
    planId,
    revision,
    createdAt: input.createdAt,
    date: input.today,
    timezone: input.timezone,
    settings: {
      mode: input.mode,
      reviewLimit: input.limits.reviewLimit,
      newGoal: input.limits.newGoal,
      scope: input.scope,
      mainListId: input.mainListId,
    },
    policyVersion: input.policyVersion,
    itemOrder: items.map((i) => i.itemId),
    roundRef: null,
  };

  return { plan, version };
}
