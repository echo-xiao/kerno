import { describe, expect, it } from "vitest";
import { dailyList, type DailyInput } from "../../src/practice/dailyList.js";
import type { SubmissionRecord } from "../../src/domain/types.js";

/** 2026-12-02 00:00 UTC */
const DAY0 = 1796169600;
const at = (h: number, m: number): number => DAY0 + h * 3600 + m * 60;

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

const titles = new Map([
  [42, { title: "Trapping Rain Water", difficulty: "Hard" }],
  [704, { title: "Binary Search", difficulty: "Easy" }],
  [2909, { title: "Minimum Sum of Mountain Triplets II", difficulty: "Medium" }],
]);

const input = (records: SubmissionRecord[], over: Partial<DailyInput> = {}): DailyInput => ({
  records,
  titles,
  date: "2026-12-02",
  tz: "UTC",
  account: "echo-lc",
  ...over,
});

describe("每日清单：一题一行", () => {
  it("同一题多次提交并成一行，次数是当天的条数", () => {
    const d = dailyList(input([sub(42, at(9, 0), "Wrong Answer"), sub(42, at(9, 30)), sub(42, at(10, 0))]));
    expect(d.rows).toHaveLength(1);
    expect(d.rows[0]!.attempts).toBe(3);
  });

  it("「最近结果」和时间取当天最后一次提交", () => {
    const d = dailyList(input([sub(42, at(9, 0)), sub(42, at(21, 43), "Time Limit Exceeded")]));
    expect(d.rows[0]).toMatchObject({ result: "Time Limit Exceeded", accepted: false, time: "21:43" });
  });

  it("行按最后一次提交时间倒序", () => {
    const d = dailyList(input([sub(704, at(8, 0)), sub(42, at(20, 0)), sub(2909, at(12, 0))]));
    expect(d.rows.map((r) => r.problemId)).toEqual([42, 2909, 704]);
  });

  it("标题、难度取题库；题库里没有的退回 slug、难度 null", () => {
    const d = dailyList(input([sub(42, at(9, 0)), sub(1, at(8, 0))]));
    expect(d.rows.find((r) => r.problemId === 42)).toMatchObject({ title: "Trapping Rain Water", difficulty: "Hard" });
    expect(d.rows.find((r) => r.problemId === 1)).toMatchObject({ title: "p1", difficulty: null });
  });

  it("待分类（problemId === null）不进卡 —— 没有题号就没有标题可写", () => {
    const d = dailyList(input([sub(null, at(9, 0)), sub(42, at(10, 0))]));
    expect(d.rows.map((r) => r.problemId)).toEqual([42]);
  });
});

describe("每日清单：哪天算今天", () => {
  it("只收当地日是 date 的提交", () => {
    const d = dailyList(input([sub(42, DAY0 - 60), sub(704, at(0, 1))]));
    expect(d.rows.map((r) => r.problemId)).toEqual([704]);
  });

  it("按 tz 折日：洛杉矶 12-01 21:43 那条属于 12-01，00:05 那条属于 12-02", () => {
    const LA = "America/Los_Angeles";
    const records = [sub(42, 1796190180), sub(704, 1796198700)];
    expect(dailyList(input(records, { tz: LA, date: "2026-12-01" })).rows.map((r) => r.problemId)).toEqual([42]);
    expect(dailyList(input(records, { tz: LA, date: "2026-12-02" })).rows.map((r) => r.problemId)).toEqual([704]);
  });
});

describe("每日清单：完成数（§12：当天至少 AC 一次，去重）", () => {
  it("先 WA 后 AC 算完成；先 AC 后 WA 也算完成，但最近结果写 WA", () => {
    const d = dailyList(
      input([
        sub(42, at(9, 0), "Wrong Answer"),
        sub(42, at(9, 30)),
        sub(704, at(10, 0)),
        sub(704, at(10, 30), "Wrong Answer"),
      ]),
    );
    expect(d.done).toBe(2);
    expect(d.rows.find((r) => r.problemId === 704)).toMatchObject({ result: "Wrong Answer", accepted: false });
  });

  it("从没 AC 的题有一行，但不算完成", () => {
    const d = dailyList(input([sub(2909, at(9, 0), "Wrong Answer")]));
    expect(d.rows).toHaveLength(1);
    expect(d.done).toBe(0);
  });

  it("按难度分只数完成的题；难度未知的不进任何一档", () => {
    const d = dailyList(
      input([sub(42, at(9, 0)), sub(704, at(9, 0)), sub(2909, at(9, 0), "Wrong Answer"), sub(1, at(9, 0))]),
    );
    expect(d.done).toBe(3);
    expect(d.byDifficulty).toEqual({ easy: 1, medium: 0, hard: 1 });
  });
});

it("没有提交：空行、0 完成，账号和日期照传", () => {
  const d = dailyList(input([]));
  expect(d).toEqual({
    date: "2026-12-02",
    account: "echo-lc",
    rows: [],
    done: 0,
    byDifficulty: { easy: 0, medium: 0, hard: 0 },
  });
});
