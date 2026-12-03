// src/platforms/leetcode/jobs.ts
import { BudgetExceeded, type SourceHost } from "../host.js";
import type { AdapterJob, JobOutcome } from "../types.js";
import { LC_KEY } from "./keys.js";
import { LC_PAGE_SIZE, makeLcClient } from "./lcClient.js";
import { fetchCatalog } from "./lcCatalog.js";
import { runCapture } from "./capture.js";
import { COMPANY_BATCH, backfillLcTags } from "./tags.js";
import { ensureCatalog, needsDifficultyCatalog } from "./catalog.js";
import { PAGES_PER_TICK, backfillRun } from "./history.js";
import { LC_LOOKBACK_DAYS, LC_MAX_PAGES } from "./limits.js";

/**
 * LeetCode 在心跳里的四件活（spec 2026-12-03-kerno-adapters-pipeline §6）。
 *
 * 顺序和条件**照抄**拆分前的 background/index.ts `tickBody` 第 9–12 步和 background/tickRules.ts
 * （记忆 never-risk-rate-limits：每种触发、每种状态下的请求序列逐条不变，tests/platforms/requestLock 锁着）。
 * 「只在定时心跳」写在 `alarmOnly`（调度器判），其余写在 `allowed`。
 *
 * 请求一律经 `host.fetch` 发：调度器给它包了按 `maxRequests` 计数的一层。
 * 标签、清单、回溯自己吞错、记一行日志、接着走下一件（拆分前每段各有 try/catch：
 * 「回填填不动不该挡住同步」）；只有超预算穿出去。采集的错照旧抛出 —— 调度器停掉 LeetCode 这一轮剩下的活，
 * 核心和 flush 照常（spec §6 唯一的行为变化）。
 */

/** 数这个 job 发了几个请求（JobOutcome.requests）。预算由调度器那一层管，这里只数 */
function counted(host: SourceHost): { fetch: typeof fetch; n: () => number } {
  let n = 0;
  return {
    fetch: (input, init) => {
      n += 1;
      return host.fetch(input, init);
    },
    n: () => n,
  };
}

/** 吞掉普通的错（记一行），超预算的穿出去给调度器 */
function swallow(what: string, err: unknown): void {
  if (err instanceof BudgetExceeded) throw err;
  console.log(`[kerno] ${what}:`, String(err));
}

/**
 * 采集 job 的请求上限：兜底，正常路径碰不到。采集本身由 maxPages 管（cursor.ts）：
 * 1 个 userStatus + 至多 LC_MAX_PAGES 页列表，每页至多 LC_PAGE_SIZE 条，每条至多一次详情（AC、slug 没见过）
 * + 一次标签（AC、这道题没问过）。这就是最坏情况，所以这个数只在代码出 bug（比如一条问了两次）时才咬
 * （记忆 never-risk-rate-limits：每个 job 都要有闸，spec §3）。
 */
export const CAPTURE_MAX_REQUESTS = 1 + LC_MAX_PAGES * (1 + 2 * LC_PAGE_SIZE);

/**
 * 采集：非 startup、过了间隔闸、非 legacy、开关开。
 * 原条件：tickBody `reason !== "startup" && capture && !legacy && lcOn`。
 * 请求上限见 CAPTURE_MAX_REQUESTS。
 */
const capture: AdapterJob = {
  name: "capture",
  alarmOnly: false,
  maxRequests: CAPTURE_MAX_REQUESTS,
  allowed: (f) => f.reason !== "startup" && f.capture && !f.legacy && f.enabled,
  async run(host): Promise<JobOutcome> {
    const c = counted(host);
    const r = await runCapture(host, {
      lc: makeLcClient(c.fetch),
      firstRun: (await host.kv.get<boolean>(LC_KEY.firstRunDone)) !== true,
      lookbackDays: LC_LOOKBACK_DAYS,
      maxPages: LC_MAX_PAGES,
    });
    // 登录态是界面状态的产地之一（§4.3）：未登录 / 故障 / 正常要分开。后面的 job 读的是这个新值
    // （拆分前 tickBody 在采集之后重读 kv，读到的也是它）
    const loginState = r.kind === "ran" ? "ok" : r.kind;
    await host.kv.put(LC_KEY.loginState, loginState);
    if (r.kind === "ran") {
      await host.kv.put(LC_KEY.firstRunDone, true);
      await host.kv.put(LC_KEY.lastRunAt, host.now());
    }
    return { requests: c.n(), loginState };
  },
};

