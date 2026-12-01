import { CONFIG } from "../config.js";
import { pollOnce, requestDeviceCode } from "../auth/deviceFlow.js";
import { applyPolicy, previewPolicy, type PolicyParamsInput } from "../practice/policyChange.js";
import { slugFromUrl, tabFor } from "./activeProblem.js";
import { syncStatus, type CaptureStatus, type ConnectionStatus } from "./uiState.js";
import type { Tab } from "../panel/view.js";
import { makeLcClient } from "../capture/lcClient.js";
import { activityDay } from "../domain/dates.js";
import { metaPath } from "../domain/paths.js";
import { commitCapture, getKv, libraryCount, openDb, setKv, type KernoDb } from "../store/db.js";
import { flush } from "../sync/outbox.js";
import { connect, getTokens, getWriterId, gitFor, putTokens } from "./connection.js";
import { ensureTodayPlan, syncLibrary, syncLists } from "./library.js";
import { COMPANY_BATCH, backfillCompanies } from "./companies.js";
import { dailyCapOf, panelState } from "./state.js";
import {
  applySettingChange,
  currentScope,
  listMembersFor,
  mainListIdOf,
  mainListItems,
} from "./scope.js";
import { rebuildToday, type RebuildDeps } from "./queue.js";
import { makeLibraryClient } from "../library/client.js";
import { tokenProvider } from "./connection.js";
import { openPanelOnIconClick } from "./panelBehavior.js";
import { runCapture } from "./pipeline.js";
import type { Journey, Policy, PolicyActivated, ProblemMeta, UnixSeconds } from "../domain/types.js";
import type { PracticeMode } from "../practice/planToday.js";
import { ANY_SCOPE } from "../practice/candidates.js";

const now = (): UnixSeconds => Math.floor(Date.now() / 1000);
let dbPromise: Promise<KernoDb> | null = null;
const db = (): Promise<KernoDb> => (dbPromise ??= openDb());

const ALARM = "kerno-heartbeat";

type Msg =
  | { v: 1; type: "getState" }
  | { v: 1; type: "setTab"; tab: Tab }
  | { v: 1; type: "setMethod"; method: "interval" | "round" }
  | { v: 1; type: "setDailyCap"; value: number }
  | { v: 1; type: "setPracticeMode"; value: PracticeMode }
  | { v: 1; type: "setNewGoal"; value: number }
  | { v: 1; type: "setMainList"; value: string }
  | { v: 1; type: "setScope"; dimension: "companies" | "techniques" | "lists"; values: string[] }
  | { v: 1; type: "setScopeTime"; value: string }
  | { v: 1; type: "clearScope" }
  | { v: 1; type: "previewPolicy"; params: PolicyParamsInput }
  | { v: 1; type: "applyPolicy"; params: PolicyParamsInput }
  | { v: 1; type: "retry" }
  | { v: 1; type: "connect" }
  | { v: 1; type: "startAuth" }
  | { v: 1; type: "pollAuth"; deviceCode: string }
  | { v: 1; type: "lcSubmissionObserved"; reason: string };

// 模块顶层而不是只在 onInstalled 里：worker 每次唤醒都设一遍，幂等且便宜，
// 不依赖「这次启动恰好是安装」。
void openPanelOnIconClick(chrome.sidePanel);

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(ALARM, { periodInMinutes: CONFIG.alarmPeriodMinutes });
  // 重载扩展会重建 alarm，等于把那 5 分钟重新计时。只建不推的话，
  // 一个在开发期反复重载的扩展永远等不到第一次心跳。
  void db().then(flushNow);
});

// MV3 的 worker 会休眠，启动是唯一可靠的检查点：有积压就先推。
chrome.runtime.onStartup.addListener(() => {
  void tick("startup");
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) void tick("alarm");
});

self.addEventListener("online", () => {
  void tick("online");
});

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (!isTrusted(msg, sender)) return false;
  void handle(msg as Msg)
    .then(respond)
    .catch((err: unknown) => respond({ error: String(err) }));
  return true; // 异步回应
});

