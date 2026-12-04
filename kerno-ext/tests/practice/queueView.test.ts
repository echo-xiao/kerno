import { describe, expect, it } from "vitest";
import { queueView } from "../../src/practice/queueView.js";
import type { DailyPlan, PlanItem } from "../../src/practice/planToday.js";
import type { LibraryEntry } from "../../src/store/db.js";
import type { CompletionEvent } from "../../src/domain/types.js";
import { cardIdFor } from "../../src/domain/paths.js";

// 卡片 id：slug 统一是 p<题号>
const c = (id: number) => cardIdFor(id, `p${id}`);
const cs = (...ids: number[]) => ids.map(c);

const TODAY = "2026-11-29";

const entry = (problemId: number, dueAt: string | null, over: Partial<LibraryEntry> = {}): LibraryEntry => ({
  cardId: c(problemId),
  kind: "leetcode",
  lc: { problemId, slug: `p${problemId}` },
  path: `problems/${problemId}-p/meta.json`,
  blobSha: "a",
  title: `题 ${problemId}`,
  attrs: { 难度: ["Easy"] },
  tags: [],
  createdAt: null,
  updatedAt: null,
  lastCompletedAt: 100,
  schedule: {
    method: dueAt ? "interval" : null,
    state: dueAt ? "scheduled" : "waitingForFirstReview",
    stage: dueAt ? 1 : null,
    dueAt,
    lastCompletedAt: null,
    timezone: "UTC",
    policyVersion: "pol-x",
    projectionVersion: 1,
  },
  ...over,
});

const item = (problemId: number, over: Partial<PlanItem> = {}): PlanItem => ({
  itemId: `plan-${TODAY}:review:${c(problemId)}`,
  cardId: c(problemId),
  kind: "review",
  status: "pending",
  creditedBy: null,
  ...over,
});

const plan = (items: PlanItem[], date = TODAY): DailyPlan => ({
  schemaVersion: 1,
  planId: `plan-${date}`,
  revision: 1,
  versionRef: `plans/versions/plan-${date}/1.json`,
  date,
  timezone: "UTC",
  items,
});

const done = (problemId: number, day = TODAY): CompletionEvent => ({
  eventId: `evt-${problemId}`,
  type: "ReviewCompleted",
  occurredAt: 1,
  recordedAt: 1,
  cardId: c(problemId),
  problemId,
  slug: `p${problemId}`,
  submissionId: String(problemId),
  source: "free",
  attemptId: null,
  originPlanId: null,
  creditedPlanItems: [],
  policyVersion: "pol-x",
  timezone: "UTC",
  activityDay: day,
  writerId: "w-1",
});

const run = (over: Partial<Parameters<typeof queueView>[0]> = {}) =>
  queueView({
    plan: plan([item(1)]),
    library: [entry(1, TODAY)],
    events: [],
    today: TODAY,
    cap: 20,
    newMeta: new Map(),
    ...over,
  });

describe("队列成员", () => {
  it("计划项逐条出现", () => {
    const r = run({ plan: plan([item(1), item(2)]), library: [entry(1, TODAY), entry(2, TODAY)] });
    expect(r.kind).toBe("ready");
    if (r.kind !== "ready") return;
    expect(r.items.map((i) => i.cardId)).toEqual(cs(1, 2));
  });

  it("不在计划里但今天完成了的题也显示 —— 自由复习不能从「今天」消失（§6.2）", () => {
    const r = run({
      plan: plan([item(1)]),
      library: [entry(1, TODAY), entry(643, "2026-12-02")],
      events: [done(643)],
    });
    if (r.kind !== "ready") throw new Error("应当 ready");
    const free = r.items.find((i) => i.cardId === c(643))!;
    expect(free.inPlan).toBe(false);
    expect(free.done).toBe(true);
  });

  it("题库里没有的题不凭空造行 —— 宁可少一行，不要一行没有标题的占位", () => {
    const r = run({ plan: plan([item(1), item(999)]), library: [entry(1, TODAY)] });
    if (r.kind !== "ready") throw new Error("应当 ready");
    expect(r.items.map((i) => i.cardId)).toEqual(cs(1));
  });

  it("今天完成两次同一题只出现一行", () => {
    const r = run({
      plan: plan([]),
      library: [entry(1, TODAY)],
      events: [done(1), { ...done(1), eventId: "evt-again", submissionId: "2" }],
    });
    if (r.kind !== "ready") throw new Error("应当 ready");
    expect(r.items).toHaveLength(1);
  });

  it("别的日子的完成事件不进今天", () => {
    const r = run({ plan: plan([]), library: [entry(1, TODAY)], events: [done(1, "2026-11-28")] });
    if (r.kind !== "ready") throw new Error("应当 ready");
    expect(r.items).toHaveLength(0);
  });
});