/**
 * 标签回填（公司 + 题型 + 难度，一题一个请求，一轮一批）：alarm、过了闸、非 legacy、开、没登出。
 * 原条件：tickRules `lcTagsBackfillAllowed`（reason === "alarm" && capture && !legacy && lcOn && loginState !== "signedOut"）。
 */
const tags: AdapterJob = {
  name: "tags",
  alarmOnly: true,
  maxRequests: COMPANY_BATCH,
  allowed: (f) => f.capture && !f.legacy && f.enabled && f.loginState !== "signedOut",
  async run(host): Promise<JobOutcome> {
    const c = counted(host);
    const lc = makeLcClient(c.fetch);
    try {
      const r = await backfillLcTags(host, { questionTags: (slug) => lc.questionTags(slug), limit: COMPANY_BATCH });
      if (r.asked > 0) console.log("[kerno] LeetCode 标签 ->", r);
    } catch (err) {
      // 回填填不动不该挡住同步 —— 队列里可能正压着一条完成事件
      swallow("LeetCode 标签回填失败", err);
    }
    // 报真发出去的请求数，不报 asked：正常路径两者相等（一题一个请求）；问完 LeetCode、本机落盘抛了的话
    // 拆分前 companiesAsked 停在 0，同一轮回溯照翻 —— 刚问过又接着翻 5 页。数 fetch 就堵上了，只少不多
    return { requests: c.n() };
  },
};

/**
 * 难度清单：有卡缺难度、本机又没有 leetcode.com 那份清单时拉一次（整份 1 个请求；
 * ensureCatalog 自带 7 天复用 / 24 小时失败停 / 单飞）。alarm、过了闸、开。
 * 原条件：tickBody `reason === "alarm" && capture && lcOn` —— **不看 legacy、不看登录态**，登出也拉（照录，requestLock 场景 4）。
 */
const catalog: AdapterJob = {
  name: "catalog",
  alarmOnly: true,
  maxRequests: 1,
  allowed: (f) => f.capture && f.enabled,
  async run(host): Promise<JobOutcome> {
    const c = counted(host);
    try {
      if (await needsDifficultyCatalog(host)) await ensureCatalog(host, () => fetchCatalog(c.fetch));
    } catch (err) {
      swallow("难度清单失败", err);
    }
    return { requests: c.n() };
  },
};

/**
 * 回溯（spec 2026-12-02 history-backfill）：一次最多 PAGES_PER_TICK 页，每页 1 个列表 + 最多一页条数的详情。
 * alarm、过了闸、非 legacy、开、这一轮标签 0 请求（两件事不叠在一起打）、登录 ok。
 * 原条件：tickRules `historyBackfillAllowed`（… && lcTagsAsked === 0 && loginState === "ok"），
 * loginState 是采集之后的值（拆分前在标签、清单之后重读 kv；这两件不写它，所以就是采集写的那个）。
 */
const history: AdapterJob = {
  name: "history",
  alarmOnly: true,
  maxRequests: PAGES_PER_TICK * (1 + LC_PAGE_SIZE),
  allowed: (f) =>
    f.capture && !f.legacy && f.enabled && (f.earlier.tags?.requests ?? 0) === 0 && f.loginState === "ok",
  async run(host): Promise<JobOutcome> {
    const c = counted(host);
    try {
      const r = await backfillRun(host, { lc: makeLcClient(c.fetch) });
      if (r.some((x) => x.kind !== "skipped")) console.log("[kerno] 回溯 ->", r);
    } catch (err) {
      swallow("回溯失败", err);
    }
    return { requests: c.n() };
  },
};

export const LC_JOBS: readonly AdapterJob[] = [capture, tags, catalog, history];
