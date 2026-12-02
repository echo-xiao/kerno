import { describe, expect, it } from "vitest";
import { dailyCapOf, panelState, type StateEnv } from "../../src/background/state.js";
import { openDb, putLibrary, setKv, type LibraryEntry } from "../../src/store/db.js";
import { putDraft } from "../../src/background/draft.js";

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

  it("connected 的 owner/repo 来自 kv，不是写死的那个", async () => {
    const db = await fresh();
    await setKv(db, "tokens", { accessToken: "a", expiresAt: 9e9, refreshToken: "r", refreshExpiresAt: 9e9 });
    await setKv(db, "policy", { policyVersion: "p1", intervals: [1, 3], timezone: "UTC" });
    await setKv(db, "repo", { owner: "someone", repo: "notes", branch: "main" });
    const s = await panelState(db, env);
    expect(s.connection).toEqual({ kind: "connected", owner: "someone", repo: "notes" });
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

describe("本题那一屏的当前档（真机上「点了没反应」就出在这里）", () => {
  const withSchedule = (over: Partial<LibraryEntry["schedule"]>): LibraryEntry => ({
    problemId: 33,
    path: "problems/0033-p33/meta.json",
    blobSha: "a",
    slug: "p33",
    title: "33. 搜索旋转排序数组",
    difficulty: "Medium",
    techniques: null,
    companies: null,
    lastAcceptedAt: 100,
    schedule: {
      method: "interval",
      state: "scheduled",
      stage: 1,
      dueAt: null,
      lastCompletedAt: null,
      timezone: "America/Los_Angeles",
      policyVersion: "pol-x",
      projectionVersion: 1,
      ...over,
    },
  });

  const envOn33: StateEnv = {
    ...env,
    currentProblem: async () => ({ problemId: 33, slug: "p33", title: "33. 搜索旋转排序数组" }),
    loadRecap: async (problemId: number, slug: string) => ({
      problemId,
      slug,
      recap: "# 33\n\n正文",
      recapSha: "sha-1",
      readAt: 1_764_500_000,
    }),
  };

  it("到期日正好落在梯子上 → 按下的就是那一档（刚改过期的题）", async () => {
    const db = await fresh();
    // env.now 在 America/Los_Angeles 是 2025-11-30；+14 天 = 12-14
    await putLibrary(db, [withSchedule({ dueAt: "2025-12-14" })]);
    const s = await panelState(db, envOn33);
    expect(s.recap!.nextupCurrent).toBe(14);
    expect(s.recap!.nextupDays).toEqual([7, 14, 30]);
  });

  it("到期日不在梯子上 → 回落到阶段那一档（没改过期的题）", async () => {
    const db = await fresh();
    // 还剩 4 天，梯子上没有 4 —— 这时按阶段（stage 1 → 3 天）显示才对
    await putLibrary(db, [withSchedule({ dueAt: "2025-12-04" })]);
    const s = await panelState(db, envOn33);
    expect(s.recap!.nextupCurrent).toBe(3);
  });

  it("还没排过的题（dueAt 为 null）→ 按阶段显示，不编一个日期出来", async () => {
    const db = await fresh();
    await putLibrary(db, [withSchedule({ state: "waitingForFirstReview", stage: null, dueAt: null })]);
    const s = await panelState(db, envOn33);
    expect(s.recap!.dueAt).toBeNull();
    expect(s.recap!.nextupCurrent).toBe(1); // stage null → 0 → 梯子第一档
  });

  it("恰好一颗按下 —— 没有预选项就成了 Anki 打分条", async () => {
    const db = await fresh();
    await putLibrary(db, [withSchedule({ dueAt: "2025-12-14" })]);
    const s = await panelState(db, envOn33);
    expect(s.recap!.nextupDays.filter((d) => d === s.recap!.nextupCurrent)).toHaveLength(1);
  });
});

describe("editing 决定编辑器开没开", () => {
  const on = (problemId: number): StateEnv => ({
    ...env,
    currentProblem: async () => ({ problemId, slug: `p${problemId}`, title: "t" }),
  });
  const half = { problemId: 33, slug: "p33", text: "一半", baseText: "", baseSha: null, pendingImages: [], updatedAt: 1 };

  it("有草稿但 editing 是 null → **不开编辑器**（你上次写了一半关掉了）", async () => {
    const db = await fresh();
    await putDraft(db, half);
    const s = await panelState(db, on(33));
    expect(s.recapEditor).toBeNull();
  });

  it("editing 非空且就是显示着的那道题 → 开", async () => {
    const db = await fresh();
    await putDraft(db, half);
    await setKv(db, "editing", { problemId: 33 });
    const s = await panelState(db, on(33));
    expect(s.recapEditor?.problemId).toBe(33);
  });

  it("**editing 是 A 而面板显示的是 B → 不开**（不许把 A 的编辑器画到 B 上）", async () => {
    const db = await fresh();
    await putDraft(db, half);
    await setKv(db, "editing", { problemId: 33 });
    const s = await panelState(db, on(34));
    expect(s.recapEditor).toBeNull();
  });

  it("editing 非空而草稿不存在 → 以草稿为准，当作没在编辑", async () => {
    const db = await fresh();
    await setKv(db, "editing", { problemId: 33 });
    const s = await panelState(db, on(33));
    expect(s.recapEditor).toBeNull();
  });
});
