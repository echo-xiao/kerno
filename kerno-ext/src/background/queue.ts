import { queueView, type QueueState } from "../practice/queueView.js";
import { allLibrary, getKv, type KernoDb } from "../store/db.js";
import type { DailyPlan } from "../practice/planToday.js";
import type { CivilDate } from "../domain/types.js";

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
