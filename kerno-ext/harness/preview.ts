// 把真实的 view + dom 用固定数据渲染出来，供截图比对设计稿。
// 不是测试，也不进扩展产物 —— 只是让「我做的」和「稿子」能放在一起看。
import { renderPanel } from "../src/panel/dom.js";
import { viewFor, type PanelState } from "../src/panel/view.js";
import { parseMarkdown } from "../src/content/markdown.js";
import type { QueueItem } from "../src/practice/queueView.js";
import { cardIdFor } from "../src/domain/paths.js";

const qi = (
  problemId: number,
  title: string,
  difficulty: string,
  over: Partial<QueueItem> = {},
): QueueItem => ({
  cardId: cardIdFor(problemId, "x"), problemId, slug: "x", title, label: `${problemId}. ${title}`, platform: "leetcode", difficulty,
  kind: "review", done: false, nextDueAt: null, overdueDays: 0, inPlan: true, eventId: null,
  ...over,
});

// 照设计稿 01 屏：2 条逾期、12 条今天到期、1 道新题、5 条已完成。
const items: QueueItem[] = [
  qi(1004, "最大连续1的个数 III", "Medium", { overdueDays: 3 }),
  qi(239, "滑动窗口最大值", "Hard", { overdueDays: 1 }),
  qi(104, "二叉树的最大深度", "Easy"),
  qi(207, "课程表", "Medium"),
  qi(198, "打家劫舍", "Medium"),
  qi(70, "爬楼梯", "Easy"),
  qi(322, "零钱兑换", "Medium"),
  // 稿子 1983–1986：网页卡开原网页，自己的笔记没网址、没设难度
  { ...qi(0, "", "Medium"), cardId: "web-zhihu-dp-state", problemId: null, platform: "web", title: "如何理解动态规划中的「状态」？", label: "如何理解动态规划中的「状态」？", url: "https://www.zhihu.com/question/39948290" },
  { ...qi(0, "", "Medium"), cardId: "note-monostack", problemId: null, platform: "note", title: "单调栈：什么时候用递增，什么时候用递减", label: "单调栈：什么时候用递增，什么时候用递减", url: "", difficulty: null },
  qi(42, "接雨水", "Hard"),
  qi(238, "除自身以外数组的乘积", "Medium"),
  qi(53, "最大子数组和", "Medium"),
  qi(146, "LRU 缓存", "Medium"),
  qi(300, "最长递增子序列", "Medium"),
  qi(15, "三数之和", "Medium"),
  qi(124, "二叉树中的最大路径和", "Hard"),
  qi(162, "寻找峰值", "Medium", { kind: "new", overdueDays: null }),
  qi(643, "最大平均子数组 I", "Easy", { done: true, nextDueAt: "2026-12-02" }),
  qi(226, "翻转二叉树", "Easy", { done: true, nextDueAt: "2026-12-06" }),
  qi(20, "有效的括号", "Easy", { done: true, nextDueAt: "2026-12-13" }),
  qi(121, "买卖股票的最佳时机", "Easy", { done: true, nextDueAt: "2026-12-29" }),
  qi(206, "反转链表", "Easy", { done: true, nextDueAt: "2027-01-28" }),
];

/**
 * 比对用的固定题解。形状照真实数据来：一个 # 标题 + 一段含 ==高亮== 的话
 * （336 份里 101 份有粗体、13 份有行内代码），外加一个代码块 —— 真实数据里
 * 现在零例，但渲染路径要能被量到。
 */
const RECAP_SRC = [
  "# 1004. 最大连续1的个数 III · 复盘",
  "",
  "关键是「不用真的翻转」—— 只要窗口里 0 的个数不超过 k 就合法。",
  "==**第一次**==一直在想怎么真的翻转那 k 个 0，完全没意识到根本不需要。",
  "",
  "1. 右边界一直往前走",
  "2. 0 的个数超了就收缩左边界",
  "",
  "```python",
  "while zeros > k:",
  "    zeros -= nums[l] == 0",
  "```",
].join("\n");

/**
 * ?conn=<名字> 渲染设置页那张连接卡的某一态（spec §五 那张表），给截图看。
 * 不带就是已连接 —— 比对脚本量的那一屏不受影响。
 */
