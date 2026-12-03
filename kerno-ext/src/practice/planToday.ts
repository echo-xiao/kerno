import { reviewCandidates, type Scope } from "./candidates.js";
import { roundPending, type Round } from "./round.js";
import { remainingFor, usedOn, type Limits } from "./quota.js";
import type { CardId, CivilDate, CompletionEvent, UnixSeconds } from "../domain/types.js";
import type { LibraryEntry } from "../store/db.js";

/** 练习模式（§5.1）。只复习 / 只做新题 / 复习 + 新题。 */
export type PracticeMode = "review" | "new" | "learn";

export interface PlanItem {
  itemId: string;
  cardId: CardId;
  kind: "review" | "new";
  status: "pending" | "done";
  /** 抵扣它的那条完成事件；跨午夜时标在原计划项上（§7.2） */
  creditedBy: string | null;
  /** 「加入今天」加的：不占额度，改设置重建时一个不动，AC 就算完成（不看到期） */
  added?: true;
}

export type DailyPlan = {
  schemaVersion: 1;
  planId: string;
  revision: number;
  versionRef: string;
  date: CivilDate;
  timezone: string;
  items: PlanItem[];
  /** 今天的顺序被人排过（拖拽 / 加题）：队列按计划顺序显示，不再按逾期分组。只管今天 */
  manualOrder?: true;
  /** 今天被人从队列里移出的卡片（cardId）：改设置重建时不再补回来。只管今天 */
  removed?: CardId[];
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
  /** 轮次方式下是当前 roundId（§8 每日版本带轮次引用），阶梯方式是 null */
  roundRef: string | null;
};

export interface PlanInput {
  library: readonly LibraryEntry[];
  events: readonly CompletionEvent[];
  mode: PracticeMode;
  limits: Limits;
  /** 主线题单里的卡片（cardId），按顺序。没有题单就是空的 —— 那就没有新题可排。 */
  mainList: readonly CardId[];
  scope: Scope;
  /** 选中题单的成员并集。null = 没选题单 = 不限（见 ScopeContext） */
  listMembers: ReadonlySet<CardId> | null;
  /** 进复习的来源（journey.json）；缺省只有 LeetCode */
  reviewPlatforms?: readonly string[];
  /** 主线题单的文件路径，只为写进快照。没有就是 null */
  mainListId: string | null;
  today: CivilDate;
  timezone: string;
  policyVersion: string;
  createdAt: UnixSeconds;
  /** 轮次方式下当前生效的那一轮；阶梯方式是 null */
  round: Round | null;
}

/**
 * 复习候选从哪来。**planToday 和 rebuild 共用这一个** —— 两份各写一遍，
 * 「改了设置」和「换天」就会排出两种队列。
 *
 * 轮次方式：冻结顺序里没做完、题库里还在的（不看到期，不看现在的范围 ——
 * 范围改了是下一轮的事）。阶梯方式：照旧按到期 + 范围。
 */
export function reviewSource(input: PlanInput): LibraryEntry[] {
  if (input.round) {
    const byId = new Map(input.library.map((e) => [e.cardId, e]));
    return roundPending(input.round, new Set(byId.keys())).map((id) => byId.get(id)!);
  }
  const ctx = { listMembers: input.listMembers, today: input.today, timezone: input.timezone, reviewPlatforms: input.reviewPlatforms };
  return reviewCandidates(input.library, input.today, input.scope, ctx);
}

/** planId 只由日期决定：当天改设置是同一份计划的新 revision，不是换一份计划（§7）。 */
export function planIdFor(date: CivilDate): string {
  return `plan-${date}`;
}

export function itemIdFor(planId: string, kind: PlanItem["kind"], cardId: CardId): string {
  // 不含随机数、不含时间戳：完成事件要引用它，重放时必须能对上同一个 id。
  return `${planId}:${kind}:${cardId}`;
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
    input.events.filter((e) => e.activityDay === input.today).map((e) => e.cardId),
  );

  const items: PlanItem[] = [];

  if (input.mode !== "new") {
    for (const entry of reviewSource(input)) {
      if (items.length >= remaining.review) break;
      if (doneToday.has(entry.cardId)) continue;
      items.push({
        itemId: itemIdFor(planId, "review", entry.cardId),
        cardId: entry.cardId,
        kind: "review",
        status: "pending",
        creditedBy: null,
      });
    }
  }

  if (input.mode !== "review") {
    // 新题只从主线题单按顺序取（§5.1）。没有题单就没有新题 ——
    // 从题库里随便挑一道充数，等于替用户决定他接下来学什么。
    const known = new Set(input.library.map((e) => e.cardId));
    let added = 0;
    for (const cardId of input.mainList) {
      if (added >= remaining.new) break;
      if (known.has(cardId) || doneToday.has(cardId)) continue;
      items.push({
        itemId: itemIdFor(planId, "new", cardId),
        cardId,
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
    roundRef: input.round?.roundId ?? null,
  };

  return { plan, version };
}
