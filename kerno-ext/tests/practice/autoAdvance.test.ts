import { describe, expect, it } from "vitest";
import { projectAutoAdvance } from "../../src/practice/autoAdvance.js";
import type { Schedule } from "../../src/domain/types.js";

const I = [1, 3, 7, 14];
const base: Schedule = { method: "interval", state: "scheduled", stage: 1, dueAt: "2026-12-05", lastCompletedAt: 1, timezone: "UTC", policyVersion: "p", projectionVersion: 1 };

describe("笔记到期自动往前走（spec any-content §6）", () => {
  it("到期那天排进了今天、第二天还没改 → 升一级，从那天起排", () => {
    expect(projectAutoAdvance(base, ["2026-12-05"], "2026-12-06", I)).toMatchObject({ stage: 2, dueAt: "2026-12-12" });
  });

  it("当天还没过完 → 不动（还有机会改）", () => {
    expect(projectAutoAdvance(base, ["2026-12-05"], "2026-12-05", I)).toBe(base);
  });

  it("没排进今天（被上限挡掉）→ 不升级；后来哪天排进去了从那天起排", () => {
    expect(projectAutoAdvance(base, [], "2026-12-09", I)).toBe(base);
    expect(projectAutoAdvance(base, ["2026-12-04", "2026-12-07"], "2026-12-09", I)).toMatchObject({ stage: 2, dueAt: "2026-12-14" });
  });

  it("连着几次：每次都从新的到期日接着推；重复的日子只算一次；顶格不越界", () => {
    const got = projectAutoAdvance(base, ["2026-12-05", "2026-12-05", "2026-12-12", "2026-12-26"], "2027-01-30", I);
    expect(got).toMatchObject({ stage: 3, dueAt: "2027-01-09" });
    expect(projectAutoAdvance({ ...base, stage: 3 }, ["2026-12-05"], "2026-12-06", I)).toMatchObject({ stage: 3, dueAt: "2026-12-19" });
  });

  it("待开始池（没排过期）不自动走：第一次完成要真的改它", () => {
    const waiting: Schedule = { ...base, state: "waitingForFirstReview", stage: null, dueAt: null };
    expect(projectAutoAdvance(waiting, ["2026-12-05"], "2026-12-06", I)).toBe(waiting);
  });
});
