import { describe, expect, it } from "vitest";
import { viewFor, type PanelState } from "../../src/panel/view.js";
import { emptyScope } from "./fixtures.js";

const base: PanelState = {
  tab: "settings",
  currentProblem: null,
  queue: { kind: "ready", date: "2026-11-29", items: [], progress: { completed: 0, due: 0, cap: 20 } },
  connection: { kind: "connected", owner: "echo-xiao", repo: "kerno-data" },
  sync: { kind: "synced", at: 1795985489 },
  capture: { kind: "ok" },
  policy: {
    method: "interval",
    intervals: [1, 3, 7, 14, 30, 60],
    dailyCap: 20,
    timezone: "America/Los_Angeles",
    policyVersion: "pol-x",
  },
  appearance: "system",
  practiceMode: "review",
  newGoal: 0,
  scope: emptyScope(),
  todayAc: [],
};

const rows = (s: PanelState) => viewFor(s).settings!.cards.flatMap((c) => c.rows);
const titles = (s: PanelState) => rows(s).map((r) => r.title);
const row = (s: PanelState, title: string) => rows(s).find((r) => r.title === title)!;

describe("设置页照着设计稿的形状", () => {
  it("四张卡，顺序和稿子一致", () => {
    const cards = viewFor(base).settings!.cards;
    expect(cards).toHaveLength(4);
    expect(cards[0]!.rows[0]!.title).toBe("练习内容");
    expect(cards[1]!.rows[0]!.title).toBe("公司");
    expect(cards[2]!.rows[0]!.title).toBe("语言");
    expect(cards[3]!.rows[0]!.title).toBe("GitHub 仓库");
  });

  it("十六行一行不少", () => {
    expect(titles(base)).toEqual([
      "练习内容",
      "每天新题",
      "主线题单",
      "复习方式",
      "每日复习上限",
      "间隔阶梯",
      "轮次进度",
      "公司",
      "标签",
      "题单",
      "时间",
      "重置筛选",
      "语言",
      "外观",
      "GitHub 仓库",
      "同步状态",
    ]);
  });

  it("不自己发明稿子里没有的行", () => {
    expect(titles(base)).not.toContain("分日时区");
  });
});

describe("做不了的行：画出来、禁用、给原因", () => {
  const needsQueue = [
    "练习内容",
    "每天新题",
    "主线题单",
    "轮次进度",
    "公司",
    "标签",
    "题单",
    "时间",
    "重置筛选",
  ];

  it.each(needsQueue)("%s 是禁用的", (title) => {
    expect(row(base, title).disabled).toBe(true);
  });

  it("每条禁用的行都带原因 —— 没有静默失效的控件", () => {
    for (const r of rows(base)) {
      if (r.disabled) expect(r.note, `${r.title} 缺原因`).toBeTruthy();
    }
  });

  it("能用的几行不禁用", () => {
    for (const t of ["复习方式", "每日复习上限", "间隔阶梯", "语言", "外观"]) {
      expect(row(base, t).disabled, t).toBe(false);
    }
  });

  it("复习方式本身能用，但里面的轮次那一档禁用", () => {
    const r = row(base, "复习方式");
    expect(r.kind).toBe("seg");
    if (r.kind !== "seg") return;
    expect(r.options.find((o) => o.value === "round")!.disabled).toBe(true);
    expect(r.options.find((o) => o.value === "interval")!.disabled).toBe(false);
  });
});

describe("能用的那几行拿到真值", () => {
  it("间隔阶梯按当前策略点亮", () => {
    const r = row(base, "间隔阶梯");
    expect(r.kind).toBe("pills");
    if (r.kind !== "pills") return;
    expect(r.values).toEqual([1, 3, 7, 14, 30, 60]);
  });

  it("每日复习上限是当前额度", () => {
    const r = row(base, "每日复习上限");
    expect(r.kind).toBe("num");
    if (r.kind !== "num") return;
    expect(r.value).toBe(20);
    expect(r.unit).toBe("道");
  });

  it("仓库那行显示 owner / repo", () => {
    const r = row(base, "GitHub 仓库");
    expect(r.kind).toBe("text");
    if (r.kind !== "text") return;
    expect(r.value).toBe("echo-xiao / kerno-data");
  });

  it("同步状态跟着 sync 走，失败时是 bad", () => {
    const ok = row(base, "同步状态");
    expect(ok.kind === "text" && ok.dot).toBe("ok");
    const bad = row(
      { ...base, sync: { kind: "failed", reason: "GitHub 授权失效了", action: "reauth" } },
      "同步状态",
    );
    expect(bad.kind === "text" && bad.dot).toBe("bad");
  });
});

describe("底部汇总", () => {
  it("永远不报「匹配 N 题」—— 那是范围筛选的数，范围还没做", () => {
    const s = viewFor(base).settings!;
    expect(s.summary).not.toMatch(/匹配\s*\d+\s*题/);
  });
});

describe("队列能用之后的设置页", () => {
  const withQueue = (progress: { completed: number; due: number; cap: number }) =>
    viewFor({
      ...base,
      queue: { kind: "ready", date: "2026-11-29", items: [], progress },
    }).settings!;

  it("汇总条是真数字，不是稿子那句「匹配 N 题」", () => {
    expect(withQueue({ completed: 2, due: 17, cap: 20 }).summary).toBe(
      "今天到期 17 题 · 已完成 2 / 上限 20",
    );
  });

  it("完成超过上限照实说（§7.1 不截断）", () => {
    expect(withQueue({ completed: 25, due: 0, cap: 20 }).summary).toContain("已完成 25 / 上限 20");
  });

  it("还没有今天的计划时汇总条不报数 —— 没算出来的数不印", () => {
    const s = viewFor({ ...base, queue: { kind: "notPlanned" } }).settings!;
    expect(s.summary).toContain("今日计划尚未同步");
  });

  it("练习内容与每天新题仍然禁用 —— 没有主线题单，解禁了也排不出新题（§5.1）", () => {
    const [mode, newGoal] = withQueue({ completed: 0, due: 0, cap: 20 }).cards[0]!.rows;
    expect(mode!.disabled).toBe(true);
    expect(newGoal!.disabled).toBe(true);
  });

  it("但禁用的理由要换成缺题单 —— 队列已经做出来了，旧理由从今天起是错的", () => {
    for (const row of withQueue({ completed: 0, due: 0, cap: 20 }).cards[0]!.rows.slice(0, 3)) {
      if (!row.disabled) continue;
      expect(row.note).toContain("题单");
      expect(row.note).not.toContain("队列");
    }
  });
});
