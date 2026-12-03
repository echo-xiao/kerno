// tests/platforms/requestLock.test.ts
//
// 发给 LeetCode 的请求（和读 meta 的 GitHub 请求）按顺序记下来，存成快照。
// 重构（阶段 5 第 1 步）期间这份快照**只许原样通过，不许 -u 更新**：
// 它变了，就是重构改了请求数或请求顺序（记忆 never-risk-rate-limits）。
import { beforeEach, describe, expect, it } from "vitest";
import { runCapture } from "../../src/background/pipeline.js";
import { backfillTick, setBackfillTarget } from "../../src/background/backfill.js";
import { backfillLcTags } from "../../src/background/companies.js";
import { openDb, putLibrary, setKv, type KernoDb, type LibraryEntry } from "../../src/store/db.js";
import { defaultPolicyParams } from "../../src/practice/policy.js";
import type { LcClient } from "../../src/platforms/leetcode/lcClient.js";
import type { RawSubmission } from "../../src/platforms/leetcode/cursor.js";
import type { CardMeta } from "../../src/domain/types.js";
import { cardIdFor } from "../../src/domain/paths.js";

const NOW = Math.floor(Date.UTC(2026, 10, 29, 10, 0) / 1000);
const POLICY = { schemaVersion: 1 as const, policyVersion: "pol-lock", createdAt: 1, ...defaultPolicyParams("UTC") };

const sub = (id: string, slug: string, status: string, ts: number): RawSubmission => ({
  id,
  titleSlug: slug,
  lang: "python3",
  statusDisplay: status,
  timestamp: String(ts),
});

function recorder(pages: RawSubmission[][]) {
  const log: string[] = [];
  let i = 0;
  const lc: LcClient = {
    userStatus: async () => {
      log.push("lc.userStatus()");
      return { kind: "signedIn", username: "echo" };
    },
    submissionList: async (offset) => {
      log.push(`lc.submissionList(${offset})`);
      return pages[i++] ?? [];
    },
    submissionDetail: async (id) => {
      log.push(`lc.submissionDetail(${id})`);
      return { problemId: Number(id), slug: `p${id}`, code: "", lang: "python3" };
    },
    questionTags: async (slug) => {
      log.push(`lc.questionTags(${slug})`);
      return { companies: ["Google"], topics: ["Array"], difficulty: "Easy" };
    },
  };
  return { lc, log };
}

const meta = (problemId: number, slug: string, companies: string[] | null): CardMeta => ({
  schemaVersion: 1,
  cardId: `lc-${String(problemId).padStart(4, "0")}-${slug}`,
  kind: "leetcode",
  lc: { problemId, slug },
  title: slug,
  // companies 为 null = 没问过 → 不放「公司」键
  attrs: { 难度: ["Easy"], ...(companies ? { 公司: companies } : {}) },
  tags: [],
  createdAt: 1,
  updatedAt: 2,
  firstCompletedAt: 1,
  lastCompletedAt: 2,
  promptOrigin: "leetcode-statement",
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
});

const entry = (problemId: number, companies: string[] | null): LibraryEntry => ({
  cardId: cardIdFor(problemId, `p${problemId}`),
  kind: "leetcode",
  lc: { problemId, slug: `p${problemId}` },
  path: `cards/lc-${problemId}/meta.json`,
  blobSha: "a",
  title: `p${problemId}`,
  attrs: { 难度: ["Easy"], ...(companies ? { 公司: companies } : {}) },
  tags: [],
  createdAt: null,
  updatedAt: null,
  lastCompletedAt: 100,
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
});

let db: KernoDb;
let n = 0;
beforeEach(async () => {
  db = await openDb(`kerno-lock-${n++}`);
});

describe("发给 LeetCode 的请求序列（重构期间不许变）", () => {
  it("采集：没见过的题问题号、meta 没公司的问公司、判题中的跳过、见过的题不发详情", async () => {
    await setKv(db, "slugMap", { p7: 7 });
    const { lc, log } = recorder([
      [
        sub("104", "p104", "", NOW - 10), // 判题中：不归档、不发请求
        sub("103", "p7", "Accepted", NOW - 20), // 见过的题：不问详情；meta 有公司：不问公司
        sub("102", "p101", "Wrong Answer", NOW - 30), // 非 AC、没见过：不问详情
        sub("101", "p101", "Accepted", NOW - 40), // AC、没见过：问详情、问公司
      ],
      [],
    ]);
    const r = await runCapture({
      db,
      lc,
      now: () => NOW,
      newId: (p) => `${p}-x`,
      policy: POLICY,
      writerId: "w",
      captureEpochStartedAt: NOW - 86_400 * 7,
      readMeta: async (problemId, slug) => {
        log.push(`git.readMeta(${problemId},${slug})`);
        return problemId === 7 ? meta(7, "p7", ["Meta"]) : null;
      },
      firstRun: false,
      lookbackDays: 3,
      maxPages: 5,
    });
    expect(r.kind).toBe("ran");
    expect(log).toMatchSnapshot();
  });

  it("首轮：只回看 lookbackDays 天", async () => {
    const { lc, log } = recorder([
      [sub("201", "p201", "Accepted", NOW - 60), sub("200", "p200", "Accepted", NOW - 86_400 * 10)],
      [],
    ]);
    await runCapture({
      db,
      lc,
      now: () => NOW,
      newId: (p) => `${p}-x`,
      policy: POLICY,
      writerId: "w",
      captureEpochStartedAt: null,
      readMeta: async (problemId, slug) => {
        log.push(`git.readMeta(${problemId},${slug})`);
        return null;
      },
      firstRun: true,
      lookbackDays: 3,
      maxPages: 5,
    });
    expect(log).toMatchSnapshot();
  });

  it("回溯：一页；只给没见过的 AC 问详情，问之前先等 gap", async () => {
    await setKv(db, "slugMap", { p7: 7 });
    await setBackfillTarget(db, "all", NOW);
    const { lc, log } = recorder([[sub("301", "p301", "Accepted", NOW - 100), sub("302", "p7", "Accepted", NOW - 200)]]);
    await backfillTick({
      db,
      lc,
      now: () => NOW,
      newId: (p) => `${p}-x`,
      writerId: "w",
      sleep: async (ms) => void log.push(`sleep(${ms})`),
    });
    expect(log).toMatchSnapshot();
  });

  it("补公司：只问 companies 为 null 的，按题号升序", async () => {
    await putLibrary(db, [entry(9, null), entry(3, []), entry(5, null)]);
    const log: string[] = [];
    await backfillLcTags({
      db,
      questionTags: async (slug) => {
        log.push(`lc.questionTags(${slug})`);
        return { companies: ["Google"], topics: ["Array"], difficulty: "Easy" };
      },
      writerId: "w",
      now: () => NOW,
      newId: (p) => `${p}-x`,
      limit: 40,
    });
    expect(log).toMatchSnapshot();
  });
});