describe("旗标与排序", () => {
  const four = () =>
    run({
      plan: plan([
        item(10), // 今天到期
        item(20), // 逾期 3 天
        item(30, { kind: "new", itemId: `plan-${TODAY}:new:${c(30)}` }),
        item(40, { status: "done", creditedBy: "evt-40" }),
      ]),
      library: [entry(10, TODAY), entry(20, "2026-11-26"), entry(30, null), entry(40, "2026-12-02")],
      events: [done(40)],
    });

  it("四组的顺序是 ! · + ✓ —— 新题在已完成之前", () => {
    const r = four();
    if (r.kind !== "ready") throw new Error("应当 ready");
    expect(r.items.map((i) => i.cardId)).toEqual(cs(20, 10, 30, 40));
  });

  it("逾期天数按当地日算", () => {
    const r = four();
    if (r.kind !== "ready") throw new Error("应当 ready");
    expect(r.items[0]!.overdueDays).toBe(3);
    expect(r.items[1]!.overdueDays).toBe(0);
  });

  it("逾期最久的在最前", () => {
    const r = run({
      plan: plan([item(1), item(2)]),
      library: [entry(1, "2026-11-28"), entry(2, "2026-11-20")],
    });
    if (r.kind !== "ready") throw new Error("应当 ready");
    expect(r.items.map((i) => i.cardId)).toEqual(cs(2, 1));
  });

  it("待开始池（dueAt 为 null）是「今天到期」，不是逾期（§7.4）", () => {
    const r = run({ plan: plan([item(1)]), library: [entry(1, null)] });
    if (r.kind !== "ready") throw new Error("应当 ready");
    expect(r.items[0]!.overdueDays).toBeNull();
  });

  it("已完成的题带上「下次什么时候」", () => {
    const r = four();
    if (r.kind !== "ready") throw new Error("应当 ready");
    expect(r.items[3]!.nextDueAt).toBe("2026-12-02");
  });

  it("自由完成按题号升序排在 ✓ 组里 —— 按完成时刻排会让队列在一天内不断重排", () => {
    const r = run({
      plan: plan([]),
      library: [entry(5, "2026-12-01"), entry(3, "2026-12-01")],
      events: [done(5), done(3)],
    });
    if (r.kind !== "ready") throw new Error("应当 ready");
    expect(r.items.map((i) => i.cardId)).toEqual(cs(3, 5));
  });
});

describe("进度", () => {
  it("完成数是今天的去重完成题数，到期数是今天到期且未完成", () => {
    const r = run({
      plan: plan([item(1), item(2), item(3, { status: "done", creditedBy: "e" })]),
      library: [entry(1, TODAY), entry(2, "2026-11-20"), entry(3, TODAY)],
      events: [done(3)],
    });
    if (r.kind !== "ready") throw new Error("应当 ready");
    expect(r.progress).toEqual({ completed: 1, due: 2, cap: 20 });
  });

  it("完成数可以大于上限，不截断（§7.1「完成 25 题 · 目标 20」）", () => {
    const r = run({
      plan: plan([]),
      library: [entry(1, TODAY), entry(2, TODAY), entry(3, TODAY)],
      events: [done(1), done(2), done(3)],
      cap: 2,
    });
    if (r.kind !== "ready") throw new Error("应当 ready");
    expect(r.progress.completed).toBe(3);
    expect(r.progress.cap).toBe(2);
  });
});

