import { itemIdFor, versionRefFor, type DailyPlan, type PlanItem, type PlanVersion } from "./planToday.js";
import type { CardId } from "../domain/types.js";

/**
 * 人手改今天的计划：「加入今天」和拖拽排序（spec 2026-12-02 今天搜索加题）。
 *
 * 两样都是**成员 / 顺序变了**，所以和改设置一样出新 revision + 不可变版本快照（§8），
 * 而不是像抵扣那样只覆盖当前文件。纯函数：读写都在 background/today.ts。
 */
export interface VersionContext {
  createdAt: number;
  timezone: string;
  policyVersion: string;
  roundRef: string | null;
  settings: PlanVersion["settings"];
}

function bump(current: DailyPlan, items: PlanItem[], ctx: VersionContext): { plan: DailyPlan; version: PlanVersion } {
  const revision = current.revision + 1;
  const plan: DailyPlan = {
    ...current,
    revision,
    versionRef: versionRefFor(current.planId, revision),
    items,
    manualOrder: true,
  };
  const version: PlanVersion = {
    schemaVersion: 1,
    planId: current.planId,
    revision,
    createdAt: ctx.createdAt,
    date: current.date,
    timezone: ctx.timezone,
    settings: ctx.settings,
    policyVersion: ctx.policyVersion,
    itemOrder: items.map((i) => i.itemId),
    roundRef: ctx.roundRef,
  };
  return { plan, version };
}

/** 加一道题到今天：未完成的最前。已经在今天里（做没做都算）→ null。 */
export function addToPlan(
  current: DailyPlan,
  add: { cardId: CardId; kind: PlanItem["kind"] },
  ctx: VersionContext,
): { plan: DailyPlan; version: PlanVersion } | null {
  if (current.items.some((i) => i.cardId === add.cardId)) return null;
  const fresh: PlanItem = {
    itemId: itemIdFor(current.planId, add.kind, add.cardId),
    cardId: add.cardId,
    kind: add.kind,
    status: "pending",
    creditedBy: null,
    added: true,
  };
  const pending = current.items.filter((i) => i.status === "pending");
  const done = current.items.filter((i) => i.status !== "pending");
  const out = bump(current, [fresh, ...pending, ...done], ctx);
  // 移出过又加回来：不再算「移出的」
  const removed = (current.removed ?? []).filter((id) => id !== add.cardId);
  out.plan = { ...out.plan, removed: removed.length ? removed : undefined };
  if (out.plan.removed === undefined) delete out.plan.removed;
  return out;
}

/**
 * 从今天移出一道没做的题（用户 2026-12-02：「加错了只能等第二天」）。
 * 做完的不能移（那是事实）；移出的不算完成也不算失败，改设置重建时也不补回来。
 * 不在今天 / 已经做完 → null。
 */
export function removeFromPlan(
  current: DailyPlan,
  cardId: CardId,
  ctx: VersionContext,
): { plan: DailyPlan; version: PlanVersion } | null {
  const hit = current.items.find((i) => i.cardId === cardId);
  if (!hit || hit.status !== "pending") return null;
  const out = bump(current, current.items.filter((i) => i !== hit), ctx);
  out.plan = { ...out.plan, removed: [...new Set([...(current.removed ?? []), cardId])] };
  return out;
}

/**
 * 拖拽之后的顺序。只排未完成的；已完成的留在后面。
 * 面板给的顺序可能是旧的（拖的那一下后台刚好抵扣了一项）：漏掉的接在后面、不认识的忽略，
 * 而不是整个拒掉。顺序没变 → null。
 */
export function reorderPlan(
  current: DailyPlan,
  cardIds: readonly CardId[],
  ctx: VersionContext,
): { plan: DailyPlan; version: PlanVersion } | null {
  const pending = current.items.filter((i) => i.status === "pending");
  const done = current.items.filter((i) => i.status !== "pending");
  const byId = new Map(pending.map((i) => [i.cardId, i]));
  const ordered: PlanItem[] = [];
  for (const id of cardIds) {
    const it = byId.get(id);
    if (it && !ordered.includes(it)) ordered.push(it);
  }
  for (const it of pending) if (!ordered.includes(it)) ordered.push(it);
  if (ordered.every((it, k) => it === pending[k])) return null;
  return bump(current, [...ordered, ...done], ctx);
}
