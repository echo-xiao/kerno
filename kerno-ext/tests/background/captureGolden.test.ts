// tests/background/captureGolden.test.ts
//
// 采集产出的黄金快照（spec 2026-12-03 adapters-pipeline §9）：固定输入、固定时刻、确定性 id，
// 把 runCapture / backfillRun 写出来的东西整份存下来 —— outbox 条目（就是要推上仓库的 op）、
// 本机 kv、submissions / events / advances 三个 store。
//
// 子项目 2 把采集拆成「LeetCode 取数 + 核心收件」（§5）之后，这些快照必须原样通过：
// 仓库格式不变、本机状态不变。唯一允许的差别是 Task 7 的 kv 改名（`slugMap` → `lc:slugMap` 等，§7），
// 值必须逐字节相同 —— 改快照时只许动键名，报告里逐条说明。
import { beforeEach, describe, expect, it } from "vitest";
import { seedMeta } from "../../src/platforms/leetcode/capture.js";
import { runCapture } from "../platforms/leetcode/runCaptureDb.js";
import { backfillRun } from "../../src/platforms/leetcode/history.js";
import { lcHost } from "../../src/background/sourceHost.js";
import { openDb, putLibrary, setKv, type KernoDb, type LibraryEntry } from "../../src/store/db.js";
import { defaultPolicyParams } from "../../src/practice/policy.js";
import { ANY_SCOPE } from "../../src/practice/candidates.js";
import type { LcClient } from "../../src/platforms/leetcode/lcClient.js";
import type { RawSubmission } from "../../src/platforms/leetcode/cursor.js";
import type { CardMeta, Schedule } from "../../src/domain/types.js";
import type { DailyPlan } from "../../src/practice/planToday.js";
import type { Round } from "../../src/practice/round.js";
import { cardIdFor } from "../../src/domain/paths.js";

const NOW = Math.floor(Date.UTC(2026, 10, 29, 10, 0) / 1000); // 2026-11-29 10:00 UTC
const TODAY = "2026-11-29";
const interval = { schemaVersion: 1 as const, policyVersion: "pol-gold", createdAt: 1, ...defaultPolicyParams("UTC") };

const TWO_SUM = cardIdFor(1, "two-sum");
const P7 = cardIdFor(7, "p7");

const sub = (id: string, slug: string, status: string, ts: number): RawSubmission => ({
  id,
  titleSlug: slug,
  lang: "python3",
  statusDisplay: status,
  timestamp: String(ts),
});

/** 按 offset 切页的假 LeetCode（一页 20，和真的一样）；只认得 details 里的提交 */
function lc(all: RawSubmission[], details: Record<string, { problemId: number; slug: string }>): LcClient {
  return {
    userStatus: async () => ({ kind: "signedIn", username: "echo" }),
    submissionList: async (offset) => all.slice(offset, offset + 20),
    submissionDetail: async (id) => {
      const d = details[id];
      if (!d) throw new Error(`没有提交 ${id}`);
      return { ...d, code: "", lang: "python3" };
    },
    questionTags: async (slug) => ({
      companies: ["Google"],
      topics: ["Array", "Hash Table"],
      difficulty: "Medium",
      title: `Title of ${slug}`,
    }),
  };
}

const scheduled = (stage: number, dueAt: string): Schedule => ({
  method: "interval",
  state: "scheduled",
  stage,
  dueAt,
  lastCompletedAt: NOW - 86_400 * 5,
  timezone: "UTC",
  policyVersion: "pol-gold",
  projectionVersion: 1,
});

function meta(problemId: number, slug: string, schedule: Schedule, companies: string[] | null): CardMeta {
  return {
    schemaVersion: 1,
    cardId: cardIdFor(problemId, slug),
    kind: "leetcode",
    lc: { problemId, slug },
    title: slug,
    attrs: { 难度: ["Easy"], ...(companies ? { 公司: companies } : {}) },
    tags: [],
    createdAt: 1,
    updatedAt: 2,
    firstCompletedAt: NOW - 86_400 * 30,
    lastCompletedAt: NOW - 86_400 * 5,
    promptOrigin: "leetcode-statement",
    solutions: [],
    schedule,
  };
}

function entry(m: CardMeta): LibraryEntry {
  return {
    cardId: m.cardId,
    kind: "leetcode",
    lc: m.lc!,
    path: `cards/${m.cardId}/meta.json`,
    blobSha: `sha-${m.cardId}`,
    title: m.title,
    attrs: m.attrs,
    tags: [],
    createdAt: 1,
    updatedAt: 2,
    lastCompletedAt: m.lastCompletedAt ?? null,
    schedule: m.schedule,
  };
}