describe("两种「没有队列」是两个断言", () => {
  it("题库是空的 → libraryEmpty（我还不知道）", () => {
    expect(queueView({ plan: null, library: [], events: [], today: TODAY, cap: 20, newMeta: new Map() }).kind).toBe(
      "libraryEmpty",
    );
  });

  it("有题库但没有今天的计划 → notPlanned", () => {
    expect(run({ plan: null }).kind).toBe("notPlanned");
  });

  it("本地计划是别的日子的 → notPlanned，且一项都不渲染（§7：不拿旧计划冒充今天）", () => {
    const r = run({ plan: plan([item(1)], "2026-11-28") });
    expect(r.kind).toBe("notPlanned");
  });

  it("今天的计划是空的 → ready + 零项（这是「今天没事做」，和上面三种都不同）", () => {
    const r = run({ plan: plan([]) });
    expect(r.kind).toBe("ready");
    if (r.kind !== "ready") return;
    expect(r.items).toEqual([]);
  });
});

describe("同组内的顺序", () => {
  it("保留计划里的顺序 —— 那是调度器选出来的（§7.4：最近 AC 降序），不是任意的", () => {
    // 三项都来自待开始池（dueAt 为 null），逾期天数分不出先后，
    // 这时候唯一有信息的顺序就是计划里的顺序。
    const r = run({
      plan: plan([item(900), item(5), item(300)]),
      library: [entry(900, null), entry(5, null), entry(300, null)],
    });
    if (r.kind !== "ready") throw new Error("应当 ready");
    expect(r.items.map((i) => i.cardId)).toEqual(cs(900, 5, 300));
  });

  it("逾期天数仍然压过计划顺序 —— 逾期最久的在最前（§7.4）", () => {
    const r = run({
      plan: plan([item(1), item(2)]),
      library: [entry(1, "2026-11-28"), entry(2, "2026-11-20")],
    });
    if (r.kind !== "ready") throw new Error("应当 ready");
    expect(r.items.map((i) => i.cardId)).toEqual(cs(2, 1));
  });

  it("不在计划里的自由完成排在计划项之后，彼此按题号", () => {
    const r = run({
      plan: plan([item(900, { status: "done", creditedBy: "e" })]),
      library: [entry(900, "2026-12-02"), entry(5, "2026-12-02"), entry(300, "2026-12-02")],
      events: [done(900), done(300), done(5)],
    });
    if (r.kind !== "ready") throw new Error("应当 ready");
    expect(r.items.map((i) => i.cardId)).toEqual(cs(900, 5, 300));
  });
});

// 真面板上查出来的：计划里排了 3 道新题，今天 tab 一条都没有。
// 根因是 push() 里那句「题库里没有这道题就不渲染」—— 它写在 2B-2，
// 那时新题不可能存在；而新题**按定义**就不在题库里（rebuild 正是靠
// 「在不在题库」把做过的排除掉）。
describe("新题行要渲染得出来（题库里没有它们）", () => {
  const NEW = cardIdFor(1929, "concatenation-of-array");
  const planWithNew: DailyPlan = {
    schemaVersion: 1,
    planId: "plan-2026-11-29",
    revision: 1,
    versionRef: "plans/versions/plan-2026-11-29/1.json",
    date: TODAY,
    timezone: "UTC",
    items: [
      { itemId: "a", cardId: c(1), kind: "review", status: "pending", creditedBy: null },
      { itemId: "b", cardId: NEW, kind: "new", status: "pending", creditedBy: null },
    ],
  };

  it("新题出现在队列里，不被静默丢掉", () => {
    const got = queueView({
      plan: planWithNew,
      library: [entry(1, "2026-11-01")],
      events: [],
      today: TODAY,
      cap: 20,
      newMeta: new Map(),
    });
    expect(got.kind).toBe("ready");
    if (got.kind !== "ready") return;
    expect(got.items.map((i) => i.cardId)).toContain(NEW);
    expect(got.items.find((i) => i.cardId === NEW)!.kind).toBe("new");
  });

  it("标题、难度、链接来自题单 —— 题库里没有这些", () => {
    const got = queueView({
      plan: planWithNew,
      library: [entry(1, "2026-11-01")],
      events: [],
      today: TODAY,
      cap: 20,
      newMeta: new Map([
        [NEW, { problemId: 1929, label: "Concatenation of Array", slug: "concatenation-of-array", difficulty: "Easy" }],
      ]),
    });
    if (got.kind !== "ready") return;
    const fresh = got.items.find((i) => i.cardId === NEW)!;
    expect(fresh.title).toBe("Concatenation of Array");
    expect(fresh.slug).toBe("concatenation-of-array");
    expect(fresh.difficulty).toBe("Easy");
    expect(fresh.problemId).toBe(1929);
  });

  it("题单没写标题时也要渲染，不编一个", () => {
    const got = queueView({
      plan: planWithNew,
      library: [entry(1, "2026-11-01")],
      events: [],
      today: TODAY,
      cap: 20,
      newMeta: new Map(),
    });
    if (got.kind !== "ready") return;
    const fresh = got.items.find((i) => i.cardId === NEW)!;
    expect(fresh.title).toBe("");
    expect(fresh.difficulty).toBe(null);
  });

  it("新题没有到期日 —— 它还没被排过（§7.4）", () => {
    const got = queueView({
      plan: planWithNew,
      library: [entry(1, "2026-11-01")],
      events: [],
      today: TODAY,
      cap: 20,
      newMeta: new Map(),
    });
    if (got.kind !== "ready") return;
    const fresh = got.items.find((i) => i.cardId === NEW)!;
    expect(fresh.overdueDays).toBe(null);
    expect(fresh.nextDueAt).toBe(null);
  });
});

