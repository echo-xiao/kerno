import { describe, expect, it } from "vitest";
import { dailyList, type DailyCard, type DailyInput } from "../../src/practice/dailyList.js";
import type { CompletionEvent, SubmissionRecord } from "../../src/domain/types.js";

// 分享图 =「今天完成」（spec 2026-12-03-kerno-onboarding-import-daily §2）：
// 今天的完成事件（任意来源）∪ 今天 AC 了、没进完成事件的 LeetCode 题；一张卡一行，没通过的不列。

/** 2026-12-02 00:00 UTC */
const DAY0 = 1796169600;
const at = (h: number, m: number): number => DAY0 + h * 3600 + m * 60;
const lc = (id: number) => `lc-${String(id).padStart(4, "0")}-p${id}`;

let seq = 0;
const sub = (problemId: number | null, ts: number, status = "Accepted"): SubmissionRecord => ({
  submissionId: String(1_000_000 + ++seq),
  problemId,
  slug: problemId === null ? "unknown" : `p${problemId}`,
  lang: "python3",
  status,
  accepted: status === "Accepted",
  submittedAt: ts,
  capturedAt: ts,
});

const ev = (cardId: string, ts: number, day = "2026-12-02", extra: Partial<CompletionEvent> = {}): CompletionEvent => ({
  eventId: `e-${++seq}`, type: "ReviewCompleted", occurredAt: ts, recordedAt: ts, cardId,
  source: "free", attemptId: null, originPlanId: null, creditedPlanItems: [], policyVersion: "p", timezone: "UTC",
  activityDay: day, writerId: "w", ...extra,
});

const cards = new Map<string, DailyCard>([
  [lc(42), { title: "Trapping Rain Water", difficulty: "Hard", platform: "leetcode", url: null, problemId: 42 }],
  [lc(704), { title: "Binary Search", difficulty: "Easy", platform: "leetcode", url: null, problemId: 704 }],
  [lc(2909), { title: "Minimum Sum of Mountain Triplets II", difficulty: "Medium", platform: "leetcode", url: null, problemId: 2909 }],
  ["n-web", { title: "如何理解动态规划中的「状态」？", difficulty: null, platform: "web", url: "https://www.zhihu.com/q/1", problemId: null }],
  ["n-note", { title: "间隔重复", difficulty: null, platform: "note", url: null, problemId: null }],
  ["n-hard-note", { title: "很难的一篇", difficulty: "Hard", platform: "note", url: null, problemId: null }],
]);

const input = (records: SubmissionRecord[], events: CompletionEvent[] = [], over: Partial<DailyInput> = {}): DailyInput => ({
  records,
  events,
  cards,
  cardIdOf: (problemId) => lc(problemId),
  date: "2026-12-02",
  tz: "UTC",
  account: "echo-lc",
  ...over,
});

describe("今天完成：行从哪来", () => {
  it("混合来源：LeetCode AC、网页卡、笔记卡的完成事件都算，一张卡一行", () => {
    const d = dailyList(input([sub(42, at(9, 0))], [ev(lc(42), at(9, 0), "2026-12-02", { problemId: 42, slug: "p42" }), ev("n-web", at(10, 0)), ev("n-note", at(11, 0))]));
    expect(d.rows.map((r) => r.cardId)).toEqual(["n-note", "n-web", lc(42)]);
    expect(d.rows.find((r) => r.cardId === "n-web")).toMatchObject({ title: "如何理解动态规划中的「状态」？", platform: "web", url: "https://www.zhihu.com/q/1", problemId: null, difficulty: null });
    expect(d.done).toBe(3);
  });

  it("今天 AC 了、没进完成事件的题（不在复习范围里）照样列", () => {
    const d = dailyList(input([sub(704, at(8, 0))]));
    expect(d.rows).toEqual([{ cardId: lc(704), problemId: 704, title: "Binary Search", difficulty: "Easy", platform: "leetcode", url: null, at: at(8, 0) }]);
  });

  it("去重：同一题多次 AC + 完成事件 → 一行，时间取最晚那次", () => {
    const d = dailyList(input([sub(42, at(9, 0)), sub(42, at(12, 0))], [ev(lc(42), at(9, 0))]));
    expect(d.rows).toHaveLength(1);
    expect(d.rows[0]!.at).toBe(at(12, 0));
  });

  it("没通过的提交不列（今天完成只列完成的）", () => {
    const d = dailyList(input([sub(2909, at(9, 0), "Wrong Answer"), sub(42, at(9, 0))]));
    expect(d.rows.map((r) => r.problemId)).toEqual([42]);
  });

  it("按完成时间倒序；待分类（problemId === null）的提交不进", () => {
    const d = dailyList(input([sub(704, at(8, 0)), sub(42, at(20, 0)), sub(null, at(21, 0))], [ev("n-note", at(12, 0))]));
    expect(d.rows.map((r) => r.cardId)).toEqual([lc(42), "n-note", lc(704)]);
  });

  it("题库里没有的 LeetCode 题：标题退回 slug、难度 null", () => {
    const d = dailyList(input([sub(1, at(8, 0))]));
    expect(d.rows[0]).toMatchObject({ cardId: lc(1), problemId: 1, title: "p1", difficulty: null, platform: "leetcode" });
  });
});

describe("今天完成：哪天算今天", () => {
  it("只收当地日是 date 的提交和完成事件", () => {
    const d = dailyList(input([sub(42, DAY0 - 60), sub(704, at(0, 1))], [ev("n-note", DAY0 - 60, "2026-12-01")]));
    expect(d.rows.map((r) => r.problemId)).toEqual([704]);
  });

  it("按 tz 折日：洛杉矶 12-01 21:43 那条属于 12-01，00:05 那条属于 12-02", () => {
    const LA = "America/Los_Angeles";
    const records = [sub(42, 1796190180), sub(704, 1796198700)];
    expect(dailyList(input(records, [], { tz: LA, date: "2026-12-01" })).rows.map((r) => r.problemId)).toEqual([42]);
    expect(dailyList(input(records, [], { tz: LA, date: "2026-12-02" })).rows.map((r) => r.problemId)).toEqual([704]);
  });
});

describe("今天完成：页脚计数", () => {
  it("完成数 = 行数；难度只数有难度的（任何来源），没难度的不进任何一档", () => {
    const d = dailyList(input([sub(42, at(9, 0)), sub(704, at(9, 0)), sub(1, at(9, 0))], [ev("n-web", at(9, 0)), ev("n-hard-note", at(9, 0))]));
    expect(d.done).toBe(5);
    expect(d.byDifficulty).toEqual({ easy: 1, medium: 0, hard: 2 });
  });
});

it("什么都没完成：空行、0 完成，账号和日期照传", () => {
  const d = dailyList(input([sub(42, at(9, 0), "Wrong Answer")]));
  expect(d).toEqual({
    date: "2026-12-02",
    account: "echo-lc",
    rows: [],
    done: 0,
    byDifficulty: { easy: 0, medium: 0, hard: 0 },
  });
});
