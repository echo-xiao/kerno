import { describe, expect, it } from "vitest";
import { replaySchedule, voidCompletion } from "../../src/practice/voidCompletion.js";
import type { CompletionEvent, Schedule } from "../../src/domain/types.js";

const LADDER = [1, 3, 7, 14, 30, 60];
const POL = { intervals: LADDER, timezone: "UTC", policyVersion: "pol-x" };

const at = (day: string, hour = 10): number => Date.parse(`${day}T${String(hour).padStart(2, "0")}:00:00Z`) / 1000;

function done(
  eventId: string,
  day: string,
  over: Partial<CompletionEvent> = {},
): CompletionEvent {
  return {
    eventId,
    type: "ReviewCompleted",
    occurredAt: at(day),
    recordedAt: at(day),
    problemId: 1,
    slug: "two-sum",
    submissionId: `s-${eventId}`,
    source: "free",
    attemptId: null,
    originPlanId: null,
    creditedPlanItems: [],
    policyVersion: "pol-x",
    timezone: "UTC",
    activityDay: day,
    writerId: "w-1",
    ...over,
  };
}

const after = (events: CompletionEvent[]): Schedule => replaySchedule(events, POL);

function base(events: CompletionEvent[], over: Record<string, unknown> = {}) {
  return {
    events,
    voided: [] as string[],
    targetEventId: "e1",
    current: after(events),
    ids: { eventId: "v-1", now: at("2026-12-01", 12), writerId: "w-1" },
    ...POL,
    ...over,
  };
}

describe("重放：投影从完成历史算出来", () => {
  it("没有任何完成 → 待开始，dueAt 为 null", () => {
    expect(after([])).toMatchObject({ state: "waitingForFirstReview", stage: null, dueAt: null, lastCompletedAt: null });
  });

  it("首次做出 → 阶段 0；待开始池里的首次复习 → 阶段 1（和 classify 同一套）", () => {
    expect(after([done("e1", "2026-11-28", { type: "NewProblemSolved" })])).toMatchObject({
      stage: 0,
      dueAt: "2026-11-29",
    });
    expect(after([done("e1", "2026-11-28")])).toMatchObject({ stage: 1, dueAt: "2026-12-01" });
  });

  it("同一天两条只推进一次（oneAdvancePerLocalDay）", () => {
    const one = after([done("e1", "2026-11-28")]);
    const two = after([done("e1", "2026-11-28"), done("e2", "2026-11-28", { occurredAt: at("2026-11-28", 20) })]);
    expect(two.stage).toBe(one.stage);
  });

  it("不按数组顺序，按发生时刻", () => {
    const a = done("e1", "2026-11-20");
    const b = done("e2", "2026-11-28");
    expect(after([b, a])).toEqual(after([a, b]));
  });
});

