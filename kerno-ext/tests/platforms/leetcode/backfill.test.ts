import { describe, expect, it } from "vitest";
import {
  afterFailure, afterPage, IDLE, pageToTake, retarget, type BackfillState,
} from "../../../src/platforms/leetcode/backfill.js";
import { backfillLabel } from "../../../src/background/backfillLabel.js";
import type { RawSubmission } from "../../../src/platforms/leetcode/cursor.js";

const DAY = 86_400;
const NOW = 1_800_000_000;
const sub = (id: string, ts: number): RawSubmission => ({ id, titleSlug: "two-sum", lang: "python3", statusDisplay: "Accepted", timestamp: String(ts) });

describe("pageToTake", () => {
  it("跳过已知；空页 = 到底", () => {
    expect(pageToTake([sub("a", 10), sub("b", 9)], new Set(["a"]), null)).toEqual({ take: [sub("b", 9)], reachedEnd: false });
    expect(pageToTake([], new Set(), null)).toEqual({ take: [], reachedEnd: true });
  });
  it("早于目标时间的不收，并且算到底", () => {
    expect(pageToTake([sub("a", 100), sub("b", 50)], new Set(), 60)).toEqual({ take: [sub("a", 100)], reachedEnd: true });
  });
});

describe("retarget", () => {
  it("从关到 30 天：running，cutoff = now − 30 天，offset 等第一页再定", () => {
    expect(retarget(IDLE, "30", NOW)).toMatchObject({ target: "30", cutoff: NOW - 30 * DAY, status: "running", offset: null });
  });
  it("全部：cutoff null", () => {
    expect(retarget(IDLE, "all", NOW)).toMatchObject({ cutoff: null, status: "running" });
  });
  it("补完 30 天后改成全部：接着翻（offset、进度留着），重新 running", () => {
    const done: BackfillState = { ...retarget(IDLE, "30", NOW), offset: 400, archived: 300, oldestSeen: 5, status: "done" };
    expect(retarget(done, "all", NOW)).toMatchObject({ offset: 400, archived: 300, status: "running" });
  });
  it("关掉：idle，进度留着；暂停中改目标也不解除暂停", () => {
    const s: BackfillState = { ...retarget(IDLE, "30", NOW), offset: 40, archived: 3 };
    expect(retarget(s, null, NOW)).toMatchObject({ status: "idle", target: null, offset: 40, archived: 3 });
    const paused: BackfillState = { ...s, status: "paused", pausedUntil: NOW + 100 };
    expect(retarget(paused, "all", NOW)).toMatchObject({ status: "paused", pausedUntil: NOW + 100 });
  });
});

describe("afterPage / afterFailure", () => {
  const running = (): BackfillState => ({ ...retarget(IDLE, "all", NOW), offset: 20 });

  it("成功：offset 加这页条数、归档数累加、最旧时间更新、退避复位", () => {
    const s = afterPage({ ...running(), backoff: 7200 }, { pageLength: 20, archived: 5, oldest: 1000, reachedEnd: false });
    expect(s).toMatchObject({ offset: 40, archived: 5, oldestSeen: 1000, backoff: 3600, status: "running", lastError: null });
  });
  it("到底 → done", () => {
    expect(afterPage(running(), { pageLength: 0, archived: 0, oldest: null, reachedEnd: true }).status).toBe("done");
  });
  it("失败：不动 offset，暂停 backoff 秒，下次翻倍，封顶 24 小时", () => {
    const a = afterFailure(running(), "LC HTTP 429", NOW);
    expect(a).toMatchObject({ offset: 20, status: "paused", pausedUntil: NOW + 3600, backoff: 7200, lastError: "LC HTTP 429" });
    let s = a;
    for (let i = 0; i < 10; i++) s = afterFailure(s, "x", NOW);
    expect(s.backoff).toBe(86_400);
  });
});

describe("backfillLabel", () => {
  const tz = "UTC";
  it("各种状态的一句话", () => {
    expect(backfillLabel(IDLE, NOW, tz)).toBe("只采了最近 3 天");
    expect(backfillLabel({ ...retarget(IDLE, "30", NOW) }, NOW, tz)).toBe("等第一页 · 每 5 分钟补一页，第一页最多等 5 分钟");
    expect(backfillLabel({ ...retarget(IDLE, "30", NOW), oldestSeen: Date.UTC(2025, 2, 14) / 1000, archived: 1234 }, NOW, tz))
      .toBe("已补到 2025-03-14 · 新归档 1,234 条 · 正在补");
    expect(backfillLabel({ ...retarget(IDLE, "all", NOW), status: "done", archived: 9, oldestSeen: Date.UTC(2024, 0, 2) / 1000 }, NOW, tz))
      .toBe("已补完 · 补到 2024-01-02 · 新归档 9 条");
    expect(backfillLabel({ ...retarget(IDLE, "all", NOW), status: "paused", pausedUntil: NOW + 3600, lastError: "LC HTTP 429" }, NOW, tz))
      .toContain("暂停到");
  });
});
