import {
  advance,
  buildCoverage,
  startCapture,
  type StopReason,
} from "../capture/cursor.js";
import type { LcClient } from "../capture/lcClient.js";
import { activityDay, daysAgo } from "../domain/dates.js";
import { classify } from "../practice/classify.js";
import { creditCompletion } from "../practice/credit.js";
import type { DailyPlan } from "../practice/planToday.js";
import {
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

  const ops: OutboxOp[] = [];
  const records: SubmissionRecord[] = [];
  const events: CompletionEvent[] = [];
  const advances = new Map<number, CivilDate>();
  // 公司标签：一道题只问一次（key 是题号），所以同一轮里同题多次 AC 不会多花请求。
  const companies = new Map<number, CompanyUpdate>();
  let unclassified = 0;

  for (const item of ordered) {
    // §6.1 要归档的是**终态**提交。判题还没出结果时 statusDisplay 是空的，
    // 这既不是 AC 也不是失败，是「还不知道」。把它归档会记下一个假的失败，
    // 而且它的 ID 一旦进本地已知集合，下一轮采集就会停在它这里 ——
    // 真正的判定结果从此再也采不到。
    if (!item.statusDisplay) continue;

    const accepted = item.statusDisplay === "Accepted";
    let problemId = slugMap[item.titleSlug] ?? null;
    let slug = item.titleSlug;
    let code: { lang: string; content: string } | null = null;

    // 详情查询只为两件事：AC 的代码，以及还没见过的 slug 的题号。
    // 非 AC 且 slug 没见过就留待分类，不为它花一次请求。
    if (accepted) {
      const detail = await deps.lc.submissionDetail(item.id);
      problemId = detail.problemId;
      slug = detail.slug;
      code = { lang: detail.lang, content: detail.code };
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
      now: deps.now(),
      writerId: deps.writerId,
      newEventId: deps.newId("evt"),
    });

    if (outcome.kind === "unclassified") unclassified += 1;

    let event = outcome.kind === "completion" ? outcome.event : null;

    // 抵扣只在同一天的计划上做。跨午夜那一项（§7.2 的 origin）要等队列界面
    // 记下「是从哪天的计划点进来的」—— 采集这条路上没有那个信息，
    // 与其猜一个，不如先只标当天那一项。
    if (event && plan && plan.date === event.activityDay) {
      const credited = creditCompletion({ today: plan, origin: null }, event);
      if (credited.creditedItemIds.length > 0) {
        event = {
          ...event,
          source: "queue",
          originPlanId: plan.planId,
          creditedPlanItems: credited.creditedItemIds,
        };
        // 同一批里后面的事件看到的是已经翻过的计划 —— 两条完成不会抢同一项。
        plan = credited.today;
        planCredited = true;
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
  }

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

  // 一轮什么都没采到、coverage 也没变的话，没有任何新事实要写进仓库。
  // 照样排一条队的话，心跳每响一次就多一条，而且每条都会推一个空 commit。
  // 只有 lastCaptureAt 变了不算新事实 —— 那只是「我刚才看过了」。
  const coverageChanged =
    prevCoverage === null ||
    canonicalCoverage(prevCoverage) !== canonicalCoverage(coverage);
  if (records.length === 0 && !coverageChanged) {
    await setKv(deps.db, "coverage", coverage);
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

  return {
    kind: "ran",
    archived: records.length,
    completions: events.length,
    unclassified,
    stopReason: state.stopReason,
    opId,
  };
}

/** 仓库里还没有这道题时的最小 meta。题意留空（promptOrigin: null），阅读链渲染空态。 */
function seedMeta(problemId: number, slug: string, record: SubmissionRecord): ProblemMeta {
  return {
    schemaVersion: 1,
    domain: "leetcode",
    problemId,
    slug,
    title: slug,
    difficulty: null,
    techniques: null,
    companies: null,
    firstAcceptedAt: record.submittedAt,
    lastAcceptedAt: record.submittedAt,
    promptOrigin: null,
    solutions: [],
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

export function todayIn(policy: Policy, now: UnixSeconds): CivilDate {
  return activityDay(now, policy.timezone);
}

/** coverage 里只有 lastCaptureAt 变了，不算新事实 —— 那只说明「我刚才看过了」。 */
function canonicalCoverage(c: Coverage): string {
  const { lastCaptureAt: _ignored, ...rest } = c;
  return JSON.stringify(rest, Object.keys(rest).sort());
}
