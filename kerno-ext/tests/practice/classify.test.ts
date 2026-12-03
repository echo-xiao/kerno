import { describe, expect, it } from "vitest";
import migrated from "../fixtures/meta-migrated-0001.json" with { type: "json" };
import { classify, type ClassifyInput } from "../../src/practice/classify.js";
import { defaultPolicyParams } from "../../src/practice/policy.js";
import type { CardMeta, Schedule, SubmissionRecord } from "../../src/domain/types.js";

const POLICY = {
  schemaVersion: 1 as const,
  policyVersion: "pol-test00000",
  createdAt: 1,
  ...defaultPolicyParams("UTC"),
};
const EPOCH = 1_700_000_000;

function record(over: Partial<SubmissionRecord> = {}): SubmissionRecord {
  return {
    submissionId: "s1",
    problemId: 1,
    slug: "two-sum",
    lang: "python3",
    status: "Accepted",
    accepted: true,
    submittedAt: EPOCH + 86_400, // UTC 下是 2023-11-15
    capturedAt: EPOCH + 86_500,
    ...over,
  };
}

/** LeetCode 的提交换成通用 completion（同 platforms/leetcode/capture.ts 的做法） */
function completion(r: SubmissionRecord, cardId = "lc-0001-two-sum"): ClassifyInput["completion"] {
  return {
    cardId,
    externalId: r.submissionId,
    at: r.submittedAt,
    accepted: r.accepted,
    eventFields: { problemId: r.problemId as number, slug: r.slug, submissionId: r.submissionId },
  };
}

type Over = Partial<Omit<ClassifyInput, "completion">> & { record?: SubmissionRecord; cardId?: string };

function input(over: Over = {}): ClassifyInput {
  const { record: rec = record(), cardId, ...rest } = over;
  return {
    completion: completion(rec, cardId),
    meta: null,
    captureEpochStartedAt: EPOCH,
    policy: POLICY,
    alreadyAdvancedOn: null,
    now: EPOCH + 86_500,
    writerId: "w-test",
    newEventId: "evt-test",
    ...rest,
  };
}

function scheduled(over: Partial<Schedule> = {}): CardMeta {
  return {
    ...(migrated as unknown as CardMeta),
    schedule: {
      method: "interval",
      state: "scheduled",
      stage: 2,
      dueAt: "2023-11-01",
      lastCompletedAt: EPOCH - 86_400,
      timezone: "UTC",
      policyVersion: POLICY.policyVersion,
      projectionVersion: 1,
      ...over,
    },
  };
}

describe("不产生完成的那几行", () => {
  // 「题号没解析出来 → 待分类」现在在收件那边判（cardId 为 null 进不了 classify），见 tests/background/intake.test.ts

  it("非 AC 终态 → 只归档，不产生失败评分", () => {
    const r = classify(input({ record: record({ accepted: false, status: "Wrong Answer" }) }));
    expect(r).toEqual({ kind: "activityOnly", reason: "notAccepted" });
  });

  it("接入前的提交 → 回填，不补造过去的复习", () => {
    const r = classify(input({ record: record({ submittedAt: EPOCH - 1 }) }));
    expect(r).toEqual({ kind: "backfill" });
  });

  it("还没接入（captureEpochStartedAt 为 null）→ 一律回填", () => {
    expect(classify(input({ captureEpochStartedAt: null }))).toEqual({ kind: "backfill" });
  });

  it("已解题未到期 → 只归档代码，不推进", () => {
    const r = classify(input({ meta: scheduled({ dueAt: "2099-01-01" }) }));
    expect(r).toEqual({ kind: "activityOnly", reason: "notDue" });
  });

  it("同一当地日已经推进过 → 不再推进", () => {
    const day = "2023-11-15";
    const r = classify(input({ meta: scheduled({ dueAt: "2023-01-01" }), alreadyAdvancedOn: day }));
    expect(r).toEqual({ kind: "activityOnly", reason: "sameDayAlreadyAdvanced" });
  });

  it("投影坏了（scheduled 但 dueAt 为 null）→ 待分类，不替它猜一个日期", () => {
    const r = classify(input({ meta: scheduled({ dueAt: null }) }));
    expect(r).toEqual({ kind: "unclassified", reason: "brokenProjection" });
  });
});

