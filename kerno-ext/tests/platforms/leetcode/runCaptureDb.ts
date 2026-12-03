// tests/platforms/leetcode/runCaptureDb.ts
//
// 任务 5 之前 runCapture 吃「db + 一包 deps」；现在吃 SourceHost + CaptureDeps（db / now / newId / writerId /
// readMeta / 分类参数进 host）。采集测试、captureGolden、requestLock 都经这一层旧签名调，测试里的值一个没变。
// host.readMeta 只给 cardId：题号 / slug 从 cardId 拆出来交给旧的 readMeta（只有日志和个别断言看它们；
// 读哪个文件以 cardId 为准，和拆分前一样）。
import { runCapture as capture } from "../../../src/platforms/leetcode/capture.js";
import { lcHost } from "../../../src/background/sourceHost.js";
import { problemIdOfCard } from "../../../src/domain/paths.js";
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
      readMeta: (cardId) => d.readMeta(problemIdOfCard(cardId) as number, cardId.replace(/^lc-\d+-/, ""), cardId),
      classify: { policy: d.policy, captureEpochStartedAt: d.captureEpochStartedAt, round: d.round ?? null },
    }),
    { lc: d.lc, firstRun: d.firstRun, lookbackDays: d.lookbackDays, maxPages: d.maxPages },
  );
}
