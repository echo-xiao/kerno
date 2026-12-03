import { cardIdFor } from "../domain/paths.js";
import {
  advance,
  buildCoverage,
  startCapture,
  type StopReason,
} from "../platforms/leetcode/cursor.js";
import type { LcClient } from "../platforms/leetcode/lcClient.js";
import { activityDay, addDaysLocal, daysAgo } from "../domain/dates.js";
import { classify } from "../practice/classify.js";
import { creditCompletion } from "../practice/credit.js";
import { creditRound, isRoundPending, type Round } from "../practice/round.js";
import type { DailyPlan } from "../practice/planToday.js";
import {
  allLibrary,
  commitCapture,
  getKv,
  knownSubmissionIds,
  lastAdvanceDay,
  setKv,
  type KernoDb,
  type OutboxEntry,
} from "../store/db.js";
import type {
  CapturedOp,
  CivilDate,
  CompanyUpdate,
  CompletionEvent,
  Coverage,
  OutboxOp,
  Policy,
  ProblemMeta,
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
  problemId: number;
}

export interface PipelineDeps {
  db: KernoDb;
  lc: LcClient;
  now: () => UnixSeconds;
  newId: (prefix: string) => string;
  policy: Policy;
  writerId: string;
  captureEpochStartedAt: UnixSeconds | null;
  readMeta: (problemId: number, slug: string) => Promise<ProblemMeta | null>;
  firstRun: boolean;
  lookbackDays: number;
  maxPages: number;
  /** 轮次方式下当前 active 的那一轮；阶梯方式 / 没有轮次是 null（缺省） */
  round?: Round | null;
}

export type RunResult =
  | { kind: "signedOut" }
  | { kind: "failure"; detail: string }
  | {
      kind: "ran";
      archived: number;
      completions: number;
      unclassified: number;
      stopReason: StopReason | null;
      opId: string | null;
    };

