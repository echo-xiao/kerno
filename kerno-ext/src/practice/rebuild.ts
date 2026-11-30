import { reviewCandidates } from "./candidates.js";
import { remainingFor, roomFor, usedOn } from "./quota.js";
import {
  itemIdFor,
  versionRefFor,
  type DailyPlan,
  type PlanInput,
  type PlanItem,
  type PlanVersion,
} from "./planToday.js";

/**
 * 当天改了设置：只重建未完成的部分（§7）。
 *
 * 三条规矩，每条都来自 §7.1：
 * - 完成项一个不动，**包括新上限比已完成数还低的时候** —— 调低上限是「停止新增推荐」，
 *   不是「撤销已经做过的」。
 * - 收缩时移出队尾的未开始项，移出的既不算完成也不算失败。
 * - 保留下来的未完成项**占名额**：还能补的 = 剩余额度 − 已保留项数。
 */
export function rebuild(
  current: DailyPlan,
  input: PlanInput,
): { plan: DailyPlan; version: PlanVersion; dropped: string[] } {
  const done = current.items.filter((i) => i.status === "done");
  const pending = current.items.filter((i) => i.status === "pending");

  const used = usedOn(input.events, input.today);
  const remaining = remainingFor(input.limits, used);

  // 已完成的那些不占「还能排几道」—— 它们已经在 used 里算过一次了。
  const keepPending = pending.slice(0, Math.max(0, remaining.review));
  const dropped = pending.slice(keepPending.length).map((i) => i.itemId);

  const present = new Set(current.items.map((i) => i.problemId));
  const doneToday = new Set(
    input.events.filter((e) => e.activityDay === input.today).map((e) => e.problemId),
  );

  const topUp: PlanItem[] = [];
  const room = roomFor(remaining.review, keepPending.length);
  const ctx = { listMembers: input.listMembers, today: input.today, timezone: input.timezone };
  for (const entry of reviewCandidates(input.library, input.today, input.scope, ctx)) {
    if (topUp.length >= room) break;
    if (present.has(entry.problemId) || doneToday.has(entry.problemId)) continue;
    topUp.push({
      itemId: itemIdFor(current.planId, "review", entry.problemId),
      problemId: entry.problemId,
      kind: "review",
      status: "pending",
      creditedBy: null,
    });
  }

  const items = [...done, ...keepPending, ...topUp];
  const revision = current.revision + 1;

  const plan: DailyPlan = {
    ...current,
    revision,
    versionRef: versionRefFor(current.planId, revision),
    items,
  };

  const version: PlanVersion = {
    schemaVersion: 1,
    planId: current.planId,
    revision,
    createdAt: input.createdAt,
    date: current.date,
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

  return { plan, version, dropped };
}
