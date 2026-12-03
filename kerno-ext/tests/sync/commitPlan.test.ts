import type { Round } from "../../src/practice/round.js";
import { decodeMeta, encodeMeta } from "../../src/domain/metaCodec.js";
/** 写 v3 之后再读回来的样子：比较「别的字段一个不动」用（spec §13） */
const norm = (m: object) => decodeMeta(JSON.stringify(encodeMeta(decodeMeta(JSON.stringify(m))!)))!;
import { ANY_SCOPE } from "../../src/practice/candidates.js";
import { readFileSync } from "node:fs";
import { cardIdFor } from "../../src/domain/paths.js";
import { describe, expect, it } from "vitest";
import { jsonFile, opCardId, planCommit, requiredPaths } from "../../src/sync/commitPlan.js";
import type {
  CapturedOp,
  CompletionEvent,
  OutboxOp,
  CardMeta,
  Schedule,
  SubmissionRecord,
} from "../../src/domain/types.js";

const MIGRATED_RAW = readFileSync(new URL("../fixtures/meta-migrated-0001.json", import.meta.url), "utf8");
const TS = Math.floor(Date.UTC(2026, 10, 29, 10, 0) / 1000); // 2026-11-29 UTC

function record(over: Partial<SubmissionRecord> = {}): SubmissionRecord {
  return {
    submissionId: "9001",
    problemId: 1,
    slug: "two-sum",
    lang: "python3",
    status: "Accepted",
    accepted: true,
    submittedAt: TS,
    capturedAt: TS + 10,
    ...over,
  };
}

function event(over: Partial<CompletionEvent> = {}): CompletionEvent {
  return {
    eventId: "evt-1",
    type: "ReviewCompleted",
    occurredAt: TS,
    recordedAt: TS + 10,
    cardId: cardIdFor(1, "two-sum"),
    problemId: 1,
    slug: "two-sum",
    submissionId: "9001",
    source: "free",
    attemptId: null,
    originPlanId: null,
    creditedPlanItems: [],
    policyVersion: "pol-test00000",
    timezone: "UTC",
    activityDay: "2026-11-29",
    writerId: "w-1",
    ...over,
  };
}

const schedule: Schedule = {
  method: "interval",
  state: "scheduled",
  stage: 1,
  dueAt: "2026-12-02",
  lastCompletedAt: TS,
  timezone: "UTC",
  policyVersion: "pol-test00000",
  projectionVersion: 1,
};

function captured(over: Partial<CapturedOp> = {}): CapturedOp {
  return {
    kind: "captured",
    record: record(),
    event: event(),
    schedule,
    code: { lang: "python3", content: "class Solution:\n    pass\n" },
    metaSeed: null,
    ...over,
  };
}

function plan(ops: OutboxOp[], existing: Record<string, string | null> = {}) {
  return planCommit({ ops, existing, writerId: "w-1", opId: "op-1", timezone: "UTC", today: "2026-11-29" });
}

describe("jsonFile", () => {
  it("和迁移产出逐字节一致 —— 不改语义就不该产生 diff", () => {
    expect(jsonFile(JSON.parse(MIGRATED_RAW))).toBe(MIGRATED_RAW);
  });
});

describe("requiredPaths", () => {
  it("列出提交前必须先读的路径", () => {
    expect(requiredPaths([captured()], "UTC").sort()).toEqual(
      [
        "activity/submissions/2026-11.jsonl",
        "cards/lc-0001-two-sum/meta.json",
        "reviews/2026-11.jsonl",
      ].sort(),
    );
  });
});

describe("JSONL 追加", () => {
  it("当月文件不存在就新建一行", () => {
    const { files } = plan([captured()]);
    const subs = files.find((f) => f.path === "activity/submissions/2026-11.jsonl");
    expect(subs?.content).toBe(JSON.stringify(record()) + "\n");
  });

  it("已有内容时接在后面，原有行一字不改", () => {
    const old = '{"submissionId":"8000"}\n';
    const { files } = plan([captured()], { "activity/submissions/2026-11.jsonl": old });
    const subs = files.find((f) => f.path === "activity/submissions/2026-11.jsonl");
    expect(subs?.content.startsWith(old)).toBe(true);
    expect(subs?.content.trimEnd().split("\n")).toHaveLength(2);
  });

  it("远端已经有这条提交就不再追加 —— 响应丢失后的重试不能补第二份", () => {
    const old = JSON.stringify(record()) + "\n";
    const { files } = plan([captured()], { "activity/submissions/2026-11.jsonl": old });
    expect(files.find((f) => f.path === "activity/submissions/2026-11.jsonl")).toBeUndefined();
  });

  it("远端已经有这条完成事件就不再追加", () => {
    const old = JSON.stringify(event()) + "\n";
    const { files } = plan([captured()], { "reviews/2026-11.jsonl": old });
    expect(files.find((f) => f.path === "reviews/2026-11.jsonl")).toBeUndefined();
  });

  it("缺尾换行的旧文件不会被粘成一行", () => {
    const old = '{"submissionId":"8000"}';
    const { files } = plan([captured()], { "activity/submissions/2026-11.jsonl": old });
    const subs = files.find((f) => f.path === "activity/submissions/2026-11.jsonl");
    expect(subs?.content.split("\n").filter(Boolean)).toHaveLength(2);
  });

  it("月份跟着当地日走", () => {
    // 2026-12-01 03:00 UTC = 2026-11-30 19:00 PST
    const ts = Math.floor(Date.UTC(2026, 11, 1, 3) / 1000);
    const { files } = planCommit({
      ops: [captured({ record: record({ submittedAt: ts }), event: null, schedule: null })],
      existing: {},
      writerId: "w-1",
      opId: "op-1",
      timezone: "America/Los_Angeles",
      today: "2026-11-30",
    });
    expect(files.some((f) => f.path === "activity/submissions/2026-11.jsonl")).toBe(true);
  });
});