/** 面板状态在 state.ts 里算；这里只把三样环境依赖交给它。 */
const stateOf = (d: KernoDb) =>
  panelState(d, {
    now,
    fallbackTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    currentProblem: () => currentProblem(d),
  });

/**
 * 改完设置的共同后半段：重建当天计划 → 新 revision → 推上去（§7、§7.1）。
 *
 * 七条设置路由共用它。复制到第七遍的那天就会有一条忘了重建，表现为
 * 「改了设置要等明天才生效」。
 */
const applyAndRebuild = async (d: KernoDb): Promise<void> => {
  const deps = await planDepsFor(d);
  await applySettingChange({
    rebuild: () => rebuildToday(deps),
    flush: () => void flushNow(d),
  });
};

/**
 * 轮次方式下改范围要走 §5.2 的「下轮生效 / 现在重建本轮」，这一片不做。
 *
 * **显式判一次**，而不是依赖「轮次还没做」这个外部事实：轮次那一片做完时，
 * 这里会变成一个静默的 bug —— 范围一改就按间隔方式的即时筛选把冻结集合动了。
 */
async function refuseIfRound(d: KernoDb): Promise<{ ok: false; reason: string } | null> {
  const method = (await getKv<string>(d, "reviewMethod")) ?? "interval";
  if (method === "round") {
    return { ok: false, reason: "轮次复习改范围要等轮次那一片（§5.2 要先问下轮生效还是重建本轮）" };
  }
  return null;
}

/** content script 只允许来自 leetcode.com；面板只允许来自本扩展。 */
function isTrusted(msg: unknown, sender: chrome.runtime.MessageSender): boolean {
  if (typeof msg !== "object" || msg === null || (msg as { v?: number }).v !== 1) return false;
  if ((msg as Msg).type === "lcSubmissionObserved") {
    return (sender.url ?? "").startsWith("https://leetcode.com/");
  }
  return sender.id === chrome.runtime.id;
}

