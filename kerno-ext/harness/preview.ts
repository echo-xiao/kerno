// 把真实的 view + dom 用固定数据渲染出来，供截图比对设计稿。
// 不是测试，也不进扩展产物 —— 只是让「我做的」和「稿子」能放在一起看。
import { renderPanel } from "../src/panel/dom.js";
import { viewFor, type PanelState } from "../src/panel/view.js";
import type { QueueItem } from "../src/practice/queueView.js";

const qi = (
  problemId: number,
  title: string,
  difficulty: string,
  over: Partial<QueueItem> = {},
): QueueItem => ({
  problemId, slug: "x", title, difficulty,
  kind: "review", done: false, nextDueAt: null, overdueDays: 0, inPlan: true,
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

const state: PanelState = {
  tab: (new URLSearchParams(location.search).get("tab") as PanelState["tab"]) ?? "today",
  currentProblem: null,
  connection: { kind: "connected", owner: "echo-xiao", repo: "kerno-data" },
  sync: { kind: "synced", at: 1795985489 },
  capture: { kind: "ok" },
  policy: { method: "interval", intervals: [1, 3, 7, 14, 30, 60], dailyCap: 20, timezone: "America/Los_Angeles", policyVersion: "pol-d21f07f9c942" },
  appearance: "system",
  queue: {
    kind: "ready",
    date: "2026-11-29",
    items,
    progress: { completed: 5, due: 14, cap: 20 },
  },
  todayAc: [],
};

renderPanel(document.querySelector("#root") as HTMLElement, viewFor(state), () => {});