describe("meta.json 合并", () => {
  it("写入 schedule、推进 lastAcceptedAt；不再追加代码，其余字段一字不动", () => {
    const { files } = plan([captured()], { "cards/lc-0001-two-sum/meta.json": MIGRATED_RAW });
    const meta = decodeMeta(files.find((f) => f.path === "cards/lc-0001-two-sum/meta.json")!.content)!;
    const before = decodeMeta(MIGRATED_RAW)!;

    expect(meta.schedule).toEqual(schedule);
    expect(meta.lastCompletedAt).toBe(TS);
    expect(meta.firstCompletedAt).toBe(before.firstCompletedAt);
    // 不存代码（2026-12-02）：不追加 solutions、不写解法文件；写 v3 时旧字段去掉（spec §13）
    expect(meta.solutions).toBeUndefined();
    expect(meta.updatedAt).toBe(TS);
    expect(files.some((f) => /solution_/.test(f.path))).toBe(false);
    expect(meta.attrs["题型"]).toEqual(before.attrs["题型"]);
    expect(meta.title).toBe(before.title);
  });

  it("lastAcceptedAt 只前进，不被更早的回填拉回去", () => {
    const { files } = plan([captured({ record: record({ submittedAt: 1 }), event: null, schedule: null })], {
      "cards/lc-0001-two-sum/meta.json": MIGRATED_RAW,
    });
    const meta = decodeMeta(files.find((f) => f.path === "cards/lc-0001-two-sum/meta.json")!.content)!;
    expect(meta.lastCompletedAt).toBe(decodeMeta(MIGRATED_RAW)!.lastCompletedAt);
    expect(meta.firstCompletedAt).toBe(1);
  });

  const seedSchedule: Schedule = {
    method: null,
    state: "waitingForFirstReview",
    stage: null,
    dueAt: null,
    lastCompletedAt: null,
    timezone: null,
    policyVersion: null,
    projectionVersion: 1,
  };

  it("仓库里没有这道题时用 metaSeed 新建", () => {
    const seed: CardMeta = {
      schemaVersion: 1,
      cardId: cardIdFor(3684, "maximize-sum"),
      kind: "leetcode",
      lc: { problemId: 3684, slug: "maximize-sum" },
      title: "Maximize Sum",
      attrs: { 难度: ["Medium"] },
      tags: [],
      createdAt: null,
      updatedAt: null,
      firstCompletedAt: null,
      lastCompletedAt: null,
      promptOrigin: null,
      solutions: [],
      schedule: seedSchedule,
    };
    const op = captured({
      record: record({ problemId: 3684, slug: "maximize-sum", submissionId: "9100" }),
      event: event({ type: "NewProblemSolved", cardId: cardIdFor(3684, "maximize-sum"), problemId: 3684, slug: "maximize-sum", submissionId: "9100" }),
      schedule: { ...schedule, stage: 0, dueAt: "2026-11-30" },
      metaSeed: seed,
    });
    const { files } = plan([op]);
    const meta = decodeMeta(files.find((f) => f.path === "cards/lc-3684-maximize-sum/meta.json")!.content)!;
    expect(meta.firstCompletedAt).toBe(TS);
    expect(meta.schedule.stage).toBe(0);
    expect(meta.attrs["难度"]).toEqual(["Medium"]);
    expect(files.some((f) => /solution_/.test(f.path))).toBe(false);
  });

  it("升级前排进 outbox 的旧扁平种子（ProblemMeta 形状）照样能建（core-generic §6 读的时候补）", () => {
    const legacy = {
      schemaVersion: 2, domain: "leetcode", cardId: cardIdFor(3684, "maximize-sum"), kind: "leetcode",
      problemId: 3684, slug: "maximize-sum", title: "Maximize Sum", difficulty: "Medium",
      techniques: null, companies: null, firstAcceptedAt: TS, lastAcceptedAt: TS, createdAt: TS, updatedAt: TS,
      noteTags: [], schedule: seedSchedule,
    } as unknown as CardMeta;
    const op = captured({
      record: record({ problemId: 3684, slug: "maximize-sum", submissionId: "9100" }),
      event: event({ type: "NewProblemSolved", cardId: cardIdFor(3684, "maximize-sum"), problemId: 3684, slug: "maximize-sum", submissionId: "9100" }),
      schedule: { ...schedule, stage: 0, dueAt: "2026-11-30" },
      metaSeed: legacy,
    });
    const raw = plan([op]).files.find((f) => f.path === "cards/lc-3684-maximize-sum/meta.json")!.content;
    const written = JSON.parse(raw) as Record<string, unknown>;
    expect(written.leetcode).toEqual({ problemId: 3684, slug: "maximize-sum", difficulty: "Medium", firstAcceptedAt: TS, lastAcceptedAt: TS });
    expect(written.groups).toEqual({});
    expect(written.kind).toBe("leetcode");
  });

});

describe("captured op 带 cardId（spec §5：cardId 只有一条规则）", () => {
  const RENAMED = "cards/lc-0001-old/meta.json";
  const oldMeta = (() => {
    const m = JSON.parse(MIGRATED_RAW) as Record<string, unknown>;
    return jsonFile(m);
  })();

  it("带 cardId → requiredPaths 和 meta 合并都按它找，不按题号 + slug 算", () => {
    const op = captured({ cardId: "lc-0001-old", record: record({ slug: "new" }), event: event({ cardId: "lc-0001-old", slug: "new" }) });
    expect(requiredPaths([op], "UTC")).toContain(RENAMED);
    expect(requiredPaths([op], "UTC")).not.toContain("cards/lc-0001-new/meta.json");
    const { files } = plan([op], { [RENAMED]: oldMeta });
    expect(files.some((f) => f.path === RENAMED)).toBe(true);
    expect(files.some((f) => f.path.startsWith("cards/lc-0001-new/"))).toBe(false);
  });

  it("slug 改名：题库文件夹 lc-0001-old、提交 slug new，带种子也不种第二张卡", () => {
    const seed: CardMeta = { ...decodeMeta(MIGRATED_RAW)!, cardId: cardIdFor(1, "new"), lc: { problemId: 1, slug: "new" } };
    const op = captured({
      cardId: "lc-0001-old",
      record: record({ slug: "new" }),
      event: null,
      schedule: null,
      metaSeed: seed,
    });
    const { files } = plan([op], { [RENAMED]: oldMeta, "cards/lc-0001-new/meta.json": null });
    expect(files.some((f) => f.path.startsWith("cards/lc-0001-new/"))).toBe(false);
  });

  it("旧队列里没 cardId 的 op 照旧按题号 + slug 找", () => {
    const op = captured();
    expect(op.cardId).toBeUndefined();
    expect(requiredPaths([op], "UTC")).toContain("cards/lc-0001-two-sum/meta.json");
    const { files } = plan([op], { "cards/lc-0001-two-sum/meta.json": MIGRATED_RAW });
    expect(files.some((f) => f.path === "cards/lc-0001-two-sum/meta.json")).toBe(true);
  });

  it("题号没解析出来（problemId null）→ 不碰任何 meta", () => {
    const op = captured({ record: record({ problemId: null }), event: null, schedule: null });
    expect(requiredPaths([op], "UTC").some((p) => p.startsWith("cards/"))).toBe(false);
  });
});

describe("只归档的提交", () => {
  it("非 AC 终态只进 submissions，不碰 reviews 和代码", () => {
    const op = captured({
      record: record({ accepted: false, status: "Wrong Answer" }),
      event: null,
      schedule: null,
      code: null,
    });
    const { files } = plan([op], { "cards/lc-0001-two-sum/meta.json": MIGRATED_RAW });
    expect(files.some((f) => f.path === "reviews/2026-11.jsonl")).toBe(false);
    expect(files.some((f) => f.path.startsWith("cards/lc-0001-two-sum/solution_"))).toBe(false);
    // 它不改 meta 的任何字段（不是 AC，没有 schedule，没有代码），
    // 所以合并结果和远端一字不差 —— 这个文件根本不该进计划。
    expect(files.some((f) => f.path === "cards/lc-0001-two-sum/meta.json")).toBe(false);
  });
});

