import { queueView, type NewProblemMeta, type QueueState } from "../practice/queueView.js";
import type { StoredList } from "./library.js";
import { rebuild } from "../practice/rebuild.js";
import { storedCatalog } from "./catalog.js";
import type { Scope } from "../practice/candidates.js";
import { allLibrary, commitCapture, getKv, lcEntries, setKv, validEventsOn, type KernoDb } from "../store/db.js";
import type { DailyPlan, PracticeMode } from "../practice/planToday.js";
import type { Limits } from "../practice/quota.js";
import type { Round } from "../practice/round.js";
import type { CardId, CivilDate, UnixSeconds } from "../domain/types.js";
import { currentLang } from "./lang.js";
import { cnLookup } from "./cnCatalog.js";
import type { Lang } from "../i18n/index.js";
import { listRefResolver } from "./cardIds.js";
import { cardIdFor, problemIdOfCard } from "../domain/paths.js";

export interface QueueDeps {
  db: KernoDb;
  today: CivilDate;
  /** 每日复习上限 */
  cap: number;
  /** 缺省阶梯 */
  method?: "interval" | "round";
}

/**
 * 今天的队列。三样都在本地：题库索引、当天计划、当天事件。
 * **不读网络** —— 实测全量读仓库是 78s / 414 个请求，面板每次打开都读是不可接受的。
 */
export async function todayQueue(deps: QueueDeps): Promise<QueueState> {
  const lang = await currentLang(deps.db);
  const cn = await cnLookup(deps.db);
  return queueView({
    plan: (await getKv<DailyPlan>(deps.db, "dailyPlan")) ?? null,
    library: await allLibrary(deps.db),
    events: await validEventsOn(deps.db, deps.today),
    today: deps.today,
    cap: deps.cap,
    method: deps.method,
    newMeta: await newProblemMeta(deps.db, lang),
    topicName: (zh) => cn.topicName(zh, lang),
    listsOf: await listsByCard(deps.db),
  });
}

/** cardId → 所在清单的标题（属性显示位「清单」）。只读本地 */
export async function listsByCard(db: KernoDb): Promise<Map<CardId, string[]>> {
  const out = new Map<CardId, string[]>();
  const refOf = await listRefResolver(db);
  for (const list of (await getKv<StoredList[]>(db, "lists")) ?? []) {
    for (const i of list.items) {
      const id = refOf(i);
      if (id === null) continue;
      const titles = out.get(id) ?? [];
      if (!titles.includes(list.title)) titles.push(list.title);
      out.set(id, titles);
    }
  }
  return out;
}

/**
 * 新题的标题 / 链接 / 难度 —— 从题单里来。
 *
 * 题库里没有它们：新题按定义就是还没做过、还没入库的题。所以这几样只能取
 * 用户自己在题单里写的那几列，且只用于显示（§8.2 身份只认题号）。
 */
async function newProblemMeta(db: KernoDb, lang: Lang): Promise<Map<CardId, NewProblemMeta>> {
  const out = new Map<CardId, NewProblemMeta>();
  const refOf = await listRefResolver(db);
  for (const list of (await getKv<StoredList[]>(db, "lists")) ?? []) {
    for (const i of list.items) {
      const id = refOf(i);
      // 先写进去的那份赢：一道题出现在多份题单里时，顺序是稳定的
      if (id === null || out.has(id)) continue;
      out.set(id, { problemId: i.problemId ?? problemIdOfCard(id) ?? undefined, label: i.label, slug: i.slug, difficulty: i.difficulty });
    }
  }
  // 「加入今天」加的新题不一定在题单里：回退到本机那份 LeetCode 清单（不触发拉取）
  for (const c of await storedCatalog(db)) {
    const id = cardIdFor(c.id, c.slug);
    if (out.has(id)) continue;
    out.set(id, { problemId: c.id, label: c.title, slug: c.slug, difficulty: c.difficulty ?? undefined });
  }
  // 题名按界面语言换：新题 + 题库里的 LeetCode 卡。cn 清单还没拉到时 titleOf 为 null，保持原样
  const cn = await cnLookup(db);
  for (const [id, m] of out) {
    if (m.problemId === undefined) continue;
    const zh = cn.titleOf(m.problemId, lang);
    if (zh) out.set(id, { ...m, display: zh });
  }
  for (const e of lcEntries(await allLibrary(db))) {
    const shown = cn.titleOf(e.problemId, lang);
    if (!shown) continue;
    out.set(e.cardId, { ...(out.get(e.cardId) ?? {}), display: shown });
  }
  return out;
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
  listMembers: ReadonlySet<CardId> | null;
  /** 进复习的来源（journey.json）；缺省只有 LeetCode */
  reviewPlatforms?: readonly string[];
  mainList: readonly CardId[];
  mainListId: string | null;
  /** 轮次方式下当前 active 的那一轮；缺省 = 阶梯方式（planDepsFor 填） */
  round?: Round | null;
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
    events: await validEventsOn(deps.db, deps.today),
    mode: deps.mode,
    limits: deps.limits,
    mainList: deps.mainList,
    scope: deps.scope,
    listMembers: deps.listMembers,
    reviewPlatforms: deps.reviewPlatforms,
    mainListId: deps.mainListId,
    today: deps.today,
    timezone: deps.timezone,
    policyVersion: deps.policyVersion,
    createdAt: deps.now(),
    round: deps.round ?? null,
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
