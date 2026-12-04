import { ANY_SCOPE } from "../../src/practice/candidates.js";
import type { PanelState, ScopeView } from "../../src/panel/view.js";
import type { DailyList } from "../../src/practice/dailyList.js";

/** 没筛任何条件、题库也还没读到的范围视图。各测试按需覆盖字段。 */
export const emptyScope = (over: Partial<ScopeView> = {}): ScopeView => ({
  byAttr: {},
  tags: [],
  lists: [],
  time: ANY_SCOPE.time,
  matched: 0,
  options: {
    tags: { values: [], counts: {}, reason: "题库还没读到" },
    lists: { values: [], counts: {}, reason: "仓库里 lists/ 还没有题单" },
  },
  attrOptions: {
    公司: { values: [], counts: {}, reason: "仓库里还没有公司数据：只在新做出一道题时采集，历史题目不回填" },
  },
  mainListId: null,
  listErrors: [],
  ...over,
});

/** 今天没有任何提交的清单。各测试按需覆盖字段。 */
export const emptyDaily = (over: Partial<DailyList> = {}): DailyList => ({
  date: "2026-12-02",
  account: null,
  rows: [],
  done: 0,
  byDifficulty: { easy: 0, medium: 0, hard: 0 },
  ...over,
});

/**
 * 能把三个 tab 都画满的状态：今天队列有逾期 / 新题 / 已完成三种行，有题解和编辑态，
 * 范围里有题单 / 公司 / 题型 / 标签，连着仓库、LeetCode 开着、回溯在跑。
 * 用户内容只用「秋招冲刺」「易错」「动态规划」「二叉树」四个词（englishView 测试按它们放行）。
 */
export const fullFixture: PanelState = {
  tab: "today",
  notice: null,
  currentCard: { cardId: "lc-0022-generate-parentheses", platform: "leetcode", title: "Generate Parentheses", url: "https://leetcode.com/problems/generate-parentheses/", isNew: false },
  connection: { kind: "connected", owner: "echo", repo: "kerno-data" },
  sync: { kind: "pending", count: 2 },
  capture: { kind: "ok" },
  policy: { method: "round", intervals: [1, 3, 7], dailyCap: 20, timezone: "America/Los_Angeles", policyVersion: "p1", roundSize: 40 },
  round: { number: 1, done: 3, total: 40, missing: 2, scopeChanged: false },
  appearance: "system",
  language: "en",
  lang: "en",
  practiceMode: "learn",
  newGoal: 3,
  leetcode: { on: true, account: "echo", lastRunAt: 1_000_000 - 300 },
  backfill: { target: "30", label: "x", inRepo: 12, solvedTotal: 80, status: "running" },
  firstCapture: null,
  connectedBefore: true,
  scope: emptyScope({
    byAttr: { 公司: ["Meta"], 难度: ["Medium"] },
    tags: ["题型/动态规划", "公司/Meta", "易错"],
    lists: [{ listId: "list-1", title: "秋招冲刺", size: 50 }],
    time: { kind: "recentDays", days: 30 },
    matched: 12,
    options: {
      tags: { values: ["公司", "公司/Meta", "题型", "题型/动态规划", "题型/二叉树", "易错"], counts: {}, reason: null },
      lists: { values: [{ listId: "list-1", title: "秋招冲刺", size: 50 }], counts: { "list-1": 12 }, reason: null },
    },
    mainListId: "list-1",
    mainListProgress: { done: 10 },
    platforms: { selected: ["leetcode", "note"], options: { values: ["leetcode", "note", "web"], counts: {}, reason: null } },
    attrOptions: {
      公司: { values: ["Meta"], counts: { Meta: 3 }, reason: null },
      难度: { values: ["Easy", "Medium", "Hard"], counts: {}, reason: null },
    },
    attrs: {
      order: ["@platform", "公司", "题型", "难度", "@lists"],
      hidden: [],
      names: { 公司: "公司", 题型: "题型" },
      values: {},
      titles: {},
    },
  }),
  queue: {
    kind: "ready",
    date: "2026-12-02",
    progress: { completed: 1, due: 2, cap: 20 },
    items: [
      { cardId: "lc-0022", problemId: 22, slug: "generate-parentheses", title: "Generate Parentheses", label: "22. Generate Parentheses", platform: "leetcode", difficulty: "Medium", kind: "review", done: false, nextDueAt: null, overdueDays: 3, inPlan: true, eventId: null },
      { cardId: "lc-0001", problemId: 1, slug: "two-sum", title: "Two Sum", label: "1. Two Sum", platform: "leetcode", difficulty: "Easy", kind: "review", done: true, nextDueAt: "2026-12-09", overdueDays: 0, inPlan: true, eventId: "e1" },
      { cardId: "lc-0104", problemId: 104, slug: "max-depth", title: "Maximum Depth of Binary Tree", label: "104. Maximum Depth of Binary Tree", platform: "leetcode", difficulty: "Easy", kind: "new", done: false, nextDueAt: null, overdueDays: null, inPlan: true, eventId: null },
    ],
  },
  recap: {
    cardId: "lc-0022",
    url: "https://leetcode.com/problems/generate-parentheses/",
    shareName: "22-generate-parentheses",
    title: "22. Generate Parentheses",
    difficulty: "Medium",
    blocks: [{ kind: "heading", level: 1, inline: [{ kind: "text", text: "22. Generate Parentheses" }] }, { kind: "paragraph", inline: [{ kind: "text", text: "易错" }] }],
    empty: null,
    images: {},
    source: "x",
    dueAt: "2026-12-05",
    nextupDays: [1, 3, 7],
    nextupCurrent: 3,
    skip: false,
  },
  recapEditor: { cardId: "lc-0022-generate-parentheses", dir: "cards/lc-0022", images: {}, text: "易错", state: "saved" },
  todayAc: [{ cardId: "lc-0022-generate-parentheses", problemId: 22, slug: "generate-parentheses", title: "Generate Parentheses", difficulty: "Medium", completed: true, dueAt: "2026-12-05" }],
  daily: emptyDaily({
    account: "echo",
    done: 1,
    byDifficulty: { easy: 0, medium: 1, hard: 0 },
    rows: [{ problemId: 22, title: "Generate Parentheses", difficulty: "Medium", accepted: true, slug: "generate-parentheses", submittedAt: 1 } as never],
  }),
};
