import { beforeEach, describe, expect, it, vi } from "vitest";
import { runCapture, type PipelineDeps } from "../../src/background/pipeline.js";
import { getKv, knownSubmissionIds, openDb, setKv, type KernoDb } from "../../src/store/db.js";
import { defaultPolicyParams } from "../../src/practice/policy.js";
import type { LcClient } from "../../src/capture/lcClient.js";
import type { CapturedOp, PlanPayload, ProblemMeta } from "../../src/domain/types.js";
import type { DailyPlan } from "../../src/practice/planToday.js";
import type { RawSubmission } from "../../src/capture/cursor.js";

const POLICY = {
  schemaVersion: 1 as const,
  policyVersion: "pol-test00000",
  createdAt: 1,
  ...defaultPolicyParams("UTC"),
};
const DAY = Math.floor(Date.UTC(2026, 10, 29, 10, 0) / 1000); // 2026-11-29 UTC
const EPOCH = DAY - 86_400 * 7;

function raw(id: string, over: Partial<RawSubmission> = {}): RawSubmission {
  return {
    id,
    titleSlug: "two-sum",
    lang: "python3",
    statusDisplay: "Accepted",
    timestamp: String(DAY),
    ...over,
  };
}

function fakeLc(pages: RawSubmission[][], over: Partial<LcClient> = {}): LcClient {
  let call = 0;
  return {
    userStatus: vi.fn(async () => ({ kind: "signedIn" as const, username: "echo" })),
    submissionList: vi.fn(async (_offset: number) => pages[call++] ?? []),
    submissionDetail: vi.fn(async (id: string) => ({
      problemId: 1,
      slug: "two-sum",
      code: `# ${id}\n`,
      lang: "python3",
    })),
    companyTags: vi.fn(async (_slug: string) => ["Google", "Amazon"]),
    ...over,
  };
}

const migratedMeta = (): ProblemMeta => ({
  schemaVersion: 1,
  domain: "leetcode",
  problemId: 1,
  slug: "two-sum",
  title: "两数之和",
  difficulty: "Easy",
  techniques: ["数组双指针"],
  companies: null,
  firstAcceptedAt: 1,
  lastAcceptedAt: 2,
  promptOrigin: "leetcode-statement",
  solutions: [],
  schedule: {
    method: null,
    state: "waitingForFirstReview",
    stage: null,
    dueAt: null,
    lastCompletedAt: null,
    timezone: null,
    policyVersion: null,
    projectionVersion: 1,
  },
});

let db: KernoDb;
let n = 0;
beforeEach(async () => {
  db = await openDb(`kerno-pipe-${n++}`);
});

function deps(lc: LcClient, over: Partial<PipelineDeps> = {}): PipelineDeps {
  let seq = 0;
  return {
    db,
    lc,
    now: () => DAY + 60,
    newId: (prefix) => `${prefix}-${++seq}`,
    policy: POLICY,
    writerId: "w-1",
    captureEpochStartedAt: EPOCH,
    readMeta: async () => migratedMeta(),
    firstRun: false,
    lookbackDays: 30,
    maxPages: 120,
    ...over,
  };
}

describe("登录三态", () => {
  it("未登录就什么都不做", async () => {
    const lc = fakeLc([], { userStatus: vi.fn(async () => ({ kind: "signedOut" as const })) });
    expect(await runCapture(deps(lc))).toEqual({ kind: "signedOut" });
    expect(lc.submissionList).not.toHaveBeenCalled();
  });

  it("接口故障和未登录分开报", async () => {
    const lc = fakeLc([], {
      userStatus: vi.fn(async () => ({ kind: "failure" as const, detail: "HTTP 503" })),
    });
    expect(await runCapture(deps(lc))).toEqual({ kind: "failure", detail: "HTTP 503" });
  });
});