export async function runCapture(deps: PipelineDeps): Promise<RunResult> {
  const login = await deps.lc.userStatus();
  if (login.kind === "signedOut") return { kind: "signedOut" };
  if (login.kind === "failure") return { kind: "failure", detail: login.detail };

  const known = await knownSubmissionIds(deps.db);
  let state = startCapture({
    knownIds: known,
    lookbackFrom: deps.firstRun ? daysAgo(deps.now(), deps.lookbackDays) : null,
    maxPages: deps.maxPages,
  });
  while (!state.done) {
    state = advance(state, await deps.lc.submissionList(state.offset));
  }

  // §6.1：同一批按提交时间和提交 ID 的稳定顺序处理。
  const ordered = [...state.collected].sort(
    (a, b) => Number(a.timestamp) - Number(b.timestamp) || a.id.localeCompare(b.id),
  );

  const slugMap = (await getKv<Record<string, number>>(deps.db, "slugMap")) ?? {};
  const schedules =
    (await getKv<Record<number, { stage: number; dueAt: string | null }>>(deps.db, "schedules")) ?? {};
  // 今天的队列。完成了队列里的题要把那一项翻成 done，而且翻的结果必须和
  // 完成日志、meta 调度进同一个 commit（§7）—— 所以计划在这里读、在这里改，
  // 最后作为同一条 outbox 条目里的一个 op 推出去。
  let plan = (await getKv<DailyPlan>(deps.db, "dailyPlan")) ?? null;
  let planCredited = false;
  // 换天时被换下的那份（见 library.ts 的 ensureTodayPlan）。跨午夜的 origin 项在它上面。
  let prevPlan = (await getKv<DailyPlan>(deps.db, PREVIOUS_PLAN_KEY)) ?? null;
  let prevCredited = false;
  // 界面记下的「从哪天的队列点进去的」。一条记录只服务一次完成（用完就清）。
  let opened = (await getKv<OpenedFrom>(deps.db, OPENED_FROM_KEY)) ?? null;
  let openedConsumed = false;
  // 轮次：同一批里后面的事件看到的是已经抵扣过的那一份（同计划项的处理）。
  let round = deps.round ?? null;
  let roundChanged = false;
  // 只在有轮次时读题库 —— creditRound 要知道「剩下的还读不读得到」。
  const inLibrary = round ? new Set((await allLibrary(deps.db)).map((e) => e.problemId)) : new Set<number>();

  const ops: OutboxOp[] = [];
  const records: SubmissionRecord[] = [];
  const events: CompletionEvent[] = [];
  const advances = new Map<number, CivilDate>();
  // 公司标签：一道题只问一次（key 是题号），所以同一轮里同题多次 AC 不会多花请求。
  const companies = new Map<number, CompanyUpdate>();
  let unclassified = 0;

  // 首轮「最近 3 天」进度屏要的数（纯本地 kv，不发请求）。首轮 = deps.firstRun，
  // 和决定回看 3 天的是同一个信号，卡片描述的正是那一轮。单位是题（屏上写「x / N 道」），不是提交：
  // 同一道题的几条提交处理完才算 +1，所以一道题只写一次。
  const trackFirst = deps.firstRun;
  const remaining = new Map<string, number>();
  if (trackFirst) {
    for (const it of ordered) {
      if (it.statusDisplay) remaining.set(it.titleSlug, (remaining.get(it.titleSlug) ?? 0) + 1);
    }
  }
  const firstTotal = remaining.size;
  let firstDone = 0;
  // 一道都没采到就不写（卡片没东西可显示，也就没东西要清）
  const showFirst = trackFirst && firstTotal > 0;
  if (showFirst) {
    await setKv(deps.db, "firstCapture", { total: firstTotal, done: 0, finished: false });
  }

  for (const item of ordered) {
    // §6.1 要归档的是**终态**提交。判题还没出结果时 statusDisplay 是空的，
    // 这既不是 AC 也不是失败，是「还不知道」。把它归档会记下一个假的失败，
    // 而且它的 ID 一旦进本地已知集合，下一轮采集就会停在它这里 ——
    // 真正的判定结果从此再也采不到。
    if (!item.statusDisplay) continue;

    const accepted = item.statusDisplay === "Accepted";
    let problemId = slugMap[item.titleSlug] ?? null;
    let slug = item.titleSlug;
    // 不存代码（2026-12-02 用户定）：详情查询只剩一件事 —— AC 了、slug 还没见过时问题号。
    // 见过的 slug 一个请求都不发；非 AC 且没见过就留待分类。
    const code: { lang: string; content: string } | null = null;
    if (accepted && problemId === null) {
      const detail = await deps.lc.submissionDetail(item.id);
      problemId = detail.problemId;
      slug = detail.slug;
      slugMap[slug] = detail.problemId;
    }

    const record: SubmissionRecord = {
      submissionId: item.id,
      problemId,
      slug,
      lang: item.lang,
      status: item.statusDisplay, // 列表的 statusDisplay，原样
      accepted,
      submittedAt: Number(item.timestamp), // 列表的时间戳，唯一权威
      capturedAt: deps.now(),
    };
    records.push(record);

    const meta = problemId === null ? null : await deps.readMeta(problemId, slug);

    // 公司标签只在「做出来了、而且这道题还没问过」时问一次（§7 的 companies 三值：
    // null 没问过 / [] 问过了没有 / 数组是真数据）。不做全库刷新 —— 已经是数组的
    // 一律不再问，哪怕它是空的。问失败就留着 null，下次 AC 再碰运气，
    // 但**不能因此丢掉这一条归档**：代码和完成事件比公司标签重要得多。
    if (accepted && problemId !== null && (meta?.companies ?? null) === null && !companies.has(problemId)) {
      try {
        companies.set(problemId, { problemId, slug, companies: await deps.lc.companyTags(slug) });
      } catch (err) {
        console.log("[kerno] 公司标签没问到:", slug, String(err));
      }
    }
    const alreadyToday =
      problemId === null
        ? null
        : (advances.get(problemId) ?? (await lastAdvanceDay(deps.db, problemId)));

    const outcome = classify({
      record,
      meta,
      captureEpochStartedAt: deps.captureEpochStartedAt,
      policy: deps.policy,
      alreadyAdvancedOn: alreadyToday,
      queued:
        problemId !== null &&
        (isRoundPending(round, problemId) || pendingInPlan(plan, problemId, record.submittedAt, deps.policy.timezone)),
      now: deps.now(),
      writerId: deps.writerId,
      newEventId: deps.newId("evt"),
    });

    if (outcome.kind === "unclassified") unclassified += 1;

    let event = outcome.kind === "completion" ? outcome.event : null;

    // 跨午夜那一项（§7.2）：origin 来自**界面**记下的「从哪天的队列点进来的」。
    // 不能用「回头看前一天那份计划」替代 —— 昨天那份计划里的 pending 项永远
    // 留在那儿（计划按天存，不会自己清），于是任何一天做掉它都会被当成跨午夜。
    // §7.2 说的是午夜边界那一下，不是「昨天欠的」。
    // 也不猜时间窗（「凌晨 5 点前算前一天」那种）：窗口是拍脑袋的数，
    // 而「你从哪天的队列点进去的」是一件记得住的事实。
    const today = event && plan && plan.date === event.activityDay ? plan : null;
    let origin: DailyPlan | null = null;
    if (event && opened && opened.problemId === event.problemId) {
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
      const credited = creditRound(round, event.problemId, event.activityDay, inLibrary);
      if (credited) {
        event = { ...event, roundId: round.roundId };
        round = credited;
        roundChanged = true;
      }
    }

    const op: CapturedOp = {
      kind: "captured",
      record,
      event,
      schedule: outcome.kind === "completion" ? outcome.schedule : null,
      code,
      metaSeed:
        outcome.kind === "completion" && meta === null && problemId !== null
          ? seedMeta(problemId, slug, record)
          : null,
    };
    ops.push(op);

    if (outcome.kind === "completion" && event) {
      // 存本地的是抵扣之后的那一条 —— 本地事件是额度和「哪一项被谁抵扣」的依据。
      events.push(event);
      advances.set(event.problemId, event.activityDay);
      // 面板要显示「下次什么时候」。投影的真身在仓库的 meta.json 里，
      // 本地留一份只为渲染，不当事实用。
      schedules[event.problemId] = {
        stage: outcome.schedule.stage ?? 0,
        dueAt: outcome.schedule.dueAt,
      };
    }

    if (showFirst) {
      const left = (remaining.get(item.titleSlug) ?? 1) - 1;
      remaining.set(item.titleSlug, left);
      if (left === 0) {
        firstDone += 1;
        await setKv(deps.db, "firstCapture", { total: firstTotal, done: firstDone, finished: false });
      }
    }
  }

  const finishFirst = () =>
    showFirst ? setKv(deps.db, "firstCapture", { total: firstTotal, done: firstDone, finished: true }) : undefined;

  const prevCoverage = await getKv<Coverage>(deps.db, "coverage");
  // 账号来自登录态，不是某个从没被写过的配置项。
  const coverage = buildCoverage(prevCoverage, state, login.username, deps.now());
  ops.push({ kind: "coverage", coverage });

  // 公司标签和这一轮的归档进同一个 commit：它改的也是 meta.json，
  // 分两条 outbox 推就是对同一个文件连写两次，第二次必然撞上「别人改过了」。
  if (companies.size > 0) ops.push({ kind: "companies", updates: [...companies.values()] });

  // 抵扣不是改设置：题目顺序和当时的参数都没变，所以没有新的版本快照（version: null），
  // 只覆盖日计划文件。它和完成日志在同一条 outbox 条目里 = 同一个 commit（§7）。
  if (planCredited && plan) ops.push({ kind: "plan", plan, version: null });
  // 轮次快照和完成日志进同一个 commit（§8）。
  if (roundChanged && round) ops.push({ kind: "round", round });
  // 跨午夜：前一天那份也标了，同一个 commit（§7.2）。
  if (prevCredited && prevPlan) ops.push({ kind: "plan", plan: prevPlan, version: null });

  // 一轮什么都没采到、coverage 也没变的话，没有任何新事实要写进仓库。
  // 照样排一条队的话，心跳每响一次就多一条，而且每条都会推一个空 commit。
  // 只有 lastCaptureAt 变了不算新事实 —— 那只是「我刚才看过了」。
  const coverageChanged =
    prevCoverage === null ||
    canonicalCoverage(prevCoverage) !== canonicalCoverage(coverage);
  if (records.length === 0 && !coverageChanged) {
    await setKv(deps.db, "coverage", coverage);
    await finishFirst();
    return {
      kind: "ran",
      archived: 0,
      completions: 0,
      unclassified: 0,
      stopReason: state.stopReason,
      opId: null,
    };
  }

  const opId = deps.newId("op");
  const entry: Omit<OutboxEntry, "seq"> = {
    opId,
    writerId: deps.writerId,
    ops,
    status: "pending",
    attempts: 0,
    nextAttemptAt: null,
    lastError: null,
    createdAt: deps.now(),
  };

  await commitCapture(deps.db, {
    records,
    events,
    advances: [...advances].map(([problemId, day]) => ({ problemId, day })),
    entry,
  });
  await setKv(deps.db, "slugMap", slugMap);
  await setKv(deps.db, "coverage", coverage);
  await setKv(deps.db, "schedules", schedules);
  // 翻过的计划写回本地，否则重启后面板又显示 pending，下一轮还会再抵扣一遍。
  if (planCredited && plan) await setKv(deps.db, "dailyPlan", plan);
  if (prevCredited && prevPlan) await setKv(deps.db, PREVIOUS_PLAN_KEY, prevPlan);
  if (openedConsumed) await setKv(deps.db, OPENED_FROM_KEY, null);
  if (roundChanged && round) await setKv(deps.db, "round", round);
  await finishFirst();

  return {
    kind: "ran",
    archived: records.length,
    completions: events.length,
    unclassified,
    stopReason: state.stopReason,
    opId,
  };
}

