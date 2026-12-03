import { describe, expect, it } from "vitest";
import { CAPTURE_MAX_REQUESTS, LC_JOBS } from "../../../src/platforms/leetcode/jobs.js";
import { LC_LOOKBACK_DAYS, LC_MAX_PAGES } from "../../../src/platforms/leetcode/limits.js";
import { runCapture } from "./runCaptureDb.js";
import { openDb } from "../../../src/store/db.js";
import { defaultPolicyParams } from "../../../src/practice/policy.js";
import type { LcClient } from "../../../src/platforms/leetcode/lcClient.js";
import type { RawSubmission } from "../../../src/platforms/leetcode/cursor.js";
import { leetcode } from "../../../src/platforms/leetcode/index.js";
import { COMPANY_BATCH } from "../../../src/platforms/leetcode/tags.js";
import { PAGES_PER_TICK } from "../../../src/platforms/leetcode/history.js";
import { LC_PAGE_SIZE } from "../../../src/platforms/leetcode/lcClient.js";
import { jobAllowed } from "../../../src/background/runSources.js";
import type { AdapterJob, JobFacts, SourceHost } from "../../../src/platforms/types.js";
import type { LibraryEntry } from "../../../src/domain/libraryEntry.js";

/**
 * LeetCode 四个 job 的闸（原 background/tickRules.ts + tickBody 里的内联条件，照抄；
 * spec 2026-12-03-kerno-adapters-pipeline §6）。经 jobAllowed 判 = alarmOnly + allowed，和调度器一样。
 */
const byName = (n: string): AdapterJob => LC_JOBS.find((j) => j.name === n)!;
const ok: JobFacts = { reason: "alarm", capture: true, legacy: false, enabled: true, loginState: "ok", earlier: {} };
const can = (n: string, over: Partial<JobFacts> = {}) => jobAllowed(byName(n), { ...ok, ...over });

describe("LeetCode 的 job 声明", () => {
  it("顺序：capture → tags → catalog → history；适配器挂的就是这一份", () => {
    expect(LC_JOBS.map((j) => j.name)).toEqual(["capture", "tags", "catalog", "history"]);
    expect(leetcode.jobs).toBe(LC_JOBS);
  });

  it("预算 = 今天的天然上限：标签一批、清单 1 个、回溯每页 1 + 最多一页的详情；采集是 maxPages 算出来的兜底", () => {
    expect(byName("capture").maxRequests).toBe(CAPTURE_MAX_REQUESTS);
    expect(CAPTURE_MAX_REQUESTS).toBe(1 + LC_MAX_PAGES * (1 + 2 * LC_PAGE_SIZE));
    expect(byName("tags").maxRequests).toBe(COMPANY_BATCH);
    expect(byName("tags").maxRequests).toBe(20);
    expect(byName("catalog").maxRequests).toBe(1);
    expect(byName("history").maxRequests).toBe(PAGES_PER_TICK * (1 + LC_PAGE_SIZE));
    expect(byName("history").maxRequests).toBe(105);
  });

  // 兜底不能咬正常路径：真跑一次最坏的首轮 —— 翻满 LC_MAX_PAGES 页、每页满 LC_PAGE_SIZE 条、
  // 每条都是没见过的题的 AC（各问一次详情 + 一次标签），数 LeetCode 请求
  it("采集的兜底 ≥ 最坏的首轮（翻满页、每条都是新题的 AC）", async () => {
    const NOW = Math.floor(Date.UTC(2026, 10, 29, 10, 0) / 1000);
    const pages: RawSubmission[][] = Array.from({ length: LC_MAX_PAGES + 1 }, (_, p) =>
      Array.from({ length: LC_PAGE_SIZE }, (_, i) => {
        const k = p * LC_PAGE_SIZE + i;
        // 都在回看窗口里：首轮不会因为回看边界提前停
        return { id: String(100_000 - k), titleSlug: `q-${k}`, lang: "python3", statusDisplay: "Accepted", timestamp: String(NOW - 60 - k) };
      }),
    );
    let requests = 0;
    let call = 0;
    const lc: LcClient = {
      userStatus: async () => (requests++, { kind: "signedIn", username: "echo" }),
      submissionList: async () => (requests++, pages[call++] ?? []),
      submissionDetail: async (id) => (requests++, { problemId: 100_000 - Number(id) + 1, slug: `q-${100_000 - Number(id)}`, code: "", lang: "python3" }),
      questionTags: async () => (requests++, { companies: [], topics: [], difficulty: "Easy" }),
    };
    let seq = 0;
    const r = await runCapture({
      db: await openDb("kerno-capture-worst"),
      lc,
      now: () => NOW,
      newId: (prefix) => `${prefix}-${++seq}`,
      policy: { schemaVersion: 1, policyVersion: "pol-worst", createdAt: 1, ...defaultPolicyParams("UTC") },
      writerId: "w-1",
      captureEpochStartedAt: NOW - 86_400 * 30,
      readMeta: async () => null,
      firstRun: true,
      lookbackDays: LC_LOOKBACK_DAYS,
      maxPages: LC_MAX_PAGES,
    });
    expect(r).toMatchObject({ kind: "ran", stopReason: "pageLimit", archived: LC_MAX_PAGES * LC_PAGE_SIZE });
    expect(requests).toBe(1 + LC_MAX_PAGES * (1 + 2 * LC_PAGE_SIZE));
    expect(CAPTURE_MAX_REQUESTS).toBeGreaterThanOrEqual(requests);
  }, 120_000);

  it("只有 capture 不是 alarmOnly", () => {
    expect(LC_JOBS.map((j) => [j.name, j.alarmOnly])).toEqual([
      ["capture", false], ["tags", true], ["catalog", true], ["history", true],
    ]);
  });
});

