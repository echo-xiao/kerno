import type { UnixSeconds } from "../domain/types.js";

/**
 * tick 的闸。两件事：
 *
 * 1. **同一时刻只跑一轮。** 再来的并进正在跑的那一轮。原先没有这道闸，
 *    心跳、面板、内容脚本各起各的，几轮采集叠在一起打 LeetCode。
 * 2. **采集有最小间隔。** tick 里别的活（题解、题库、推 outbox）照跑，
 *    只有打 LeetCode 的那一段受限。
 *
 * 2026-12-02 真机：侧栏开着点队列里的题，LeetCode 回 429。根因是一个自激环
 * （见 router 的 getState），这道闸是第二道防线 —— 任何一个新的触发源写错了，
 * 最坏也只是每分钟一轮，而不是每一两秒一轮。
 *
 * 不受间隔限制的理由：刚交过题（人在等它被记下来）、点了重试（人在等结果）、
 * 刚连上（第一轮）。
 */
const URGENT = new Set(["lcSubmissionObserved", "retry", "connect"]);

export interface TickGate {
  run(reason: string, body: (capture: boolean) => Promise<void>): Promise<void>;
}

export function makeTickGate(now: () => UnixSeconds, minCaptureGap: number): TickGate {
  let running: Promise<void> | null = null;
  let lastCaptureAt = Number.NEGATIVE_INFINITY;

  return {
    run(reason, body) {
      if (running) return running;
      const capture = URGENT.has(reason) || now() - lastCaptureAt >= minCaptureGap;
      if (capture) lastCaptureAt = now();
      running = body(capture).finally(() => {
        running = null;
      });
      return running;
    },
  };
}
