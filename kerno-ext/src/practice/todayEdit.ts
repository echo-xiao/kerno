import { itemIdFor, versionRefFor, type DailyPlan, type PlanItem, type PlanVersion } from "./planToday.js";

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
  add: { problemId: number; kind: PlanItem["kind"] },
  ctx: VersionContext,
): { plan: DailyPlan; version: PlanVersion } | null {
  if (current.items.some((i) => i.problemId === add.problemId)) return null;
  const fresh: PlanItem = {
    itemId: itemIdFor(current.planId, add.kind, add.problemId),
    problemId: add.problemId,
    kind: add.kind,
    status: "pending",
    creditedBy: null,
    added: true,
  };
  const pending = current.items.filter((i) => i.status === "pending");
  const done = current.items.filter((i) => i.status !== "pending");
  return bump(current, [fresh, ...pending, ...done], ctx);
}

/**
 * 拖拽之后的顺序。只排未完成的；已完成的留在后面。
 * 面板给的顺序可能是旧的（拖的那一下后台刚好抵扣了一项）：漏掉的接在后面、不认识的忽略，
 * 而不是整个拒掉。顺序没变 → null。
 */
export function reorderPlan(
  current: DailyPlan,
  problemIds: readonly number[],
  ctx: VersionContext,
): { plan: DailyPlan; version: PlanVersion } | null {
  const pending = current.items.filter((i) => i.status === "pending");
  const done = current.items.filter((i) => i.status !== "pending");
  const byId = new Map(pending.map((i) => [i.problemId, i]));
  const ordered: PlanItem[] = [];
  for (const id of problemIds) {
    const it = byId.get(id);
    if (it && !ordered.includes(it)) ordered.push(it);
  }
  for (const it of pending) if (!ordered.includes(it)) ordered.push(it);
  if (ordered.every((it, k) => it === pending[k])) return null;
  return bump(current, [...ordered, ...done], ctx);
}
