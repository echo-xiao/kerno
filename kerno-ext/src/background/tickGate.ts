import type { UnixSeconds } from "../domain/types.js";

/**
 * tick 的闸（spec 2026-12-03-kerno-adapters-pipeline §6）。两件事：
 *
 * 1. **同一时刻只跑一轮。** 再来的并进正在跑的那一轮。原先没有这道闸，
 *    心跳、面板、内容脚本各起各的，几轮采集叠在一起打 LeetCode。
 * 2. **每个来源有自己的最小间隔。** tick 里别的活（题解、题库、推 outbox）照跑，
 *    只有打这个来源的那几件活（它的 job）受限。
 *
 * 2026-12-02 真机：侧栏开着点队列里的题，LeetCode 回 429。根因是一个自激环
 * （见 router 的 getState），这道闸是第二道防线 —— 任何一个新的触发源写错了，
 * 最坏也只是每分钟一轮，而不是每一两秒一轮。
 *
 * 不受间隔限制的理由：通用的两个 —— 点了重试（人在等结果）、刚连上（第一轮）；
 * 再加来源自己声明的 `urgentReasons`（LeetCode：刚交过题，人在等它被记下来）。
 *
 * 过了闸就记一次「刚跑过」，不管这一轮的 job 真发没发请求（startup 过闸但 LeetCode 的采集不在
 * startup 跑 —— 拆分前就是这样，requestLock 场景 12 锁着）。
 */
const URGENT = new Set(["retry", "connect"]);

export interface GateSource {
  platform: string;
  /** 秒 */
  minGap: number;
  urgentReasons: readonly string[];
}

export interface TickGate {
  /** body 拿到的是这一轮过了闸的来源 */
  run(reason: string, body: (capture: ReadonlySet<string>) => Promise<void>): Promise<void>;
}

export function makeTickGate(now: () => UnixSeconds, sources: readonly GateSource[]): TickGate {
  let running: Promise<void> | null = null;
  const lastAt = new Map<string, number>();

  return {
    run(reason, body) {
      if (running) return running;
      const capture = new Set<string>();
      for (const s of sources) {
        const last = lastAt.get(s.platform) ?? Number.NEGATIVE_INFINITY;
        if (URGENT.has(reason) || s.urgentReasons.includes(reason) || now() - last >= s.minGap) {
          capture.add(s.platform);
          lastAt.set(s.platform, now());
        }
      }
      running = body(capture).finally(() => {
        running = null;
      });
      return running;
    },
  };
}
