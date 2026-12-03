// tests/platforms/leetcode/runCaptureDb.ts
//
// 任务 5 之前 runCapture 吃「db + 一包 deps」；现在吃 SourceHost + CaptureDeps（db / now / newId / writerId /
// readMeta / 分类参数进 host）。采集测试、captureGolden、requestLock 都经这一层旧签名调，测试里的值一个没变。
// host.readMeta 收 cardId 和记录里真的题号 / slug（`from`），原样交给旧的 readMeta —— 不从 cardId 拆：
// slug 改过名时 cardId 是题库里的老文件夹，拆出来的 slug 是老的，日志就看不出读的是哪条提交（只有日志和
// 个别断言看它们；读哪个文件以 cardId 为准，和拆分前一样）。
import { runCapture as capture } from "../../../src/platforms/leetcode/capture.js";
import { lcHost } from "../../../src/background/sourceHost.js";
import type { KernoDb } from "../../../src/store/db.js";
import type { LcClient } from "../../../src/platforms/leetcode/lcClient.js";
import type { Round } from "../../../src/practice/round.js";
import type { CardId, CardMeta, Policy, UnixSeconds } from "../../../src/domain/types.js";

export interface PipelineDeps {
  db: KernoDb;
  lc: LcClient;
  now: () => UnixSeconds;
  newId: (prefix: string) => string;
  policy: Policy;
  writerId: string;
  captureEpochStartedAt: UnixSeconds | null;
  readMeta: (problemId: number, slug: string, cardId: CardId) => Promise<CardMeta | null>;
  firstRun: boolean;
  lookbackDays: number;
  maxPages: number;
  round?: Round | null;
}

export function runCapture(d: PipelineDeps) {
  return capture(
    lcHost(d.db, {
      now: d.now,
      newId: d.newId,
      writerId: d.writerId,
      // 采集每次都带 from（collect.ts 的 resolveItem 有题号才读 meta）
      readMeta: (cardId, from) => d.readMeta(from!.problemId, from!.slug, cardId),
      classify: { policy: d.policy, captureEpochStartedAt: d.captureEpochStartedAt, round: d.round ?? null },
    }),
    { lc: d.lc, firstRun: d.firstRun, lookbackDays: d.lookbackDays, maxPages: d.maxPages },
  );
}