/**
 * 今天的计划里这道题还没做（含「加入今天」加的）。只认**提交那天**的计划 ——
 * 昨天那份里欠着的不算（同跨午夜那条的道理）。
 */
function pendingInPlan(plan: DailyPlan | null, problemId: number, at: UnixSeconds, tz: string): boolean {
  if (!plan || plan.date !== activityDay(at, tz)) return false;
  return plan.items.some((i) => i.problemId === problemId && i.status === "pending");
}

/** 仓库里还没有这道题时的最小 meta。不存代码、不存题面。 */
export function seedMeta(problemId: number, slug: string, record: SubmissionRecord): ProblemMeta {
  return {
    schemaVersion: 2,
    domain: "leetcode",
    cardId: cardIdFor(problemId, slug),
    kind: "leetcode",
    problemId,
    slug,
    title: slug,
    difficulty: null,
    techniques: null,
    companies: null,
    firstAcceptedAt: record.submittedAt,
    lastAcceptedAt: record.submittedAt,
    createdAt: record.submittedAt,
    updatedAt: record.submittedAt,
    noteTags: [],
    schedule: {
      method: null,
      state: "waitingForFirstReview",
      stage: null,
      dueAt: null,
      lastCompletedAt: null,
      timezone: null,
      policyVersion: null,
      projectionVersion: 1,
    },
  };
}

/** coverage 里只有 lastCaptureAt 变了，不算新事实 —— 那只说明「我刚才看过了」。 */
function canonicalCoverage(c: Coverage): string {
  const { lastCaptureAt: _ignored, ...rest } = c;
  return JSON.stringify(rest, Object.keys(rest).sort());
}