/** 到期的 two-sum（今天的计划里有它）、没到期的 p7（公司没问过） */
const METAS: Record<number, CardMeta> = {
  1: meta(1, "two-sum", scheduled(2, TODAY), ["Meta"]),
  7: meta(7, "p7", scheduled(3, "2099-01-01"), null),
};

const plan = (): DailyPlan => ({
  schemaVersion: 1,
  planId: `plan-${TODAY}`,
  revision: 1,
  versionRef: `plans/versions/plan-${TODAY}/1.json`,
  date: TODAY,
  timezone: "UTC",
  items: [
    { itemId: `plan-${TODAY}:review:${TWO_SUM}`, cardId: TWO_SUM, kind: "review", status: "pending", creditedBy: null },
    { itemId: `plan-${TODAY}:review:${P7}`, cardId: P7, kind: "review", status: "pending", creditedBy: null },
  ],
});

/** 一轮采集要碰的全部提交（新的在前）：AC / 非 AC、见过 / 没见过的 slug、计划里有的题、新题、判题中 */
const CAPTURE_SUBS: RawSubmission[] = [
  sub("1006", "p7", "", NOW - 30), // 判题中：不归档
  sub("1005", "new-prob", "Accepted", NOW - 60), // 没见过的 slug、AC：新题，问详情 + 问标签
  sub("1004", "p7", "Accepted", NOW - 120), // 见过、没到期、计划里有、公司没问过
  sub("1003", "two-sum", "Accepted", NOW - 180), // 见过、到期、计划里有
  sub("1002", "two-sum", "Wrong Answer", NOW - 240), // 非 AC
  sub("1001", "mystery", "Time Limit Exceeded", NOW - 300), // 没见过的 slug、非 AC：留待分类
  sub("1000", "two-sum", "Accepted", NOW - 86_400 * 2), // 本机已有：采集停在这里
];
const CAPTURE_DETAILS = { "1005": { problemId: 42, slug: "new-prob" } };

/** 本机全部东西（kv 整张表 + 三个 store + outbox），按键排好 */
async function dump(db: KernoDb) {
  const kv = Object.fromEntries(
    (await db.getAll("kv")).sort((a, b) => a.key.localeCompare(b.key)).map((r) => [r.key, r.value]),
  );
  return {
    outbox: await db.getAll("outbox"),
    kv,
    submissions: await db.getAll("submissions"),
    events: await db.getAll("events"),
    advances: await db.getAll("advances"),
  };
}

let db: KernoDb;
let n = 0;
let ids = 0;
const newId = (p: string) => `${p}-${String(++ids).padStart(3, "0")}`;

beforeEach(async () => {
  db = await openDb(`kerno-golden-${n++}`);
  ids = 0;
  await putLibrary(db, [entry(METAS[1]!), entry(METAS[7]!)]);
});

async function seedKnown(id: string, slug: string, problemId: number, ts: number) {
  await db.put("submissions", {
    submissionId: id,
    problemId,
    slug,
    lang: "python3",
    status: "Accepted",
    accepted: true,
    submittedAt: ts,
    capturedAt: ts,
  });
}