async function handle(msg: Msg): Promise<unknown> {
  const d = await db();
  switch (msg.type) {
    case "getState":
      // §1.3：面板打开时请求一次刷新。刷新是「采集 + 推送」，不是只推送 ——
      // 只推的话，面板永远只显示上一次心跳的结果。
      // 不等它完成：走网络的活挡在第一帧前面，比晚一秒看到新数字糟糕得多。
      void tick("panel");
      return stateOf(d);
    case "connect": {
      const r = await connect(d, now);
      // 只推 outbox，不在这里跑采集。采集是分钟级的活（首次要翻几十页、逐条查详情），
      // 让它挡在 connect 的回应前面，界面就会一直停在「正在连接仓库…」，
      // 看起来像连接失败，其实只是在等一件不相干的事。
      if (r.ok) await flushNow(d);
      return r;
    }
    case "startAuth": {
      const dc = await requestDeviceCode(CONFIG.githubClientId, now());
      console.log("[kerno] startAuth ->", dc.userCode, "client_id", CONFIG.githubClientId);
      return dc;
    }
    case "pollAuth": {
      const r = await pollOnce(CONFIG.githubClientId, msg.deviceCode, now());
      // GitHub 回的错误码是这里唯一有用的信号：authorization_pending（还没确认）、
      // incorrect_device_code（码对不上）、expired_token、access_denied 各是不同的事。
      console.log("[kerno] pollAuth ->", r.kind, r.kind === "error" ? r.code : "");
      if (r.kind === "ok") await putTokens(d, r.tokens);
      return { kind: r.kind };
    }
    case "setTab":
      // 手动选择要记住：用户点过「设置」就是想待在设置里，哪怕人还在题目页上。
      await setKv(d, "manualTab", msg.tab);
      return stateOf(d);
    case "setMethod":
      // 轮次要等今日队列，面板已经把它禁用了；这里再挡一道，免得消息被别处发出来。
      if (msg.method === "round") return { ok: false, reason: "轮次复习要等今日队列做出来" };
      return stateOf(d);
    case "setDailyCap": {
      await setKv(d, "dailyCap", msg.value);
      await applyAndRebuild(d);
      return stateOf(d);
    }
    case "setPracticeMode": {
      await setKv(d, "practiceMode", msg.value);
      await applyAndRebuild(d);
      return stateOf(d);
    }
    case "setNewGoal": {
      await setKv(d, "newGoal", msg.value);
      await applyAndRebuild(d);
      return stateOf(d);
    }
    case "setMainList": {
      // 空串 = 界面上的「不选」。存 null 而不是空串，见 mainListIdOf 的注释。
      await setKv(d, "mainListId", msg.value === "" ? null : msg.value);
      await applyAndRebuild(d);
      return stateOf(d);
    }
    case "setScope": {
      const refused = await refuseIfRound(d);
      if (refused) return refused;
      const scope = await currentScope(d);
      // 整组替换：picker 点「完成」时一次提交（§7：点完成才提交）
      await setKv(d, "scope", { ...scope, [msg.dimension]: msg.values });
      await applyAndRebuild(d);
      return stateOf(d);
    }
    case "setScopeTime": {
      const refused = await refuseIfRound(d);
      if (refused) return refused;
      const scope = await currentScope(d);
      const time =
        msg.value === "all"
          ? ({ kind: "all" } as const)
          : ({ kind: "recentDays", days: Number(msg.value) } as const);
      await setKv(d, "scope", { ...scope, time });
      await applyAndRebuild(d);
      return stateOf(d);
    }
    case "clearScope": {
      const refused = await refuseIfRound(d);
      if (refused) return refused;
      await setKv(d, "scope", ANY_SCOPE);
      await applyAndRebuild(d);
      return stateOf(d);
    }
    case "previewPolicy": {
      const policy = await getKv<Policy>(d, "policy");
      if (!policy) return { ok: false, reason: "还没连上数据仓库" };
      return previewPolicy({ policy, dailyCap: await dailyCapOf(d) }, msg.params);
    }
    case "applyPolicy": {
      const current = await getKv<Policy>(d, "policy");
      const writerId = await getWriterId(d);
      const { policy, event, dailyCap } = await applyPolicy(
        current ? { policy: current, dailyCap: await dailyCapOf(d) } : null,
        msg.params,
        { eventId: `evt-${crypto.randomUUID()}`, now: now(), writerId },
      );
      await applySettings(d, policy, event, dailyCap, writerId);
      void flushNow(d);
      return { ok: true, policyVersion: policy.policyVersion };
    }
    case "retry":
    case "lcSubmissionObserved":
      await tick(msg.type);
      return stateOf(d);
  }
}


/**
 * 同一时刻只允许一次推送在飞。面板打开、扩展重载、心跳、采集结束会同时想推，
 * 而它们推的是同一个分支 —— 并发只会让后到的那个撞上 422 not a fast forward。
 * §10.2 的「单个账号/仓库串行写」指的就是这个。
 */
let flushing: Promise<void> | null = null;

function flushNow(d: KernoDb): Promise<void> {
  flushing ??= doFlush(d).finally(() => {
    flushing = null;
  });
  return flushing;
}

/** 只把 outbox 推出去，不采集。连接之后要立刻让仓库里看得见变化，就走这条。 */
async function doFlush(d: KernoDb): Promise<void> {
  const policy = await getKv<Policy>(d, "policy");
  if (!policy) return;
  const tally = await flush({
    db: d,
    git: gitFor(d, now),
    now,
    timezone: policy.timezone,
    today: activityDay(now(), policy.timezone),
  });
  console.log("[kerno] flush ->", tally);
  // 队列清空过一次才算「同步过」。没推成任何东西时不动这个时刻 ——
  // 否则面板会在一次失败之后显示「已同步 · 刚刚」。
  if (tally.synced > 0) await setKv(d, "lastSyncedAt", now());
  for (const e of await d.getAll("outbox")) {
    if (e.lastError) console.log("[kerno] outbox", e.opId, e.status, e.lastError);
  }
}