describe("一次完整的采集", () => {
  it("一条新 AC → 归档 + 完成事件 + 代码 + 一条 outbox", async () => {
    const lc = fakeLc([[raw("9001")], []]);
    const r = await runCapture(deps(lc));
    expect(r).toMatchObject({ kind: "ran", archived: 1, completions: 1 });

    expect(await knownSubmissionIds(db)).toEqual(new Set(["9001"]));
    const [entry] = await db.getAll("outbox");
    const ops = entry!.ops.filter((o) => o.kind === "captured") as CapturedOp[];
    expect(ops).toHaveLength(1);
    expect(ops[0]!.event?.type).toBe("ReviewCompleted");
    expect(ops[0]!.code?.content).toBe("# 9001\n");
    expect(entry!.ops.some((o) => o.kind === "coverage")).toBe(true);
  });

  it("按提交时间与提交 ID 的稳定顺序处理（§6.1）", async () => {
    const lc = fakeLc([
      [
        raw("9003", { timestamp: String(DAY + 20) }),
        raw("9002", { timestamp: String(DAY + 10) }),
        raw("9001"),
      ],
      [],
    ]);
    await runCapture(deps(lc));
    const [entry] = await db.getAll("outbox");
    const ids = (entry!.ops.filter((o) => o.kind === "captured") as CapturedOp[]).map(
      (o) => o.record.submissionId,
    );
    expect(ids).toEqual(["9001", "9002", "9003"]);
  });
});

describe("同日同题连交三个 AC（§15 完成去重）", () => {
  it("三条都归档，但只有一次阶段推进", async () => {
    const lc = fakeLc([
      [
        raw("9003", { timestamp: String(DAY + 20) }),
        raw("9002", { timestamp: String(DAY + 10) }),
        raw("9001"),
      ],
      [],
    ]);
    const r = await runCapture(deps(lc));
    expect(r).toMatchObject({ archived: 3, completions: 1 });

    const [entry] = await db.getAll("outbox");
    const ops = entry!.ops.filter((o) => o.kind === "captured") as CapturedOp[];
    expect(ops.filter((o) => o.event !== null)).toHaveLength(1);
    // 推进的是最早那一条，后两条只归档代码
    expect(ops.find((o) => o.event)!.record.submissionId).toBe("9001");
    expect(await db.getAll("events")).toHaveLength(1);
  });

  it("换一轮采集再来一条，当天也不再推进", async () => {
    await runCapture(deps(fakeLc([[raw("9001")], []])));
    const r = await runCapture(deps(fakeLc([[raw("9009", { timestamp: String(DAY + 600) })], []])));
    expect(r).toMatchObject({ archived: 1, completions: 0 });
    expect(await db.getAll("events")).toHaveLength(1);
  });
});

describe("判题中的提交", () => {
  it("状态为空 = 还没判完，不归档 —— 它不是终态", async () => {
    const lc = fakeLc([[raw("9001", { statusDisplay: "" })], []]);
    const r = await runCapture(deps(lc));
    expect(r).toMatchObject({ kind: "ran", archived: 0 });
    expect(await knownSubmissionIds(db)).toEqual(new Set());
  });

  it("更要命的是别把它记成已知 —— 否则下次采集会停在它这里，真实判定永远采不到", async () => {
    await runCapture(deps(fakeLc([[raw("9001", { statusDisplay: "" })], []])));
    // 判完了再采一次，这次它有了终态
    const r = await runCapture(deps(fakeLc([[raw("9001")], []])));
    expect(r).toMatchObject({ archived: 1, completions: 1 });
  });

  it("空状态不挡住同一页里其它已经判完的提交", async () => {
    const lc = fakeLc([
      [raw("9002", { statusDisplay: "", timestamp: String(DAY + 10) }), raw("9001")],
      [],
    ]);
    const r = await runCapture(deps(lc));
    expect(r).toMatchObject({ archived: 1, completions: 1 });
  });
});

describe("coverage 的账号", () => {
  it("用登录态里的用户名，不是空串", async () => {
    await runCapture(deps(fakeLc([[raw("9001")], []])));
    const [entry] = await db.getAll("outbox");
    const cov = entry!.ops.find((o) => o.kind === "coverage");
    expect(cov).toMatchObject({ coverage: { account: "echo" } });
  });
});