describe("采集产出（黄金，子项目 2 重构对着比）", () => {
  it("runCapture · 阶梯方式：计划抵扣、新题、非 AC、判题中", async () => {
    await seedKnown("1000", "two-sum", 1, NOW - 86_400 * 2);
    await setKv(db, "lc:slugMap", { "two-sum": 1, p7: 7 });
    await setKv(db, "dailyPlan", plan());
    await setKv(db, "lc:coverage", {
      schemaVersion: 1,
      account: "echo",
      newestSubmittedAt: NOW - 86_400 * 2,
      oldestCoveredAt: NOW - 86_400 * 10,
      lastCaptureAt: NOW - 3_600,
      incomplete: true,
      incompleteReason: "firstCaptureLookbackLimit",
    });
    const r = await runCapture({
      db,
      lc: lc(CAPTURE_SUBS, CAPTURE_DETAILS),
      now: () => NOW,
      newId,
      policy: interval,
      writerId: "w-gold",
      captureEpochStartedAt: NOW - 86_400 * 30,
      readMeta: async (problemId) => METAS[problemId] ?? null,
      firstRun: false,
      lookbackDays: 3,
      maxPages: 5,
    });
    expect(r).toMatchSnapshot("result");
    expect(await dump(db)).toMatchSnapshot("store");
  });

  it("runCapture · 首轮：只回看 3 天，firstCapture 进度", async () => {
    const r = await runCapture({
      db,
      lc: lc(CAPTURE_SUBS, { ...CAPTURE_DETAILS, "1004": { problemId: 7, slug: "p7" }, "1003": { problemId: 1, slug: "two-sum" }, "1000": { problemId: 1, slug: "two-sum" } }),
      now: () => NOW,
      newId,
      policy: interval,
      writerId: "w-gold",
      captureEpochStartedAt: null,
      readMeta: async (problemId) => METAS[problemId] ?? null,
      firstRun: true,
      lookbackDays: 3,
      maxPages: 5,
    });
    expect(r).toMatchSnapshot("result");
    expect(await dump(db)).toMatchSnapshot("store");
  });

  it("runCapture · 轮次方式：没到期但在本轮的题算完成，round 写回", async () => {
    await seedKnown("1000", "two-sum", 1, NOW - 86_400 * 2);
    await setKv(db, "lc:slugMap", { "two-sum": 1, p7: 7 });
    const round: Round = {
      schemaVersion: 1,
      roundId: `round-1-${TODAY}`,
      number: 1,
      startedOn: "2026-11-28",
      timezone: "UTC",
      createdAt: NOW - 86_400,
      policyVersion: "pol-gold",
      scope: ANY_SCOPE,
      order: [TWO_SUM, P7],
      status: "active",
      endedOn: null,
      done: [],
    };
    await setKv(db, "round", round);
    const r = await runCapture({
      db,
      lc: lc(CAPTURE_SUBS, CAPTURE_DETAILS),
      now: () => NOW,
      newId,
      policy: { ...interval, method: "round" },
      writerId: "w-gold",
      captureEpochStartedAt: NOW - 86_400 * 30,
      readMeta: async (problemId) => METAS[problemId] ?? null,
      firstRun: false,
      lookbackDays: 3,
      maxPages: 5,
      round,
    });
    expect(r).toMatchSnapshot("result");
    expect(await dump(db)).toMatchSnapshot("store");
  });

  it("backfillRun · 在途回溯：两页、见过 / 没见过的 AC、非 AC、判题中、翻到底", async () => {
    // 本机已有 0..19（最新那一页），回溯从 offset 20 接着翻
    const all: RawSubmission[] = [];
    const details: Record<string, { problemId: number; slug: string }> = {};
    for (let i = 0; i < 34; i++) {
      const id = String(2000 - i);
      const ts = NOW - 86_400 * (i + 1);
      if (i === 22 || i === 30) {
        all.push(sub(id, `old-${i}`, "Accepted", ts)); // 没见过的 AC：问详情
        details[id] = { problemId: 300 + i, slug: `old-${i}` };
      } else if (i === 25) {
        all.push(sub(id, "p7", "", ts)); // 判题中
      } else {
        all.push(sub(id, i % 2 ? "p7" : "two-sum", i % 3 ? "Accepted" : "Wrong Answer", ts));
      }
    }
    for (const s of all.slice(0, 20)) await seedKnown(s.id, s.titleSlug, s.titleSlug === "p7" ? 7 : 1, Number(s.timestamp));
    await setKv(db, "lc:slugMap", { "two-sum": 1, p7: 7 });
    await setKv(db, "lc:coverage", {
      schemaVersion: 1,
      account: "echo",
      newestSubmittedAt: NOW - 86_400,
      oldestCoveredAt: NOW - 86_400 * 20,
      lastCaptureAt: NOW - 600,
      incomplete: true,
      incompleteReason: "firstCaptureLookbackLimit",
    });
    await setKv(db, "lc:historyBackfill", {
      target: "all",
      cutoff: null,
      offset: 20,
      oldestSeen: NOW - 86_400 * 20,
      archived: 20,
      status: "running",
      pausedUntil: null,
      backoff: 3600,
      lastError: null,
    });
    const sleeps: number[] = [];
    // 任务 4：backfillRun 改吃 SourceHost + deps（db / now / newId / writerId / sleep 进 host，seedMeta 注入）
    const r = await backfillRun(
      lcHost(db, { now: () => NOW, newId, writerId: "w-gold", sleep: async (ms) => void sleeps.push(ms) }),
      { lc: lc(all, details), seedMeta },
    );
    expect({ r, sleeps }).toMatchSnapshot("result");
    expect(await dump(db)).toMatchSnapshot("store");
  });
});