describe("coverage 与 connect", () => {
  it("coverage 单独成文件", () => {
    const { files } = plan([
      {
        kind: "coverage",
        coverage: {
          schemaVersion: 1,
          account: "echo",
          newestSubmittedAt: TS,
          oldestCoveredAt: 1,
          lastCaptureAt: TS,
          incomplete: true,
          incompleteReason: "firstCaptureLookbackLimit",
        },
      },
    ]);
    const f = files.find((x) => x.path === "activity/coverage.json");
    expect(f).toBeDefined();
    expect(JSON.parse(f!.content).incompleteReason).toBe("firstCaptureLookbackLimit");
  });

  it("connect 写 journey 与不可变的策略快照，且 journey 的未知字段透传", () => {
    const existingJourney =
      JSON.stringify(
        {
          schemaVersion: 1,
          domain: "leetcode",
          contentRoot: "cards",
          createdAt: "2026-11-29T03:24:38+00:00",
          migratedFrom: "Problems/",
          activeWriterId: null,
          captureEpochStartedAt: null,
          currentPolicyVersion: null,
        },
        null,
        1,
      ) + "\n";
    const { files } = plan(
      [
        {
          kind: "connect",
          event: null,
          journey: {
            schemaVersion: 1,
            domain: "leetcode",
            contentRoot: "cards",
            createdAt: "2026-11-29T03:24:38+00:00",
            activeWriterId: "w-1",
            captureEpochStartedAt: TS,
            currentPolicyVersion: "pol-test00000",
          },
          policy: {
            schemaVersion: 1,
            policyVersion: "pol-test00000",
            createdAt: TS,
            method: "interval",
            intervals: [1, 3, 7, 14, 30, 60],
            lastStageRepeats: true,
            overdueResetsStage: false,
            sameDayDedupe: "oneAdvancePerLocalDay",
            timezone: "UTC",
          },
        },
      ],
      { "journey.json": existingJourney },
    );
    const journey = JSON.parse(files.find((f) => f.path === "journey.json")!.content);
    expect(journey.activeWriterId).toBe("w-1");
    expect(journey.captureEpochStartedAt).toBe(TS);
    expect(journey.migratedFrom).toBe("Problems/"); // 迁移留下的字段不能被覆盖掉
    expect(files.some((f) => f.path === "policies/pol-test00000.json")).toBe(true);
  });
});

describe("commit message", () => {
  it("带两个 trailer，响应丢失时靠 op id 确认", () => {
    const { message } = plan([
      captured(),
      captured({ record: record({ submissionId: "9002" }), event: null, schedule: null }),
    ]);
    expect(message.split("\n")[0]).toBe("kerno: 归档 2 条提交 · 完成 1 题 · 2026-11-29");
    expect(message).toContain("Kerno-Op-Id: op-1");
    expect(message).toContain("Kerno-Writer: w-1");
  });
});

describe("无关文件", () => {
  it("计划里只有自己要改的路径 —— 其余一概不出现，靠 base_tree 留着", () => {
    const { files } = plan([captured()], {
      "cards/lc-0001-two-sum/meta.json": MIGRATED_RAW,
      "cards/lc-0001-two-sum/notes.md": "我自己写的笔记",
      "cards/lc-0001-two-sum/README.md": "LeetHub 写的题面",
    });
    const paths = files.map((f) => f.path);
    expect(paths).not.toContain("cards/lc-0001-two-sum/notes.md");
    expect(paths).not.toContain("cards/lc-0001-two-sum/README.md");
  });
});

describe("内容没变就不写", () => {
  it("重推同一条队列时，和远端一字不差的文件不进计划 —— 否则产生一个空 commit", () => {
    const journey = {
      schemaVersion: 1 as const,
      domain: "leetcode" as const,
      contentRoot: "cards",
      createdAt: "2026-11-29T03:24:38+00:00",
      activeWriterId: "w-1",
      captureEpochStartedAt: TS,
      currentPolicyVersion: "pol-test00000",
    };
    const policy = {
      schemaVersion: 1 as const,
      policyVersion: "pol-test00000",
      createdAt: TS,
      method: "interval" as const,
      intervals: [1, 3, 7, 14, 30, 60],
      lastStageRepeats: true,
      overdueResetsStage: false,
      sameDayDedupe: "oneAdvancePerLocalDay" as const,
      timezone: "UTC",
    };
    const first = plan([{ kind: "connect", journey, policy, event: null }]);
    expect(first.files.length).toBe(2);

    // 把第一次的产物当作远端现状，再推一次同样的 op
    const existing = Object.fromEntries(first.files.map((f) => [f.path, f.content]));
    const again = plan([{ kind: "connect", journey, policy, event: null }], existing);
    expect(again.files).toEqual([]);
  });

  it("内容确实变了就照写", () => {
    const meta = JSON.parse(MIGRATED_RAW) as Record<string, unknown>;
    const { files } = plan([captured()], {
      "cards/lc-0001-two-sum/meta.json": JSON.stringify(meta),
    });
    expect(files.some((f) => f.path === "cards/lc-0001-two-sum/meta.json")).toBe(true);
  });
});

describe("策略变更进同一个 commit", () => {
  const journey = {
    schemaVersion: 1 as const,
    domain: "leetcode" as const,
    contentRoot: "cards",
    createdAt: "2026-11-29T03:24:38+00:00",
    activeWriterId: "w-1",
    captureEpochStartedAt: TS,
    currentPolicyVersion: "pol-test00000",
  };
  const policy = {
    schemaVersion: 1 as const,
    policyVersion: "pol-test00000",
    createdAt: TS,
    method: "interval" as const,
    intervals: [1, 3, 7, 14, 30, 60],
    lastStageRepeats: true,
    overdueResetsStage: false,
    sameDayDedupe: "oneAdvancePerLocalDay" as const,
    timezone: "UTC",
  };
  const event = {
    eventId: "evt-p1",
    type: "PolicyActivated" as const,
    fromPolicyVersion: "pol-old",
    toPolicyVersion: policy.policyVersion,
    occurredAt: TS,
    writerId: "w-1",
  };

  it("PolicyActivated 和策略快照进同一个 commit", () => {
    const { files } = plan([{ kind: "connect", journey, policy, event }]);
    const paths = files.map((f) => f.path);
    expect(paths).toContain("policies/pol-test00000.json");
    expect(paths).toContain("reviews/2026-11.jsonl");
    expect(files.find((f) => f.path === "reviews/2026-11.jsonl")!.content).toContain("PolicyActivated");
  });

  it("事件按 eventId 幂等 —— 重推不会写第二条", () => {
    const op = { kind: "connect" as const, journey, policy, event };
    const first = plan([op]);
    const existing = Object.fromEntries(first.files.map((f) => [f.path, f.content]));
    expect(plan([op], existing).files).toEqual([]);
  });

  it("没有事件的 connect 照旧 —— 第一次连接不产生 PolicyActivated 也合法", () => {
    const { files } = plan([{ kind: "connect", journey, policy, event: null }]);
    expect(files.some((f) => f.path === "reviews/2026-11.jsonl")).toBe(false);
  });
});

