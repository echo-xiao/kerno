import { ANY_SCOPE } from "../../src/practice/candidates.js";
import type { ScopeView } from "../../src/panel/view.js";
import type { DailyList } from "../../src/practice/dailyList.js";

/** 没筛任何条件、题库也还没读到的范围视图。各测试按需覆盖字段。 */
export const emptyScope = (over: Partial<ScopeView> = {}): ScopeView => ({
  companies: [],
  techniques: [],
  lists: [],
  time: ANY_SCOPE.time,
  matched: 0,
  options: {
    companies: { values: [], counts: {}, reason: "仓库里还没有公司数据：只在新做出一道题时采集，历史题目不回填" },
    techniques: { values: [], counts: {}, reason: "题库还没读到" },
    lists: { values: [], counts: {}, reason: "仓库里 lists/ 还没有题单" },
  },
  mainListId: null,
  listErrors: [],
  ...over,
});

/** 今天没有任何提交的清单。各测试按需覆盖字段。 */
export const emptyDaily = (over: Partial<DailyList> = {}): DailyList => ({
  date: "2026-12-02",
  account: null,
  rows: [],
  done: 0,
  byDifficulty: { easy: 0, medium: 0, hard: 0 },
  ...over,
});
