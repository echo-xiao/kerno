import { describe, expect, it } from "vitest";
import {
  creditRound, isRoundPending, roundIdFor, roundPending, roundProgress, startRound, type Round,
} from "../../src/practice/round.js";
import { ANY_SCOPE } from "../../src/practice/candidates.js";
import { cardIdFor, roundPath } from "../../src/domain/paths.js";
import type { LibraryEntry } from "../../src/store/db.js";

// 卡片 id：slug 统一是 p<题号>
const c = (id: number) => cardIdFor(id, `p${id}`);
const cs = (...ids: number[]) => ids.map(c);

const lib = (problemId: number, lastAcceptedAt: number | null, over: Partial<LibraryEntry> = {}): LibraryEntry => ({
  cardId: c(problemId),
  kind: "leetcode",
  lc: { problemId, slug: `p${problemId}` },
  path: `problems/${problemId}-x/meta.json`,
  blobSha: "a",
  title: `题 ${problemId}`,
  attrs: { 难度: ["Easy"] },
  tags: [],
  createdAt: null,
  updatedAt: null,
  lastCompletedAt: lastAcceptedAt,
  schedule: {
    method: "interval", state: "scheduled", stage: 1, dueAt: "2026-12-30",
    lastCompletedAt: null, timezone: "UTC", policyVersion: "pol-x", projectionVersion: 1,
  },
  ...over,
});

const start = (library: LibraryEntry[], over: Partial<Parameters<typeof startRound>[0]> = {}) =>
  startRound({
    library, scope: ANY_SCOPE, listMembers: null, number: 1, today: "2026-12-02",
    timezone: "UTC", policyVersion: "pol-r", createdAt: 1, ...over,
  });

const known = (...ids: number[]) => new Set(cs(...ids));

describe("开一轮", () => {
  it("最久没做的先，没有时间的最前，并列按题号", () => {
    const r = start([lib(3, 300), lib(1, 100), lib(2, 100), lib(9, null)]);
    expect(r.order).toEqual(cs(9, 1, 2, 3));
  });

  it("并列的兜底是 cardId 字典序：lc-0002 在 lc-0010 前，n-… 在 lc-… 后（core-generic §8）", () => {
    const note = lib(1, 100, { cardId: "n-20261203-1200-x", kind: "note", lc: undefined });
    const r = start([note, lib(10, 100), lib(2, 100)], { reviewPlatforms: ["leetcode", "note"] });
    expect(r.order).toEqual([c(2), c(10), "n-20261203-1200-x"]);
  });

  it("只收范围内的题；待开始池的旧题也收", () => {
    const r = start(
      [lib(1, 100, { attrs: { 题型: ["dp"] } }), lib(2, 100, { attrs: { 题型: ["graph"] } }),
       lib(3, 100, { attrs: { 题型: ["dp"] }, schedule: { ...lib(3, 1).schedule, state: "waitingForFirstReview", dueAt: null, stage: null, method: null } })],
      { scope: { ...ANY_SCOPE, tags: ["题型/dp"] } },
    );
    expect(r.order).toEqual(cs(1, 3));
  });

  it("id 确定、状态 active、快照带范围", () => {
    const r = start([lib(1, 1)], { number: 2 });
    expect(r.roundId).toBe("round-2-2026-12-02");
    expect(roundIdFor(2, "2026-12-02")).toBe(r.roundId);
    expect(r).toMatchObject({ number: 2, status: "active", endedOn: null, done: [], startedOn: "2026-12-02", scope: ANY_SCOPE });
    expect(roundPath(r.roundId)).toBe("plans/rounds/round-2-2026-12-02.json");
  });
});

describe("待做", () => {
  it("按冻结顺序，跳过已做和读不到的", () => {
    const r: Round = { ...start([lib(1, 1), lib(2, 2), lib(3, 3)]), done: cs(1) };
    expect(roundPending(r, known(1, 3))).toEqual(cs(3));
  });

  it("isRoundPending 只认 active、在单里、没做过", () => {
    const r: Round = { ...start([lib(1, 1), lib(2, 2)]), done: cs(1) };
    expect(isRoundPending(r, c(2))).toBe(true);
    expect(isRoundPending(r, c(1))).toBe(false);
    expect(isRoundPending(r, c(7))).toBe(false);
    expect(isRoundPending({ ...r, status: "stopped" }, c(2))).toBe(false);
    expect(isRoundPending(null, c(2))).toBe(false);
  });
});

describe("抵扣", () => {
  const r = start([lib(1, 1), lib(2, 2), lib(3, 3)]);

  it("不在单里 / 已做 / 不是 active → null", () => {
    expect(creditRound(r, c(7), "2026-12-02", known(1, 2, 3))).toBeNull();
    expect(creditRound({ ...r, done: cs(1) }, c(1), "2026-12-02", known(1, 2, 3))).toBeNull();
    expect(creditRound({ ...r, status: "finished" }, c(1), "2026-12-02", known(1, 2, 3))).toBeNull();
  });

  it("记进 done，没做完还是 active", () => {
    expect(creditRound(r, c(2), "2026-12-02", known(1, 2, 3))).toMatchObject({ done: cs(2), status: "active", endedOn: null });
  });

  it("最后一题 → finished，endedOn 是活动日；读不到的不挡路", () => {
    const r2 = creditRound({ ...r, done: cs(1) }, c(2), "2026-12-04", known(1, 2));
    expect(r2).toMatchObject({ done: cs(1, 2), status: "finished", endedOn: "2026-12-04" });
  });
});

describe("进度", () => {
  it("done / total / 读不到", () => {
    const r: Round = { ...start([lib(1, 1), lib(2, 2), lib(3, 3)]), done: cs(1) };
    expect(roundProgress(r, known(1, 2))).toEqual({ number: 1, done: 1, total: 3, missing: 1 });
  });
});

const RI = { scope: ANY_SCOPE, listMembers: null, today: "2026-12-02", timezone: "UTC" };
describe("reshapeRound：改范围立刻生效", () => {
  it("单子按新范围重排，做过的照样算；范围改回去进度回来", async () => {
    const { reshapeRound, roundProgress } = await import("../../src/practice/round.js");
    const r0 = start([lib(1, 1), lib(2, 2), lib(3, 3)]);
    const r1 = { ...r0, done: cs(1, 2) };
    const narrow = reshapeRound(r1, { ...RI, library: [lib(1, 1), lib(2, 2), lib(3, 3)].slice(1) })!;
    expect(narrow.order).toEqual(cs(2, 3));
    expect(narrow.done).toEqual(cs(1, 2));
    expect(roundProgress(narrow, known(1, 2, 3))).toMatchObject({ done: 1, total: 2 });
    const back = reshapeRound(narrow, { ...RI, library: [lib(1, 1), lib(2, 2), lib(3, 3)] })!;
    expect(roundProgress(back, known(1, 2, 3))).toMatchObject({ done: 2, total: 3 });
  });
  it("没变 → null；新单子全做过 → 做完", async () => {
    const { reshapeRound } = await import("../../src/practice/round.js");
    const r0 = start([lib(1, 1), lib(2, 2)]);
    expect(reshapeRound(r0, { ...RI, library: [lib(1, 1), lib(2, 2)] })).toBeNull();
    const fin = reshapeRound({ ...r0, done: cs(1) }, { ...RI, library: [lib(1, 1)] })!;
    expect(fin).toMatchObject({ status: "finished", endedOn: RI.today });
  });
});