describe("每日计划进同一个 commit（§7）", () => {
  const dailyPlan = {
    schemaVersion: 1 as const,
    planId: "plan-2026-11-29",
    revision: 1,
    versionRef: "plans/versions/plan-2026-11-29/1.json",
    date: "2026-11-29",
    timezone: "UTC",
    items: [
      { itemId: "plan-2026-11-29:review:lc-0001-two-sum", cardId: "lc-0001-two-sum", kind: "review" as const, status: "done" as const, creditedBy: "evt-1" },
    ],
  };
  const planVersion = {
    schemaVersion: 1 as const,
    planId: "plan-2026-11-29",
    revision: 1,
    createdAt: TS,
    date: "2026-11-29",
    timezone: "UTC",
    settings: { mode: "review" as const, reviewLimit: 20, newGoal: 0 },
    policyVersion: "pol-test00000",
    itemOrder: ["plan-2026-11-29:review:1"],
    roundRef: null,
  };

  it("完成日志、meta 调度、每日计划在同一次提交里", () => {
    const { files } = plan([
      captured({ event: event({ creditedPlanItems: ["plan-2026-11-29:review:1"] }) }),
      { kind: "plan", plan: dailyPlan, version: planVersion },
    ], { "cards/lc-0001-two-sum/meta.json": MIGRATED_RAW });
    const paths = files.map((f) => f.path);
    expect(paths).toContain("reviews/2026-11.jsonl");
    expect(paths).toContain("cards/lc-0001-two-sum/meta.json");
    expect(paths).toContain("plans/daily/2026-11-29.json");
    expect(paths).toContain("plans/versions/plan-2026-11-29/1.json");
  });

  it("完成事件带上它抵扣的计划项", () => {
    const { files } = plan([captured({ event: event({ creditedPlanItems: ["plan-2026-11-29:review:1"] }) })]);
    expect(files.find((f) => f.path === "reviews/2026-11.jsonl")!.content).toContain("plan-2026-11-29:review:1");
  });

  it("旧版本快照不被覆盖 —— 新 revision 是新文件", () => {
    const existing = { "plans/versions/plan-2026-11-29/1.json": '{"revision":1}\n' };
    const { files } = plan(
      [{ kind: "plan", plan: { ...dailyPlan, revision: 2, versionRef: "plans/versions/plan-2026-11-29/2.json" },
         version: { ...planVersion, revision: 2 } }],
      existing,
    );
    const paths = files.map((f) => f.path);
    expect(paths).toContain("plans/versions/plan-2026-11-29/2.json");
    expect(paths).not.toContain("plans/versions/plan-2026-11-29/1.json");
  });

  it("抵扣只改日计划，不碰版本快照 —— 完成一道题不是换一套设置", () => {
    const { files } = plan([{ kind: "plan", plan: dailyPlan, version: null }]);
    const paths = files.map((f) => f.path);
    expect(paths).toEqual(["plans/daily/2026-11-29.json"]);
  });

  it("version 为 null 时不把版本文件算进要读的路径", () => {
    expect(requiredPaths([{ kind: "plan", plan: dailyPlan, version: null }], "UTC")).toEqual([
      "plans/daily/2026-11-29.json",
    ]);
  });

  it("计划没变就不写 —— 重推不产生空 commit", () => {
    const first = plan([{ kind: "plan", plan: dailyPlan, version: planVersion }]);
    const existing = Object.fromEntries(first.files.map((f) => [f.path, f.content]));
    expect(plan([{ kind: "plan", plan: dailyPlan, version: planVersion }], existing).files).toEqual([]);
  });
});

describe("公司标签进 meta.json（2B-3 #27 的探针结果：这个字段拿得到）", () => {
  // 文件里的形状（v1 扁平），不是 CardMeta
  const base: Record<string, unknown> = { ...(JSON.parse(MIGRATED_RAW) as Record<string, unknown>), companies: null };
  const metaAt = (files: { path: string; content: string }[]) =>
    decodeMeta(files.find((f) => f.path === "cards/lc-0001-two-sum/meta.json")!.content)!;

  const companies = (over: Partial<{ cardId: string; problemId: number; slug: string; companies: string[] }> = {}): OutboxOp => ({
    kind: "companies",
    updates: [{ cardId: cardIdFor(1, "two-sum"), problemId: 1, slug: "two-sum", companies: ["Google", "Amazon"], ...over }],
  });

  it("要先读到的路径里有这道题的 meta", () => {
    expect(requiredPaths([companies()], "UTC")).toEqual(["cards/lc-0001-two-sum/meta.json"]);
  });

  it("写进 companies，别的字段一个不动", () => {
    const { files } = plan([companies()], { "cards/lc-0001-two-sum/meta.json": jsonFile(base) });
    const m = metaAt(files);
    expect(m.attrs["公司"]).toEqual(["Google", "Amazon"]);
    const { 公司: _c, ...rest } = m.attrs;
    expect({ ...m, attrs: rest }).toEqual(norm(base));
  });

  it("空数组是「问过了，这题没有公司」—— 和 null 不是一回事，要写下去", () => {
    const { files } = plan([companies({ companies: [] })], {
      "cards/lc-0001-two-sum/meta.json": jsonFile(base),
    });
    expect(metaAt(files).attrs["公司"]).toEqual([]);
  });

  it("值没变就不写 —— 重试不该产生一个内容相同的 commit", () => {
    const filled = jsonFile({ ...base, companies: ["Google", "Amazon"] });
    const { files } = plan([companies()], { "cards/lc-0001-two-sum/meta.json": filled });
    expect(files).toEqual([]);
  });

  it("远端没有这道题就跳过 —— 不靠一次公司查询凭空造一道题出来", () => {
    const { files } = plan([companies()], { "cards/lc-0001-two-sum/meta.json": null });
    expect(files).toEqual([]);
  });

  it("和同一轮的采集合并进同一个 meta —— 两个 op 不互相覆盖", () => {
    // 顺序故意反着放：公司在采集之前。planCommit 对公司走第二遍，
    // 所以它不该依赖 ops 的先后。
    const { files } = plan([companies(), captured()], {
      "cards/lc-0001-two-sum/meta.json": jsonFile(base),
    });
    const m = metaAt(files);
    expect(m.attrs["公司"]).toEqual(["Google", "Amazon"]);
    expect(m.schedule).toEqual(schedule); // 采集那一半也还在
  });

  it("一次可以带很多道题 —— 回填 414 道走的是这条路", () => {
    const second = { ...base, problemId: 2, slug: "add-two-numbers" };
    const { files } = plan(
      [{ kind: "companies", updates: [
        { cardId: cardIdFor(1, "two-sum"), problemId: 1, slug: "two-sum", companies: ["Google"] },
        { cardId: cardIdFor(2, "add-two-numbers"), problemId: 2, slug: "add-two-numbers", companies: [] },
      ] }],
      {
        "cards/lc-0001-two-sum/meta.json": jsonFile(base),
        "cards/lc-0002-add-two-numbers/meta.json": jsonFile(second),
      },
    );
    expect(files.map((f) => f.path).sort()).toEqual([
      "cards/lc-0001-two-sum/meta.json",
      "cards/lc-0002-add-two-numbers/meta.json",
    ]);
  });

  it("commit message 说的是公司，不是「归档 0 条提交 · 完成 0 题」", () => {
    const { message } = plan([companies()], { "cards/lc-0001-two-sum/meta.json": jsonFile(base) });
    expect(message).toContain("公司标签 1 题");
  });
});

