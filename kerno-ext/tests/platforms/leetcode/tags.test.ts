import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  COMPANY_BATCH,
  MAX_FAILURES,
  backfillLcTags as tagsRun,
  lcTagsDone as doneOf,
  markLcTagsDone as markDone,
  pendingLcTags,
} from "../../../src/platforms/leetcode/tags.js";
import { LC_KV } from "../../../src/platforms/leetcode/keys.js";
import { lcHost } from "../../../src/background/sourceHost.js";
import { BudgetExceeded } from "../../../src/platforms/host.js";
import type { QuestionTags } from "../../../src/platforms/leetcode/lcClient.js";
import { allLibrary, getKv, openDb, putLibrary, type KernoDb, type LibraryEntry } from "../../../src/store/db.js";
import type { CompanyUpdate } from "../../../src/domain/types.js";
import { cardIdFor } from "../../../src/domain/paths.js";

let db: KernoDb;
let n = 0;
beforeEach(async () => {
  db = await openDb(`kerno-companies-${n++}`);
});

const entry = (problemId: number, companies: string[] | null): LibraryEntry => ({
  kind: "leetcode",
  lc: { problemId, slug: `p${problemId}` },
  cardId: cardIdFor(problemId, `p${problemId}`),
  path: `problems/${problemId}-p/meta.json`,
  blobSha: "a",
  title: `题 ${problemId}`,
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
    timezone: "UTC",
    policyVersion: "pol-x",
    projectionVersion: 1,
  },
});

const tagsOf = (slug: string) => ({ companies: [`C-${slug}`], topics: [`T-${slug}`], difficulty: "Medium" });

/** 搬家前 backfillLcTags 吃的那一包；现在拆成 host + deps。测试里包一层，断言一个字不改 */
interface OldDeps {
  db: KernoDb;
  questionTags: (slug: string) => Promise<QuestionTags>;
  writerId: string;
  now: () => number;
  newId: (prefix: string) => string;
  limit: number;
  /** 不给 = 不停 */
  sleep?: (ms: number) => Promise<void>;
}
const backfillLcTags = (d: OldDeps) =>
  tagsRun(lcHost(d.db, { now: d.now, newId: d.newId, writerId: d.writerId, sleep: d.sleep ?? (async () => {}) }), {
    questionTags: d.questionTags,
    limit: d.limit,
  });
const lcTagsDone = (d: KernoDb) => doneOf(lcHost(d));
const markLcTagsDone = (d: KernoDb, ids: string[]) => markDone(lcHost(d), ids);

const deps = (over: Partial<OldDeps> = {}) => ({
  db,
  questionTags: vi.fn(async (slug: string) => tagsOf(slug)),
  writerId: "w-1",
  now: () => 1000,
  newId: (p: string) => `${p}-1`,
  limit: COMPANY_BATCH,
  ...over,
});

const updatesIn = async (i = 0): Promise<CompanyUpdate[] | undefined> => {
  const e = (await db.getAll("outbox"))[i];
  return (e?.ops as { kind: string; updates?: CompanyUpdate[] }[] | undefined)?.find(
    (o) => o.kind === "companies",
  )?.updates;
};

describe("pendingLcTags", () => {
  it("只挑没问过的（不在 done 里），按题号升序 —— 不看 companies / techniques 的值", () => {
    const done = new Set([cardIdFor(2, "p2")]);
    const picked = pendingLcTags([entry(3, ["X"]), entry(1, []), entry(2, null)], done, 10);
    expect(picked.map((e) => e.lc.problemId)).toEqual([1, 3]);
  });

  it("笔记 / 网页卡片（没有题号）不问", () => {
    expect(pendingLcTags([{ ...entry(1, null), kind: "note", lc: undefined }], new Set(), 10)).toEqual([]);
  });

  it("一次最多 limit 条", () => {
    const all = Array.from({ length: 605 }, (_, i) => entry(i + 1, ["G"]));
    expect(pendingLcTags(all, new Set(), 40)).toHaveLength(40);
  });
});