describe("撤销要知道撤哪一条", () => {
  it("今天有完成事件的行带上那条事件的 id", () => {
    const r = run({ events: [done(1)] });
    if (r.kind !== "ready") throw new Error("应当 ready");
    expect(r.items[0]!.eventId).toBe("evt-1");
  });

  it("同一道题今天有两条，取最后那条", () => {
    const later = { ...done(1), eventId: "evt-late", occurredAt: 9 };
    const r = run({ events: [later, done(1)] });
    if (r.kind !== "ready") throw new Error("应当 ready");
    expect(r.items[0]!.eventId).toBe("evt-late");
  });

  it("没完成的行、和只有计划标了 done 而今天没有事件的行 → null（没有可撤的事件）", () => {
    const r = run({ plan: plan([item(1), item(2, { status: "done", creditedBy: "evt-x" })]), library: [entry(1, TODAY), entry(2, TODAY)] });
    if (r.kind !== "ready") throw new Error("应当 ready");
    expect(r.items.map((i) => i.eventId)).toEqual([null, null]);
  });
});

describe("轮次方式", () => {
  it("不算逾期、复习行按计划顺序；做完的行照样写阶梯的下次日期（2026-12-02 用户定）", () => {
    const q = run({
      method: "round",
      plan: plan([item(2), item(1)]),
      library: [entry(1, "2026-11-01"), entry(2, TODAY)],
      events: [done(2)],
    });
    if (q.kind !== "ready") throw new Error("应当 ready");
    expect(q.items.every((i) => i.overdueDays === null)).toBe(true);
    expect(q.items.map((i) => i.nextDueAt)).toEqual([null, TODAY]); // 1 没做完 → 无；2 做完 → 它的阶梯日期
    expect(q.items.map((i) => i.cardId)).toEqual(cs(1, 2)); // 未完成在前，已完成在后；1 不因逾期跳组
  });
});

describe("人手排过（manualOrder）", () => {
  it("按计划顺序显示，不按逾期 / 新题分组；已完成照旧在最后", () => {
    const q = run({
      plan: { ...plan([item(3, { kind: "new" }), item(1), item(2)]), manualOrder: true },
      library: [entry(1, "2026-11-01"), entry(2, TODAY)],
      events: [],
      newMeta: new Map([[c(3), { label: "3. 新题", slug: "p3", difficulty: "Easy" }]]),
    });
    if (q.kind !== "ready") throw new Error("应当 ready");
    expect(q.items.map((i) => i.cardId)).toEqual(cs(3, 1, 2));
  });

  it("没排过 → 照旧：逾期在前", () => {
    const q = run({ plan: plan([item(2), item(1)]), library: [entry(1, "2026-11-01"), entry(2, TODAY)] });
    if (q.kind !== "ready") throw new Error("应当 ready");
    expect(q.items.map((i) => i.cardId)).toEqual(cs(1, 2));
  });
});