describe("撤销一次误记", () => {
  it("追加一条 CompletionVoided，原事件**还在**（不删历史）", () => {
    const events = [done("e1", "2026-12-01")];
    const got = voidCompletion(base(events));
    expect(got.ok).toBe(true);
    if (!got.ok) return;
    expect(got.event).toEqual({
      eventId: "v-1",
      type: "CompletionVoided",
      voidsEventId: "e1",
      problemId: 1,
      occurredAt: at("2026-12-01", 12),
      activityDay: "2026-12-01",
      writerId: "w-1",
    });
    expect(events).toHaveLength(1); // 输入没被改
  });

  it("阶段是**重算**出来的，不是减一", () => {
    // 同一天完成两次只推进一次。撤销其中一条时「减一」会把阶段弄错 ——
    // 所以这里拿剩下的有效完成事件重算一遍。
    const events = [
      done("e0", "2026-11-20"),
      done("e1", "2026-11-30"),
      done("e2", "2026-11-30", { occurredAt: at("2026-11-30", 20) }),
    ];
    const got = voidCompletion(base(events, { targetEventId: "e2" }));
    expect(got.ok && got.schedule.stage).toBe(after(events.slice(0, 2)).stage);
    expect(got.ok && got.schedule.stage).toBe(after(events).stage); // 阶段不动
  });

  it("撤掉最后一次复习 → 回到上一次完成之后的投影（阶段、日期、最后完成时刻）", () => {
    const events = [done("e0", "2026-11-20"), done("e1", "2026-12-01")];
    const got = voidCompletion(base(events));
    expect(got.ok && got.schedule).toEqual(after(events.slice(0, 1)));
  });

  it("撤销唯一一次完成 → 回到「待开始」，dueAt 为 null，不伪造历史", () => {
    const events = [done("e1", "2026-12-01", { type: "NewProblemSolved" })];
    const got = voidCompletion(base(events));
    expect(got.ok && got.schedule).toMatchObject({
      state: "waitingForFirstReview",
      stage: null,
      dueAt: null,
      lastCompletedAt: null,
    });
  });

  it("已经撤过的那些也不算进重算", () => {
    const events = [done("e0", "2026-11-20"), done("e1", "2026-12-01"), done("e9", "2026-11-25")];
    const got = voidCompletion(base(events, { voided: ["e9"], current: after([events[0]!, events[1]!]) }));
    expect(got.ok && got.schedule).toEqual(after([events[0]!]));
  });

  it("重复撤销同一条 → 第二次没有任何效果（幂等）", () => {
    const events = [done("e1", "2026-12-01")];
    expect(voidCompletion(base(events)).ok).toBe(true);
    expect(voidCompletion(base(events, { voided: ["e1"] }))).toEqual({ ok: false, reason: "alreadyVoided" });
  });

  it("撤一条不存在的 eventId → 明确说不存在，不抛", () => {
    expect(voidCompletion(base([done("e1", "2026-12-01")], { targetEventId: "nope" }))).toEqual({
      ok: false,
      reason: "notFound",
    });
  });

  it("别的题的事件不掺进来", () => {
    const events = [done("e0", "2026-11-20", { problemId: 2 }), done("e1", "2026-12-01")];
    const got = voidCompletion(base(events, { current: after([events[1]!]) }));
    expect(got.ok && got.schedule.state).toBe("waitingForFirstReview");
  });

  it("本机的历史和当前投影对不上（别的设备记过、本机重装过）→ 不撤，不拿残缺的历史重算", () => {
    // 仓库里的阶段是 3，本机只见过一次完成 —— 拿本机这一条重算会把阶段打回待开始。
    const events = [done("e1", "2026-12-01")];
    const current: Schedule = { ...after(events), stage: 3 };
    expect(voidCompletion(base(events, { current }))).toEqual({ ok: false, reason: "historyIncomplete" });
  });

  it("改过期（dueAt 变了、阶段没变）不算对不上", () => {
    const events = [done("e1", "2026-12-01")];
    const current: Schedule = { ...after(events), dueAt: "2026-12-20" };
    expect(voidCompletion(base(events, { current })).ok).toBe(true);
  });

  it("剩下的完成是在另一套规则下记的 → 不拿当前梯子替它重算（§8.1）", () => {
    const events = [done("e0", "2026-11-20", { policyVersion: "pol-old" }), done("e1", "2026-12-01")];
    expect(voidCompletion(base(events))).toEqual({ ok: false, reason: "policyChanged" });
  });

  it("撤销的事件 id 引用原事件 —— 重放时要连得上", () => {
    const got = voidCompletion(base([done("e1", "2026-12-01")]));
    expect(got.ok && got.event.voidsEventId).toBe("e1");
  });

  it("撤销发生日按配置时区的日历日算", () => {
    const got = voidCompletion(
      base([done("e1", "2026-12-01")], {
        ids: { eventId: "v", now: Date.parse("2026-12-02T03:00:00Z") / 1000, writerId: "w" },
        timezone: "America/Los_Angeles",
      }),
    );
    expect(got.ok && got.event.activityDay).toBe("2026-12-01");
  });
});