const NOW = 1_800_000_000;
const CONNECTIONS: Record<string, PanelState["connection"]> = {
  never: { kind: "needsAuth", reason: "never" },
  expired: { kind: "needsAuth", reason: "expired" },
  revoked: { kind: "needsAuth", reason: "revoked" },
  authorizing: {
    kind: "authorizing", userCode: "WDJB-MJHT", verificationUri: "https://github.com/login/device",
    expiresAt: NOW + 12 * 60, interval: 5, error: null,
  },
  codeExpired: {
    kind: "authorizing", userCode: "WDJB-MJHT", verificationUri: "https://github.com/login/device",
    expiresAt: NOW - 1, interval: 5, error: "expired",
  },
  denied: {
    kind: "authorizing", userCode: "WDJB-MJHT", verificationUri: "https://github.com/login/device",
    expiresAt: NOW + 600, interval: 5, error: "denied",
  },
  listing: { kind: "needsRepo", repos: null, listError: null },
  repos: {
    kind: "needsRepo",
    repos: [
      { owner: "echo-xiao", repo: "kerno-data", branch: "main", private: true },
      { owner: "echo-xiao", repo: "notes", branch: "main", private: false },
    ],
    listError: null,
  },
  noRepos: { kind: "needsRepo", repos: [], listError: null },
  listFailed: { kind: "needsRepo", repos: null, listError: "连不上 GitHub —— 断网了？" },
  checking: { kind: "needsConnect", owner: "echo-xiao", repo: "kerno-data" },
  failed: { kind: "failed", owner: "echo-xiao", repo: "kerno-data", problem: "emptyRepo", detail: "Git Repository is empty." },
  notInstalled: { kind: "failed", owner: "echo-xiao", repo: "kerno-data", problem: "repoUnreachable", detail: "404" },
  signed: { kind: "failed", owner: "echo-xiao", repo: "kerno-data", problem: "signedCommitsRequired", detail: "" },
};
const connParam = new URLSearchParams(location.search).get("conn");

const state: PanelState = {
  tab: (new URLSearchParams(location.search).get("tab") as PanelState["tab"]) ?? "today",
  notice: null,
  currentCard: { cardId: "lc-1004-max-consecutive-ones-iii", platform: "leetcode", title: "1004. 最大连续1的个数 III", url: "https://leetcode.com/problems/max-consecutive-ones-iii/", isNew: false },
  connection: (connParam && CONNECTIONS[connParam]) || { kind: "connected", owner: "echo-xiao", repo: "kerno-data" },
  sync: { kind: "synced", at: 1795985489 },
  capture: { kind: "ok" },
  policy: { method: "interval", intervals: [1, 3, 7, 14, 30, 60], dailyCap: 20, timezone: "America/Los_Angeles", policyVersion: "pol-d21f07f9c942", roundSize: 61 },
  round: null,
  appearance: "system",
  lang: new URLSearchParams(location.search).get("lang") === "en" ? "en" : "zh",
  language: new URLSearchParams(location.search).get("lang") === "en" ? "en" : "zh",
  firstCapture: new URLSearchParams(location.search).has("fc") ? { total: 5, done: 3, finished: false } : null,
  // ?import=1：连上之后那张「有以前的题解吗？」
  importOffer: { show: new URLSearchParams(location.search).has("import"), queued: 0 },
  backfill: { target: "all", label: "已补到 2025-03-14 · 新归档 1,234 条 · 正在补", inRepo: 312, solvedTotal: 414, status: "running" },
  practiceMode: "learn",
  newGoal: 3,
  // 标签与计数用真库里的数（414 道题、16 个标签），好让比对量到的是真实宽度
  scope: {
    byAttr: {},
    tags: ["题型/二叉树", "易错"],
    lists: [{ listId: "lists/fall.md", title: "秋招冲刺" }],
    platforms: { selected: ["leetcode"], options: { values: ["leetcode", "note"], counts: { leetcode: 414, note: 12 }, reason: null } },
    // 编辑属性页的数据（?attrs=1 列表 / 2 公司详情 / 3 展开一个值 / 4 添加笔记）
    attrs: {
      order: ["@platform", "公司", "题型", "难度", "@lists", "出处"],
      hidden: ["出处"],
      names: { 公司: "公司", 题型: "题型" },
      values: {
        "@platform": { LeetCode: ["lc-1", "lc-2", "lc-3"], 笔记: ["n-1"] },
        公司: { Google: ["lc-1", "lc-2", "lc-3"], Meta: ["lc-1", "lc-3"], Amazon: ["lc-2"] },
        题型: { 回溯: ["lc-1"], 动态规划: ["lc-2", "lc-3"] },
        难度: { Easy: ["lc-1"], Medium: ["lc-2"], Hard: ["lc-3"] },
        "@lists": { "NeetCode 250": ["lc-1", "lc-2"] },
        出处: { 书: ["n-1"] },
      },
      titles: { "lc-1": "22. 括号生成", "lc-2": "322. 零钱兑换", "lc-3": "239. 滑动窗口最大值", "n-1": "堆模板" },
    },
    time: { kind: "all" },
    matched: 62,
    options: {
      tags: {
        values: ["题型", "题型/数组双指针", "题型/二叉树", "题型/贪心", "易错", "面试", "面试/字节"],
        counts: { 数组双指针: 66, 二叉树: 62, 贪心: 57, 滑动窗口: 49, 链表双指针: 31, 栈与队列: 24 },
        reason: null,
      },
      lists: {
        values: [{ listId: "lists/fall.md", title: "秋招冲刺" }],
        counts: { "lists/fall.md": 30 },
        reason: null,
      },
    },
    attrOptions: {
      公司: {
        values: [],
        counts: {},
        reason: "仓库里还没有公司数据：只在新做出一道题时采集，历史题目不回填",
      },
    },
    mainListId: "lists/fall.md",
    listErrors: [],
  },
  queue: {
    kind: "ready",
    date: "2026-11-29",
    items,
    progress: { completed: 5, due: 14, cap: 20 },
  },
  todayAc: [],
  daily: { date: "2026-12-02", account: null, rows: [], done: 0, byDifficulty: { easy: 0, medium: 0, hard: 0 } },
  // ?editor=1 渲染编辑态，给比对脚本量
  recapEditor:
    new URLSearchParams(location.search).get("editor") === "1"
      ? { images: {},
          cardId: "lc-1004-max-consecutive-ones-iii",
          dir: "cards/lc-1004-max-consecutive-ones-iii",
          text: RECAP_SRC,
          state: "fresh" as const,
        }
      : null,
  recap: { images: {},
    cardId: cardIdFor(1004, "max-consecutive-ones-iii"),
    url: "https://leetcode.com/problems/max-consecutive-ones-iii/",
    shareName: "1004-max-consecutive-ones-iii",
    title: "1004. 最大连续1的个数 III",
    difficulty: "Medium",
    blocks: parseMarkdown(RECAP_SRC),
    source: RECAP_SRC,
    empty: null,
    dueAt: "2026-12-05",
    nextupDays: [3, 7, 14],
    nextupCurrent: 7,
    // 芯片 + 属性面板要这两样（spec 2026-12-03-kerno-generic-ui §3.3）；?tab=problem&act=pop 点开比对
    platform: "leetcode",
    skip: false,
    attrs: { 来源: ["LeetCode"], 公司: ["Google", "Meta"], 难度: ["Medium"], 清单: ["NeetCode 250"] },
  },
};

