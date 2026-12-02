import { describe, expect, it } from "vitest";
import { applyPolicy, previewPolicy } from "../../src/practice/policyChange.js";
import { buildPolicy } from "../../src/practice/policy.js";

const INPUT = {
  method: "interval" as const,
  intervals: [1, 3, 5, 14, 30, 60],
  dailyCap: 20,
  timezone: "UTC",
};

describe("预览", () => {
  it("只说会变什么，不落盘", async () => {
    const cur = await buildPolicy("UTC", 1);
    const p = await previewPolicy({ policy: cur, dailyCap: 20 }, INPUT);
    expect(p.policyVersion).not.toBe(cur.policyVersion);
    expect(p.changed).toEqual(["间隔阶梯"]);
  });

  it("新参数默认不动已经排好的日期（§5.3 a）", async () => {
    const p = await previewPolicy({ policy: await buildPolicy("UTC", 1), dailyCap: 20 }, INPUT);
    expect(p.affectsExisting).toBe(false);
  });

  it("参数没动就没有变更项，版本号也不变", async () => {
    const cur = await buildPolicy("UTC", 1);
    const same = {
      method: "interval" as const,
      intervals: cur.intervals,
      dailyCap: 20,
      timezone: cur.timezone,
    };
    const p = await previewPolicy({ policy: cur, dailyCap: 20 }, same);
    expect(p.changed).toEqual([]);
    expect(p.policyVersion).toBe(cur.policyVersion);
  });

  it("时区变了算一项 —— 它决定分日口径", async () => {
    const cur = await buildPolicy("UTC", 1);
    const p = await previewPolicy({ policy: cur, dailyCap: 20 }, {
      ...INPUT,
      intervals: cur.intervals,
      timezone: "America/Los_Angeles",
    });
    expect(p.changed).toEqual(["分日时区"]);
  });
});

describe("应用", () => {
  it("产出完整快照和一条 PolicyActivated，引用前后两个版本", async () => {
    const cur = await buildPolicy("UTC", 1);
    const { policy, event } = await applyPolicy({ policy: cur, dailyCap: 20 }, INPUT, {
      eventId: "evt-1",
      now: 100,
      writerId: "w-1",
    });
    expect(policy.intervals).toEqual(INPUT.intervals);
    expect(policy.policyVersion).not.toBe(cur.policyVersion);
    expect(event).toMatchObject({
      type: "PolicyActivated",
      fromPolicyVersion: cur.policyVersion,
      toPolicyVersion: policy.policyVersion,
      occurredAt: 100,
      writerId: "w-1",
    });
  });

  it("第一次应用时 from 是 null，不是空串", async () => {
    const { event } = await applyPolicy(null, INPUT, { eventId: "evt-1", now: 100, writerId: "w-1" });
    expect(event.fromPolicyVersion).toBeNull();
  });

  it("快照是完整参数，不是 diff（§8.1）", async () => {
    const { policy } = await applyPolicy(null, INPUT, {
      eventId: "evt-1",
      now: 100,
      writerId: "w-1",
    });
    for (const k of [
      "method",
      "intervals",
      "lastStageRepeats",
      "overdueResetsStage",
      "sameDayDedupe",
      "timezone",
    ]) {
      expect(policy).toHaveProperty(k);
    }
  });
});

describe("每日复习上限不属于策略（架构规格 §8.1）", () => {
  it("只改额度 → 算一项变更，但策略版本不变 —— 它不改变「怎么算下次日期」", async () => {
    const cur = await buildPolicy("UTC", 1);
    const p = await previewPolicy({ policy: cur, dailyCap: 20 }, {
      method: "interval",
      intervals: cur.intervals,
      dailyCap: 30,
      timezone: cur.timezone,
    });
    expect(p.changed).toEqual(["每日复习上限"]);
    expect(p.policyVersion).toBe(cur.policyVersion);
  });

  it("策略快照里没有 dailyCap —— 它属于计划版本", async () => {
    const { policy } = await applyPolicy(null, { ...INPUT, dailyCap: 30 }, {
      eventId: "evt-1",
      now: 100,
      writerId: "w-1",
    });
    expect(policy).not.toHaveProperty("dailyCap");
  });

  it("额度跟着应用一起返回，由调用方存 —— 不假装它是策略的一部分", async () => {
    const r = await applyPolicy(null, { ...INPUT, dailyCap: 30 }, {
      eventId: "evt-1",
      now: 100,
      writerId: "w-1",
    });
    expect(r.dailyCap).toBe(30);
  });
});

describe("复习方式", () => {
  it("切到轮次：changed 有「复习方式」，版本号换新", async () => {
    const cur = await buildPolicy("UTC", 1);
    const p = await previewPolicy({ policy: cur, dailyCap: 20 }, { ...INPUT, intervals: cur.intervals, method: "round" });
    expect(p.changed).toEqual(["复习方式"]);
    expect(p.policyVersion).not.toBe(cur.policyVersion);
  });

  it("应用后策略里 method 是 round", async () => {
    const cur = await buildPolicy("UTC", 1);
    const { policy } = await applyPolicy({ policy: cur, dailyCap: 20 }, { ...INPUT, intervals: cur.intervals, method: "round" },
      { eventId: "e", now: 2, writerId: "w" });
    expect(policy.method).toBe("round");
  });

  it("阶梯方式的版本号和以前一模一样（默认策略哈希不能变）", async () => {
    const cur = await buildPolicy("UTC", 1);
    const p = await previewPolicy({ policy: cur, dailyCap: 20 }, { ...INPUT, intervals: cur.intervals });
    expect(p.policyVersion).toBe(cur.policyVersion);
  });
});
