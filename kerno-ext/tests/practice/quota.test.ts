import { describe, expect, it } from "vitest";
import { remainingFor, roomFor, usedOn } from "../../src/practice/quota.js";
import type { CompletionEvent } from "../../src/domain/types.js";
import { cardIdFor } from "../../src/domain/paths.js";

// cardId 默认跟着 over 里的题号 / slug 算，测试只写 problemId 就够
const ev = (over: Partial<CompletionEvent> = {}): CompletionEvent => ({
  cardId: cardIdFor(over.problemId ?? 1, over.slug ?? "x"),
  eventId: "e",
  type: "ReviewCompleted",
  occurredAt: 1,
  recordedAt: 1,
  problemId: 1,
  slug: "x",
  submissionId: "s",
  source: "free",
  attemptId: null,
  originPlanId: null,
  creditedPlanItems: [],
  policyVersion: "p",
  timezone: "UTC",
  activityDay: "2026-11-29",
  writerId: "w",
  ...over,
});

describe("usedOn", () => {
  it("两种额度分开数，互不共用（§7.1）", () => {
    const got = usedOn(
      [ev(), ev({ eventId: "e2", problemId: 2, type: "NewProblemSolved" })],
      "2026-11-29",
    );
    expect(got).toEqual({ review: 1, new: 1 });
  });

  it("同一道题当天多条事件只算一次（去重题数，不是事件数）", () => {
    expect(usedOn([ev({ eventId: "a" }), ev({ eventId: "b" })], "2026-11-29").review).toBe(1);
  });

  it("只数当天的 —— 按 activityDay，不按 occurredAt", () => {
    expect(usedOn([ev({ activityDay: "2026-11-28" })], "2026-11-29").review).toBe(0);
  });

  it("跨午夜那条按 activityDay 归次日，所以它消耗的是次日的额度（§7.2）", () => {
    const crossed = ev({ occurredAt: 1_000, activityDay: "2026-11-17" });
    expect(usedOn([crossed], "2026-11-17").review).toBe(1);
    expect(usedOn([crossed], "2026-11-16").review).toBe(0);
  });

  it("自由练习照样消耗额度（§7.1 明说包含自由复习）", () => {
    expect(usedOn([ev({ source: "free" })], "2026-11-29").review).toBe(1);
  });

  it("从队列进来的和自由做的算在同一个池子里", () => {
    const got = usedOn([ev({ source: "queue" }), ev({ eventId: "b", problemId: 2 })], "2026-11-29");
    expect(got.review).toBe(2);
  });
});

describe("remainingFor", () => {
  it("剩余不为负", () => {
    expect(remainingFor({ reviewLimit: 20, newGoal: 3 }, { review: 25, new: 5 })).toEqual({
      review: 0,
      new: 0,
    });
  });

  it("上限调到已完成量以下也只是剩 0，完成一条都不撤销", () => {
    expect(remainingFor({ reviewLimit: 2, newGoal: 0 }, { review: 7, new: 0 }).review).toBe(0);
  });

  it("两种额度各算各的 —— 新题做超了不占复习的名额", () => {
    expect(remainingFor({ reviewLimit: 20, newGoal: 1 }, { review: 0, new: 9 })).toEqual({
      review: 20,
      new: 0,
    });
  });
});

describe("roomFor", () => {
  it("已保留的未完成项占名额：上限 20、已完成 5、保留 3 → 还能补 12", () => {
    const remaining = remainingFor({ reviewLimit: 20, newGoal: 0 }, { review: 5, new: 0 }).review;
    expect(roomFor(remaining, 3)).toBe(12);
  });

  it("保留项比剩余还多时补 0，不补负数", () => {
    expect(roomFor(2, 5)).toBe(0);
  });
});
