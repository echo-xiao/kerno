import { ANY_SCOPE } from "../../src/practice/candidates.js";
import type { ScopeView } from "../../src/panel/view.js";

/** 没筛任何条件、题库也还没读到的范围视图。各测试按需覆盖字段。 */
export const emptyScope = (over: Partial<ScopeView> = {}): ScopeView => ({
  companies: [],
  techniques: [],
  lists: [],
  time: ANY_SCOPE.time,
  matched: 0,
  options: {
    companies: { values: [], counts: {}, reason: "LeetCode 公司标签需要会员，仓库里还没有任何公司数据" },
    techniques: { values: [], counts: {}, reason: "题库还没读到" },
    lists: { values: [], counts: {}, reason: "仓库里 lists/ 还没有题单" },
  },
  mainListId: null,
  listErrors: [],
  ...over,
});
