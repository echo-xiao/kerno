// 一次性探针：确认 leetcode.cn problemsetQuestionList 的字段（spec 2026-12-03 bilingual §3）。
// 只发 1 个请求、匿名、只读。不要放进循环，不要在 CI 里跑。
const QUERY = `query problemsetQuestionList($categorySlug: String, $limit: Int, $skip: Int, $filters: QuestionListFilterInput) {
  problemsetQuestionList(categorySlug: $categorySlug, limit: $limit, skip: $skip, filters: $filters) {
    hasMore total
    questions { frontendQuestionId difficulty title titleCn titleSlug paidOnly topicTags { name nameTranslated slug } }
  }
}`;
const res = await fetch("https://leetcode.cn/graphql/", {
  method: "POST",
  headers: { "content-type": "application/json", referer: "https://leetcode.cn/problemset/" },
  body: JSON.stringify({ query: QUERY, variables: { categorySlug: "", skip: 0, limit: 3, filters: {} } }),
});
console.log(res.status);
const j = await res.json();
const l = j.data?.problemsetQuestionList ?? {};
console.log({ keys: Object.keys(l), hasMore: l.hasMore, total: l.total, n: l.questions?.length, ids: l.questions?.map((q) => q.frontendQuestionId) });
