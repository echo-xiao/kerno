import { describe, expect, it } from "vitest";
import { dailyCapOf, panelState, type StateEnv } from "../../src/background/state.js";
import { openDb, putLibrary, setKv, type LibraryEntry } from "../../src/store/db.js";

// 这个文件存在本身就是 Task 7 的产物：2B-2 时 state() 还在 index.ts 里，
// 而 index.ts 模块级就调 chrome.runtime.onInstalled，import 它直接崩。
const env: StateEnv = {
  now: () => 1_764_500_000,
  fallbackTimezone: "America/Los_Angeles",
  currentProblem: async () => null,
  // 不在题目页时它根本不会被调到；给一个「还没写题解」的空壳就够了
  loadRecap: async (problemId: number, slug: string) => ({
    problemId,
    slug,
    recap: null,
    recapSha: null,
    readAt: 1_764_500_000,
  }),
};

const fresh = () => openDb(`kerno-state-${Math.random()}`);

const entry = (problemId: number): LibraryEntry => ({
  problemId,
  path: `problems/${problemId}-x/meta.json`,
  blobSha: "a",
  slug: `p${problemId}`,
  title: `题 ${problemId}`,
  difficulty: "Easy",
  techniques: null,
  companies: null,
  lastAcceptedAt: 100,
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

describe("面板状态", () => {
  it("没授权时是 needsAuth，不崩", async () => {
    const s = await panelState(await fresh(), env);
    expect(s.connection.kind).toBe("needsAuth");
  });

  it("题库为空时队列是 libraryEmpty —— 和「今天没事做」分开说", async () => {
    const s = await panelState(await fresh(), env);
    expect(s.queue.kind).toBe("libraryEmpty");
  });

  it("有题库但没有今天的计划时是 notPlanned，不拿旧计划冒充（§7）", async () => {
    const db = await fresh();
    await putLibrary(db, [entry(1)]);
    const s = await panelState(db, env);
    expect(s.queue.kind).toBe("notPlanned");
  });

  it("policy 没有时区时用 env 的兜底时区，不读本机环境", async () => {
    const s = await panelState(await fresh(), env);
    expect(s.policy.timezone).toBe("America/Los_Angeles");
  });

  it("当前题由 env 给 —— state.ts 里不碰 chrome.tabs", async () => {
    const s = await panelState(await fresh(), {
      ...env,
      currentProblem: async () => ({ problemId: 42, slug: "x", title: "X" }),
    });
    expect(s.currentProblem?.problemId).toBe(42);
    expect(s.tab).toBe("problem");
  });

  it("每日上限缺省 20（产品初值，§5.1）", async () => {
    const db = await fresh();
    expect(await dailyCapOf(db)).toBe(20);
    await setKv(db, "dailyCap", 7);
    expect(await dailyCapOf(db)).toBe(7);
  });
});

describe("状态里带范围（数据流 §4.3：面板不自己算）", () => {
  it("空库时匹配 0 题，且各维都带「为什么没得选」", async () => {
    const s = await panelState(await fresh(), env);
    expect(s.scope.matched).toBe(0);
    expect(s.scope.options.lists.reason).toContain("lists/");
    expect(s.scope.options.companies.reason).toContain("公司数据");
  });

  it("范围存在 kv 里，读出来就是它", async () => {
    const db = await fresh();
    await putLibrary(db, [entry(1), { ...entry(2), techniques: ["二叉树"] }]);
    await setKv(db, "scope", {
      companies: [],
      techniques: ["二叉树"],
      lists: [],
      time: { kind: "all" },
    });
    const s = await panelState(db, env);
    expect(s.scope.techniques).toEqual(["二叉树"]);
    expect(s.scope.matched).toBe(1);
  });

  it("练习内容与每天新题缺省是「只复习 / 0」（§5.1）", async () => {
    const s = await panelState(await fresh(), env);
    expect(s.practiceMode).toBe("review");
    expect(s.newGoal).toBe(0);
  });
});
