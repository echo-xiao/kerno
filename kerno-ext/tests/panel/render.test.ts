import { describe, expect, it } from "vitest";
import { renderText, type PanelState } from "../../src/panel/render.js";

const base: PanelState = {
  connected: true,
  hasTokens: true,
  signedCommitsKnown: true,
  coverage: {
    schemaVersion: 1,
    account: "echo",
    newestSubmittedAt: 1,
    oldestCoveredAt: 1,
    lastCaptureAt: 1,
    incomplete: false,
    incompleteReason: null,
  },
  counts: { archivedToday: 0, completedToday: 0, pending: 0, failed: 0 },
  lastError: null,
  lastRun: null,
};

describe("未连接", () => {
  it("没授权时让人去授权", () => {
    const r = renderText({ ...base, connected: false, hasTokens: false });
    expect(r.action).toBe("authorize");
  });

  it("已经授权过但还没连上仓库时，直接连 —— 不要让人再走一遍 Device Flow", () => {
    const r = renderText({ ...base, connected: false, hasTokens: true });
    expect(r.action).toBe("connect");
    expect(r.title).toContain("已授权");
  });
});

describe("两段状态不合成一个「已保存」", () => {
  it("有待同步时明说是本地已保存", () => {
    const r = renderText({ ...base, counts: { ...base.counts, completedToday: 2, pending: 1 } });
    expect(r.lines.join("\n")).toContain("本地已保存");
    expect(r.lines.join("\n")).toContain("1 条待同步");
    expect(r.lines.join("\n")).not.toContain("已同步");
  });

  it("全部推上去了才说已同步到 GitHub", () => {
    const r = renderText({
      ...base,
      counts: { ...base.counts, completedToday: 2 },
      lastRun: { at: 1, reason: "alarm" },
    });
    expect(r.lines.join("\n")).toContain("已同步到 GitHub");
    expect(r.action).toBeNull();
  });
});

describe("失败要看得见", () => {
  it("有失败就给重试按钮，不藏起来", () => {
    const r = renderText({ ...base, counts: { ...base.counts, failed: 1 } });
    expect(r.action).toBe("retry");
    expect(r.lines.join("\n")).toContain("同步失败");
  });

  it("试过并失败、正在等重试的，不能显示成「还没轮到它」", () => {
    const r = renderText({
      ...base,
      counts: { ...base.counts, pending: 1 },
      lastError: "429 rateLimited: GitHub 429",
    });
    expect(r.lines.join("\n")).toContain("429 rateLimited");
    expect(r.action).toBe("retry");
  });

  it("没失败过就不报错", () => {
    const r = renderText({ ...base, counts: { ...base.counts, pending: 1 } });
    expect(r.lines.join("\n")).toContain("本地已保存");
    expect(r.action).toBeNull();
  });
});

describe("数据完整性", () => {
  it("采集不完整就明示，不假装历史是零", () => {
    const r = renderText({
      ...base,
      coverage: { ...base.coverage!, incomplete: true, incompleteReason: "firstCaptureLookbackLimit" },
    });
    expect(r.lines.join("\n")).toContain("更早的历史未采集");
  });

  it("查不到分支保护时说出来，不声称检查过", () => {
    const r = renderText({ ...base, signedCommitsKnown: false });
    expect(r.lines.join("\n")).toContain("未能确认");
  });

  it("没有数据时不编造数字", () => {
    const r = renderText({ ...base, coverage: null });
    expect(r.lines.join("\n")).toContain("还没采集过");
    expect(r.lines.join("\n")).not.toMatch(/剩余\s*\d+/);
  });
});
