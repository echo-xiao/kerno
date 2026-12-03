// src/background/intake.ts
import { activityDay, addDaysLocal } from "../domain/dates.js";
import { classify } from "../practice/classify.js";
import { creditCompletion } from "../practice/credit.js";
import { creditRound, isRoundPending, type Round } from "../practice/round.js";
import type { DailyPlan } from "../practice/planToday.js";
import { allLibrary, commitCapture, getKv, lastAdvanceDay, setKv, type KernoDb, type OutboxEntry } from "../store/db.js";
import type { IntakeBatch, IntakeResult } from "../domain/intake.js";
import type {
  CapturedOp,
  CardId,
  CivilDate,
  CompletionEvent,
  OutboxOp,
  Policy,
  SubmissionRecord,
  UnixSeconds,
} from "../domain/types.js";

/** 换天时被换下的那份计划（library.ts 的 ensureTodayPlan 写，这里和撤销读） */
export const PREVIOUS_PLAN_KEY = "previousDailyPlan";
/** 界面记下的「从哪天的队列点开了哪道题」（router 的 openedFromQueue 写） */
export const OPENED_FROM_KEY = "openedFrom";
export interface OpenedFrom {
  planId: string;
  date: CivilDate;
  cardId: CardId;
}

/** 换键之前写下的记录里只有题号 —— 那一条只服务一次完成，认不出就当没有 */
function openedCardId(o: OpenedFrom): CardId | null {
  return typeof o.cardId === "string" ? o.cardId : null;
}

export interface IntakeDeps {
  now: () => UnixSeconds;
  newId: (prefix: string) => string;
  writerId: string;
  /** 分类要的。只归档的批（历史回溯）、只有 op 的批（标签回填）用不到 */
  classify?: {
    policy: Policy;
    captureEpochStartedAt: UnixSeconds | null;
    /** 轮次方式下当前 active 的那一轮；阶梯方式 / 没有轮次是 null */
    round: Round | null;
  };
}

/**
 * 核心收件（spec 2026-12-03-kerno-adapters-pipeline §5）：来源交来的一批 → 分类、抵扣计划、阶梯、
 * 种 meta，写 events / advances / outbox，**一次** commitCapture。来源 kv（`kvAfter`，加 `prefix`）
 * 和核心 kv（schedules、计划、轮次）都在同一个事务里落盘。
 *
 * 逻辑从拆分前的 background/pipeline.ts 原样搬来：captureGolden 快照锁着 outbox / kv / store 逐字节不变。
 */
export async function intake(
  d: KernoDb,
  prefix: string,
  deps: IntakeDeps,
  batch: IntakeBatch,
): Promise<IntakeResult> {
  const sourceKv = Object.fromEntries(Object.entries(batch.kvAfter ?? {}).map(([k, v]) => [prefix + k, v]));
  const sourceOps = batch.ops ?? [];

  // 一批什么都没有（没采到提交、coverage 也没变）的话，没有任何新事实要写进仓库。
  // 照样排一条队的话，心跳每响一次就多一条，而且每条都会推一个空 commit。
  if (batch.completions.length === 0 && sourceOps.length === 0) {
    for (const [k, v] of Object.entries(sourceKv)) await setKv(d, k, v);
    return { opId: null, completions: 0, unclassified: 0 };
  }

  const run = batch.archiveOnly ? archive(batch) : await classifyAll(d, deps, batch);

  const entry: Omit<OutboxEntry, "seq"> = {
    opId: deps.newId("op"),
    writerId: deps.writerId,
    // captured 在前，来源的 op（coverage、companies）其次，抵扣出来的计划 / 轮次最后
    ops: [...run.captured, ...sourceOps, ...run.tail],
    status: "pending",
    attempts: 0,
    nextAttemptAt: null,
    lastError: null,
    createdAt: deps.now(),
  };
  await commitCapture(d, {
    records: run.records,
    events: run.events,
    advances: [...run.advances].map(([cardId, day]) => ({ cardId, day })),
    entry,
    kv: { ...sourceKv, ...run.coreKv },
  });
  return { opId: entry.opId, completions: run.events.length, unclassified: run.unclassified };
}

interface Run {
  records: SubmissionRecord[];
  captured: CapturedOp[];
  tail: OutboxOp[];
  events: CompletionEvent[];
  advances: Map<CardId, CivilDate>;
  unclassified: number;
  /** 核心 kv（原名）：和 commit 同一个事务 */
  coreKv: Record<string, unknown>;
}

