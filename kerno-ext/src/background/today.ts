import { addToPlan, reorderPlan, type VersionContext, removeFromPlan } from "../practice/todayEdit.js";
import type { DailyPlan, PlanVersion } from "../practice/planToday.js";
import { allLibrary, commitCapture, getKv, setKv, type KernoDb } from "../store/db.js";
import type { CardId, CivilDate, UnixSeconds } from "../domain/types.js";
import { cardIdResolver } from "./cardIds.js";
import { problemIdOfCard } from "../domain/paths.js";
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

/**
 * 加一张卡到今天（spec 2026-12-03-kerno-generic-ui §4：`addToToday { cardId }`）。
 * 搜索结果都带 cardId：本机卡就是它；LeetCode 清单里还没卡的题由搜索按 lcCardIdOf 那一条规则算好。
 * 本机没有、又不是 LeetCode 形状的 id → 拒绝（不往计划里塞认不出的东西）。
 */
export async function addToToday(
  deps: TodayDeps,
  cardId: CardId,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const plan = await todayPlan(deps);
  // 题库还没读到时不会有计划（ensureTodayPlan 不生成空计划）—— 这里不替它造一份
  if (!plan) return { ok: false, reason: t("bg.planNotReady") };
  const solved = (await allLibrary(deps.db)).some((e) => e.cardId === cardId);
  if (!solved && problemIdOfCard(cardId) === null) return { ok: false, reason: t("bg.badCard") };
  const next = addToPlan(plan, { cardId, kind: solved ? "review" : "new" }, { ...deps.ctx, createdAt: deps.now() });
  if (next) await save(deps, next.plan, next.version);
  return { ok: true };
}

/**
 * 旧形状 `addToToday { problemId, slug }`（子项目 3 之前的面板）照收：按题号 / slug 在本机算出 cardId
 * （cardIdResolver：题库里有 → 真实文件夹名，同 lcCardIdOf；没有 → cardIdFor(题号, slug)），再走上面那条。
 */
export async function addProblemToToday(
  deps: TodayDeps,
  problemId: number,
  slug?: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!(await todayPlan(deps))) return { ok: false, reason: t("bg.planNotReady") };
  const cardId = (await cardIdResolver(deps.db))(problemId, slug);
  if (cardId === null) return { ok: false, reason: t("bg.unknownProblem", { id: problemId }) };
  return addToToday(deps, cardId);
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