describe("LeetCode 标签（2026-12-03：题型 = topicTags，难度以 LeetCode 为准）", () => {
  // 文件里的形状（v1 扁平），不是 CardMeta
  const base: Record<string, unknown> = {
    ...(JSON.parse(MIGRATED_RAW) as Record<string, unknown>),
    companies: ["Meta"],
    techniques: ["数组双指针"],
    difficulty: null,
  };
  const metaAt = (files: { path: string; content: string }[]) =>
    decodeMeta(files.find((f) => f.path === "cards/lc-0001-two-sum/meta.json")!.content)!;
  const tags = (over: Record<string, unknown> = {}): OutboxOp => ({
    kind: "companies",
    updates: [{
      cardId: cardIdFor(1, "two-sum"), problemId: 1, slug: "two-sum",
      companies: ["Google"], techniques: ["Array", "Hash Table"], difficulty: "Easy", ...over,
    }],
  });
  const at = (m: Record<string, unknown>) => ({ "cards/lc-0001-two-sum/meta.json": jsonFile(m) });

  it("题型整个替换成 LeetCode 的（旧中文值不留）", () => {
    const m = metaAt(plan([tags()], at(base)).files);
    expect(m.attrs["题型"]).toEqual(["Array", "Hash Table"]);
    expect(m.attrs["公司"]).toEqual(["Google"]);
  });

  it("LeetCode 没有题型 → 写 []（问过了、没有），不留旧值", () => {
    expect(metaAt(plan([tags({ techniques: [] })], at(base)).files).attrs["题型"]).toEqual([]);
  });

  it("LeetCode 回 [] 公司时不抹掉已有的公司", () => {
    expect(metaAt(plan([tags({ companies: [] })], at(base)).files).attrs["公司"]).toEqual(["Meta"]);
  });

  it("难度：缺了补上；不一样以 LeetCode 为准；LeetCode 给 null 不动", () => {
    expect(metaAt(plan([tags()], at(base)).files).attrs["难度"]).toEqual(["Easy"]);
    expect(metaAt(plan([tags({ difficulty: "Medium" })], at({ ...base, difficulty: "Easy" })).files).attrs["难度"]).toEqual(["Medium"]);
    expect(metaAt(plan([tags({ difficulty: null })], at({ ...base, difficulty: "Hard" })).files).attrs["难度"]).toEqual(["Hard"]);
  });

  it("题名：LeetCode 给了英文题名就写进 title；没给不动", () => {
    expect(metaAt(plan([tags({ title: "Two Sum" })], at({ ...base, title: "two-sum" })).files).title).toBe("Two Sum");
    expect(metaAt(plan([tags()], at({ ...base, title: "Two Sum" })).files).title).toBe("Two Sum");
  });

  it("没有 techniques 键的旧队列条目不碰题型", () => {
    const old: OutboxOp = { kind: "companies", updates: [{ cardId: cardIdFor(1, "two-sum"), problemId: 1, slug: "two-sum", companies: ["Google"] }] };
    expect(metaAt(plan([old], at(base)).files).attrs["题型"]).toEqual(["数组双指针"]);
  });

  it("commit message 说的是 LeetCode 标签", () => {
    expect(plan([tags()], at(base)).message).toContain("LeetCode 标签 1 题");
  });
});

describe("日计划只能前进（§7：revision 是「现在的样子」）", () => {
  const daily = (revision: number) => ({
    schemaVersion: 1,
    planId: "plan-2026-12-01",
    revision,
    versionRef: `plans/versions/plan-2026-12-01/${revision}.json`,
    date: "2026-12-01" as const,
    timezone: "UTC",
    items: [],
  });

  const version = (revision: number) => ({
    schemaVersion: 1,
    planId: "plan-2026-12-01",
    revision,
    date: "2026-12-01",
    timezone: "UTC",
    itemOrder: [],
    settings: { mode: "review", reviewLimit: 20, newGoal: 0 },
    policyVersion: "pol-test00000",
    roundRef: null,
    createdAt: 1,
  });

  const op = (revision: number): OutboxOp => ({
    kind: "plan",
    plan: daily(revision),
    version: version(revision),
  });

  const DAILY = "plans/daily/2026-12-01.json";
  const pathsOf = (files: { path: string }[]) => files.map((f) => f.path);

  it("远端已经是 10，推 9 时不覆盖日计划", () => {
    const { files } = plan([op(9)], { [DAILY]: jsonFile(daily(10)) });
    expect(pathsOf(files)).not.toContain(DAILY);
  });

  it("但那一版的快照照写 —— 少一份快照，那一版就没法重放（§8.1）", () => {
    const { files } = plan([op(9)], { [DAILY]: jsonFile(daily(10)) });
    expect(pathsOf(files)).toContain("plans/versions/plan-2026-12-01/9.json");
  });

  it("远端是 9，推 10 时照常覆盖", () => {
    const { files } = plan([op(10)], { [DAILY]: jsonFile(daily(9)) });
    expect(pathsOf(files)).toContain(DAILY);
  });

  it("推同一个 revision、内容一字不差 → 不覆盖 —— 重试不该把内容再写一遍", () => {
    const { files } = plan([op(9)], { [DAILY]: jsonFile(daily(9)) });
    expect(pathsOf(files)).not.toContain(DAILY);
  });

  it("**同一个 revision、内容变了（抵扣 / 撤销改了某一项的状态）→ 覆盖**", () => {
    // 抵扣和撤销不升 revision（设置和题目顺序都没变，没有新快照）。原先这里是
    // 严格的 >，于是远端那份一旦建好，打勾、撤销、跨午夜那一发**永远推不上去** ——
    // 本地是对的，iOS 读到的计划一直是「全部待做」。
    const credited = { ...daily(9), items: [{ itemId: "i1", cardId: "lc-0001-two-sum", status: "done" }] };
    const { files } = plan(
      [{ kind: "plan", plan: credited as never, version: null }],
      { [DAILY]: jsonFile(daily(9)) },
    );
    expect(pathsOf(files)).toContain(DAILY);
  });

  it("同一个 revision、比远端小 → 仍然不覆盖（只能前进那条不变）", () => {
    const credited = { ...daily(9), items: [{ itemId: "i1", cardId: "lc-0001-two-sum", status: "done" }] };
    const { files } = plan(
      [{ kind: "plan", plan: credited as never, version: null }],
      { [DAILY]: jsonFile(daily(10)) },
    );
    expect(pathsOf(files)).not.toContain(DAILY);
  });

  it("远端还没有这个文件，第一版照常写", () => {
    const { files } = plan([op(1)], { [DAILY]: null });
    expect(pathsOf(files)).toContain(DAILY);
  });

  it("远端那份读不出 revision（坏 JSON）就照常写 —— 一个坏文件不该卡住今天的计划", () => {
    const { files } = plan([op(3)], { [DAILY]: "{ 这不是 json" });
    expect(pathsOf(files)).toContain(DAILY);
  });
});

describe("单题改期：投影和它的事件进同一个 commit（§5.3 a）", () => {
  const meta = JSON.parse(MIGRATED_RAW) as Record<string, unknown>;
  const newSchedule: Schedule = { ...schedule, dueAt: "2026-12-15" };
  const rebased = {
    eventId: "evt-r1",
    type: "ScheduleRebased" as const,
    reason: "manual" as const,
    cardId: cardIdFor(1, "two-sum"),
    problemId: 1,
    fromDueAt: "2026-12-05",
    toDueAt: "2026-12-15",
    stage: 1,
    occurredAt: TS,
    activityDay: "2026-11-29",
    policyVersion: "pol-test00000",
    timezone: "UTC",
    writerId: "w-1",
  };
  const op: OutboxOp = {
    kind: "reschedule",
    cardId: cardIdFor(1, "two-sum"),
    problemId: 1,
    slug: "two-sum",
    schedule: newSchedule,
    event: rebased,
  };
  const META = "cards/lc-0001-two-sum/meta.json";
  const REVIEWS = "reviews/2026-11.jsonl";

  it("要先读到的路径：那道题的 meta 和当月的 reviews", () => {
    expect(requiredPaths([op], "UTC").sort()).toEqual([META, REVIEWS].sort());
  });

  it("只改 schedule，别的字段一个不动", () => {
    const { files } = plan([op], { [META]: jsonFile(meta) });
    const after = decodeMeta(files.find((f) => f.path === META)!.content)!;
    expect(after.schedule).toEqual(newSchedule);
    expect({ ...after, schedule: meta.schedule }).toEqual(norm(meta));
  });

  it("事件追加进当月的 reviews", () => {
    const { files } = plan([op], { [META]: jsonFile(meta) });
    expect(JSON.parse(files.find((f) => f.path === REVIEWS)!.content.trim())).toEqual(rebased);
  });

  it("两样在同一个 commit —— 分两次推，中间崩一次就对不上", () => {
    const { files } = plan([op], { [META]: jsonFile(meta) });
    expect(files.map((f) => f.path).sort()).toEqual([META, REVIEWS].sort());
  });

  it("远端已经有这条事件、meta 也一致 → 什么都不写（重试不补第二份）", () => {
    const { files } = plan([op], {
      [META]: jsonFile({ ...meta, schedule: newSchedule }),
      [REVIEWS]: JSON.stringify(rebased) + "\n",
    });
    expect(files).toEqual([]);
  });

  it("远端没有这道题就不写 meta —— 改期不构成「新建一道题」的理由", () => {
    const { files } = plan([op], { [META]: null });
    expect(files.some((f) => f.path === META)).toBe(false);
  });
});