describe("capture：非 startup、过了间隔闸、非 legacy、开关开", () => {
  it("alarm / panel / online / 交题 / retry / connect 都采；startup 不采", () => {
    for (const reason of ["alarm", "panel", "online", "lcSubmissionObserved", "retry", "connect"]) {
      expect([reason, can("capture", { reason })]).toEqual([reason, true]);
    }
    expect(can("capture", { reason: "startup" })).toBe(false);
  });
  it("没过闸 / 旧格式 / 开关关着 → 不采；登出照样跑（它自己问登录态）", () => {
    expect(can("capture", { capture: false })).toBe(false);
    expect(can("capture", { legacy: true })).toBe(false);
    expect(can("capture", { enabled: false })).toBe(false);
    expect(can("capture", { loginState: "signedOut" })).toBe(true);
    expect(can("capture", { loginState: null })).toBe(true);
  });
});

describe("tags：alarm、过了闸、非 legacy、开、没登出", () => {
  it("只在 alarm", () => {
    expect(can("tags")).toBe(true);
    for (const reason of ["panel", "online", "startup", "lcSubmissionObserved", "retry", "connect"]) {
      expect([reason, can("tags", { reason })]).toEqual([reason, false]);
    }
  });
  it("没过闸 / 旧格式 / 开关关着 / 登出 → 不问；登录态未知（null）、故障照问", () => {
    expect(can("tags", { capture: false })).toBe(false);
    expect(can("tags", { legacy: true })).toBe(false);
    expect(can("tags", { enabled: false })).toBe(false);
    expect(can("tags", { loginState: "signedOut" })).toBe(false);
    expect(can("tags", { loginState: null })).toBe(true);
    expect(can("tags", { loginState: "failure" })).toBe(true);
  });
});

// 今天的闸不看 legacy、不看登录态（tickBody：alarm && capture && lcOn）——照录，场景 4 锁着
describe("catalog：alarm、过了闸、开（不看 legacy、不看登录态）", () => {
  it("只在 alarm", () => {
    expect(can("catalog")).toBe(true);
    for (const reason of ["panel", "online", "startup", "lcSubmissionObserved", "retry", "connect"]) {
      expect([reason, can("catalog", { reason })]).toEqual([reason, false]);
    }
  });
  it("没过闸 / 开关关着 → 不拉；旧格式、登出照拉", () => {
    expect(can("catalog", { capture: false })).toBe(false);
    expect(can("catalog", { enabled: false })).toBe(false);
    expect(can("catalog", { legacy: true })).toBe(true);
    expect(can("catalog", { loginState: "signedOut" })).toBe(true);
  });
});

