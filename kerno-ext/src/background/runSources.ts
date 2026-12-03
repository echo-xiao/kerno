import { BudgetExceeded, type SourceHost } from "../platforms/host.js";
import type { AdapterJob, JobFacts, PlatformAdapter } from "../platforms/types.js";
import type { GateSource } from "./tickGate.js";

/**
 * 心跳里跑各来源的 job（spec 2026-12-03-kerno-adapters-pipeline §6）：
 *
 * ```
 * for 每个启用的来源（注册表顺序）:
 *     for 每个 job（声明顺序）:
 *         jobAllowed ? run : 跳过；结果记进 earlier
 *         抛错 → 本来源这一轮剩下的 job 都跳过，记日志；核心照常往下走
 * 返回各来源抛的错（每个来源最多一个）
 * ```
 *
 * 错**交回去、不吞**：tickBody 跑完核心、flush、notifyPanel 之后再抛第一个，router 照旧回 `{error}`，
 * 面板照旧显示 main.bgError（界面显示不变；静默失败的害处见 panel/main.ts）。
 *
 * 请求闸（记忆 never-risk-rate-limits）在三层：tickGate（单飞 + 按来源的最小间隔）给 `capture`；
 * 各 job 的 `alarmOnly` + `allowed`（照抄拆分前的条件）；这里给每个 job 的 `host.fetch` 包一层计数，
 * 超了 `maxRequests` 就在第 N+1 个请求发出去之前抛 BudgetExceeded —— 记一行、停、不重试。
 */
export interface SourceRun {
  adapter: PlatformAdapter;
  /** 来源开关（设置页） */
  enabled: boolean;
  /** 这一轮过了 tickGate 的间隔闸 */
  capture: boolean;
  /** 读 facts 用的 host（只读本机 kv：`loginState`），不触发 writerId 等 */
  local: SourceHost;
  /**
   * 跑 job 用的 host：第一次真要跑某个 job 时才建，一轮只建一次。
   * 拆分前每一步要跑了才 `await getWriterId(d)`、读当前轮次 —— 一个都不跑就不碰它们
   */
  host: () => Promise<SourceHost>;
}

/**
 * 心跳里要跑的来源：注册表里有 job 的适配器，注册表顺序（现在只有 LeetCode）。
 * tickGate 的间隔闸和 runSources 用**同一份**（index.ts）—— 原来两处各写死一个 LeetCode
 */
export function jobSources(adapters: readonly PlatformAdapter[]): PlatformAdapter[] {
  return adapters.filter((a) => (a.jobs?.length ?? 0) > 0);
}

/** 每个来源各占一道间隔闸；urgentReasons 由适配器声明 */
export function gateSources(adapters: readonly PlatformAdapter[], minGap: number): GateSource[] {
  return jobSources(adapters).map((a) => ({ platform: a.platform, minGap, urgentReasons: a.urgentReasons ?? [] }));
}

/** 这一轮能不能跑：`alarmOnly` 由这里判（只在定时心跳），其余是 job 自己的 `allowed` */
export function jobAllowed(job: AdapterJob, f: JobFacts): boolean {
  return (!job.alarmOnly || f.reason === "alarm") && job.allowed(f);
}

/** 给 job 的 fetch 包一层：超了 max 就在发出去之前抛。null = 不设上限（job 自己有上限） */
function budgeted(inner: typeof fetch, job: string, max: number | null): typeof fetch {
  if (max === null) return inner;
  let used = 0;
  return (input, init) => {
    if (used >= max) return Promise.reject(new BudgetExceeded(job, max));
    used += 1;
    return inner(input, init);
  };
}

export async function runSources(
  sources: readonly SourceRun[],
  tick: { reason: string; legacy: boolean },
): Promise<unknown[]> {
  const errors: unknown[] = [];
  for (const s of sources) {
    const platform = s.adapter.platform;
    if (!s.capture && tick.reason !== "startup") {
      console.log(`[kerno] tick(${tick.reason})：${platform} 距上次不到最小间隔，这一轮不打它`);
    }
    let host: SourceHost | null = null;
    let current = `${platform}（建 facts）`;
    try {
      const facts: JobFacts = {
        reason: tick.reason,
        capture: s.capture,
        legacy: tick.legacy,
        enabled: s.enabled,
        loginState: await s.local.kv.get<string>("loginState"),
        earlier: {},
      };
      for (const job of s.adapter.jobs ?? []) {
        if (!jobAllowed(job, facts)) continue;
        current = `${platform}.${job.name}`;
        host ??= await s.host();
        const out = await job.run({ ...host, fetch: budgeted(host.fetch, current, job.maxRequests) }, facts);
        facts.earlier = { ...facts.earlier, [job.name]: out };
        if (out.loginState !== undefined) facts.loginState = out.loginState;
      }
    } catch (err) {
      // 本来源这一轮到此为止（剩下的 job 不跑）；核心（ensureRound、ensureTodayPlan）和 flush 照常 ——
      // 拆分前采集抛错会让整轮抛出、连推都不推，而那次推下一轮本来也要做（spec §6）
      if (err instanceof BudgetExceeded) console.log(`[kerno] ${err.message}：这一轮停，不重试`);
      else console.log(`[kerno] ${current} 失败，${platform} 这一轮剩下的活不跑:`, String(err));
      errors.push(err);
    }
  }
  return errors;
}