describe("属性显示位要的值（spec any-content §7）", () => {
  it("来源 / 公司 / 题型 / 用户建的 / 清单；空的不放", () => {
    const q = queueView({
      plan: plan([item(1), item(2)]),
      library: [
        entry(1, "2026-11-20", { attrs: { 难度: ["Easy"], 公司: ["Meta"], 题型: ["回溯"], 课程: ["CS61B"] } }),
        entry(2, "2026-11-20"),
      ],
      events: [], today: TODAY, cap: 20, newMeta: new Map(),
      listsOf: new Map([[c(1), ["秋招冲刺"]]]),
    });
    if (q.kind !== "ready") throw new Error(q.kind);
    expect(q.items[0]!.attrs).toEqual({ 来源: ["LeetCode"], 公司: ["Meta"], 题型: ["回溯"], 课程: ["CS61B"], 清单: ["秋招冲刺"] });
    expect(q.items[1]!.attrs).toEqual({ 来源: ["LeetCode"] });
  });
});

describe("卡片里缺难度 / 标题是 slug：用本机 LeetCode 清单补显示（2026-12-03 真机「难度未知」）", () => {
  it("缺的补上，有的不动", () => {
    const r = run({
      plan: plan([item(1), item(2)]),
      library: [entry(1, TODAY, { attrs: {}, title: "p1" }), entry(2, TODAY)],
      newMeta: new Map([
        [c(1), { label: "Correct a Binary Tree", difficulty: "Medium" }],
        [c(2), { label: "别的名字", difficulty: "Hard" }],
      ]),
    });
    if (r.kind !== "ready") throw new Error(r.kind);
    expect(r.items.map((i) => [i.title, i.difficulty])).toEqual([
      ["Correct a Binary Tree", "Medium"],
      ["题 2", "Easy"],
    ]);
  });
});

describe("网页 / 笔记卡进今天（spec 2026-12-03-kerno-generic-ui §2）", () => {
  const web = (): LibraryEntry => ({
    ...entry(7, TODAY, { attrs: {} }),
    cardId: "web-zhihu-dp",
    kind: "web",
    lc: undefined,
    title: "如何理解动态规划中的「状态」？",
    source: { platform: "web", url: "https://www.zhihu.com/question/39948290" },
  });
  const note = (): LibraryEntry => ({
    ...entry(8, TODAY, { attrs: {} }),
    cardId: "note-monostack",
    kind: "note",
    lc: undefined,
    title: "单调栈：什么时候用递增",
    source: { platform: "note", url: "" },
  });
  const ids = (...e: LibraryEntry[]) => plan(e.map((x) => ({ ...item(1), itemId: `i-${x.cardId}`, cardId: x.cardId })));

  it("行标题由卡给：LeetCode 「题号. 题名」，网页 / 笔记就是标题", () => {
    const r = run({ plan: ids(entry(1, TODAY), web(), note()), library: [entry(1, TODAY), web(), note()] });
    if (r.kind !== "ready") throw new Error(r.kind);
    expect(r.items.map((i) => [i.platform, i.label])).toEqual([
      ["leetcode", "1. 题 1"],
      ["web", "如何理解动态规划中的「状态」？"],
      ["note", "单调栈：什么时候用递增"],
    ]);
  });

  it("新题只有题号时只显题号；什么都没有显 cardId", () => {
    const NEW = c(1929);
    const r = run({
      plan: plan([item(1), { ...item(1929), kind: "new" }]),
      newMeta: new Map([[NEW, { problemId: 1929 }]]),
    });
    if (r.kind !== "ready") throw new Error(r.kind);
    expect(r.items.find((i) => i.cardId === NEW)!.label).toBe("1929");
    expect(r.items.find((i) => i.cardId === NEW)!.platform).toBe("leetcode");
  });

  it("属性「来源」：网页 = 域名，笔记 = 笔记；platformNames 改名只盖 LeetCode / 笔记", () => {
    const lib = [entry(1, TODAY), web(), note()];
    const r = run({ plan: ids(...lib), library: lib });
    if (r.kind !== "ready") throw new Error(r.kind);
    expect(r.items.map((i) => i.attrs?.["来源"])).toEqual([["LeetCode"], ["zhihu.com"], ["笔记"]]);
    const named = run({ plan: ids(...lib), library: lib, platformNames: { leetcode: "力扣", note: "我的", web: "文章" } });
    if (named.kind !== "ready") throw new Error(named.kind);
    expect(named.items.map((i) => i.attrs?.["来源"])).toEqual([["力扣"], ["zhihu.com"], ["我的"]]);
  });
});