describe("history：alarm、过了闸、非 legacy、开、这一轮标签 0 请求、登录 ok", () => {
  // 原 tags.test.ts 的「这一轮问过 LeetCode 标签就不做回溯；只在定时心跳里做」，同样几条
  it("这一轮问过 LeetCode 标签就不做回溯；只在定时心跳里做", () => {
    expect(can("history")).toBe(true);
    expect(can("history", { earlier: { tags: { requests: 1 } } })).toBe(false);
    expect(can("history", { earlier: { tags: { requests: 40 } } })).toBe(false);
    expect(can("history", { reason: "panel" })).toBe(false);
    expect(can("history", { capture: false })).toBe(false);
    expect(can("history", { loginState: "signedOut" })).toBe(false);
  });
  it("标签没跑 / 跑了 0 请求 → 照翻；旧格式、开关关、登录态不是 ok → 不翻", () => {
    expect(can("history", { earlier: { tags: { requests: 0 } } })).toBe(true);
    expect(can("history", { earlier: { capture: { requests: 9 } } })).toBe(true);
    expect(can("history", { legacy: true })).toBe(false);
    expect(can("history", { enabled: false })).toBe(false);
    expect(can("history", { loginState: null })).toBe(false);
    expect(can("history", { loginState: "failure" })).toBe(false);
  });
  it("别的触发都不翻", () => {
    for (const reason of ["online", "startup", "lcSubmissionObserved", "retry", "connect"]) {
      expect([reason, can("history", { reason })]).toEqual([reason, false]);
    }
  });
});

describe("tags 报的 requests = 真发出去的请求数（host.fetch 数的）", () => {
  // 拆分前报的是 backfillLcTags 返回的 asked：问完 LeetCode、本机落盘（intake / putLibrary）抛了的话
  // asked 停在 0，同一轮回溯照翻 —— 刚问过 LeetCode 又接着翻 5 页。改成数 fetch，这条路径只少不多
  const card = {
    kind: "leetcode",
    lc: { problemId: 1, slug: "two-sum" },
    cardId: "p-1",
    path: "problems/1-two-sum/meta.json",
    blobSha: "a",
    title: "Two Sum",
    attrs: {},
    tags: [],
    createdAt: null,
    updatedAt: null,
    lastCompletedAt: 100,
  } as unknown as LibraryEntry;
  const tagsBody = { data: { question: { title: "Two Sum", companyTags: [], topicTags: [], difficulty: "Easy" } } };
  const host = (intake: SourceHost["intake"]) => {
    const fetches: unknown[] = [];
    const h: SourceHost = {
      now: () => 1000,
      sleep: async () => {},
      kv: { get: async () => null, put: async () => {} },
      coreKv: { get: async () => null },
      library: async () => [card],
      putLibrary: async () => {},
      readMeta: async () => null,
      intake,
      submissions: { knownIds: async () => new Set() },
      fetch: (async (input: unknown) => {
        fetches.push(input);
        return new Response(JSON.stringify(tagsBody));
      }) as typeof fetch,
    };
    return { h, fetches };
  };

  it("问过 LeetCode 之后本机写失败：requests 仍是 1，同一轮不再翻历史", async () => {
    const { h, fetches } = host(async () => {
      throw new Error("IDB 写失败");
    });
    const out = await byName("tags").run(h, ok);
    expect(fetches).toHaveLength(1);
    expect(out.requests).toBe(1);
    expect(can("history", { earlier: { tags: out } })).toBe(false);
  });

  it("正常路径：一题一个请求，和原来的 asked 一样", async () => {
    const { h, fetches } = host(async () => ({ opId: "op-1", completions: 0, unclassified: 0 }));
    const out = await byName("tags").run(h, ok);
    expect(fetches).toHaveLength(1);
    expect(out.requests).toBe(1);
  });
});
