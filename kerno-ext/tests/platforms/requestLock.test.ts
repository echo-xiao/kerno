// tests/platforms/requestLock.test.ts
//
// 发给 LeetCode 的请求（和读 meta 的 GitHub 请求）按顺序记下来，存成快照。
// 重构（阶段 5 第 1 步）期间这份快照**只许原样通过，不许 -u 更新**：
// 它变了，就是重构改了请求数或请求顺序（记忆 never-risk-rate-limits）。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCapture } from "./leetcode/runCaptureDb.js";
import { backfillTick, setBackfillTarget } from "../../src/platforms/leetcode/history.js";
import { backfillLcTags } from "../../src/platforms/leetcode/tags.js";
import { lcHost } from "../../src/background/sourceHost.js";
import { openDb, putLibrary, setKv, type KernoDb, type LibraryEntry } from "../../src/store/db.js";
import { defaultPolicyParams } from "../../src/practice/policy.js";
import type { LcClient } from "../../src/platforms/leetcode/lcClient.js";
import type { RawSubmission } from "../../src/platforms/leetcode/cursor.js";
import type { CardMeta } from "../../src/domain/types.js";
import { cardIdFor, cardMetaPath } from "../../src/domain/paths.js";
import { encodeMeta } from "../../src/domain/metaCodec.js";
import { entryFrom } from "../../src/background/library.js";
import { startBackground, stopBackground, type TickHarness } from "./tickHarness.js";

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
    await setKv(db, "lc:slugMap", { p7: 7 });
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
    await setKv(db, "lc:slugMap", { p7: 7 });
    await setBackfillTarget(lcHost(db), "all", NOW);
    const { lc, log } = recorder([[sub("301", "p301", "Accepted", NOW - 100), sub("302", "p7", "Accepted", NOW - 200)]]);
    // 任务 4：吃 SourceHost + deps（db / now / newId / writerId / sleep 进 host）；任务 5：seedMeta 不再注入
    await backfillTick(
      lcHost(db, { now: () => NOW, newId: (p) => `${p}-x`, writerId: "w", sleep: async (ms) => void log.push(`sleep(${ms})`) }),
      { lc },
    );
    expect(log).toMatchSnapshot();
  });

  it("补公司：只问 companies 为 null 的，按题号升序", async () => {
    await putLibrary(db, [entry(9, null), entry(3, []), entry(5, null)]);
    const log: string[] = [];
    // 任务 4：吃 SourceHost + deps。原来没给 sleep = 不停，这里给个不停的 host
    await backfillLcTags(lcHost(db, { now: () => NOW, newId: (p) => `${p}-x`, writerId: "w", sleep: async () => {} }), {
      questionTags: async (slug) => {
        log.push(`lc.questionTags(${slug})`);
        return { companies: ["Google"], topics: ["Array"], difficulty: "Easy" };
      },
      limit: 40,
    });
    expect(log).toMatchSnapshot();
  });
});

// ---------------------------------------------------------------------------
// 整轮 tick（spec 2026-12-03 adapters-pipeline §9）：真的 background/index.ts，
// 从触发（alarm / 面板 / 内容脚本）一路到 flush。请求在 fetch 这一层记（tickHarness），
// 所以子项目 2 把 tickBody 换成「来源 job」之后，这些快照必须**原样**通过 ——
// 只有「请求更少」的变化允许改快照（Task 6 的 429 那一条：8a / 8b），而且要在报告里逐条说明。

/** 一张 LeetCode 卡：meta.json 进假仓库，library 条目由同一份 JSON 解出来（和题库同步一样） */
function lcCard(problemId: number, slug: string, opts: { difficulty?: boolean } = {}) {
  const m = meta(problemId, slug, ["Meta"]);
  m.cardId = cardIdFor(problemId, slug);
  if (opts.difficulty === false) m.attrs = { 公司: ["Meta"] };
  const raw = JSON.stringify(encodeMeta(m));
  const path = cardMetaPath(m.cardId);
  return { path, raw, entry: entryFrom(path, `sha-${problemId}`, raw)! };
}

