import { describe, expect, it } from "vitest";
import { nextupWindow, reschedule } from "../../src/practice/reschedule.js";
import type { Schedule } from "../../src/domain/types.js";

const LADDER = [1, 3, 7, 14, 30, 60];
const sched = (over: Partial<Schedule> = {}): Schedule => ({
  method: "interval",
  state: "scheduled",
  stage: 2,
  dueAt: "2026-12-05",
  lastCompletedAt: 1796000000,
  timezone: "America/Los_Angeles",
  policyVersion: "pol-x",
  projectionVersion: 1,
  ...over,
});

describe("三颗药丸的窗口（当前档 ± 1，永远三颗）", () => {
  it("中间档：取左右邻居", () => {
    expect(nextupWindow(LADDER, 7)).toEqual([3, 7, 14]);
  });

  it("首档：贴边取前三 —— 不是两颗", () => {
    expect(nextupWindow(LADDER, 1)).toEqual([1, 3, 7]);
  });

  it("末档：贴边取后三", () => {
    expect(nextupWindow(LADDER, 60)).toEqual([14, 30, 60]);
  });

  it("当前值不在梯子上（规则改过）：取最近的那一档", () => {
    expect(nextupWindow(LADDER, 10)).toEqual([3, 7, 14]);
  });

  it("梯子不足三档：有几档给几档，不编", () => {
    expect(nextupWindow([1, 3], 1)).toEqual([1, 3]);
  });

  it("空梯子不抛", () => {
    expect(nextupWindow([], 7)).toEqual([]);
  });
});

describe("改期", () => {
  const base = {
    days: 14,
    // 2026-12-01 12:00 PT
    now: Math.floor(Date.UTC(2026, 11, 1, 20, 0) / 1000),
    timezone: "America/Los_Angeles",
    policyVersion: "pol-x",
    writerId: "w-1",
    eventId: "evt-1",
  };

  it("dueAt = 今天 + N（当地日历日）", () => {
    expect(reschedule({ schedule: sched(), ...base }).schedule.dueAt).toBe("2026-12-15");
  });

  it("**阶段不动** —— 改期是一次性偏移，不改变它在梯子上的位置", () => {
    expect(reschedule({ schedule: sched({ stage: 2 }), ...base }).schedule.stage).toBe(2);
  });

  it("state 变成 scheduled —— 待开始池里的题被改期之后就排上了", () => {
    const { schedule } = reschedule({
      schedule: sched({ state: "waitingForFirstReview", stage: null, dueAt: null }),
      ...base,
    });
    expect(schedule.state).toBe("scheduled");
    expect(schedule.dueAt).toBe("2026-12-15");
    expect(schedule.stage).toBeNull(); // 阶段仍然不编一个出来
  });

  it("事件记下改之前和改之后，便于看出这次改了什么", () => {
    const { event } = reschedule({ schedule: sched(), ...base });
    expect(event).toEqual({
      eventId: "evt-1",
      type: "ScheduleRebased",
      reason: "manual",
      fromDueAt: "2026-12-05",
      toDueAt: "2026-12-15",
      stage: 2,
      occurredAt: base.now,
      activityDay: "2026-12-01",
      policyVersion: "pol-x",
      timezone: "America/Los_Angeles",
      writerId: "w-1",
    });
  });

  it("事件里不带 problemId —— 由调用方补，纯函数不知道自己在给哪道题算", () => {
    const { event } = reschedule({ schedule: sched(), ...base });
    expect("problemId" in event).toBe(false);
  });

  it("跨夏令时那天也只是加天数 —— 公历日加法，不是 +N*86400", () => {
    const { schedule } = reschedule({
      schedule: sched(),
      ...base,
      now: Math.floor(Date.UTC(2026, 10, 1, 7, 30) / 1000), // 11-01 00:30 PT，换钟那天
      days: 1,
    });
    expect(schedule.dueAt).toBe("2026-11-02");
  });

  it("点当前这一档也照常改 —— 它不是空操作，用户在说「从今天起重新算」", () => {
    const { schedule, event } = reschedule({
      schedule: sched({ dueAt: "2026-12-08" }),
      ...base,
      days: 7,
    });
    expect(schedule.dueAt).toBe("2026-12-08"); // 今天 + 7，正好没变
    expect(event.fromDueAt).toBe("2026-12-08");
    expect(event.toDueAt).toBe("2026-12-08"); // 照样记事件，否则重放看不出他做过这个动作
  });
});