describe("撤销一次完成：重算后的投影和撤销事件进同一个 commit（§5.3 b）", () => {
  const meta = JSON.parse(MIGRATED_RAW) as Record<string, unknown>;
  const completed = { ...meta, schedule };
  const waiting: Schedule = { ...(meta.schedule as Schedule), timezone: null, policyVersion: null };
  const voided = {
    eventId: "evt-v1",
    type: "CompletionVoided" as const,
    voidsEventId: "evt-1",
    cardId: cardIdFor(1, "two-sum"),
    problemId: 1,
    occurredAt: TS + 3600,
    activityDay: "2026-11-29",
    writerId: "w-1",
  };
  const op: OutboxOp = { kind: "void", cardId: cardIdFor(1, "two-sum"), problemId: 1, slug: "two-sum", schedule: waiting, event: voided };
  const META = "cards/lc-0001-two-sum/meta.json";
  const REVIEWS = "reviews/2026-11.jsonl";
  const original = JSON.stringify(event()) + "\n";

  it("要先读到的路径：那道题的 meta 和撤销发生那个月的 reviews", () => {
    expect(requiredPaths([op], "UTC").sort()).toEqual([META, REVIEWS].sort());
  });

  it("void op 写 meta.json 的 schedule + 往 reviews 追加事件，在同一个 commit", () => {
    const { files } = plan([op], { [META]: jsonFile(completed), [REVIEWS]: original });
    expect(files.map((f) => f.path).sort()).toEqual([META, REVIEWS].sort());
    const after = decodeMeta(files.find((f) => f.path === META)!.content)!;
    expect(after.schedule).toEqual(waiting);
    expect({ ...after, schedule: completed.schedule }).toEqual(norm(completed));
  });

  it("原事件**还在** —— 撤销是追加，不是删一行", () => {
    const { files } = plan([op], { [META]: jsonFile(completed), [REVIEWS]: original });
    const lines = files.find((f) => f.path === REVIEWS)!.content.trim().split("\n").map((l) => JSON.parse(l));
    expect(lines).toEqual([event(), voided]);
  });

  it("重试不补第二份：远端已经有这条撤销、meta 也一致 → 什么都不写", () => {
    const { files } = plan([op], {
      [META]: jsonFile({ ...meta, schedule: waiting }),
      [REVIEWS]: original + JSON.stringify(voided) + "\n",
    });
    expect(files).toEqual([]);
  });

  it("远端没有这道题 → 不新建（一次撤销不构成「新建一道题」的理由）", () => {
    const { files } = plan([op], { [META]: null });
    expect(files.some((f) => f.path === META)).toBe(false);
  });

  it("commit message 说的是撤销，不是「归档 0 条提交 · 完成 0 题」", () => {
    const { message } = plan([op], { [META]: jsonFile(completed) });
    expect(message).toContain("撤销 1 次完成");
    expect(message).not.toContain("归档 0 条提交");
  });
});

describe("写题解：写之前先比内容（§10.2 对用户正文的那一半）", () => {
  const REVIEW = "cards/lc-0001-two-sum/card.md";
  const IMG = "cards/lc-0001-two-sum/assets/abc123.png";
  const op = (over: Partial<Extract<OutboxOp, { kind: "recap" }>> = {}): OutboxOp => ({
    kind: "recap",
    cardId: cardIdFor(1, "two-sum"),
    problemId: 1,
    slug: "two-sum",
    text: "# 1\n\n新写的",
    baseText: "# 1\n\n原来的",
    images: [],
    ...over,
  });

  it("要先读到的路径：那份 card.md，以及每一张图", () => {
    expect(
      requiredPaths([op({ images: [{ path: IMG, base64: "AAA" }] })], "UTC").sort(),
    ).toEqual([REVIEW, "cards/lc-0001-two-sum/meta.json", IMG].sort());
  });

  it("保存正文：同一个 commit 把正文标签和 updatedAt 写进 meta，meta 换成 v4（spec §13）", () => {
    const META1 = "cards/lc-0001-two-sum/meta.json";
    const { files } = plan([op({ text: "# 1. 两数之和\n\n笔记 #哈希 #面试/字节", savedAt: 2_000_000_000 as never })], {
      [REVIEW]: "# 1\n\n原来的", [META1]: MIGRATED_RAW,
    });
    const raw = JSON.parse(files.find((f) => f.path === META1)!.content);
    expect(raw.schemaVersion).toBe(4);
    expect(raw.updatedAt).toBe(2_000_000_000);
    expect(raw.tags.slice(0, 2)).toEqual(["哈希", "面试/字节"]);
  });

  it("保存正文但仓库里没有 meta → 不造一份", () => {
    const { files } = plan([op()], { [REVIEW]: "# 1\n\n原来的" });
    expect(files.some((f) => f.path.endsWith("meta.json"))).toBe(false);
  });

  it("基准对得上 → 写正文", () => {
    const { files } = plan([op()], { [REVIEW]: "# 1\n\n原来的" });
    expect(files.find((f) => f.path === REVIEW)!.content).toBe("# 1\n\n新写的");
  });

  it("远端没有这个文件、基准是 null → 新建", () => {
    const { files } = plan([op({ baseText: null })], { [REVIEW]: null });
    expect(files.find((f) => f.path === REVIEW)).toBeDefined();
  });

  it("**基准对不上 → 照样写，并报出被覆盖了**（2026-12-01 改口：不再问人）", () => {
    // 原先这里是「零个文件 + 标 conflict + 让人选」。改口的理由：
    // 用 git 当存储白得一件事 —— **被覆盖的那一版在 git 历史里还在**，
    // 所以「覆盖」在这里不等于「丢失」，不值得为它拦住一个人问一句。
    const got = plan([op()], { [REVIEW]: "# 1\n\n别人改的" });
    expect(got.files.find((f) => f.path === REVIEW)!.content).toBe("# 1\n\n新写的");
    expect(got.overwritten).toEqual([REVIEW]);
  });

  it("远端没有这个文件、但基准有值（别人删了它）→ 也照写，也报出来", () => {
    const got = plan([op()], { [REVIEW]: null });
    expect(got.files.find((f) => f.path === REVIEW)).toBeDefined();
    expect(got.overwritten).toEqual([REVIEW]);
  });

  it("没撞上时 overwritten 是空的 —— 别把每次保存都说成「覆盖了别人」", () => {
    expect(plan([op()], { [REVIEW]: "# 1\n\n原来的" }).overwritten).toEqual([]);
  });

  it("撞上了图也照样进同一个 commit —— 半推上去的正文配不上图才是垃圾", () => {
    const got = plan([op({ images: [{ path: IMG, base64: "AAA" }] })], {
      [REVIEW]: "# 1\n\n别人改的",
    });
    expect(got.files.map((f) => f.path).sort()).toEqual([IMG, REVIEW].sort());
  });

  it("别人改了又改回来 → **不算冲突**（这正是比内容而不是比 SHA 的好处）", () => {
    const { files } = plan([op()], { [REVIEW]: "# 1\n\n原来的" });
    expect(files.find((f) => f.path === REVIEW)).toBeDefined();
  });



  it("图和正文在同一个 commit（§8：否则推上去的正文引用一张还没推的图）", () => {
    const { files } = plan([op({ images: [{ path: IMG, base64: "AAA" }] })], {
      [REVIEW]: "# 1\n\n原来的",
      [IMG]: null,
    });
    expect(files.map((f) => f.path).sort()).toEqual([REVIEW, IMG].sort());
  });

  it("图是二进制 —— RepoFile 要标 base64，不然推上去就坏了", () => {
    const { files } = plan([op({ images: [{ path: IMG, base64: "AAA" }] })], {
      [REVIEW]: "# 1\n\n原来的",
      [IMG]: null,
    });
    expect(files.find((f) => f.path === IMG)!.encoding).toBe("base64");
    expect(files.find((f) => f.path === REVIEW)!.encoding ?? "utf-8").toBe("utf-8");
  });

  it("commit message 说的是题解，不是「归档 0 条提交 · 完成 0 题」", () => {
    const { message } = plan([op()], { [REVIEW]: "# 1\n\n原来的" });
    expect(message).toContain("题解 1 题");
  });
});