/** 提交历史（新的在前）：3 条新提交、3 条已采过的、130 条更早的（回溯翻的就是它们） */
function history(): { submissions: RawSubmission[]; details: Record<string, { problemId: number; slug: string }> } {
  const submissions: RawSubmission[] = [
    sub("905", "p7", "Accepted", NOW - 60), // 见过的 slug：不问详情
    sub("904", "new-prob", "Accepted", NOW - 120), // 没见过的 AC：问详情 + 问标签
    sub("903", "two-sum", "Wrong Answer", NOW - 180),
    sub("902", "p7", "Accepted", NOW - 86_400), // 902–900 本机已有
    sub("901", "two-sum", "Accepted", NOW - 86_400 - 60),
    sub("900", "p7", "Wrong Answer", NOW - 86_400 - 120),
  ];
  const details: Record<string, { problemId: number; slug: string }> = { "904": { problemId: 42, slug: "new-prob" } };
  for (let i = 0; i < 130; i++) {
    const id = String(800 - i);
    const ts = NOW - 86_400 * 2 - i * 3_600;
    // 每 25 条一道没见过的 AC（回溯要为它问详情）；其余都是见过的题
    if (i % 25 === 10) {
      submissions.push(sub(id, `old-${i}`, "Accepted", ts));
      details[id] = { problemId: 500 + i, slug: `old-${i}` };
    } else {
      submissions.push(sub(id, i % 2 ? "p7" : "two-sum", i % 3 ? "Accepted" : "Wrong Answer", ts));
    }
  }
  // 首轮 slugMap 是空的：见过的题也要问一次详情。LeetCode 对任何一条都答得上来
  const known: Record<string, number> = { p7: 7, "two-sum": 1 };
  for (const s of submissions) details[s.id] ??= { problemId: known[s.titleSlug]!, slug: s.titleSlug };
  return { submissions, details };
}

interface World {
  firstRun?: boolean;
  /** 标签回填有活（lcTopicsDone 为空）；默认没活 */
  tagsPending?: boolean;
  /** 回溯在途；默认 idle */
  backfillRunning?: boolean;
  /** 有一张卡缺难度、本机没有题目清单 → 难度清单该拉了 */
  needsCatalog?: boolean;
  lcOff?: boolean;
  login?: "signedIn" | "signedOut";
  failWith?: (label: string) => number | null;
  /**
   * 缺难度的那张卡（p7）早就问过标签、记进了 lcTopicsDone（标签回填那时还不带难度），
   * 别的卡标签仍有活。没有它的话，标签回填顺手把 p7 的难度补上，难度清单就没活了 ——
   * 标签和清单在同一轮里都有活，只有这种状态（场景 2）。
   */
  catalogCardTagsDone?: boolean;
  /** 还没连上（没有 policy）：给 fire("connect") 用 */
  notConnected?: boolean;
}

/** LeetCode 的三件后台活（标签、回溯、难度清单）全都有活：哪个触发多打了 LeetCode 都看得见 */
const LC_WORK = { tagsPending: true, backfillRunning: true, needsCatalog: true } as const;

async function world(w: World): Promise<TickHarness> {
  const cards = [lcCard(1, "two-sum"), lcCard(7, "p7", { difficulty: !w.needsCatalog })];
  const h = history();
  return startBackground({
    lc: { login: w.login ?? "signedIn", ...h, failWith: w.failWith },
    repo: Object.fromEntries(cards.map((c) => [c.path, c.raw])),
    seed: async (d, head) => {
      if (!w.notConnected) await setKv(d, "policy", POLICY);
      await setKv(d, "captureEpochStartedAt", NOW - 86_400 * 30);
      await setKv(d, "syncedHead", head);
      await putLibrary(d, cards.map((c) => c.entry));
      if (w.lcOff) await setKv(d, "lc:enabled", false);
      if (!w.tagsPending) await setKv(d, "lc:topicsDone", cards.map((c) => c.entry.cardId));
      else if (w.catalogCardTagsDone) await setKv(d, "lc:topicsDone", [cards[1]!.entry.cardId]);
      if (w.backfillRunning) {
        // 在途回溯：已经翻过第一页（offset 20），字段和 platforms/leetcode/backfill.ts 的 BackfillState 一致
        await setKv(d, "lc:historyBackfill", {
          target: "all",
          cutoff: null,
          offset: 20,
          oldestSeen: NOW - 86_400 * 2,
          archived: 14,
          status: "running",
          pausedUntil: null,
          backoff: 3600,
          lastError: null,
        });
      }
      if (!w.firstRun) {
        await setKv(d, "lc:firstRunDone", true);
        await setKv(d, "lc:loginState", "ok");
        await setKv(d, "lc:slugMap", { "two-sum": 1, p7: 7 });
        for (const s of h.submissions.slice(3, 6)) {
          await d.put("submissions", {
            submissionId: s.id,
            problemId: s.titleSlug === "p7" ? 7 : 1,
            slug: s.titleSlug,
            lang: s.lang,
            status: s.statusDisplay,
            accepted: s.statusDisplay === "Accepted",
            submittedAt: Number(s.timestamp),
            capturedAt: Number(s.timestamp),
          });
        }
      }
    },
  });
}

