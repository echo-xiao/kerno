import { CONFIG } from "../config.js";
import { pollOnce, requestDeviceCode } from "../auth/deviceFlow.js";
import { makeLcClient } from "../capture/lcClient.js";
import { activityDay } from "../domain/dates.js";
import { metaPath } from "../domain/paths.js";
import { getKv, localCounts, openDb, setKv, type KernoDb } from "../store/db.js";
import { flush } from "../sync/outbox.js";
import { connect, getTokens, getWriterId, gitFor, putTokens } from "./connection.js";
import { openPanelOnIconClick } from "./panelBehavior.js";
import { runCapture } from "./pipeline.js";
import type { Policy, ProblemMeta, UnixSeconds } from "../domain/types.js";

const now = (): UnixSeconds => Math.floor(Date.now() / 1000);
let dbPromise: Promise<KernoDb> | null = null;
const db = (): Promise<KernoDb> => (dbPromise ??= openDb());

const ALARM = "kerno-heartbeat";

type Msg =
  | { v: 1; type: "getState" }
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
      return state(d);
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
    case "retry":
    case "lcSubmissionObserved":
      await tick(msg.type);
      return state(d);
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
    if (r.kind === "ran") {
      await chrome.storage.local.set({ lastRun: { ...r, at: now(), reason } });
      await setKv(d, "firstRunDone", true);
    }
  }

  await flushNow(d);
}

async function state(d: KernoDb): Promise<unknown> {
  const policy = await getKv<Policy>(d, "policy");
  const tz = policy?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const counts = await localCounts(d, activityDay(now(), tz));
  const { lastRun } = await chrome.storage.local.get("lastRun");
  const tokens = await getTokens(d);
  const outbox = await d.getAll("outbox");
  const lastError =
    outbox
      .filter((e) => e.lastError && e.status !== "synced")
      .sort((a, b) => b.createdAt - a.createdAt)[0]?.lastError ?? null;
  return {
    connected: Boolean(policy) && Boolean(tokens),
    hasTokens: Boolean(tokens),
    lastError,
    signedCommitsKnown: (await getKv<boolean>(d, "signedCommitsKnown")) ?? false,
    coverage: await getKv(d, "coverage"),
    counts,
    lastRun: lastRun ?? null,
  };
}
