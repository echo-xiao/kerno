import { describe, expect, it } from "vitest";
import { viewFor, type PanelState } from "../../src/panel/view.js";

const base: PanelState = {
  tab: "today",
  currentProblem: null,
  connection: { kind: "connected", owner: "echo-xiao", repo: "kerno-data" },
  sync: { kind: "synced", at: 1795985489 },
  capture: { kind: "ok" },
  policy: {
    method: "interval",
    intervals: [1, 3, 7, 14, 30, 60],
    dailyCap: 20,
    timezone: "UTC",
    policyVersion: "pol-x",
  },
  appearance: "system",
  todayAc: [],
};

const ac = (over: Partial<PanelState["todayAc"][number]> = {}): PanelState["todayAc"][number] => ({
  problemId: 643,
  slug: "maximum-average-subarray-i",
  title: "最大平均子数组 I",
  difficulty: "Easy",
  completed: true,
  dueAt: "2026-12-02",
  ...over,
});

describe("今天", () => {
  it("已完成用 ✓，题名带下次日期", () => {
    const v = viewFor({ ...base, todayAc: [ac()] });
    expect(v.rows[0]).toMatchObject({ flag: "✓", cls: "done" });
    expect(v.rows[0]!.meta).toContain("12-02");
  });

  it("只归档没完成的不编下次日期", () => {
    const v = viewFor({ ...base, todayAc: [ac({ completed: false, dueAt: null })] });
    expect(v.rows[0]!.flag).toBe("·");
    expect(v.rows[0]!.meta).not.toContain("下次");
  });

  it("斑马纹隔行", () => {
    const v = viewFor({
      ...base,
      todayAc: [ac(), ac({ problemId: 1 }), ac({ problemId: 2 })],
    });
    expect(v.rows.map((r) => r.alt)).toEqual([false, true, false]);
  });

  it("已完成排在未完成后面 —— 做完的沉底", () => {
    const v = viewFor({
      ...base,
      todayAc: [ac(), ac({ problemId: 1, completed: false, dueAt: null })],
    });
    expect(v.rows.map((r) => r.flag)).toEqual(["·", "✓"]);
  });

  it("空的时候说清楚队列还没做，不假装没题可做", () => {
    const v = viewFor(base);
    expect(v.empty).toContain("复习队列");
  });

  it("LC 没登录是另一回事，不能说成「今天还没做题」", () => {
    const v = viewFor({ ...base, capture: { kind: "signedOut" } });
    expect(v.empty).toContain("LeetCode");
  });

  it("没连上仓库时，空态先说这个 —— 它比队列更靠前", () => {
    const v = viewFor({ ...base, connection: { kind: "needsAuth" } });
    expect(v.empty).toContain("数据仓库");
  });
});

describe("同步状态文案", () => {
  it("待同步只说本地已保存", () => {
    const v = viewFor({ ...base, sync: { kind: "pending", count: 2 } });
    const t = v.notes.map((n) => n.text).join("\n");
    expect(t).toContain("本地已保存");
    expect(t).not.toContain("已同步到 GitHub");
  });

  it("失败给原因和动作，且不含状态码", () => {
    const v = viewFor({
      ...base,
      sync: { kind: "failed", reason: "GitHub 授权失效了", action: "reauth" },
    });
    const n = v.notes.find((x) => x.bad)!;
    expect(n.text).toContain("授权失效");
    expect(n.text).not.toMatch(/\d{3}/);
    expect(n.action).toEqual({ label: "重新授权", type: "startAuth" });
  });

  it("可重试的失败给重试按钮", () => {
    const v = viewFor({
      ...base,
      sync: { kind: "failed", reason: "仓库上有别的改动，正在重新合并", action: "retry" },
    });
    expect(v.notes.find((x) => x.bad)!.action).toEqual({ label: "重试", type: "retry" });
  });

  it("从没同步过不说「已同步」", () => {
    const v = viewFor({ ...base, sync: { kind: "never" } });
    expect(v.notes.map((n) => n.text).join()).not.toContain("已同步");
  });

  it("采集不完整要明示", () => {
    const v = viewFor({ ...base, capture: { kind: "incomplete", reason: "首次只回溯了 3 天" } });
    expect(v.notes.map((n) => n.text).join()).toContain("更早的历史未采集");
  });
});

describe("设置", () => {
  it("没连上时设置页先给连接，不先给规则", () => {
    const v = viewFor({ ...base, tab: "settings", connection: { kind: "needsAuth" } });
    expect(v.settings!.first).toBe("connection");
  });

  it("连上了就先给规则", () => {
    const v = viewFor({ ...base, tab: "settings" });
    expect(v.settings!.first).toBe("rules");
  });

  it("轮次复习画出来但禁用，并说明原因", () => {
    const v = viewFor({ ...base, tab: "settings" });
    const seg = v.settings!.method;
    expect(seg.options.find((o) => o.value === "round")).toMatchObject({ disabled: true });
    expect(seg.note).toContain("队列");
  });

  it("间隔阶梯按当前策略点亮", () => {
    const v = viewFor({ ...base, tab: "settings" });
    expect(v.settings!.intervals).toEqual([1, 3, 7, 14, 30, 60]);
  });

  it("仓库那行显示 owner/repo，不重复说「已连接」—— 下面有同步状态", () => {
    const v = viewFor({ ...base, tab: "settings" });
    expect(v.settings!.repo).toBe("echo-xiao / kerno-data");
  });

  it("连接失败时把原因摆出来", () => {
    const v = viewFor({
      ...base,
      tab: "settings",
      connection: { kind: "failed", problem: "repoUnreachable", detail: "GitHub 404: Not Found" },
    });
    expect(v.settings!.connectionNote).toContain("没装到这个仓库");
  });
});

describe("本题", () => {
  it("不在题目页时给用法，不显示上一道题", () => {
    const v = viewFor({ ...base, tab: "problem" });
    expect(v.empty).toContain("打开一道");
  });

  it("在题目页时只列这道题", () => {
    const v = viewFor({
      ...base,
      tab: "problem",
      currentProblem: {
        problemId: 643,
        slug: "maximum-average-subarray-i",
        title: "最大平均子数组 I",
      },
      todayAc: [ac(), ac({ problemId: 1, slug: "two-sum" })],
    });
    expect(v.rows.map((r) => r.id)).toEqual(["643"]);
  });

  it("在题目页但今天还没交过，说出来而不是留白", () => {
    const v = viewFor({
      ...base,
      tab: "problem",
      currentProblem: { problemId: 1, slug: "two-sum", title: "两数之和" },
    });
    expect(v.empty).toContain("今天还没有");
  });
});