describe("仓库里还没有这道题", () => {
  it("接入后首次 AC → NewProblemSolved，阶段 0，1 天后", () => {
    const r = classify(input());
    expect(r.kind).toBe("completion");
    if (r.kind !== "completion") return;
    expect(r.event.type).toBe("NewProblemSolved");
    expect(r.schedule.stage).toBe(0);
    expect(r.schedule.state).toBe("scheduled");
    expect(r.schedule.dueAt).toBe("2023-11-16");
    expect(r.event.activityDay).toBe("2023-11-15");
  });
});

describe("迁移进来的 414 道题（waitingForFirstReview）", () => {
  it("第一次有效复习 → ReviewCompleted，阶段 1，3 天后", () => {
    const r = classify(input({ meta: migrated as unknown as CardMeta }));
    expect(r.kind).toBe("completion");
    if (r.kind !== "completion") return;
    expect(r.event.type).toBe("ReviewCompleted");
    expect(r.schedule.stage).toBe(1);
    expect(r.schedule.dueAt).toBe("2023-11-18");
    expect(r.schedule.method).toBe("interval");
    expect(r.schedule.lastCompletedAt).toBe(r.event.occurredAt);
  });

  it("这是第一天唯一会走的完成路径 —— 它们的 schedule.method 本来是 null", () => {
    expect((migrated as unknown as CardMeta).schedule.state).toBe("waitingForFirstReview");
    expect((migrated as unknown as CardMeta).schedule.method).toBeNull();
  });
});

describe("到期题", () => {
  it("到期日不晚于完成日 → 推进一级", () => {
    const r = classify(input({ meta: scheduled({ stage: 2, dueAt: "2023-11-15" }) }));
    if (r.kind !== "completion") throw new Error("应当是完成");
    expect(r.event.type).toBe("ReviewCompleted");
    expect(r.schedule.stage).toBe(3);
    expect(r.schedule.dueAt).toBe("2023-11-29"); // +14
  });

  it("逾期很久也只推进一级，阶段不重置", () => {
    const r = classify(input({ meta: scheduled({ stage: 4, dueAt: "2020-01-01" }) }));
    if (r.kind !== "completion") throw new Error("应当是完成");
    expect(r.schedule.stage).toBe(5);
    expect(r.schedule.dueAt).toBe("2024-01-14"); // +60
  });

  it("最后一档停在最后一档，以 60 天循环", () => {
    const r = classify(input({ meta: scheduled({ stage: 5, dueAt: "2023-11-01" }) }));
    if (r.kind !== "completion") throw new Error("应当是完成");
    expect(r.schedule.stage).toBe(5);
    expect(r.schedule.dueAt).toBe("2024-01-14");
  });
});

describe("事件字段", () => {
  it("自由练习：source=free，attemptId/originPlanId 为空，不塞计划项", () => {
    const r = classify(input());
    if (r.kind !== "completion") throw new Error("应当是完成");
    expect(r.event.source).toBe("free");
    expect(r.event.attemptId).toBeNull();
    expect(r.event.originPlanId).toBeNull();
    expect(r.event.creditedPlanItems).toEqual([]);
  });

  it("occurredAt 用提交时间，recordedAt 用本地记录时间，两者不混", () => {
    const r = classify(input({ now: EPOCH + 999_999 }));
    if (r.kind !== "completion") throw new Error("应当是完成");
    expect(r.event.occurredAt).toBe(EPOCH + 86_400);
    expect(r.event.recordedAt).toBe(EPOCH + 999_999);
  });

  it("带上规则版本、时区、writerId 和 activityDay", () => {
    const r = classify(input());
    if (r.kind !== "completion") throw new Error("应当是完成");
    expect(r.event.policyVersion).toBe("pol-test00000");
    expect(r.event.timezone).toBe("UTC");
    expect(r.event.writerId).toBe("w-test");
    expect(r.event.eventId).toBe("evt-test");
  });
});

