import { queueView, type QueueState } from "../practice/queueView.js";
import { rebuild } from "../practice/rebuild.js";
import type { Scope } from "../practice/candidates.js";
import { allLibrary, commitCapture, getKv, setKv, type KernoDb } from "../store/db.js";
import type { DailyPlan, PracticeMode } from "../practice/planToday.js";
import type { Limits } from "../practice/quota.js";
import type { CivilDate, UnixSeconds } from "../domain/types.js";

export interface QueueDeps {
  db: KernoDb;
  today: CivilDate;
  /** 每日复习上限 */
  cap: number;
}

/**
 * 今天的队列。三样都在本地：题库索引、当天计划、当天事件。
 * **不读网络** —— 实测全量读仓库是 78s / 414 个请求，面板每次打开都读是不可接受的。
 */
export async function todayQueue(deps: QueueDeps): Promise<QueueState> {
  return queueView({
    plan: (await getKv<DailyPlan>(deps.db, "dailyPlan")) ?? null,
    library: await allLibrary(deps.db),
    events: await deps.db.getAllFromIndex("events", "byDay", deps.today),
    today: deps.today,
    cap: deps.cap,
  });
}

export interface RebuildDeps {
  db: KernoDb;
  today: CivilDate;
  timezone: string;
  policyVersion: string;
  limits: Limits;
  mode: PracticeMode;
  /** 范围与题单由调用方取好传进来（同 PlanDeps） */
  scope: Scope;
  listMembers: ReadonlySet<number> | null;
  mainList: readonly number[];
  mainListId: string | null;
  now: () => UnixSeconds;
  writerId: string;
  newId: (prefix: string) => string;
}

/**
 * 当天改了设置：只重建未完成部分（§7）。
 *
 * 和抵扣不同，这次**设置真的变了**，所以要产生新的版本快照（`version` 不为 null）：
 * 新 revision 写新文件，旧的一字不动。
 */
export async function rebuildToday(deps: RebuildDeps): Promise<DailyPlan | null> {
  const current = await getKv<DailyPlan>(deps.db, "dailyPlan");
  // 今天还没有计划就没什么可重建的。这里新造一份会绕过 ensureTodayPlan 的那套条件
  // （题库为空时不生成计划），于是「我还没读到题库」会被写成一份空计划。
  if (!current || current.date !== deps.today) return null;

  const { plan, version } = rebuild(current, {
    library: await allLibrary(deps.db),
    events: await deps.db.getAllFromIndex("events", "byDay", deps.today),
    mode: deps.mode,
    limits: deps.limits,
    mainList: deps.mainList,
    scope: deps.scope,
    listMembers: deps.listMembers,
    mainListId: deps.mainListId,
    today: deps.today,
    timezone: deps.timezone,
    policyVersion: deps.policyVersion,
    createdAt: deps.now(),
  });

  await commitCapture(deps.db, {
    records: [],
    events: [],
    advances: [],
    entry: {
      opId: deps.newId("op"),
      writerId: deps.writerId,
      ops: [{ kind: "plan", plan, version }],
      status: "pending",
      attempts: 0,
      nextAttemptAt: null,
      lastError: null,
      createdAt: deps.now(),
    },
  });
  await setKv(deps.db, "dailyPlan", plan);
  return plan;
}
