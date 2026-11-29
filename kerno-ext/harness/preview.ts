// 把真实的 view + dom 用固定数据渲染出来，供截图比对设计稿。
// 不是测试，也不进扩展产物 —— 只是让「我做的」和「稿子」能放在一起看。
import { renderPanel } from "../src/panel/dom.js";
import { viewFor, type PanelState } from "../src/panel/view.js";

const ac = (problemId: number, title: string, completed: boolean, dueAt: string | null) => ({
  problemId, slug: "x", title, difficulty: null, completed, dueAt,
});

const state: PanelState = {
  tab: (new URLSearchParams(location.search).get("tab") as PanelState["tab"]) ?? "today",
  currentProblem: null,
  connection: { kind: "connected", owner: "echo-xiao", repo: "kerno-data" },
  sync: { kind: "synced", at: 1795985489 },
  capture: { kind: "ok" },
  policy: { method: "interval", intervals: [1, 3, 7, 14, 30, 60], dailyCap: 20, timezone: "America/Los_Angeles", policyVersion: "pol-d21f07f9c942" },
  appearance: "system",
  todayAc: [
    ac(1004, "最大连续1的个数 III", false, null),
    ac(239, "滑动窗口最大值", false, null),
    ac(104, "二叉树的最大深度", false, null),
    ac(207, "课程表", false, null),
    ac(643, "最大平均子数组 I", true, "2026-12-02"),
    ac(226, "翻转二叉树", true, "2026-12-06"),
  ],
};

renderPanel(document.querySelector("#root") as HTMLElement, viewFor(state), () => {});