describe("题号解析", () => {
  it("非 AC 且 slug 没见过 → 待分类，不为它多花一次详情查询", async () => {
    const lc = fakeLc([
      [raw("9001", { statusDisplay: "Wrong Answer", titleSlug: "never-seen" })],
      [],
    ]);
    const r = await runCapture(deps(lc));
    expect(r).toMatchObject({ archived: 1, completions: 0, unclassified: 1 });
    expect(lc.submissionDetail).not.toHaveBeenCalled();
  });

  it("同一个 slug 的题号只查一次，之后走本地映射", async () => {
    const lc = fakeLc([[raw("9002", { timestamp: String(DAY + 10) }), raw("9001")], []]);
    await runCapture(deps(lc));
    const slugMap = await db.get("kv", "slugMap");
    expect((slugMap!.value as Record<string, number>)["two-sum"]).toBe(1);
  });
});

describe("仓库里没有这道题", () => {
  it("NewProblemSolved 带 metaSeed，promptOrigin 为 null", async () => {
    const lc = fakeLc([[raw("9001", { titleSlug: "brand-new" })], []], {
      submissionDetail: vi.fn(async (_id: string) => ({
        problemId: 3684,
        slug: "brand-new",
        code: "x\n",
        lang: "python3",
      })),
    });
    await runCapture(deps(lc, { readMeta: async () => null }));
    const [entry] = await db.getAll("outbox");
    const op = (entry!.ops.filter((o) => o.kind === "captured") as CapturedOp[])[0]!;
    expect(op.event?.type).toBe("NewProblemSolved");
    expect(op.metaSeed?.promptOrigin).toBeNull();
    expect(op.metaSeed?.problemId).toBe(3684);
    expect(op.schedule?.stage).toBe(0);
  });
});

describe("接入前的回填", () => {
  it("只归档，不产生完成", async () => {
    const lc = fakeLc([[raw("9001", { timestamp: String(EPOCH - 10) })], []]);
    const r = await runCapture(deps(lc));
    expect(r).toMatchObject({ archived: 1, completions: 0 });
    expect(await db.getAll("events")).toHaveLength(0);
  });
});

describe("采集边界", () => {
  it("首次采集用 30 天回溯，并把 incomplete 记进 coverage", async () => {
    const old = raw("8000", { timestamp: String(DAY - 86_400 * 40) });
    const lc = fakeLc([[raw("9001"), old]]);
    const r = await runCapture(deps(lc, { firstRun: true }));
    expect(r).toMatchObject({ stopReason: "lookbackBoundary" });
    const [entry] = await db.getAll("outbox");
    const cov = entry!.ops.find((o) => o.kind === "coverage");
    expect(cov).toMatchObject({
      coverage: { incomplete: true, incompleteReason: "firstCaptureLookbackLimit" },
    });
  });

  it("增量采集撞上已知 ID 就停", async () => {
    await runCapture(deps(fakeLc([[raw("9001")], []])));
    const lc = fakeLc([[raw("9002", { timestamp: String(DAY + 10) }), raw("9001")]]);
    const r = await runCapture(deps(lc));
    expect(r).toMatchObject({ stopReason: "knownId", archived: 1 });
  });

  it("什么都没采到也更新 coverage 的采集时间，不写归档", async () => {
    const lc = fakeLc([[]]);
    const r = await runCapture(deps(lc));
    expect(r).toMatchObject({ kind: "ran", archived: 0 });
    const [entry] = await db.getAll("outbox");
    expect(entry!.ops).toHaveLength(1);
    expect(entry!.ops[0]!.kind).toBe("coverage");
  });
});

