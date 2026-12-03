import { describe, expect, it } from "vitest";
import {
  ANY_SCOPE,
  dueFirst,
  inReview,
  platformOf,
  matchesScope,
  reviewCandidates,
  waitingPool,
  type Scope,
  type ScopeContext,
} from "../../src/practice/candidates.js";
import type { LibraryEntry } from "../../src/store/db.js";
import { cardIdFor } from "../../src/domain/paths.js";

// 题单成员集现在装的是卡片 id；测试里按题号写，再换算
const cid = (problemId: number): string => cardIdFor(problemId, `p${problemId}`);
const members = (...ids: number[]): Set<string> => new Set(ids.map(cid));

const pid = (e: LibraryEntry): number | undefined => e.lc?.problemId;

const base = (problemId: number): LibraryEntry => ({
  cardId: cid(problemId),
  kind: "leetcode",
  lc: { problemId, slug: `p${problemId}` },
  path: `problems/${problemId}-x/meta.json`,
  blobSha: "a",
  title: `题 ${problemId}`,
  attrs: { 难度: ["Easy"] },
  tags: [],
  createdAt: null,
  updatedAt: null,
  lastCompletedAt: 100,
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

const waiting = (problemId: number, lastCompletedAt: number): LibraryEntry => ({
  ...base(problemId),
  lastCompletedAt,
});

describe("到期题", () => {
  it("逾期最久的在最前（§7：队列优先呈现逾期最久的题）", () => {
    const got = dueFirst(
      [sched(1, "2026-11-28"), sched(2, "2026-11-20"), sched(3, "2026-11-29")],
      "2026-11-29",
    );
    expect(got.map(pid)).toEqual([2, 1, 3]);
  });

  it("还没到期的不进候选", () => {
    expect(dueFirst([sched(1, "2099-01-01")], "2026-11-29")).toEqual([]);
  });

  it("同一天到期的按题号升序 —— 顺序必须是确定的，否则重启会重新抽一遍", () => {
    const got = dueFirst([sched(9, "2026-11-29"), sched(2, "2026-11-29")], "2026-11-29");
    expect(got.map(pid)).toEqual([2, 9]);
  });

  it("同一天到期的兜底按 cardId 字典序：lc-0002 在 lc-0010 前，n-… 在 lc-… 后（core-generic §8）", () => {
    const note = { ...sched(1, "2026-11-29"), cardId: "n-20261203-1200-x", lc: undefined };
    const got = dueFirst([note, sched(10, "2026-11-29"), sched(2, "2026-11-29")], "2026-11-29");
    expect(got.map((x) => x.cardId)).toEqual([cid(2), cid(10), "n-20261203-1200-x"]);
  });

  it("坏投影（scheduled 但 dueAt 为 null）不进候选，也不崩", () => {
    const broken = { ...base(7), schedule: { ...base(7).schedule, state: "scheduled" as const } };
    expect(dueFirst([broken], "2026-11-29")).toEqual([]);
  });
});

describe("待开始池（§7.4）", () => {
  it("按最近实际 AC 时间降序、题号升序", () => {
    const got = waitingPool([waiting(1, 100), waiting(2, 300), waiting(3, 300)]);
    expect(got.map(pid)).toEqual([2, 3, 1]);
  });

  it("有 updatedAt 的按它排（spec §13：刚改过笔记的靠前）", () => {
    const got = waitingPool([waiting(1, 100), { ...waiting(2, 300), updatedAt: 50 }, { ...waiting(3, 10), updatedAt: 900 }]);
    expect(got.map(pid)).toEqual([3, 1, 2]);
  });

  it("已经排过的题不在池里", () => {
    expect(waitingPool([sched(1, "2026-12-01")])).toEqual([]);
  });

  it("从没 AC 过的排在最后，不排在最前", () => {
    const got = waitingPool([{ ...waiting(1, 100), lastCompletedAt: null }, waiting(2, 50)]);
    expect(got.map(pid)).toEqual([2, 1]);
  });
});

const scope = (over: Partial<Scope> = {}): Scope => ({ ...ANY_SCOPE, ...over });
const ctx = (over: Partial<ScopeContext> = {}): ScopeContext => ({
  listMembers: null,
  today: "2026-11-30",
  timezone: "America/Los_Angeles",
  ...over,
});

const tagged = (problemId: number, techniques: string[] | null): LibraryEntry => ({
  ...base(problemId),
  attrs: { ...base(problemId).attrs, ...(techniques ? { 题型: techniques } : {}) },
});
const withAttrs = (e: LibraryEntry, attrs: Record<string, string[]>): LibraryEntry => ({ ...e, attrs: { ...e.attrs, ...attrs } });

describe("reviewCandidates", () => {
  it("先到期题，再待开始池 —— 不是混在一起排", () => {
    const got = reviewCandidates(
      [waiting(9, 999), sched(1, "2026-11-01")],
      "2026-11-29",
      ANY_SCOPE,
      ctx(),
    );
    expect(got.map(pid)).toEqual([1, 9]);
  });

  it("同一道题不会同时出现在两段里", () => {
    const got = reviewCandidates([sched(1, "2026-11-01")], "2026-11-29", ANY_SCOPE, ctx());
    expect(got.map(pid)).toEqual([1]);
  });

  it("范围「不限」时谁都不过滤", () => {
    const lib = [sched(1, "2026-11-01"), waiting(2, 10)];
    expect(reviewCandidates(lib, "2026-11-29", ANY_SCOPE, ctx())).toHaveLength(2);
  });

  it("范围把候选集缩小，但两段顺序不变（到期在前、待开始池在后）", () => {
    const lib = [
      withAttrs(sched(1, "2026-11-20"), { 题型: ["二叉树"] }),
      withAttrs(sched(2, "2026-11-21"), { 题型: ["贪心"] }),
      withAttrs(waiting(3, 500), { 题型: ["二叉树"] }),
    ];
    const got = reviewCandidates(lib, "2026-11-30", scope({ tags: ["题型/二叉树"] }), ctx());
    expect(got.map(pid)).toEqual([1, 3]);
  });
});

describe("范围筛选（§7）", () => {
  it("未选的维度表示不限 —— 空 Scope 谁都匹配", () => {
    expect(matchesScope(tagged(1, null), ANY_SCOPE, ctx())).toBe(true);
  });

  it("同组取 OR：选两个标签，带任一个的都匹配", () => {
    const s = scope({ tags: ["题型/二叉树", "题型/贪心"] });
    expect(matchesScope(tagged(1, ["二叉树"]), s, ctx())).toBe(true);
    expect(matchesScope(tagged(2, ["贪心", "数组双指针"]), s, ctx())).toBe(true);
    expect(matchesScope(tagged(3, ["滑动窗口"]), s, ctx())).toBe(false);
  });

  it("不同组取 AND：标签对了但题单没对，不匹配", () => {
    const s = scope({ tags: ["题型/二叉树"], lists: ["lists/a.md"] });
    const e = tagged(1, ["二叉树"]);
    expect(matchesScope(e, s, ctx({ listMembers: members(1) }))).toBe(true);
    expect(matchesScope(e, s, ctx({ listMembers: members(999) }))).toBe(false);
  });

  it("空值不是通配符：选了标签时 techniques 为 null 的题不匹配", () => {
    expect(matchesScope(tagged(1, null), scope({ tags: ["题型/二叉树"] }), ctx())).toBe(false);
  });

  it("空值不是通配符：选了公司时 companies 为 null 的题不匹配", () => {
    expect(matchesScope(base(1), scope({ attrs: { 公司: ["Amazon"] } }), ctx())).toBe(false);
  });

  it("公司按 OR 匹配", () => {
    const e = withAttrs(base(1), { 公司: ["Amazon", "Google"] });
    expect(matchesScope(e, scope({ attrs: { 公司: ["Google"] } }), ctx())).toBe(true);
    expect(matchesScope(e, scope({ attrs: { 公司: ["Meta"] } }), ctx())).toBe(false);
  });

  it("时间筛的是最近 N 天内 AC 过（第 3 条产品决定）", () => {
    // 2026-11-24 12:00 太平洋时间 = 距 11-30 六天
    const sixDaysAgo = Math.floor(Date.parse("2026-11-24T20:00:00Z") / 1000);
    const e = { ...base(1), lastCompletedAt: sixDaysAgo };
    expect(matchesScope(e, scope({ time: { kind: "recentDays", days: 7 } }), ctx())).toBe(true);
    expect(matchesScope(e, scope({ time: { kind: "recentDays", days: 3 } }), ctx())).toBe(false);
  });

  it("选了时间时 lastCompletedAt 为 null 的题不匹配", () => {
    const e = { ...base(1), lastCompletedAt: null };
    expect(matchesScope(e, scope({ time: { kind: "recentDays", days: 30 } }), ctx())).toBe(false);
  });

  it("时间按当地日历日算，不按 86400 毫秒差（§5.2 夏令时）", () => {
    // 2026-11-01 是太平洋时区回拨那天（当地日多一小时）。当地日历日差正好 7 天；
    // 用 (now - 7*86400) 的毫秒口径会把它算成 7 天多一小时而漏掉这道题。
    const onDstDay = Math.floor(Date.parse("2026-11-01T20:00:00Z") / 1000);
    const e = { ...base(1), lastCompletedAt: onDstDay };
    const got = matchesScope(
      e,
      scope({ time: { kind: "recentDays", days: 7 } }),
      ctx({ today: "2026-11-08" }),
    );
    expect(got).toBe(true);
  });

  it("筛选不改范围外题目的调度（§7）", () => {
    const e = { ...base(1), schedule: { ...base(1).schedule, dueAt: "2026-12-01" } };
    const before = JSON.stringify(e.schedule);
    matchesScope(e, scope({ tags: ["题型/二叉树"] }), ctx());
    expect(JSON.stringify(e.schedule)).toBe(before);
  });
});

describe("缺字段和「字段是 null」都算「这道题没有」", () => {
  // 索引按 blob SHA 增量：某个字段加进 LibraryEntry 之前写下的条目里压根没有这个键。
  // 判据写成 === null 的那一版会往下走到 .some，对 undefined 调用它直接抛 ——
  // 筛选当场崩，而不是少筛出几道。真机上 414 条索引全是这个形状。
  const withoutCompanies = () => tagged(1, ["二叉树"]);

  it("选了公司时，缺字段的题不匹配，而且不抛", () => {
    expect(() =>
      matchesScope(withoutCompanies(), scope({ attrs: { 公司: ["Google"] } }), ctx()),
    ).not.toThrow();
    expect(matchesScope(withoutCompanies(), scope({ attrs: { 公司: ["Google"] } }), ctx())).toBe(
      false,
    );
  });

  it("没选公司时，缺字段不影响别的维度", () => {
    expect(matchesScope(withoutCompanies(), scope({ tags: ["题型/二叉树"] }), ctx())).toBe(
      true,
    );
  });
});

describe("来源进不进复习（阶段 5 第 3 步，spec any-content §6）", () => {
  const sched = { method: "interval" as const, state: "scheduled" as const, stage: 1, dueAt: "2026-12-01", lastCompletedAt: 1, timezone: "UTC", policyVersion: "p", projectionVersion: 1 };
  const base = { path: "x", blobSha: "s", title: "t", attrs: {}, tags: [], createdAt: null, updatedAt: null, lastCompletedAt: null, schedule: sched };
  const lc: LibraryEntry = { ...base, cardId: "lc-0001-two-sum", kind: "leetcode", lc: { problemId: 1, slug: "two-sum" } };
  const note: LibraryEntry = { ...base, cardId: "n-1", kind: "note" };
  const web: LibraryEntry = { ...base, cardId: "n-2", kind: "web", source: { url: "https://example.com/", platform: "web" } };
  const skipped: LibraryEntry = { ...lc, cardId: "lc-0002-x", lc: { problemId: 2, slug: "x" }, skip: true };
  const ctx = { listMembers: null, today: "2026-12-02", timezone: "UTC" };

  it("缺省只有 LeetCode；没有 source 的按 lc / kind 推", () => {
    expect(platformOf(lc)).toBe("leetcode");
    expect(platformOf({ kind: "note" })).toBe("note");
    expect(platformOf({ kind: "web", source: { url: "u", platform: "deepml" } })).toBe("deepml");
    expect(reviewCandidates([lc, note, web], "2026-12-02", ANY_SCOPE, ctx).map((e) => e.cardId)).toEqual(["lc-0001-two-sum"]);
  });

  it("勾上笔记就进；「跳过」的一直不进", () => {
    const got = reviewCandidates([lc, note, web, skipped], "2026-12-02", ANY_SCOPE, { ...ctx, reviewPlatforms: ["leetcode", "note"] });
    expect(got.map((e) => e.cardId)).toEqual(["lc-0001-two-sum", "n-1"]);
    expect(inReview(skipped, ["leetcode"])).toBe(false);
  });
});

describe("难度筛选（属性卡「难度」）", () => {
  it("同组取或；没选 = 不限；没有难度的卡选了难度就不匹配", () => {
    const easy = base(1);
    const hard = withAttrs(base(2), { 难度: ["Hard"] });
    const none = { ...base(3), attrs: {} };
    const pick = (difficulties: string[]) => [easy, hard, none].filter((e) => matchesScope(e, scope({ attrs: difficulties.length > 0 ? { 难度: difficulties } : {} }), ctx())).map(pid);
    expect(pick([])).toEqual([1, 2, 3]);
    expect(pick(["Hard"])).toEqual([2]);
    expect(pick(["Easy", "Hard"])).toEqual([1, 2]);
  });
});

describe("按属性名筛（Scope v5，core-generic §7）", () => {
  it("ANY_SCOPE 是 v5 形状", () => {
    expect(ANY_SCOPE).toEqual({ attrs: {}, tags: [], lists: [], time: { kind: "all" }, v: 5 });
  });

  it("attrs: {公司: [Google]} 匹配 attrs.公司 含 Google 的卡，不匹配没有 公司 键的卡", () => {
    const s = scope({ attrs: { 公司: ["Google"] } });
    expect(matchesScope(withAttrs(base(1), { 公司: ["Amazon", "Google"] }), s, ctx())).toBe(true);
    expect(matchesScope(base(2), s, ctx())).toBe(false);
    expect(matchesScope(withAttrs(base(3), { 公司: [] }), s, ctx())).toBe(false);
  });

  it("不同属性取且：{难度: [Hard], 课程: [6.006]} 两个都要满足", () => {
    const s = scope({ attrs: { 难度: ["Hard"], 课程: ["6.006"] } });
    expect(matchesScope(withAttrs(base(1), { 难度: ["Hard"], 课程: ["6.006"] }), s, ctx())).toBe(true);
    expect(matchesScope(withAttrs(base(2), { 难度: ["Hard"] }), s, ctx())).toBe(false);
    expect(matchesScope(withAttrs(base(3), { 课程: ["6.006"] }), s, ctx())).toBe(false);
  });

  it("难度对所有卡都按 attrs.难度 筛（笔记填了难度也筛得到）", () => {
    const note: LibraryEntry = { ...base(1), cardId: "n-1", kind: "note", lc: undefined, attrs: { 难度: ["Hard"] } };
    delete (note as { lc?: unknown }).lc;
    const s = scope({ attrs: { 难度: ["Hard"] } });
    expect(matchesScope(note, s, ctx({ reviewPlatforms: ["note"] }))).toBe(true);
  });

  it("tags: [题型] 匹配 attrs.题型 非空的卡（父级 = 整组）", () => {
    const s = scope({ tags: ["题型"] });
    expect(matchesScope(tagged(1, ["回溯"]), s, ctx())).toBe(true);
    expect(matchesScope(tagged(2, null), s, ctx())).toBe(false);
    expect(matchesScope(tagged(3, []), s, ctx())).toBe(false);
  });

  it("time recentDays 按 lastCompletedAt", () => {
    const at = Math.floor(Date.parse("2026-11-29T20:00:00Z") / 1000);
    const s = scope({ time: { kind: "recentDays", days: 3 } });
    expect(matchesScope({ ...base(1), lastCompletedAt: at }, s, ctx())).toBe(true);
    expect(matchesScope({ ...base(1), lastCompletedAt: null }, s, ctx())).toBe(false);
  });
});
