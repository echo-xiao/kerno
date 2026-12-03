import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedMeta } from "../../../src/platforms/leetcode/capture.js";
import { runCapture, type PipelineDeps } from "./runCaptureDb.js";
import type { Round } from "../../../src/practice/round.js";
import { getKv, knownSubmissionIds, openDb, putLibrary, setKv, type KernoDb, type LibraryEntry } from "../../../src/store/db.js";
import { ANY_SCOPE } from "../../../src/practice/candidates.js";
import { defaultPolicyParams } from "../../../src/practice/policy.js";
import type { LcClient } from "../../../src/platforms/leetcode/lcClient.js";
import type { CapturedOp, PlanPayload, CardMeta } from "../../../src/domain/types.js";
import type { DailyPlan } from "../../../src/practice/planToday.js";
import type { RawSubmission } from "../../../src/platforms/leetcode/cursor.js";
import { cardIdFor, cardMetaPath } from "../../../src/domain/paths.js";
import { decodeMeta, encodeMeta } from "../../../src/domain/metaCodec.js";
import { jsonFile, planCommit, requiredPaths } from "../../../src/sync/commitPlan.js";

// 采集到的那道题（fakeLc 的 submissionDetail：1 / two-sum）题库里没有时的 cardId
const TWO_SUM = cardIdFor(1, "two-sum");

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
    questionTags: vi.fn(async (_slug: string) => ({ companies: ["Google", "Amazon"], topics: ["Array", "Hash Table"], difficulty: "Easy" })),
    ...over,
  };
}

const migratedMeta = (): CardMeta => ({
  schemaVersion: 1,
  cardId: "lc-0001-two-sum",
  kind: "leetcode",
  lc: { problemId: 1, slug: "two-sum" },
  title: "两数之和",
  // 公司键不在 = 没问过
  attrs: { 难度: ["Easy"], 题型: ["数组双指针"] },
  tags: [],
  createdAt: 1,
  updatedAt: 2,
  firstCompletedAt: 1,
  lastCompletedAt: 2,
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
  it("一条新 AC → 归档 + 完成事件 + 一条 outbox；不取代码", async () => {
    const lc = fakeLc([[raw("9001")], []]);
    const r = await runCapture(deps(lc));
    expect(r).toMatchObject({ kind: "ran", archived: 1, completions: 1 });

    expect(await knownSubmissionIds(db)).toEqual(new Set(["9001"]));
    const [entry] = await db.getAll("outbox");
    const ops = entry!.ops.filter((o) => o.kind === "captured") as CapturedOp[];
    expect(ops).toHaveLength(1);
    expect(ops[0]!.event?.type).toBe("ReviewCompleted");
    // 不存代码（2026-12-02）
    expect(ops[0]!.code).toBeNull();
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
    const slugMap = await db.get("kv", "lc:slugMap");
    expect((slugMap!.value as Record<string, number>)["two-sum"]).toBe(1);
  });
});

describe("题号见过就不问详情（不存代码之后详情只用来拿题号）", () => {
  it("slugMap 里有 → 一个详情请求都不发", async () => {
    await db.put("kv", { key: "lc:slugMap", value: { "two-sum": 1 } });
    const lc = fakeLc([[raw("9001")], []]);
    await runCapture(deps(lc));
    expect(lc.submissionDetail).not.toHaveBeenCalled();
  });
});