describe("轮次快照", () => {
  const C1 = "lc-0001-two-sum";
  const C2 = "lc-0002-add-two-numbers";
  const C3 = "lc-0003-longest-substring";
  const round = (over: Partial<Round> = {}): Round => ({
    schemaVersion: 1, roundId: "round-1-2026-11-29", number: 1, startedOn: "2026-11-29",
    timezone: "UTC", createdAt: 1, policyVersion: "pol-r", scope: ANY_SCOPE,
    order: [C1, C2, C3], status: "active", endedOn: null, done: [C1], ...over,
  });
  const PATH = "plans/rounds/round-1-2026-11-29.json";

  it("要先读那个文件", () => {
    expect(requiredPaths([{ kind: "round", round: round() }], "UTC")).toEqual([PATH]);
  });

  it("远端没有 → 原样写", () => {
    const f = plan([{ kind: "round", round: round() }], { [PATH]: null }).files.find((x) => x.path === PATH);
    expect(JSON.parse(f!.content)).toMatchObject({ done: [C1], status: "active" });
  });

  it("done 取远端和本地的并集 —— 重复推、另一端多记的都不丢", () => {
    const remote = JSON.stringify(round({ done: [C2] }));
    const f = plan([{ kind: "round", round: round({ done: [C1] }) }], { [PATH]: remote }).files.find((x) => x.path === PATH);
    expect(JSON.parse(f!.content).done).toEqual([C2, C1]);
  });

  it("远端还是换键之前的数字 done → 按 order 换成卡片再并", () => {
    const remote = JSON.stringify({ ...round(), done: [2, 1] });
    const f = plan([{ kind: "round", round: round({ done: [C1] }) }], { [PATH]: remote }).files.find((x) => x.path === PATH);
    expect(JSON.parse(f!.content).done).toEqual([C2, C1]);
  });

  it("内容一字不差就不写", () => {
    const body = jsonFile(round());
    expect(plan([{ kind: "round", round: round() }], { [PATH]: body }).files.find((x) => x.path === PATH)).toBeUndefined();
  });
});

describe("没有归档、没有完成的提交：说明写改了什么", () => {
  const round = (status: "active" | "stopped", done: string[] = []) => ({
    schemaVersion: 1 as const, roundId: "round-2-2026-12-02", number: 2, startedOn: "2026-12-02", timezone: "UTC",
    createdAt: 0, policyVersion: "p", scope: null as never, order: ["lc-0001-two-sum"], status, endedOn: null, done,
  });
  it("开轮 / 停轮", () => {
    expect(plan([{ kind: "round", round: round("active") }]).message.split("\n")[0]).toBe("kerno: 开第 2 轮 · 2026-11-29");
    expect(plan([{ kind: "round", round: round("stopped") }]).message.split("\n")[0]).toBe("kerno: 停第 2 轮 · 2026-11-29");
  });
  it("什么都认不出时照旧", () => {
    expect(plan([]).message.split("\n")[0]).toBe("kerno: 归档 0 条提交 · 完成 0 题 · 2026-11-29");
  });
});

describe("recapImport：一次导入一个 commit，已有的不覆盖", () => {
  const A = "cards/lc-0001-two-sum/card.md";
  const B = "cards/lc-0347-top-k-frequent-elements/card.md";
  const imp = (): OutboxOp => ({
    kind: "recapImport",
    items: [
      { cardId: cardIdFor(1, "two-sum"), problemId: 1, slug: "two-sum", text: "一" },
      { cardId: cardIdFor(347, "top-k-frequent-elements"), problemId: 347, slug: "top-k-frequent-elements", text: "三四七" },
    ],
  });
  const run = (remotePaths: string[]) =>
    planCommit({
      ops: [imp()], existing: {}, remotePaths: new Set(remotePaths),
      writerId: "w-1", opId: "op-1", timezone: "UTC", today: "2026-11-29",
    });

  it("不要求读任何文件内容（几百篇也不多一个请求）", () => {
    expect(requiredPaths([imp()], "UTC")).toEqual([]);
  });
  it("两项 → 写两个 card.md，同一个 commit", () => {
    const { files, message } = run([]);
    expect(files.map((f) => f.path).sort()).toEqual([A, B].sort());
    expect(files.find((f) => f.path === A)!.content).toBe("一");
    expect(message).toContain("题解 2 题");
  });
  it("远端已有其中一个 → 只写另一个", () => {
    const { files } = run([A]);
    expect(files.map((f) => f.path)).toEqual([B]);
  });
  it("都已有 → 不写文件", () => {
    expect(run([A, B]).files).toEqual([]);
  });
});

describe("seedCards：补 meta（spec §13）", () => {
  const meta = decodeMeta(MIGRATED_RAW)!;
  const op: OutboxOp = { kind: "seedCards", cards: [{ cardId: cardIdFor(1, "two-sum"), problemId: 1, slug: "two-sum", meta }] };
  it("远端没有 meta → 写一份 v4", () => {
    const { files, message } = plan([op], { "cards/lc-0001-two-sum/meta.json": null });
    const f = files.find((x) => x.path === "cards/lc-0001-two-sum/meta.json")!;
    expect(JSON.parse(f.content).schemaVersion).toBe(4);
    expect(message).toContain("补 meta 1 题");
  });
  it("远端已经有 meta → 不碰", () => {
    const { files } = plan([op], { "cards/lc-0001-two-sum/meta.json": MIGRATED_RAW });
    expect(files.some((x) => x.path.endsWith("meta.json"))).toBe(false);
  });
});


describe("review op：跳过 ↔ 恢复复习", () => {
  const meta = JSON.stringify({ schemaVersion: 4, cardId: "n-1", kind: "note", title: "t", tags: [], groups: {}, schedule: { method: null, state: "waitingForFirstReview", stage: null, dueAt: null, lastCompletedAt: null, timezone: null, policyVersion: null, projectionVersion: 1 } });
  const run = (review: boolean, base = meta) =>
    planCommit({ ops: [{ kind: "review", cardId: "n-1", review }], existing: { "cards/n-1/meta.json": base }, writerId: "w", opId: "o", timezone: "UTC", today: "2026-12-02" });
  it("跳过写 review:false；恢复去掉这个键；远端没有 meta 不造", () => {
    const skipped = run(false).files.find((f) => f.path === "cards/n-1/meta.json")!.content;
    expect(JSON.parse(skipped).review).toBe(false);
    const back = run(true, skipped).files.find((f) => f.path === "cards/n-1/meta.json")!.content;
    expect(JSON.parse(back)).not.toHaveProperty("review");
    expect(planCommit({ ops: [{ kind: "review", cardId: "n-1", review: false }], existing: { "cards/n-1/meta.json": null }, writerId: "w", opId: "o", timezone: "UTC", today: "2026-12-02" }).files.filter((f) => f.path.startsWith("cards/"))).toEqual([]);
  });
});

