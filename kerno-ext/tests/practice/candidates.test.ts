import { describe, expect, it } from "vitest";
import { ANY_SCOPE, dueFirst, reviewCandidates, waitingPool } from "../../src/practice/candidates.js";
import type { LibraryEntry } from "../../src/store/db.js";

const base = (problemId: number): LibraryEntry => ({
  problemId,
  path: `problems/${problemId}-x/meta.json`,
  blobSha: "a",
  slug: `p${problemId}`,
  title: `题 ${problemId}`,
  difficulty: "Easy",
  techniques: null,
  lastAcceptedAt: 100,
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

const sched = (problemId: number, dueAt: string): LibraryEntry => ({
  ...base(problemId),
  schedule: { ...base(problemId).schedule, method: "interval", state: "scheduled", stage: 1, dueAt },
});

const waiting = (problemId: number, lastAcceptedAt: number): LibraryEntry => ({
  ...base(problemId),
  lastAcceptedAt,
});

describe("到期题", () => {
  it("逾期最久的在最前（§7：队列优先呈现逾期最久的题）", () => {
    const got = dueFirst(
      [sched(1, "2026-11-28"), sched(2, "2026-11-20"), sched(3, "2026-11-29")],
      "2026-11-29",
    );
    expect(got.map((e) => e.problemId)).toEqual([2, 1, 3]);
  });

  it("还没到期的不进候选", () => {
    expect(dueFirst([sched(1, "2099-01-01")], "2026-11-29")).toEqual([]);
  });

  it("同一天到期的按题号升序 —— 顺序必须是确定的，否则重启会重新抽一遍", () => {
    const got = dueFirst([sched(9, "2026-11-29"), sched(2, "2026-11-29")], "2026-11-29");
    expect(got.map((e) => e.problemId)).toEqual([2, 9]);
  });

  it("坏投影（scheduled 但 dueAt 为 null）不进候选，也不崩", () => {
    const broken = { ...base(7), schedule: { ...base(7).schedule, state: "scheduled" as const } };
    expect(dueFirst([broken], "2026-11-29")).toEqual([]);
  });
});

describe("待开始池（§7.4）", () => {
  it("按最近实际 AC 时间降序、题号升序", () => {
    const got = waitingPool([waiting(1, 100), waiting(2, 300), waiting(3, 300)]);
    expect(got.map((e) => e.problemId)).toEqual([2, 3, 1]);
  });

  it("已经排过的题不在池里", () => {
    expect(waitingPool([sched(1, "2026-12-01")])).toEqual([]);
  });

  it("从没 AC 过的排在最后，不排在最前", () => {
    const got = waitingPool([{ ...waiting(1, 100), lastAcceptedAt: null }, waiting(2, 50)]);
    expect(got.map((e) => e.problemId)).toEqual([2, 1]);
  });
});

describe("reviewCandidates", () => {
  it("先到期题，再待开始池 —— 不是混在一起排", () => {
    const got = reviewCandidates([waiting(9, 999), sched(1, "2026-11-01")], "2026-11-29", ANY_SCOPE);
    expect(got.map((e) => e.problemId)).toEqual([1, 9]);
  });

  it("同一道题不会同时出现在两段里", () => {
    const got = reviewCandidates([sched(1, "2026-11-01")], "2026-11-29", ANY_SCOPE);
    expect(got.map((e) => e.problemId)).toEqual([1]);
  });

  it("范围「不限」时谁都不过滤 —— 2B-3 会把真正的筛选填进 matchesScope", () => {
    const lib = [sched(1, "2026-11-01"), waiting(2, 10)];
    expect(reviewCandidates(lib, "2026-11-29", ANY_SCOPE)).toHaveLength(2);
  });
});