describe("整轮 tick 的请求序列（LeetCode + GitHub，重构期间不许变）", () => {
  afterEach(() => stopBackground());

  it("1. 首轮采集（firstRunDone 不在）：只回看 3 天，然后推一次", async () => {
    const t = await world({ firstRun: true });
    expect(await t.fire("alarm")).not.toHaveProperty("error");
    expect(t.log).toMatchSnapshot();
  });

  it("2. alarm 轮、标签有活：问标签，不翻历史", async () => {
    // 标签和难度清单在同一轮里都有活（catalogCardTagsDone）：标签问过就不翻历史，清单照拉
    const t = await world({ tagsPending: true, backfillRunning: true, needsCatalog: true, catalogCardTagsDone: true });
    expect(await t.fire("alarm")).not.toHaveProperty("error");
    expect(t.log).toMatchSnapshot();
    const lc = t.log.filter((l) => l.startsWith("lc."));
    expect(lc.some((l) => l.startsWith("lc.questionTags"))).toBe(true);
    expect(lc).toContain("lc.catalog()");
    expect(lc.filter((l) => l.startsWith("lc.submissionList"))).toEqual(["lc.submissionList(0)"]);
  });

  it("3. alarm 轮、标签没活、登录 ok、回溯在途：拉难度清单，翻 5 页", async () => {
    const t = await world({ backfillRunning: true, needsCatalog: true });
    expect(await t.fire("alarm")).not.toHaveProperty("error");
    expect(t.log).toMatchSnapshot();
  });

  // 难度清单的闸今天不看登录态（tickBody：alarm && capture && lcOn），登出照样拉那 1 个 GET —— 照录
  it("4. 登出：不问标签、不翻历史（难度清单照拉）", async () => {
    const t = await world({ login: "signedOut", tagsPending: true, backfillRunning: true, needsCatalog: true });
    expect(await t.fire("alarm")).not.toHaveProperty("error");
    expect(t.log).toMatchSnapshot();
    expect(t.log.filter((l) => l.startsWith("lc."))).toEqual(["lc.userStatus()", "lc.catalog()"]);
  });

  it("5. LeetCode 开关关着：零 LeetCode 请求", async () => {
    const t = await world({ lcOff: true, tagsPending: true, backfillRunning: true, needsCatalog: true });
    expect(await t.fire("alarm")).not.toHaveProperty("error");
    expect(t.log).toMatchSnapshot();
    expect(t.log.filter((l) => l.startsWith("lc."))).toEqual([]);
  });

  // 6、7 和下面的 9–13 都把 LeetCode 三件后台活全开着（LC_WORK）：空世界里
  // 「面板也去问标签 / 翻历史 / 拉清单」这种改动根本发不出请求，快照拦不住。
  it("6. 面板 60 秒内第二次：第二轮不采集", async () => {
    const t = await world(LC_WORK);
    await t.fire("panel");
    t.log.push("--- 10 秒后再开面板 ---");
    t.advance(10);
    await t.fire("panel");
    expect(t.log).toMatchSnapshot();
    const second = t.log.slice(t.log.indexOf("--- 10 秒后再开面板 ---"));
    expect(second.filter((l) => l.startsWith("lc."))).toEqual([]);
  });

  it("7. lcSubmissionObserved 绕过 60 秒", async () => {
    const t = await world(LC_WORK);
    await t.fire("panel");
    t.log.push("--- 10 秒后交了一道题 ---");
    t.advance(10);
    expect(await t.fire("lcSubmissionObserved")).not.toHaveProperty("error");
    expect(t.log).toMatchSnapshot();
  });

  // 采集抛错（spec §6「唯一的行为变化」，Task 6）：只停 LeetCode —— 它这一轮剩下的活（标签、清单、回溯）都不跑，
  // 核心（ensureRound / ensureTodayPlan）和 flush 照跑，跑完 tickBody 再把错抛出去（router 照旧回 {error}）。Task 6 之前整轮抛出、连推都不推：
  // 快照因此只多出 flush 那几条 GitHub 请求（本来下一轮也要推），LeetCode 请求一条不多，停在 list(0)。
  it("8a. 采集时 submissionList 回 429（交题触发）：只停 LeetCode，核心和 flush 照跑", async () => {
    const t = await world({ failWith: (l) => (l.startsWith("lc.submissionList") ? 429 : null) });
    const r = await t.fire("lcSubmissionObserved");
    // 错照旧回给面板（main.bgError 那句）：flush 先跑完，tickBody 最后再抛（界面显示不变）
    expect(r).toEqual({ error: "Error: LC HTTP 429" });
    expect(t.log).toMatchSnapshot();
    expect(t.log.filter((l) => l.startsWith("lc."))).toEqual(["lc.userStatus()", "lc.submissionList(0)"]);
  });

  // 点「重试」时采集 429：面板要拿到 {error}（不然按钮点下去像没反应），推照样推了。只断言、不加快照
  it("8c. 重试时 submissionList 回 429：回应带 error，flush 的请求照发", async () => {
    const t = await world({ failWith: (l) => (l.startsWith("lc.submissionList") ? 429 : null) });
    const r = await t.fire("retry");
    expect(r).toEqual({ error: "Error: LC HTTP 429" });
    expect(t.log.filter((l) => l.startsWith("lc."))).toEqual(["lc.userStatus()", "lc.submissionList(0)"]);
    const after = t.log.slice(t.log.indexOf("lc.submissionList(0)"));
    expect(after).toContain("gh.POST /git/commits");
    expect(after).toContain("gh.PATCH /git/refs/heads/main");
  });

  it("8b. 采集时 submissionList 回 429（alarm，标签 / 回溯 / 清单都有活）：同轮不再打 LeetCode，核心和 flush 照跑", async () => {
    const t = await world({
      backfillRunning: true,
      tagsPending: true,
      needsCatalog: true,
      failWith: (l) => (l.startsWith("lc.submissionList") ? 429 : null),
    });
    const r = await t.fire("alarm");
    expect(r).toEqual({ error: "Error: LC HTTP 429" });
    expect(t.log).toMatchSnapshot();
    expect(t.log.filter((l) => l.startsWith("lc."))).toEqual(["lc.userStatus()", "lc.submissionList(0)"]);
  });

  // 浏览器启动：tickBody 对 startup 不采集；标签 / 回溯 / 清单只在 alarm —— 零 LeetCode 请求
  it("9. startup：后台活都有，也不打 LeetCode", async () => {
    const t = await world(LC_WORK);
    expect(await t.fire("startup")).not.toHaveProperty("error");
    expect(t.log).toMatchSnapshot();
  });

  it("10. online：只采集（新题顺带问它的标签），不做标签回填、不翻历史、不拉清单", async () => {
    const t = await world(LC_WORK);
    expect(await t.fire("online")).not.toHaveProperty("error");
    expect(t.log).toMatchSnapshot();
  });

  it("11. alarm 之后 10 秒又一次 alarm：第二轮不打 LeetCode", async () => {
    const t = await world(LC_WORK);
    await t.fire("alarm");
    t.log.push("--- 10 秒后又一次 alarm ---");
    t.advance(10);
    expect(await t.fire("alarm")).not.toHaveProperty("error");
    expect(t.log).toMatchSnapshot();
    const second = t.log.slice(t.log.indexOf("--- 10 秒后又一次 alarm ---"));
    expect(second.filter((l) => l.startsWith("lc."))).toEqual([]);
  });

  // 11 的第一轮 alarm 把标签问完了，第二轮的标签就没活可干。这里让第一轮是 startup
  // （占掉 60 秒闸、但不问标签），10 秒后的 alarm 面对的仍是满满的标签活：60 秒闸必须挡住它。
  it("12. startup 之后 10 秒 alarm（标签还有活）：60 秒闸挡住，第二轮不打 LeetCode", async () => {
    const t = await world(LC_WORK);
    await t.fire("startup");
    t.log.push("--- 10 秒后 alarm ---");
    t.advance(10);
    expect(await t.fire("alarm")).not.toHaveProperty("error");
    expect(t.log).toMatchSnapshot();
    const second = t.log.slice(t.log.indexOf("--- 10 秒后 alarm ---"));
    expect(second.filter((l) => l.startsWith("lc."))).toEqual([]);
  });

  // 连上仓库：前置检查 → 推 connect 那条 → tick("connect")（绕过 60 秒闸，只采集）
  it("13. connect：前置检查、推 outbox、采集（新题顺带问它的标签）；不做标签回填、不翻历史、不拉清单", async () => {
    const t = await world({ ...LC_WORK, notConnected: true });
    const r = (await t.fire("connect")) as { error?: unknown };
    expect(r.error).toBeUndefined();
    expect(t.log).toMatchSnapshot();
  });
});