/** 只归档（历史回溯）：record + 需要时一份种子，不产生完成事件、不碰阶梯 */
function archive(batch: IntakeBatch): Run {
  return {
    records: batch.completions.map((c) => c.record),
    captured: batch.completions.map((c) => ({
      kind: "captured",
      ...(c.cardId !== null ? { cardId: c.cardId } : {}),
      record: c.record,
      event: null,
      schedule: null,
      code: null,
      metaSeed: c.seed ?? null,
    })),
    tail: [],
    events: [],
    advances: new Map(),
    unclassified: 0,
    coreKv: {},
  };
}

async function classifyAll(d: KernoDb, deps: IntakeDeps, batch: IntakeBatch): Promise<Run> {
  if (!deps.classify) throw new Error("intake：要分类的批，host 没给 policy / 接入时间 / 轮次");
  const { policy, captureEpochStartedAt } = deps.classify;

  const schedules =
    (await getKv<Record<CardId, { stage: number; dueAt: string | null }>>(d, "schedules")) ?? {};
  // 今天的队列。完成了队列里的题要把那一项翻成 done，而且翻的结果必须和
  // 完成日志、meta 调度进同一个 commit（§7）—— 所以计划在这里读、在这里改，
  // 最后作为同一条 outbox 条目里的一个 op 推出去。
  let plan = (await getKv<DailyPlan>(d, "dailyPlan")) ?? null;
  let planCredited = false;
  // 换天时被换下的那份（见 library.ts 的 ensureTodayPlan）。跨午夜的 origin 项在它上面。
  let prevPlan = (await getKv<DailyPlan>(d, PREVIOUS_PLAN_KEY)) ?? null;
  let prevCredited = false;
  // 界面记下的「从哪天的队列点进去的」。一条记录只服务一次完成（用完就清）。
  let opened = (await getKv<OpenedFrom>(d, OPENED_FROM_KEY)) ?? null;
  let openedConsumed = false;
  // 轮次：同一批里后面的事件看到的是已经抵扣过的那一份（同计划项的处理）。
  let round = deps.classify.round;
  let roundChanged = false;
  // creditRound 要知道「剩下的还读不读得到」。纯本地读。
  const inLibrary = new Set((await allLibrary(d)).map((e) => e.cardId));

  const records: SubmissionRecord[] = [];
  const captured: CapturedOp[] = [];
  const events: CompletionEvent[] = [];
  const advances = new Map<CardId, CivilDate>();
  let unclassified = 0;

  for (const c of batch.completions) {
    records.push(c.record);
    const cardId = c.cardId;
    // 每条都取一个事件 id，认不出卡的也取（拆分前就这样：测试里确定性的 id 序列靠它不变）
    const newEventId = deps.newId("evt");

    // 认不出是哪张卡（LeetCode：题号没解析出来）→ 待分类，不臆断。照样归档
    const outcome =
      cardId === null
        ? ({ kind: "unclassified", reason: "unresolvedCard" } as const)
        : classify({
            completion: {
              cardId,
              externalId: c.externalId,
              at: c.at,
              accepted: c.accepted,
              ...(c.eventFields ? { eventFields: c.eventFields } : {}),
            },
            meta: c.meta,
            captureEpochStartedAt,
            policy,
            alreadyAdvancedOn: advances.get(cardId) ?? (await lastAdvanceDay(d, cardId)),
            queued: isRoundPending(round, cardId) || pendingInPlan(plan, cardId, c.at, policy.timezone),
            now: deps.now(),
            writerId: deps.writerId,
            newEventId,
          });

    if (outcome.kind === "unclassified") unclassified += 1;

    // 事件的 cardId 就是来源按它那一条规则算的那个（classify 原样带过去）
    let event = outcome.kind === "completion" ? outcome.event : null;

    // 跨午夜那一项（§7.2）：origin 来自**界面**记下的「从哪天的队列点进来的」。
    // 不能用「回头看前一天那份计划」替代 —— 昨天那份计划里的 pending 项永远
    // 留在那儿（计划按天存，不会自己清），于是任何一天做掉它都会被当成跨午夜。
    // §7.2 说的是午夜边界那一下，不是「昨天欠的」。
    // 也不猜时间窗（「凌晨 5 点前算前一天」那种）：窗口是拍脑袋的数，
    // 而「你从哪天的队列点进去的」是一件记得住的事实。
    const today = event && plan && plan.date === event.activityDay ? plan : null;
    let origin: DailyPlan | null = null;
    if (event && opened && openedCardId(opened) === event.cardId) {
      // **只认前一个当地日**，按日历日算（不是 now - 86400，§5.2 夏令时）。
      // 更早的是「欠着的」，不是跨午夜 —— 那是自由复习，不强塞一个推荐项（§7）。
      if (opened.date !== event.activityDay) {
        if (opened.date === addDaysLocal(event.activityDay, -1)) {
          origin =
            [plan, prevPlan].find((p) => p?.planId === opened!.planId && p.date === opened!.date) ?? null;
          if (!origin) console.log("[kerno] 跨午夜：本地找不到那份计划，只标当天", opened);
        } else {
          console.log("[kerno] 跨午夜：记录不是前一个当地日的，不认", opened, event.activityDay);
        }
      }
      opened = null;
      openedConsumed = true;
    }

    if (event && (today || origin)) {
      const credited = creditCompletion({ today, origin }, event);
      if (credited.creditedItemIds.length > 0) {
        const originHit = origin !== null && credited.origin !== origin;
        event = {
          ...event,
          source: "queue",
          // 用户原本进入的那份计划（§7.2）。没有跨午夜就是当天那份。
          originPlanId: originHit ? origin!.planId : (today ?? origin)!.planId,
          creditedPlanItems: credited.creditedItemIds,
        };
        // 同一批里后面的事件看到的是已经翻过的计划 —— 两条完成不会抢同一项。
        if (today && credited.today !== today) {
          plan = credited.today;
          planCredited = true;
        }
        if (originHit) {
          // origin 可能就是本地的「当前计划」（17 日的还没排出来），也可能是换下的那份。
          if (origin === plan) {
            plan = credited.origin;
            planCredited = true;
          } else {
            prevPlan = credited.origin;
            prevCredited = true;
          }
        }
      }
    }

    if (event && round) {
      const credited = creditRound(round, event.cardId, event.activityDay, inLibrary);
      if (credited) {
        event = { ...event, roundId: round.roundId };
        round = credited;
        roundChanged = true;
      }
    }

    captured.push({
      kind: "captured",
      ...(cardId !== null ? { cardId } : {}),
      record: c.record,
      event,
      schedule: outcome.kind === "completion" ? outcome.schedule : null,
      // 不存代码（2026-12-02 用户定）
      code: null,
      // 种子只在这条算完成时用上（来源只在仓库里还没有这张卡时给）
      metaSeed: outcome.kind === "completion" ? (c.seed ?? null) : null,
    });

    if (outcome.kind === "completion" && event) {
      // 存本地的是抵扣之后的那一条 —— 本地事件是额度和「哪一项被谁抵扣」的依据。
      events.push(event);
      advances.set(event.cardId, event.activityDay);
      // 面板要显示「下次什么时候」。投影的真身在仓库的 meta.json 里，
      // 本地留一份只为渲染，不当事实用。
      schedules[event.cardId] = {
        stage: outcome.schedule.stage ?? 0,
        dueAt: outcome.schedule.dueAt,
      };
    }
  }

  const tail: OutboxOp[] = [];
  // 抵扣不是改设置：题目顺序和当时的参数都没变，所以没有新的版本快照（version: null），
  // 只覆盖日计划文件。它和完成日志在同一条 outbox 条目里 = 同一个 commit（§7）。
  if (planCredited && plan) tail.push({ kind: "plan", plan, version: null });
  // 轮次快照和完成日志进同一个 commit（§8）。
  if (roundChanged && round) tail.push({ kind: "round", round });
  // 跨午夜：前一天那份也标了，同一个 commit（§7.2）。
  if (prevCredited && prevPlan) tail.push({ kind: "plan", plan: prevPlan, version: null });

  const coreKv: Record<string, unknown> = { schedules };
  // 翻过的计划写回本地，否则重启后面板又显示 pending，下一轮还会再抵扣一遍。
  if (planCredited && plan) coreKv.dailyPlan = plan;
  if (prevCredited && prevPlan) coreKv[PREVIOUS_PLAN_KEY] = prevPlan;
  if (openedConsumed) coreKv[OPENED_FROM_KEY] = null;
  if (roundChanged && round) coreKv.round = round;

  return { records, captured, tail, events, advances, unclassified, coreKv };
}

/**
 * 今天的计划里这道题还没做（含「加入今天」加的）。只认**提交那天**的计划 ——
 * 昨天那份里欠着的不算（同跨午夜那条的道理）。
 */
function pendingInPlan(plan: DailyPlan | null, cardId: CardId, at: UnixSeconds, tz: string): boolean {
  if (!plan || plan.date !== activityDay(at, tz)) return false;
  return plan.items.some((i) => i.cardId === cardId && i.status === "pending");
}