async function tick(reason: string): Promise<void> {
  const d = await db();
  if (!(await getTokens(d))) return; // 没授权就什么都不做
  const policy = await getKv<Policy>(d, "policy");
  if (!policy) return; // 没连接过
  const epoch = await getKv<UnixSeconds>(d, "captureEpochStartedAt");

  const git = gitFor(d, now);
  if (reason !== "startup") {
    const r = await runCapture({
      db: d,
      lc: makeLcClient(),
      now,
      newId: (p) => `${p}-${crypto.randomUUID()}`,
      policy,
      writerId: await getWriterId(d),
      captureEpochStartedAt: epoch,
      readMeta: async (problemId, slug) => {
        const head = await git.getHead();
        const path = metaPath(problemId, slug);
        const got = await git.readPaths(head, [path]);
        const raw = got[path];
        return raw ? (JSON.parse(raw) as ProblemMeta) : null;
      },
      firstRun: (await getKv<boolean>(d, "firstRunDone")) !== true,
      lookbackDays: CONFIG.lookbackDays,
      maxPages: CONFIG.maxPages,
    });
    // 登录态是界面状态的产地之一（§4.3）：未登录 / 故障 / 正常要分开。
    await setKv(d, "lastLoginState", r.kind === "ran" ? "ok" : r.kind);
    if (r.kind === "ran") {
      await chrome.storage.local.set({ lastRun: { ...r, at: now(), reason } });
      await setKv(d, "firstRunDone", true);
    }
  }

  // 题库索引与题单：一次 tree（实测 975ms）拿全部 blob SHA，只重读变了的那几个。
  // 全量逐个读 blob 是 78 秒 / 414 个请求 —— 那不能挂在任何用户动作上。
  //
  // 守门的是 **HEAD 有没有变**，而不是「这次是什么理由触发的」。
  // 原先按理由挡（只在 alarm / connect / startup 刷），后果是：往仓库里加一份
  // 题单之后重载扩展、打开面板，什么都不会发生 —— reason 是 "panel"，
  // 而重载扩展不触发 onStartup，于是要等到五分钟后的那次心跳。
  // 按 HEAD 挡便宜得多：没变就只花一个 getHead 请求。
  const haveLibrary = (await libraryCount(d)) > 0;
  const syncedHead = await getKv<string>(d, "syncedHead");
  let head: string | null = null;
  try {
    head = await git.getHead();
  } catch (err) {
    console.log("[kerno] 读 HEAD 失败:", String(err));
  }
  if (head !== null && (!haveLibrary || head !== syncedHead)) {
    try {
      const lib = makeLibraryClient({
        owner: CONFIG.repo.owner,
        repo: CONFIG.repo.repo,
        token: tokenProvider(d, now),
      });
      const libraryDeps = {
        db: d,
        // 用刚读到的那个 HEAD，不再问一次 —— 否则两次调用之间仓库又变了，
        // 索引和题单会落在两个不同的提交上。
        head: async () => head as string,
        tree: (sha: string) => git.treeEntries(sha),
        readMetas: (sha: string, paths: string[]) => lib.readMetas(sha, paths),
      };
      const r = await syncLibrary(libraryDeps);
      // 题单和题库一起刷：范围筛选和主线题单都等它，而它只有几个文件，
      // SHA 没变时是 0 个请求。
      const l = await syncLists(libraryDeps);
      // 两样都读完了才记下这个 HEAD：中途失败就下次重来，
      // 记早了会把一次半成品当成「这个提交已经读过了」。
      await setKv(d, "syncedHead", head);
      console.log("[kerno] library ->", r, "lists ->", l, "head ->", head.slice(0, 7));
    } catch (err) {
      // 索引刷不动不该挡住同步 —— 队列里可能正压着一条完成事件。
      console.log("[kerno] library 同步失败:", String(err));
    }
  }

  // 公司标签回填（§7 的公司维度，探针结果见 docs/acceptance.md 2B-3 #27）。
  // 一轮 40 道，心跳每响一次补一批，填完了自己停（pendingCompanies 返回空）。
  // 放在索引同步之后：判据是索引里的 companies，刚读进来的那批要先算数。
  if ((await getKv<string>(d, "lastLoginState")) !== "signedOut") {
    try {
      const r = await backfillCompanies({
        db: d,
        companyTags: (slug) => makeLcClient().companyTags(slug),
        writerId: await getWriterId(d),
        now,
        newId: (prefix) => `${prefix}-${crypto.randomUUID()}`,
        limit: COMPANY_BATCH,
      });
      if (r.asked > 0) console.log("[kerno] companies ->", r);
    } catch (err) {
      // 回填填不动不该挡住同步 —— 队列里可能正压着一条完成事件。
      console.log("[kerno] 公司回填失败:", String(err));
    }
  }

  // 保证今天有一份计划。纯本地：planToday 不读网络。
  await ensureTodayPlan(await planDepsFor(d));

  await flushNow(d);
}