describe("outbox op 以 cardId 为准（core-generic §6）", () => {
  const NOTE = "n-20261203-1200-x";
  const noteMeta = JSON.stringify({ schemaVersion: 4, cardId: NOTE, kind: "note", title: "t", tags: [], groups: {}, schedule: { method: null, state: "waitingForFirstReview", stage: null, dueAt: null, lastCompletedAt: null, timezone: null, policyVersion: null, projectionVersion: 1 } });
  const LC_META = "cards/lc-0022-generate-parentheses/meta.json";
  const LC_CARD = "cards/lc-0022-generate-parentheses/card.md";
  const lcMeta = jsonFile({ ...(JSON.parse(MIGRATED_RAW) as Record<string, unknown>), cardId: "lc-0022-generate-parentheses", problemId: 22, slug: "generate-parentheses" });
  const waiting: Schedule = { ...schedule, state: "waitingForFirstReview", stage: null, dueAt: null };
  const voided = { eventId: "evt-v9", type: "CompletionVoided" as const, voidsEventId: "evt-1", occurredAt: TS, activityDay: "2026-11-29", writerId: "w-1" };
  /** 换键之前排进 outbox 的旧条目：没有 cardId，只有题号 + slug（类型上已不允许，所以绕过类型） */
  const old = (op: Record<string, unknown>): OutboxOp => op as unknown as OutboxOp;

  it("opCardId：有 cardId 用 cardId；只有题号 + slug 用 cardIdFor 补；都没有 → null", () => {
    expect(opCardId({ cardId: NOTE })).toBe(NOTE);
    expect(opCardId({ cardId: "", problemId: 22, slug: "generate-parentheses" })).toBe("lc-0022-generate-parentheses");
    expect(opCardId({ problemId: 22, slug: "generate-parentheses" })).toBe("lc-0022-generate-parentheses");
    expect(opCardId({})).toBeNull();
    expect(opCardId({ problemId: 22 })).toBeNull();
  });

  it("没有题号的 recap（笔记卡）写 cards/<cardId>/card.md 和它的 meta", () => {
    const op: OutboxOp = { kind: "recap", cardId: NOTE, text: "正文 #标签", baseText: null, images: [], savedAt: TS };
    expect(requiredPaths([op], "UTC").sort()).toEqual([`cards/${NOTE}/card.md`, `cards/${NOTE}/meta.json`].sort());
    const { files } = plan([op], { [`cards/${NOTE}/meta.json`]: noteMeta });
    expect(files.find((f) => f.path === `cards/${NOTE}/card.md`)!.content).toBe("正文 #标签");
    const m = JSON.parse(files.find((f) => f.path === `cards/${NOTE}/meta.json`)!.content) as Record<string, unknown>;
    expect(m.tags).toEqual(["标签"]);
    expect(m.updatedAt).toBe(TS);
  });

  it("旧形状 recap（只有 problemId + slug）照样写到 cards/lc-0022-…/", () => {
    const op = old({ kind: "recap", problemId: 22, slug: "generate-parentheses", text: "旧 #回溯", baseText: null, images: [] });
    expect(requiredPaths([op], "UTC").sort()).toEqual([LC_CARD, LC_META].sort());
    const { files } = plan([op], { [LC_META]: lcMeta });
    expect(files.find((f) => f.path === LC_CARD)!.content).toBe("旧 #回溯");
    expect(files.some((f) => f.path === LC_META)).toBe(true);
  });

  it("旧形状 void 照样写 lc- meta 和 reviews", () => {
    const op = old({ kind: "void", problemId: 22, slug: "generate-parentheses", schedule: waiting, event: { ...voided, problemId: 22 } });
    expect(requiredPaths([op], "UTC").sort()).toEqual([LC_META, "reviews/2026-11.jsonl"].sort());
    const { files } = plan([op], { [LC_META]: lcMeta });
    expect(decodeMeta(files.find((f) => f.path === LC_META)!.content)!.schedule).toEqual(waiting);
  });

  it("没有题号的 void（笔记卡）写 cards/<cardId>/meta.json", () => {
    const op: OutboxOp = { kind: "void", cardId: NOTE, schedule: waiting, event: { ...voided, cardId: NOTE } };
    expect(requiredPaths([op], "UTC").sort()).toEqual([`cards/${NOTE}/meta.json`, "reviews/2026-11.jsonl"].sort());
    expect(plan([op], { [`cards/${NOTE}/meta.json`]: noteMeta }).files.map((f) => f.path).sort()).toEqual([`cards/${NOTE}/meta.json`, "reviews/2026-11.jsonl"].sort());
  });

  it("旧形状 recapImport 项照样写到 lc- 文件夹；新项只要 cardId", () => {
    const op = old({ kind: "recapImport", items: [{ problemId: 22, slug: "generate-parentheses", text: "旧" }, { cardId: NOTE, text: "新" }] });
    const { files } = planCommit({ ops: [op], existing: {}, remotePaths: new Set(), writerId: "w-1", opId: "op-1", timezone: "UTC", today: "2026-11-29" });
    expect(files.map((f) => f.path).sort()).toEqual([LC_CARD, `cards/${NOTE}/card.md`].sort());
  });

  it("旧形状 seedCards 卡照样补到 lc- 文件夹", () => {
    const op = old({ kind: "seedCards", cards: [{ problemId: 22, slug: "generate-parentheses", meta: decodeMeta(lcMeta)! }] });
    expect(requiredPaths([op], "UTC")).toEqual([LC_META]);
    expect(plan([op], { [LC_META]: null }).files.map((f) => f.path)).toEqual([LC_META]);
  });

  it("旧形状 companies 更新照样写到 lc- 文件夹", () => {
    const op = old({ kind: "companies", updates: [{ problemId: 22, slug: "generate-parentheses", companies: ["Google"] }] });
    expect(requiredPaths([op], "UTC")).toEqual([LC_META]);
    const { files } = plan([op], { [LC_META]: lcMeta });
    expect(decodeMeta(files.find((f) => f.path === LC_META)!.content)!.attrs["公司"]).toEqual(["Google"]);
  });

  it("既没有 cardId 也没有题号的坏条目：不读、不写，不造 cards/lc-undefined-…", () => {
    const ops = [
      old({ kind: "recap", text: "x", baseText: null, images: [] }),
      old({ kind: "void", schedule: waiting, event: voided }),
      old({ kind: "recapImport", items: [{ text: "x" }] }),
      old({ kind: "seedCards", cards: [{ meta: decodeMeta(lcMeta)! }] }),
      old({ kind: "companies", updates: [{ companies: ["Google"] }] }),
    ];
    const paths = requiredPaths(ops, "UTC");
    expect(paths.filter((p) => p.startsWith("cards/"))).toEqual([]);
    const { files } = planCommit({ ops, existing: {}, remotePaths: new Set(), writerId: "w-1", opId: "op-1", timezone: "UTC", today: "2026-11-29" });
    expect(files.filter((f) => f.path.startsWith("cards/"))).toEqual([]);
  });
});
