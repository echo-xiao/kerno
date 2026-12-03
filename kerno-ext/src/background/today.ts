import { addToPlan, reorderPlan, type VersionContext, removeFromPlan } from "../practice/todayEdit.js";
import type { DailyPlan, PlanVersion } from "../practice/planToday.js";
import { allLibrary, commitCapture, getKv, setKv, type KernoDb } from "../store/db.js";
import type { CardId, CivilDate, UnixSeconds } from "../domain/types.js";
import { cardIdResolver } from "./cardIds.js";
import { t } from "../i18n/index.js";

/**
 * 「今天」上的两个人手操作：加入今天、拖拽排序（spec 2026-12-02 今天搜索加题）。
 * 读计划 → 纯函数（practice/todayEdit）→ 排 outbox → 写回本地。零网络。
 */
export interface TodayDeps {
  db: KernoDb;
  today: CivilDate;
  ctx: VersionContext;
  now: () => UnixSeconds;
  writerId: string;
  newId: (prefix: string) => string;
}

async function todayPlan(deps: TodayDeps): Promise<DailyPlan | null> {
  const plan = await getKv<DailyPlan>(deps.db, "dailyPlan");
  return plan && plan.date === deps.today ? plan : null;
}

async function save(deps: TodayDeps, plan: DailyPlan, version: PlanVersion): Promise<void> {
  // 只有一个 plan op 的条目会被同一份计划后来的那条取代（db.ts soloPlanIdOf）——
  // 连着拖几下也只推最后那一份。
  await commitCapture(deps.db, {
    records: [], events: [], advances: [],
    entry: {
      opId: deps.newId("op"), writerId: deps.writerId, ops: [{ kind: "plan", plan, version }],
      status: "pending", attempts: 0, nextAttemptAt: null, lastError: null, createdAt: deps.now(),
    },
  });
  await setKv(deps.db, "dailyPlan", plan);
}

export async function addToToday(
  deps: TodayDeps,
  problemId: number,
  slug?: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const plan = await todayPlan(deps);
  // 题库还没读到时不会有计划（ensureTodayPlan 不生成空计划）—— 这里不替它造一份
  if (!plan) return { ok: false, reason: t("bg.planNotReady") };
  const cardId = (await cardIdResolver(deps.db))(problemId, slug);
  if (cardId === null) return { ok: false, reason: t("bg.unknownProblem", { id: problemId }) };
  const solved = (await allLibrary(deps.db)).some((e) => e.cardId === cardId);
  const next = addToPlan(plan, { cardId, kind: solved ? "review" : "new" }, { ...deps.ctx, createdAt: deps.now() });
  if (next) await save(deps, next.plan, next.version);
  return { ok: true };
}

export async function removeFromToday(deps: TodayDeps, cardId: CardId): Promise<void> {
  const plan = await todayPlan(deps);
  if (!plan) return;
  const next = removeFromPlan(plan, cardId, { ...deps.ctx, createdAt: deps.now() });
  if (next) await save(deps, next.plan, next.version);
}

export async function reorderToday(deps: TodayDeps, cardIds: readonly CardId[]): Promise<void> {
  const plan = await todayPlan(deps);
  if (!plan) return;
  const next = reorderPlan(plan, cardIds, { ...deps.ctx, createdAt: deps.now() });
  if (next) await save(deps, next.plan, next.version);
}