describe("backfillLcTags", () => {
  it("问到的写进一条 outbox：题型 + 公司 + 难度，一个 companies op", async () => {
    await putLibrary(db, [entry(1, null), entry(2, ["Old"])]);
    const r = await backfillLcTags(deps());
    expect(r).toEqual({ asked: 2, failed: 0, remaining: 0 });
    expect(await updatesIn()).toEqual([
      { cardId: "lc-0001-p1", problemId: 1, slug: "p1", companies: ["C-p1"], techniques: ["T-p1"], difficulty: "Medium" },
      { cardId: "lc-0002-p2", problemId: 2, slug: "p2", companies: ["C-p2"], techniques: ["T-p2"], difficulty: "Medium" },
    ]);
  });

  it("本地索引当场写回；LeetCode 回 [] 公司时本地也不抹掉", async () => {
    await putLibrary(db, [entry(1, ["Meta"])]);
    await backfillLcTags(deps({ questionTags: vi.fn(async () => ({ companies: [], topics: ["Array"], difficulty: null })) }));
    const [e] = await allLibrary(db);
    expect(e!.attrs).toEqual({ 公司: ["Meta"], 题型: ["Array"], 难度: ["Easy"] });
  });

  it("LeetCode 没有题型的题也算问过 —— 下一轮不再问", async () => {
    await putLibrary(db, [entry(1, [])]);
    const d = deps({ questionTags: vi.fn(async () => ({ companies: [], topics: [], difficulty: "Easy" })) });
    await backfillLcTags(d);
    expect(await backfillLcTags(d)).toEqual({ asked: 0, failed: 0, remaining: 0 });
    expect(d.questionTags).toHaveBeenCalledTimes(1);
  });

  it("某一道问失败：不进 done，其余照常写", async () => {
    await putLibrary(db, [entry(1, null), entry(2, null)]);
    const questionTags = vi.fn(async (slug: string) => {
      if (slug === "p1") throw new Error("LC HTTP 500");
      return tagsOf(slug);
    });
    const r = await backfillLcTags(deps({ questionTags }));
    expect(r).toEqual({ asked: 2, failed: 1, remaining: 1 });
    expect((await updatesIn())?.map((u) => u.problemId)).toEqual([2]);
    expect([...(await lcTagsDone(db))]).toEqual(["lc-0002-p2"]);
  });

  it("都问过了就什么都不做 —— 不发请求、不推空 commit", async () => {
    await putLibrary(db, [entry(1, ["Google"])]);
    await markLcTagsDone(db, ["lc-0001-p1"]);
    const d = deps();
    expect(await backfillLcTags(d)).toEqual({ asked: 0, failed: 0, remaining: 0 });
    expect(d.questionTags).not.toHaveBeenCalled();
    expect(await db.getAll("outbox")).toEqual([]);
  });

  it("题库是空的时候不炸、不写", async () => {
    expect(await backfillLcTags(deps())).toEqual({ asked: 0, failed: 0, remaining: 0 });
    expect(await db.getAll("outbox")).toEqual([]);
  });
});

describe("问失败的题：24 小时内不再问，满 3 次就放弃", () => {
  it("第二轮不再问它；过了 24 小时再问；第 3 次失败后记成问过，再也不问", async () => {
    await putLibrary(db, [entry(1, null)]);
    let t = 1000;
    const questionTags = vi.fn(async (_: string): Promise<ReturnType<typeof tagsOf>> => { throw new Error("LC 查不到"); });
    const run = () => backfillLcTags({ db, questionTags, writerId: "w", now: () => t, newId: (p) => `${p}-${t}`, limit: 40 });
    expect((await run()).asked).toBe(1);
    expect((await run()).asked).toBe(0);
    for (let i = 1; i < MAX_FAILURES; i++) {
      t += 86_400;
      expect((await run()).asked).toBe(1);
    }
    expect(questionTags).toHaveBeenCalledTimes(MAX_FAILURES);
    t += 86_400 * 30;
    expect(await run()).toEqual({ asked: 0, failed: 0, remaining: 0 });
    expect(questionTags).toHaveBeenCalledTimes(MAX_FAILURES);
    expect(await getKv(db, LC_KV.topicsDone)).toEqual(["lc-0001-p1"]);
    expect(await db.getAll("outbox")).toEqual([]);
  });
});