describe("空批次不排队", () => {
  it("什么都没采到、coverage 也没变 → 不生成新的 outbox 条目", async () => {
    await runCapture(deps(fakeLc([[raw("9001")], []])));
    const before = (await db.getAll("outbox")).length;
    const r = await runCapture(deps(fakeLc([[raw("9001")]])));
    expect(r).toMatchObject({ archived: 0, opId: null });
    expect(await db.getAll("outbox")).toHaveLength(before);
  });

  it("第一轮即使只有 coverage 也要排 —— 那是新信息", async () => {
    const r = await runCapture(deps(fakeLc([[]])));
    expect(r.kind).toBe("ran");
    expect(await db.getAll("outbox")).toHaveLength(1);
  });
});

describe("抵扣今天的计划项（§7.2）", () => {
  const plan = (over: Partial<DailyPlan> = {}): DailyPlan => ({
    schemaVersion: 1,
    planId: "plan-2026-11-29",
    revision: 1,
    versionRef: "plans/versions/plan-2026-11-29/1.json",
    date: "2026-11-29",
    timezone: "UTC",
    items: [
      {
        itemId: "plan-2026-11-29:review:1",
        problemId: 1,
        kind: "review",
        status: "pending",
        creditedBy: null,
      },
    ],
    ...over,
  });

  const planOpOf = async () => {
    const [entry] = await db.getAll("outbox");
    return entry!.ops.find((o) => o.kind === "plan") as ({ kind: "plan" } & PlanPayload) | undefined;
  };
  const eventOf = async () => {
    const [entry] = await db.getAll("outbox");
    return (entry!.ops.filter((o) => o.kind === "captured") as CapturedOp[])[0]!.event!;
  };

  it("完成的是计划里的题 → 事件引用计划项，计划更新进同一条 outbox", async () => {
    await setKv(db, "dailyPlan", plan());
    const r = await runCapture(deps(fakeLc([[raw("9001")], []])));
    expect(r).toMatchObject({ completions: 1 });

    const event = await eventOf();
    expect(event.source).toBe("queue");
    expect(event.originPlanId).toBe("plan-2026-11-29");
    expect(event.creditedPlanItems).toEqual(["plan-2026-11-29:review:1"]);

    // 同一条 outbox 条目 = 同一个 commit（§7）
    const op = await planOpOf();
    expect((op!.plan as DailyPlan).items[0]).toMatchObject({ status: "done", creditedBy: event.eventId });
    expect(op!.plan.revision).toBe(1); // 抵扣不是改设置，不产生新 revision
  });

  it("更新后的计划写回本地，重启后不会再抵扣一遍", async () => {
    await setKv(db, "dailyPlan", plan());
    await runCapture(deps(fakeLc([[raw("9001")], []])));
    const stored = await getKv<DailyPlan>(db, "dailyPlan");
    expect(stored!.items[0]!.status).toBe("done");
  });

  it("自由复习：计划里没有这道题 → 照样算完成，但不塞一个推荐项（§6.2）", async () => {
    await setKv(db, "dailyPlan", plan({ items: [] }));
    await runCapture(deps(fakeLc([[raw("9001")], []])));

    const event = await eventOf();
    expect(event.source).toBe("free");
    expect(event.originPlanId).toBeNull();
    expect(event.creditedPlanItems).toEqual([]);
    expect(await planOpOf()).toBeUndefined();
  });

  it("计划项已经抵扣过 → 不抢，也不排一个没有变化的计划", async () => {
    await setKv(
      db,
      "dailyPlan",
      plan({
        items: [
          {
            itemId: "plan-2026-11-29:review:1",
            problemId: 1,
            kind: "review",
            status: "done",
            creditedBy: "evt-earlier",
          },
        ],
      }),
    );
    await runCapture(deps(fakeLc([[raw("9001")], []])));

    expect((await eventOf()).creditedPlanItems).toEqual([]);
    expect(await planOpOf()).toBeUndefined();
    expect((await getKv<DailyPlan>(db, "dailyPlan"))!.items[0]!.creditedBy).toBe("evt-earlier");
  });

  it("本地存的是别的日子的计划 → 不拿昨天的队列抵扣今天的完成", async () => {
    await setKv(db, "dailyPlan", plan({ planId: "plan-2026-11-28", date: "2026-11-28" }));
    await runCapture(deps(fakeLc([[raw("9001")], []])));

    expect((await eventOf()).creditedPlanItems).toEqual([]);
    expect(await planOpOf()).toBeUndefined();
  });

  it("没有计划也能完成 —— 队列还没生成不该挡住归档", async () => {
    const r = await runCapture(deps(fakeLc([[raw("9001")], []])));
    expect(r).toMatchObject({ archived: 1, completions: 1 });
    expect((await eventOf()).source).toBe("free");
  });
});