describe("跨午夜归属（§7.2 那个例子）", () => {
  const tz = "America/Los_Angeles";
  const policyLA = { ...POLICY, ...defaultPolicyParams(tz) };

  it("23:55 开始、次日 00:05 AC → 活动与下次日期都归次日", () => {
    // 2026-11-17 00:05 PST = 2026-11-17T08:05Z
    const ts = Math.floor(Date.UTC(2026, 10, 17, 8, 5) / 1000);
    const r = classify(
      input({
        policy: policyLA,
        record: record({ submittedAt: ts }),
        meta: scheduled({ stage: 0, dueAt: "2026-11-16", timezone: tz }),
      }),
    );
    if (r.kind !== "completion") throw new Error("应当是完成");
    expect(r.event.activityDay).toBe("2026-11-17");
    expect(r.schedule.dueAt).toBe("2026-11-20"); // 从 17 日 +3，不是从 16 日
  });

  it("UTC 下同一时刻会算成 17 日的 08:05 —— 所以时区必须来自规则，不能来自宿主", () => {
    const ts = Math.floor(Date.UTC(2026, 10, 17, 8, 5) / 1000);
    const r = classify(
      input({ record: record({ submittedAt: ts }), meta: scheduled({ stage: 0, dueAt: "2026-11-16" }) }),
    );
    if (r.kind !== "completion") throw new Error("应当是完成");
    expect(r.event.timezone).toBe("UTC");
    expect(r.event.activityDay).toBe("2026-11-17");
  });
});

describe("轮次方式（§6 表格：本轮未完成的题自动抵扣）", () => {
  const notDue = (): CardMeta => ({
    ...(migrated as unknown as CardMeta),
    schedule: { ...(migrated as unknown as CardMeta).schedule, state: "scheduled", stage: 2, dueAt: "2099-01-01" },
  });

  it("没到期但在本轮没做 → 完成，阶段照常推进", () => {
    const out = classify(input({ meta: notDue(), queued: true }));
    expect(out.kind).toBe("completion");
    if (out.kind === "completion") {
      expect(out.event.type).toBe("ReviewCompleted");
      expect(out.schedule.stage).toBe(3);
    }
  });

  it("不在本轮 / 本轮已做 → 照旧 notDue", () => {
    expect(classify(input({ meta: notDue(), queued: false }))).toEqual({ kind: "activityOnly", reason: "notDue" });
  });

  it("同日去重压过轮次", () => {
    const day = "2023-11-15";
    expect(classify(input({ meta: notDue(), queued: true, alreadyAdvancedOn: day })))
      .toEqual({ kind: "activityOnly", reason: "sameDayAlreadyAdvanced" });
  });
});

describe("事件的 cardId 由调用方给（spec §5：cardId 只有一条规则）", () => {
  it("slug 改名后题库里还是老文件夹 → 事件记在老文件夹，不按新 slug 算", () => {
    const r = classify(input({ record: record({ slug: "new" }), cardId: "lc-0001-old" }));
    expect(r.kind).toBe("completion");
    if (r.kind === "completion") expect(r.event.cardId).toBe("lc-0001-old");
  });
});

describe("通用 completion（spec 2026-12-03 §5）", () => {
  it("来源给了 eventFields（LeetCode）→ 事件带 problemId / slug / submissionId，不带 externalId", () => {
    const r = classify(input());
    if (r.kind !== "completion") throw new Error("应当是完成");
    expect(r.event).toMatchObject({ problemId: 1, slug: "two-sum", submissionId: "s1" });
    expect(r.event).not.toHaveProperty("externalId");
  });

  it("没给 eventFields 的来源 → 事件记 externalId", () => {
    const c = { cardId: "note-x", externalId: "blob-1", at: EPOCH + 86_400, accepted: true };
    const r = classify({ ...input(), completion: c });
    if (r.kind !== "completion") throw new Error("应当是完成");
    expect(r.event).toMatchObject({ cardId: "note-x", externalId: "blob-1", occurredAt: EPOCH + 86_400 });
    expect(r.event).not.toHaveProperty("problemId");
  });
});
