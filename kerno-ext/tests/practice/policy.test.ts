import { describe, expect, it } from "vitest";
import {
  buildPolicy,
  canonicalJson,
  defaultPolicyParams,
  dueAfter,
  nextStage,
  policyVersionOf,
} from "../../src/practice/policy.js";

describe("defaultPolicyParams", () => {
  it("间隔数组逐字来自规格，最后一档循环，逾期不重置", () => {
    const p = defaultPolicyParams("UTC");
    expect(p.intervals).toEqual([1, 3, 7, 14, 30, 60]);
    expect(p.lastStageRepeats).toBe(true);
    expect(p.overdueResetsStage).toBe(false);
    expect(p.sameDayDedupe).toBe("oneAdvancePerLocalDay");
    expect(p.method).toBe("interval");
    expect(p.timezone).toBe("UTC");
  });
});

describe("canonicalJson", () => {
  it("键序不影响输出 —— 否则同样的参数会算出两个版本号", () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 4, c: 3 }] })).toBe(
      canonicalJson({ a: [2, { c: 3, d: 4 }], b: 1 }),
    );
  });
});

describe("policyVersionOf", () => {
  it("同样的参数得到同样的版本号", async () => {
    const a = await policyVersionOf(defaultPolicyParams("UTC"));
    const b = await policyVersionOf(defaultPolicyParams("UTC"));
    expect(a).toBe(b);
    expect(a).toMatch(/^pol-[0-9a-f]{12}$/);
  });

  it("改一个参数就是另一个版本", async () => {
    const base = defaultPolicyParams("UTC");
    const other = { ...base, intervals: [1, 3, 5, 14, 30, 60] };
    expect(await policyVersionOf(base)).not.toBe(await policyVersionOf(other));
  });

  it("时区是参数的一部分 —— 分日口径变了就是新规则", async () => {
    expect(await policyVersionOf(defaultPolicyParams("UTC"))).not.toBe(
      await policyVersionOf(defaultPolicyParams("America/Los_Angeles")),
    );
  });
});

describe("buildPolicy", () => {
  it("createdAt 不参与版本号 —— 同样的参数今天明天都是同一个版本", async () => {
    const a = await buildPolicy("UTC", 1_000_000_000);
    const b = await buildPolicy("UTC", 1_700_000_000);
    expect(a.policyVersion).toBe(b.policyVersion);
    expect(a.createdAt).not.toBe(b.createdAt);
    expect(a.schemaVersion).toBe(1);
  });
});

describe("nextStage", () => {
  it("逐级推进", () => {
    expect(nextStage(0, [1, 3, 7, 14, 30, 60])).toBe(1);
    expect(nextStage(3, [1, 3, 7, 14, 30, 60])).toBe(4);
  });

  it("最后一档停在最后一档，以 60 天循环", () => {
    expect(nextStage(5, [1, 3, 7, 14, 30, 60])).toBe(5);
    expect(nextStage(99, [1, 3, 7, 14, 30, 60])).toBe(5);
  });
});

describe("dueAfter", () => {
  it("阶段 0 是 1 天后，阶段 1 是 3 天后", () => {
    const iv = [1, 3, 7, 14, 30, 60];
    expect(dueAfter("2026-11-29", 0, iv)).toBe("2026-11-30");
    expect(dueAfter("2026-11-29", 1, iv)).toBe("2026-12-02");
    expect(dueAfter("2026-11-29", 5, iv)).toBe("2027-01-28");
  });
});