describe("公司标签：只在没问过的时候问一次（§7 的 companies 三值）", () => {
  const companiesOf = (entry: { ops: readonly unknown[] }) =>
    (entry.ops as { kind: string; updates?: { problemId: number; companies: string[] }[] }[]).find(
      (o) => o.kind === "companies",
    )?.updates;

  it("新 AC 且 companies 为 null → 问一次，结果进同一条 outbox", async () => {
    await setKv(db, "captureEpochStartedAt", EPOCH);
    const lc = fakeLc([[raw("1")]]);
    await runCapture(deps(lc, { readMeta: async () => migratedMeta() }));
    expect(lc.companyTags).toHaveBeenCalledWith("two-sum");
    const [entry] = await db.getAll("outbox");
    expect(companiesOf(entry!)).toEqual([{ problemId: 1, slug: "two-sum", companies: ["Google", "Amazon"] }]);
  });

  it("已经问过（数组，哪怕是空的）就不再问 —— 不做全库刷新", async () => {
    await setKv(db, "captureEpochStartedAt", EPOCH);
    const lc = fakeLc([[raw("1")]]);
    await runCapture(deps(lc, { readMeta: async () => ({ ...migratedMeta(), companies: [] }) }));
    expect(lc.companyTags).not.toHaveBeenCalled();
    const [entry] = await db.getAll("outbox");
    expect(companiesOf(entry!)).toBeUndefined();
  });

  it("非 AC 不问 —— 这一维跟着「做出来了」走", async () => {
    await setKv(db, "captureEpochStartedAt", EPOCH);
    const lc = fakeLc([[raw("1", { statusDisplay: "Wrong Answer" })]]);
    await runCapture(deps(lc, { readMeta: async () => migratedMeta() }));
    expect(lc.companyTags).not.toHaveBeenCalled();
  });

  it("同一轮里同一道题交了两次，也只问一次", async () => {
    await setKv(db, "captureEpochStartedAt", EPOCH);
    const lc = fakeLc([[raw("2"), raw("1")]]);
    await runCapture(deps(lc, { readMeta: async () => migratedMeta() }));
    expect(lc.companyTags).toHaveBeenCalledTimes(1);
  });

  it("问失败不影响归档 —— companies 留 null，下次再问", async () => {
    await setKv(db, "captureEpochStartedAt", EPOCH);
    const lc = fakeLc([[raw("1")]], {
      companyTags: vi.fn(async () => {
        throw new Error("LC HTTP 500");
      }),
    });
    const r = await runCapture(deps(lc, { readMeta: async () => migratedMeta() }));
    expect(r.kind).toBe("ran");
    const [entry] = await db.getAll("outbox");
    expect(companiesOf(entry!)).toBeUndefined();
    expect((entry!.ops as { kind: string }[]).some((o) => o.kind === "captured")).toBe(true);
  });

  it("仓库里还没有这道题（新题）也问 —— 它的 meta 这一轮才建，companies 本来就是 null", async () => {
    await setKv(db, "captureEpochStartedAt", EPOCH);
    const lc = fakeLc([[raw("1")]]);
    await runCapture(deps(lc, { readMeta: async () => null }));
    expect(lc.companyTags).toHaveBeenCalledWith("two-sum");
    const [entry] = await db.getAll("outbox");
    expect(companiesOf(entry!)?.[0]?.companies).toEqual(["Google", "Amazon"]);
  });
});