/**
 * 笔记页三种状态（稿子 2195–2242）：?tab=problem&note=web（网页已有卡）/ note（自己的笔记）/ new（网页还没卡）/ newedit（点了写一条）
 */
const noteParam = new URLSearchParams(location.search).get("note");
if (noteParam === "web" || noteParam === "note") {
  const src = "状态 = 「走到这一步时，后面怎么走只取决于哪些信息」。==先写出 dp[i] 的中文含义再写转移==，写不出来说明状态没定义对。";
  state.recap = {
    ...state.recap!,
    cardId: "n-20261203-1000-dp", title: "如何理解动态规划中的「状态」？", url: "https://www.zhihu.com/question/39948290",
    blocks: parseMarkdown(src), source: src, difficulty: null,
    // 自己的笔记 = 网页卡把来源改成「笔记」（稿子 #card-note 的来源行），source.url 留着（spec §3.2）
    platform: noteParam, sourceUrl: "https://www.zhihu.com/question/39948290",
    attrs: { 来源: [noteParam === "web" ? "zhihu.com" : "笔记"] },
  };
} else if (noteParam === "new" || noteParam === "newedit") {
  state.recap = null;
  state.newCard = {
    url: "https://sspai.com/post/56789", title: "间隔重复：从 Anki 到自己的复习系统",
    draft: noteParam === "newedit" ? { title: "间隔重复：从 Anki 到自己的复习系统", text: "", images: {} } : null,
  };
}

const root = document.querySelector("#root") as HTMLElement;
renderPanel(root, viewFor(state, NOW), () => {});

/**
 * 选仓库那一屏的展开是面板本地的（dom.ts 的 ui.stepOpen），状态里没有 —— 照真人那样点：
 * ?conn=repos&open=1  → 展开第 1 步（已有仓库）；open=3 → 展开第 3 步（prompt + 选文件导入）
 */
const openParam = Number(new URLSearchParams(location.search).get("open") ?? "0");
if (openParam > 0) {
  root.querySelectorAll<HTMLElement>(".conn-steps li:not(.step-more) .step-body")[openParam - 1]?.click();
}

/** 编辑属性页：照真人那样点进去（?attrs=1..4） */
const attrsParam = Number(new URLSearchParams(location.search).get("attrs") ?? "0");
if (attrsParam > 0) {
  const click = (sel: string, text?: string) =>
    [...root.querySelectorAll<HTMLElement>(sel)].find((b) => text === undefined || b.textContent?.includes(text))?.click();
  click("button", new URLSearchParams(location.search).get("lang") === "en" ? "Edit ›" : "编辑 ›");
  if (attrsParam >= 2) click("#attr-list .attr-row:nth-child(2) button.link");
  if (attrsParam >= 3) click("#attr-list button.attr-row", "Google");
  if (attrsParam >= 4) click(".attr-notes button.add");
}
