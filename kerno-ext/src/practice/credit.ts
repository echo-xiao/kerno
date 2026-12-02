import type { CompletionEvent } from "../domain/types.js";
import type { DailyPlan, PlanItem } from "./planToday.js";

export interface PlansForCredit {
  /** 事件 activityDay 当天的计划 */
  today: DailyPlan | null;
  /** 用户原本是从哪天的计划点进去的（跨午夜时才有东西）（§7.2） */
  origin: DailyPlan | null;
}

function markDone(plan: DailyPlan | null, event: CompletionEvent): { plan: DailyPlan | null; itemId: string | null } {
  if (!plan) return { plan, itemId: null };
  const idx = plan.items.findIndex((i) => i.problemId === event.problemId && i.status === "pending");
  // 没有匹配的项 —— 这仍然是一次真实的自由复习。§6.2：不为了匹配硬塞一个推荐项。
  // 已经被别的事件抵扣过的项也不抢（findIndex 只找 pending），所以重复抵扣是幂等的。
  if (idx < 0) return { plan, itemId: null };

  const items: PlanItem[] = [...plan.items];
  items[idx] = { ...items[idx]!, status: "done", creditedBy: event.eventId };
  return { plan: { ...plan, items }, itemId: items[idx]!.itemId };
}

/**
 * 一次完成抵扣哪些计划项。
 *
 * 跨午夜时有两项要标（§7.2）：16 日的原计划项标成「已于次日完成」，
 * 17 日计划里的同题项也标上 —— 但活动本身只归 17 日，阶段只推进一次、
 * 额度只消耗一次（那两件事分别在 classify 和 quota 里保证，不在这里）。
 */
export function creditCompletion(
  plans: PlansForCredit,
  event: CompletionEvent,
): { today: DailyPlan | null; origin: DailyPlan | null; creditedItemIds: string[] } {
  const t = markDone(plans.today, event);
  const o =
    plans.origin && plans.origin.planId !== plans.today?.planId
      ? markDone(plans.origin, event)
      : { plan: plans.origin, itemId: null };

  return {
    today: t.plan,
    origin: o.plan,
    creditedItemIds: [t.itemId, o.itemId].filter((x): x is string => x !== null),
  };
}