describe("仓库里没有这道题", () => {
  it("题号不知道：问一次详情拿题号；NewProblemSolved 带 metaSeed，不带代码 / 题面字段", async () => {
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
    expect(op.code).toBeNull();
    expect("promptOrigin" in op.metaSeed!).toBe(false);
    expect("solutions" in op.metaSeed!).toBe(false);
    expect(op.metaSeed?.lc?.problemId).toBe(3684);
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

describe("slugMap 什么时候写（拆分前：每次排队都写）", () => {
  it("没采到提交、coverage 变了（第一轮）→ 排队，slugMap 一起写（键建起来）", async () => {
    await runCapture(deps(fakeLc([[]])));
    expect(await db.getAll("outbox")).toHaveLength(1);
    expect(await getKv(db, "lc:slugMap")).toEqual({});
  });

  it("什么都不排的那一轮 → 不写", async () => {
    await runCapture(deps(fakeLc([[raw("9001")], []])));
    await setKv(db, "lc:slugMap", { marker: 9 });
    const before = (await db.getAll("outbox")).length;
    await runCapture(deps(fakeLc([[raw("9001")]])));
    expect(await db.getAll("outbox")).toHaveLength(before);
    expect(await getKv(db, "lc:slugMap")).toEqual({ marker: 9 });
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
        itemId: `plan-2026-11-29:review:${TWO_SUM}`,
        cardId: TWO_SUM,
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
    expect(event.creditedPlanItems).toEqual([`plan-2026-11-29:review:${TWO_SUM}`]);

    // 同一条 outbox 条目 = 同一个 commit（§7）
    const op = await planOpOf();
    expect((op!.plan as DailyPlan).items[0]).toMatchObject({ status: "done", creditedBy: event.eventId });
    expect(op!.plan.revision).toBe(1); // 抵扣不是改设置，不产生新 revision
  });

  // 收件（intake）在取数循环之后才读 dailyPlan：采集翻页、读 meta 那几秒里人在面板上加的题不会被覆盖掉
  it("采集途中面板往今天加了一道题 → 本地计划和计划 op 里都有它", async () => {
    await setKv(db, "dailyPlan", plan());
    const added = {
      itemId: "plan-2026-11-29:new:lc-0002-add-two",
      cardId: "lc-0002-add-two",
      kind: "new" as const,
      status: "pending" as const,
      creditedBy: null,
    };
    let edited = false;
    await runCapture(deps(fakeLc([[raw("9001")], []]), {
      readMeta: async () => {
        // 取数循环中间（读 meta 的时候）有人改了计划
        if (!edited) {
          const p = (await getKv<DailyPlan>(db, "dailyPlan"))!;
          await setKv(db, "dailyPlan", { ...p, items: [...p.items, added] });
          edited = true;
        }
        return migratedMeta();
      },
    }));
    expect(edited).toBe(true);
    const stored = (await getKv<DailyPlan>(db, "dailyPlan"))!;
    expect(stored.items.map((i) => i.cardId)).toEqual([TWO_SUM, "lc-0002-add-two"]);
    expect(stored.items[0]!.status).toBe("done");
    const op = await planOpOf();
    expect((op!.plan as DailyPlan).items.map((i) => i.cardId)).toEqual([TWO_SUM, "lc-0002-add-two"]);
    expect((op!.plan as DailyPlan).items[1]).toEqual(added);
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
            itemId: `plan-2026-11-29:review:${TWO_SUM}`,
            cardId: TWO_SUM,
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
    (entry.ops as { kind: string; updates?: { cardId: string; problemId: number; companies: string[] }[] }[]).find(
      (o) => o.kind === "companies",
    )?.updates;

  it("新 AC 且 companies 为 null → 问一次，结果进同一条 outbox", async () => {
    await setKv(db, "captureEpochStartedAt", EPOCH);
    const lc = fakeLc([[raw("1")]]);
    await runCapture(deps(lc, { readMeta: async () => migratedMeta() }));
    expect(lc.questionTags).toHaveBeenCalledWith("two-sum");
    const [entry] = await db.getAll("outbox");
    expect(companiesOf(entry!)).toEqual([
      { cardId: TWO_SUM, problemId: 1, slug: "two-sum", companies: ["Google", "Amazon"], techniques: ["Array", "Hash Table"], difficulty: "Easy" },
    ]);
  });

  it("已经问过（数组，哪怕是空的）就不再问 —— 不做全库刷新", async () => {
    await setKv(db, "captureEpochStartedAt", EPOCH);
    const lc = fakeLc([[raw("1")]]);
    await runCapture(deps(lc, { readMeta: async () => ({ ...migratedMeta(), attrs: { ...migratedMeta().attrs, 公司: [] } }) }));
    expect(lc.questionTags).not.toHaveBeenCalled();
    const [entry] = await db.getAll("outbox");
    expect(companiesOf(entry!)).toBeUndefined();
  });

  it("非 AC 不问 —— 这一维跟着「做出来了」走", async () => {
    await setKv(db, "captureEpochStartedAt", EPOCH);
    const lc = fakeLc([[raw("1", { statusDisplay: "Wrong Answer" })]]);
    await runCapture(deps(lc, { readMeta: async () => migratedMeta() }));
    expect(lc.questionTags).not.toHaveBeenCalled();
  });

  it("同一轮里同一道题交了两次，也只问一次", async () => {
    await setKv(db, "captureEpochStartedAt", EPOCH);
    const lc = fakeLc([[raw("2"), raw("1")]]);
    await runCapture(deps(lc, { readMeta: async () => migratedMeta() }));
    expect(lc.questionTags).toHaveBeenCalledTimes(1);
  });

  it("问失败不影响归档 —— companies 留 null，下次再问", async () => {
    await setKv(db, "captureEpochStartedAt", EPOCH);
    const lc = fakeLc([[raw("1")]], {
      questionTags: vi.fn(async () => {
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
    expect(lc.questionTags).toHaveBeenCalledWith("two-sum");
    const [entry] = await db.getAll("outbox");
    expect(companiesOf(entry!)?.[0]?.companies).toEqual(["Google", "Amazon"]);
  });
});

describe("跨午夜：origin 来自界面记下的「从哪天的队列点进来的」（§7.2）", () => {
  // 16 日 23:5x 从 16 日的队列点开，17 日 00:30 才 AC。
  const AC = Math.floor(Date.UTC(2026, 10, 17, 0, 30) / 1000);
  const planOn = (date: string): DailyPlan => ({
    schemaVersion: 1,
    planId: `plan-${date}`,
    revision: 1,
    versionRef: `plans/versions/plan-${date}/1.json`,
    date,
    timezone: "UTC",
    items: [
      { itemId: `plan-${date}:review:${TWO_SUM}`, cardId: TWO_SUM, kind: "review", status: "pending", creditedBy: null },
      { itemId: `plan-${date}:review:lc-0007-p7`, cardId: "lc-0007-p7", kind: "review", status: "pending", creditedBy: null },
    ],
  });
  const opened = (date: string, cardId = TWO_SUM) => ({ planId: `plan-${date}`, date, cardId });
  const at17 = (over: Partial<PipelineDeps> = {}) =>
    deps(fakeLc([[raw("9001", { timestamp: String(AC) })], []]), {
      now: () => AC + 60,
      captureEpochStartedAt: AC - 86_400 * 7,
      ...over,
    });

  const entryOps = async () => (await db.getAll("outbox"))[0]!.ops;
  const planOps = async () =>
    (await entryOps()).filter((o) => o.kind === "plan") as Array<{ kind: "plan" } & PlanPayload>;
  const eventOf = async () =>
    ((await entryOps()).filter((o) => o.kind === "captured") as CapturedOp[])[0]!.event!;

  it("从 16 日的队列点开、17 日 00:30 才 AC → 16 日那项和 17 日那项**都**标上", async () => {
    await setKv(db, "dailyPlan", planOn("2026-11-17"));
    await setKv(db, "previousDailyPlan", planOn("2026-11-16"));
    await setKv(db, "openedFrom", opened("2026-11-16"));
    await runCapture(at17());

    const event = await eventOf();
    expect(event.activityDay).toBe("2026-11-17"); // 活动只归 17 日
    expect(event.originPlanId).toBe("plan-2026-11-16");
    expect(event.creditedPlanItems.sort()).toEqual(
      [`plan-2026-11-16:review:${TWO_SUM}`, `plan-2026-11-17:review:${TWO_SUM}`].sort(),
    );
    // 两份计划都进同一条 outbox（同一个 commit）
    expect((await planOps()).map((o) => o.plan.date).sort()).toEqual(["2026-11-16", "2026-11-17"]);
    // 两份都写回本地
    expect((await getKv<DailyPlan>(db, "dailyPlan"))!.items[0]).toMatchObject({ status: "done", creditedBy: event.eventId });
    expect((await getKv<DailyPlan>(db, "previousDailyPlan"))!.items[0]).toMatchObject({ status: "done", creditedBy: event.eventId });
    // 别的项不动
    expect((await getKv<DailyPlan>(db, "previousDailyPlan"))!.items[1]!.status).toBe("pending");
  });

  it("17 日的计划还没排出来（本地还是 16 日那份）→ 照样标 16 日那项", async () => {
    await setKv(db, "dailyPlan", planOn("2026-11-16"));
    await setKv(db, "openedFrom", opened("2026-11-16"));
    await runCapture(at17());

    expect((await eventOf()).creditedPlanItems).toEqual([`plan-2026-11-16:review:${TWO_SUM}`]);
    expect((await getKv<DailyPlan>(db, "dailyPlan"))!.items[0]!.status).toBe("done");
  });

  it("没有 openedFrom 记录（直接在 LeetCode 上打开的）→ 只标当天那一项", async () => {
    await setKv(db, "dailyPlan", planOn("2026-11-17"));
    await setKv(db, "previousDailyPlan", planOn("2026-11-16"));
    await runCapture(at17());

    expect((await eventOf()).creditedPlanItems).toEqual([`plan-2026-11-17:review:${TWO_SUM}`]);
    expect((await getKv<DailyPlan>(db, "previousDailyPlan"))!.items[0]!.status).toBe("pending");
  });

  it("「回头看前一天那份计划」不算数：昨天欠着的那项不因为今天做了就被标上", async () => {
    // 昨天那份里的 pending 项永远留在那儿 —— 没有界面记录，它就不是跨午夜。
    await setKv(db, "previousDailyPlan", planOn("2026-11-16"));
    await runCapture(at17());
    expect(await planOps()).toEqual([]);
  });

  it("openedFrom 指向三天前 → **不认**，只标当天（那是欠着的，不是跨午夜）", async () => {
    await setKv(db, "dailyPlan", planOn("2026-11-17"));
    await setKv(db, "previousDailyPlan", planOn("2026-11-14"));
    await setKv(db, "openedFrom", opened("2026-11-14"));
    await runCapture(at17());

    expect((await eventOf()).creditedPlanItems).toEqual([`plan-2026-11-17:review:${TWO_SUM}`]);
    expect((await getKv<DailyPlan>(db, "previousDailyPlan"))!.items[0]!.status).toBe("pending");
  });

  it("用完就清 —— 同一条记录不服务第二次完成", async () => {
    await setKv(db, "dailyPlan", planOn("2026-11-17"));
    await setKv(db, "previousDailyPlan", planOn("2026-11-16"));
    await setKv(db, "openedFrom", opened("2026-11-16"));
    await runCapture(at17());
    expect(await getKv(db, "openedFrom")).toBeNull();
  });

  it("记录是别的题的 → 不动它（那道题还没做完）", async () => {
    await setKv(db, "dailyPlan", planOn("2026-11-17"));
    await setKv(db, "openedFrom", opened("2026-11-16", "lc-0007-p7"));
    await runCapture(at17());
    expect(await getKv(db, "openedFrom")).toEqual(opened("2026-11-16", "lc-0007-p7"));
  });

  it("阶段只推进一次、额度只消耗一次（两项同标不等于算两次）", async () => {
    await setKv(db, "dailyPlan", planOn("2026-11-17"));
    await setKv(db, "previousDailyPlan", planOn("2026-11-16"));
    await setKv(db, "openedFrom", opened("2026-11-16"));
    await runCapture(at17());

    const events = await db.getAll("events");
    expect(events).toHaveLength(1);
    expect(events[0]!.activityDay).toBe("2026-11-17");
    const captured = (await entryOps()).filter((o) => o.kind === "captured") as CapturedOp[];
    expect(captured.filter((o) => o.schedule !== null)).toHaveLength(1);
    expect(captured[0]!.schedule!.stage).toBe(1);
  });

  it("跨夏令时那一天，「前一个当地日」按日历日算，不是 now - 86400", async () => {
    // 美西 2026-11-01 是 25 小时的那一天。11-02 00:30 PST 往回 86400 秒是 11-01 00:30，
    // 再往回一档就错到 10-31 —— 按日历日算，11-02 的前一天就是 11-01。
    const LA = { ...POLICY, timezone: "America/Los_Angeles" };
    const acLA = Math.floor(Date.parse("2026-11-02T08:30:00Z") / 1000); // 11-02 00:30 PST
    await setKv(db, "dailyPlan", planOn("2026-11-02"));
    await setKv(db, "previousDailyPlan", planOn("2026-11-01"));
    await setKv(db, "openedFrom", opened("2026-11-01"));
    await runCapture(
      deps(fakeLc([[raw("9001", { timestamp: String(acLA) })], []]), { now: () => acLA + 60, policy: LA, captureEpochStartedAt: acLA - 86_400 * 7 }),
    );
    expect((await eventOf()).creditedPlanItems.sort()).toEqual(
      [`plan-2026-11-01:review:${TWO_SUM}`, `plan-2026-11-02:review:${TWO_SUM}`].sort(),
    );
  });
});

describe("轮次：AC 抵扣本轮（§6）", () => {
  // 题库里有 1 的时候，采集到的 1 用题库里的文件夹名（lc-0001-p1），不按 two-sum 算
  const C1 = cardIdFor(1, "p1");
  const C2 = cardIdFor(2, "p2");
  const round = (over: Partial<Round> = {}): Round => ({
    schemaVersion: 1, roundId: "round-1-2026-11-29", number: 1, startedOn: "2026-11-29",
    timezone: "UTC", createdAt: 1, policyVersion: POLICY.policyVersion, scope: ANY_SCOPE,
    order: [C1, C2], status: "active", endedOn: null, done: [], ...over,
  });
  const libEntry = (problemId: number): LibraryEntry => ({
    kind: "leetcode", lc: { problemId, slug: `p${problemId}` }, cardId: cardIdFor(problemId, `p${problemId}`), path: `problems/${problemId}/meta.json`, blobSha: "a",
    title: `题${problemId}`, attrs: { 难度: ["Easy"] }, tags: [], createdAt: null, updatedAt: null, lastCompletedAt: 1,
    schedule: { method: "interval", state: "scheduled", stage: 1, dueAt: "2099-01-01",
      lastCompletedAt: null, timezone: "UTC", policyVersion: "pol-x", projectionVersion: 1 },
  });
  const ops = async () => (await db.getAll("outbox"))[0]!.ops;
  // 没到期的题：只有轮次能让它算完成
  const notDue = (): CardMeta => ({
    ...migratedMeta(),
    schedule: { ...migratedMeta().schedule, state: "scheduled", stage: 2, dueAt: "2099-01-01" },
  });

  it("没到期但在本轮 → 完成；事件带 roundId，round op 进同一条 outbox，本地 kv 写回", async () => {
    await putLibrary(db, [libEntry(1), libEntry(2)]);
    const r = await runCapture(deps(fakeLc([[raw("s1")], []]), { round: round(), readMeta: async () => notDue() }));
    expect(r).toMatchObject({ kind: "ran", completions: 1 });
    const all = await ops();
    const cap = all.find((o) => o.kind === "captured") as CapturedOp;
    expect(cap.event?.roundId).toBe("round-1-2026-11-29");
    expect(all.find((o) => o.kind === "round")).toMatchObject({ round: { done: [C1], status: "active" } });
    expect(await getKv<Round>(db, "round")).toMatchObject({ done: [C1] });
  });

  it("最后一题 → finished，endedOn 是活动日", async () => {
    await putLibrary(db, [libEntry(1), libEntry(2)]);
    await runCapture(deps(fakeLc([[raw("s1")], []]), { round: round({ done: [C2] }), readMeta: async () => notDue() }));
    expect((await ops()).find((o) => o.kind === "round")).toMatchObject({
      round: { status: "finished", endedOn: "2026-11-29" },
    });
  });

  it("不在本轮的题 → 照旧没到期只归档，没有 round op", async () => {
    await runCapture(deps(fakeLc([[raw("s1")], []]), { round: round({ order: [C2] }), readMeta: async () => notDue() }));
    const all = await ops();
    expect(all.some((o) => o.kind === "round")).toBe(false);
    expect((all.find((o) => o.kind === "captured") as CapturedOp).event).toBeNull();
  });
});

describe("「加入今天」的题：没到期也算完成（spec 今天搜索加题）", () => {
  const notDue = (): CardMeta => ({
    ...migratedMeta(),
    schedule: { ...migratedMeta().schedule, state: "scheduled", stage: 2, dueAt: "2099-01-01" },
  });
  const plan = (date = "2026-11-29"): DailyPlan => ({
    schemaVersion: 1, planId: `plan-${date}`, revision: 2, versionRef: `plans/versions/plan-${date}/2.json`,
    date, timezone: "UTC", manualOrder: true,
    items: [{ itemId: `plan-${date}:review:${TWO_SUM}`, cardId: TWO_SUM, kind: "review", status: "pending", creditedBy: null, added: true }],
  });

  it("今天计划里排着 → 完成事件 + 计划项打 done", async () => {
    await setKv(db, "dailyPlan", plan());
    const r = await runCapture(deps(fakeLc([[raw("s1")], []]), { readMeta: async () => notDue() }));
    expect(r).toMatchObject({ kind: "ran", completions: 1 });
    expect((await getKv<DailyPlan>(db, "dailyPlan"))!.items[0]!.status).toBe("done");
  });

  it("是昨天那份计划里排着的 → 照旧没到期只归档", async () => {
    await setKv(db, "dailyPlan", plan("2026-11-28"));
    const r = await runCapture(deps(fakeLc([[raw("s1")], []]), { readMeta: async () => notDue() }));
    expect(r).toMatchObject({ kind: "ran", completions: 0 });
  });
});

describe("seedMeta", () => {
  it("新题的 meta 种子带 cardId、kind，schemaVersion 2", () => {
    const m = seedMeta("lc-0347-top-k-frequent-elements", 347, "top-k-frequent-elements", {
      submissionId: "1", problemId: 347, slug: "top-k-frequent-elements", lang: "python3",
      status: "Accepted", accepted: true, submittedAt: 100, capturedAt: 101,
    } as never);
    expect(m.cardId).toBe("lc-0347-top-k-frequent-elements");
    expect(m.kind).toBe("leetcode");
    expect(m.schemaVersion).toBe(2);
  });

  it("cardId 用调用方给的（lcCardIdOf 的那一条规则），不按 slug 重拼", () => {
    // 题库里这题的文件夹是旧 slug：种子要跟着它，不然 commit 会按新 slug 再种一张卡
    const m = seedMeta("lc-0347-old-slug", 347, "top-k-frequent-elements", {
      submissionId: "1", problemId: 347, slug: "top-k-frequent-elements", lang: "python3",
      status: "Accepted", accepted: true, submittedAt: 100, capturedAt: 101,
    } as never);
    expect(m.cardId).toBe("lc-0347-old-slug");
  });
});

describe("首次采集进度（firstCapture）", () => {
  const pageOf = () => [
    raw("9001", { titleSlug: "two-sum", timestamp: String(DAY) }),
    raw("9002", { titleSlug: "two-sum", timestamp: String(DAY + 1) }),
    raw("9003", { titleSlug: "add-two-numbers", timestamp: String(DAY + 2) }),
  ];

  it("首轮（firstRun）：total = 去重后的题数，结束时 done = total、finished", async () => {
    const lc = fakeLc([pageOf(), []]);
    const seen: unknown[] = [];
    const origGet = lc.submissionDetail;
    lc.submissionDetail = vi.fn(async (id: string) => {
      seen.push(await getKv(db, "lc:firstCapture"));
      return origGet(id);
    });
    await runCapture(deps(lc, { firstRun: true }));
    // 第一条详情查询时：已写 total，done 还是 0
    expect(seen[0]).toEqual({ total: 2, done: 0, finished: false });
    expect(await getKv(db, "lc:firstCapture")).toEqual({ total: 2, done: 2, finished: true });
  });

  it("什么都没采到 → 不写（保持 null）", async () => {
    await runCapture(deps(fakeLc([[]]), { firstRun: true }));
    expect(await getKv(db, "lc:firstCapture")).toBeNull();
  });

  it("不是首轮（firstRun false）→ 不写", async () => {
    await runCapture(deps(fakeLc([pageOf(), []]), { firstRun: false }));
    expect(await getKv(db, "lc:firstCapture")).toBeNull();
  });
});

describe("新卡片的标题 / 难度来自本机的 LeetCode 清单（Python 退休缺口）", () => {
  const rec = { submissionId: "1", problemId: 22, slug: "generate-parentheses", lang: "python3", status: "Accepted", accepted: true, submittedAt: 5, capturedAt: 6 };
  it("清单里有就用；没有退回 slug", () => {
    expect(seedMeta("lc-0022-generate-parentheses", 22, "generate-parentheses", rec, { title: "括号生成", difficulty: "Medium" })).toMatchObject({ title: "括号生成", attrs: { 难度: ["Medium"] } });
    const bare = seedMeta("lc-0022-generate-parentheses", 22, "generate-parentheses", rec);
    expect(bare.title).toBe("generate-parentheses");
    // 难度不知道 = 没有「难度」键（core-generic §3：键不存在 = 没填过）
    expect(bare.attrs["难度"]).toBeUndefined();
  });
});

describe("slug 改名（spec §5：cardId 只有一条规则）", () => {
  it("题库文件夹 lc-0001-old、提交 slug new → 事件和 captured op 都指向 lc-0001-old，readMeta 读老文件夹", async () => {
    await putLibrary(db, [{
      kind: "leetcode", lc: { problemId: 1, slug: "old" }, cardId: "lc-0001-old", path: "cards/lc-0001-old/meta.json", blobSha: "a",
      title: "两数之和", attrs: {}, tags: [], createdAt: null, updatedAt: null, lastCompletedAt: 1,
      schedule: migratedMeta().schedule,
    } satisfies LibraryEntry]);
    await setKv(db, "lc:slugMap", { new: 1 });
    const r = await runCapture(deps(fakeLc([[raw("9001", { titleSlug: "new" })], []])));
    expect(r).toMatchObject({ kind: "ran", completions: 1 });
    const [entry] = await db.getAll("outbox");
    const cap = entry!.ops.find((o) => o.kind === "captured") as CapturedOp;
    expect(cap.cardId).toBe("lc-0001-old");
    expect(cap.event?.cardId).toBe("lc-0001-old");
    expect(cap.metaSeed).toBeNull();
  });

  it("readMeta 收到的题号 / slug 是这条提交的（new），读的是老文件夹 —— 日志看得出是哪条提交", async () => {
    await putLibrary(db, [{
      kind: "leetcode", lc: { problemId: 1, slug: "old" }, cardId: "lc-0001-old", path: "cards/lc-0001-old/meta.json", blobSha: "a",
      title: "两数之和", attrs: {}, tags: [], createdAt: null, updatedAt: null, lastCompletedAt: 1,
      schedule: migratedMeta().schedule,
    } satisfies LibraryEntry]);
    await setKv(db, "lc:slugMap", { new: 1 });
    const seen: string[] = [];
    await runCapture(deps(fakeLc([[raw("9001", { titleSlug: "new" })], []]), {
      readMeta: async (p, slug, cardId) => {
        seen.push(`${p},${slug},${cardId}`);
        return null;
      },
    }));
    expect(seen).toEqual(["1,new,lc-0001-old"]);
  });

  it("公司标签也落在老文件夹：问一次、commit 写进 lc-0001-old，再 AC 一次不再问 questionTags", async () => {
    const OLD = cardMetaPath("lc-0001-old");
    // 「远端仓库」：只有老文件夹那份 meta，公司没问过
    const repo: Record<string, string | null> = {
      [OLD]: jsonFile(encodeMeta({ ...migratedMeta(), cardId: "lc-0001-old", lc: { problemId: 1, slug: "old" } })),
    };
    await putLibrary(db, [{
      kind: "leetcode", lc: { problemId: 1, slug: "old" }, cardId: "lc-0001-old", path: OLD, blobSha: "a",
      title: "两数之和", attrs: {}, tags: [], createdAt: null, updatedAt: null, lastCompletedAt: 1,
      schedule: migratedMeta().schedule,
    } satisfies LibraryEntry]);
    await setKv(db, "lc:slugMap", { new: 1 });
    const readMeta = async (_p: number, _s: string, cardId: string) => decodeMeta(repo[cardMetaPath(cardId)]);

    const lc1 = fakeLc([[raw("9001", { titleSlug: "new" })], []]);
    await runCapture(deps(lc1, { readMeta }));
    expect(lc1.questionTags).toHaveBeenCalledTimes(1);
    const [entry] = await db.getAll("outbox");
    const upd = (entry!.ops.find((o) => o.kind === "companies") as { updates: readonly { cardId: string }[] }).updates;
    expect(upd.map((u) => u.cardId)).toEqual(["lc-0001-old"]);

    // 推上去：公司写进老文件夹那份 meta
    const existing = Object.fromEntries(requiredPaths(entry!.ops, "UTC").map((p) => [p, repo[p] ?? null]));
    const { files } = planCommit({ ops: entry!.ops, existing, writerId: "w-1", opId: "op-1", timezone: "UTC", today: "2026-11-29" });
    for (const f of files) repo[f.path] = f.content;
    expect(decodeMeta(repo[OLD])?.attrs["公司"]).toEqual(["Google", "Amazon"]);
    expect(files.some((f) => f.path.startsWith("cards/lc-0001-new/"))).toBe(false);

    // 下一次 AC 同一道题：meta 已有公司，一个 questionTags 都不发
    await db.clear("outbox");
    const lc2 = fakeLc([[raw("9002", { titleSlug: "new" })], []]);
    await runCapture(deps(lc2, { readMeta }));
    expect(lc2.questionTags).not.toHaveBeenCalled();
  });

  it("题号没解析出来 → op 不带 cardId（照旧待分类）", async () => {
    const lc = fakeLc([[raw("9001", { titleSlug: "mystery", statusDisplay: "Wrong Answer" })], []]);
    await runCapture(deps(lc));
    const [entry] = await db.getAll("outbox");
    const cap = entry!.ops.find((o) => o.kind === "captured") as CapturedOp;
    expect(cap.record.problemId).toBeNull();
    expect(cap.cardId).toBeUndefined();
  });
});