async function applySettings(
  d: KernoDb,
  policy: Policy,
  event: PolicyActivated,
  dailyCap: number,
  writerId: string,
): Promise<void> {
  const existing = await getKv<Journey>(d, "journey");
  const journey: Journey = {
    schemaVersion: existing?.schemaVersion ?? 1,
    domain: "leetcode",
    contentRoot: existing?.contentRoot ?? "problems",
    createdAt: existing?.createdAt ?? new Date(now() * 1000).toISOString(),
    activeWriterId: writerId,
    captureEpochStartedAt: (await getKv<UnixSeconds>(d, "captureEpochStartedAt")) ?? now(),
    currentPolicyVersion: policy.policyVersion,
  };
  // 同一事务：策略 + 事件 + outbox（§5.3 a）。
  await commitCapture(d, {
    records: [],
    events: [],
    advances: [],
    entry: {
      opId: `op-${crypto.randomUUID()}`,
      writerId,
      ops: [{ kind: "connect", journey, policy, event }],
      status: "pending",
      attempts: 0,
      nextAttemptAt: null,
      lastError: null,
      createdAt: now(),
    },
  });
  await setKv(d, "policy", policy);
  await setKv(d, "dailyCap", dailyCap);
  await setKv(d, "journey", journey);
}

/** 当前标签页在哪道题上。拿不到 URL 就当作不在题目页，不猜。 */
async function currentProblem(
  d: KernoDb,
): Promise<{ problemId: number; slug: string; title: string } | null> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const slug = slugFromUrl(tab?.url);
  if (!slug) return null;
  const slugMap = (await getKv<Record<string, number>>(d, "slugMap")) ?? {};
  const problemId = slugMap[slug] ?? null;
  // 还没见过这道题就只给 slug —— 题号要等采集到它那次提交才知道。
  return { problemId: problemId ?? 0, slug, title: tab?.title?.split(" - ")[0] ?? slug };
}

/**
 * 排计划 / 重建计划要的那一套：时区、额度、模式、范围、题单。
 *
 * 时区和规则版本跟着已启用的规则走，不另起一套默认值。范围和题单在这里取 ——
 * library.ts 和 queue.ts 负责排，不负责决定范围。
 */
async function planDepsFor(d: KernoDb): Promise<RebuildDeps> {
  const policy = await getKv<Policy>(d, "policy");
  const tz = policy?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const scope = await currentScope(d);
  return {
    db: d,
    today: activityDay(now(), tz),
    timezone: tz,
    policyVersion: policy?.policyVersion ?? "",
    limits: {
      reviewLimit: await dailyCapOf(d),
      newGoal: (await getKv<number>(d, "newGoal")) ?? 0,
    },
    mode: (await getKv<PracticeMode>(d, "practiceMode")) ?? "review",
    scope,
    listMembers: await listMembersFor(d, scope),
    mainList: await mainListItems(d),
    mainListId: await mainListIdOf(d),
    now,
    writerId: await getWriterId(d),
    newId: (prefix) => `${prefix}-${crypto.randomUUID()}`,
  };
}