// 记忆 never-risk-rate-limits：请求预算写成测试
describe("请求预算", () => {
  it("605 张卡：每次心跳 ≤ 20 个 LeetCode 请求、≤ 1 条 outbox（= 1 个 commit），⌈605/20⌉ = 31 次填完，每张只问一次", async () => {
    await putLibrary(db, Array.from({ length: 605 }, (_, i) => entry(i + 1, ["G"])));
    const asked = new Map<string, number>();
    const questionTags = vi.fn(async (slug: string) => {
      asked.set(slug, (asked.get(slug) ?? 0) + 1);
      return tagsOf(slug);
    });
    let ticks = 0;
    let ids = 0;
    const newId = (p: string) => `${p}-${ids++}`;
    for (;;) {
      const before = questionTags.mock.calls.length;
      const outboxBefore = (await db.getAll("outbox")).length;
      const r = await backfillLcTags(deps({ questionTags, newId }));
      const perTick = questionTags.mock.calls.length - before;
      expect(perTick).toBeLessThanOrEqual(COMPANY_BATCH);
      expect((await db.getAll("outbox")).length - outboxBefore).toBeLessThanOrEqual(1);
      if (r.asked === 0) break;
      ticks += 1;
      expect(ticks).toBeLessThanOrEqual(31);
    }
    expect(ticks).toBe(Math.ceil(605 / 20));
    expect(questionTags).toHaveBeenCalledTimes(605);
    expect(asked.size).toBe(605);
    expect([...asked.values()].every((n) => n === 1)).toBe(true);
    expect(await db.getAll("outbox")).toHaveLength(31);
    // 填完之后的心跳：零请求
    for (let i = 0; i < 5; i++) await backfillLcTags(deps({ questionTags, newId }));
    expect(questionTags).toHaveBeenCalledTimes(605);
  });

  it("采集时新建卡问过的，回填不再问（markLcTagsDone）", async () => {
    await putLibrary(db, [entry(1, null)]);
    await markLcTagsDone(db, ["lc-0001-p1"]);
    const d = deps();
    await backfillLcTags(d);
    expect(d.questionTags).not.toHaveBeenCalled();
  });

  // 「这一轮问过 LeetCode 标签就不做回溯」那条闸搬去了 tests/platforms/leetcode/jobs.test.ts（history job 的 allowed）

  it("超了请求预算（BudgetExceeded）：不当成「没问到」记失败；停下，问到的照样落盘，再抛给调度器", async () => {
    await putLibrary(db, [entry(1, ["G"]), entry(2, ["G"]), entry(3, ["G"])]);
    let n = 0;
    const questionTags = vi.fn(async (slug: string) => {
      if (++n === 3) throw new BudgetExceeded("leetcode.tags", 2);
      return tagsOf(slug);
    });
    await expect(backfillLcTags(deps({ questionTags }))).rejects.toBeInstanceOf(BudgetExceeded);
    expect(questionTags).toHaveBeenCalledTimes(3);
    expect(await getKv(db, LC_KV.companyFailedAt)).toBeNull();
    expect(await getKv(db, LC_KV.topicsFailCount)).toBeNull();
    expect([...(await lcTagsDone(db))].sort()).toEqual([cardIdFor(1, "p1"), cardIdFor(2, "p2")]);
    expect(await db.getAll("outbox")).toHaveLength(1);
  });

  it("同一次心跳里两个请求之间停 1.5 秒（第一个之前不停）", async () => {
    await putLibrary(db, [entry(1, ["G"]), entry(2, ["G"]), entry(3, ["G"])]);
    const log: string[] = [];
    await backfillLcTags(deps({
      questionTags: vi.fn(async (slug: string) => { log.push("q"); return tagsOf(slug); }),
      sleep: async (ms: number) => void log.push(`sleep(${ms})`),
    }));
    expect(log).toEqual(["q", "sleep(1500)", "q", "sleep(1500)", "q"]);
  });
});
