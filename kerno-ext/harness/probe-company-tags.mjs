// 量一件事：这个账号能不能从 LeetCode 拿到公司标签。
//
// 为什么先量：公司这一维在仓库里是 0/414 有数据，而 LeetCode 的公司标签在
// 会员墙后面。不量就写采集代码，可能写完发现字段根本不存在；而「字段不存在」
// 和「字段存在但本账号拿不到」在界面上要说两句不同的话。
//
// 这是 §11 的做法：spike 1 就是这么查出 limit 被硬卡 20、
// questionFrontendId ≠ questionId 的。
//
// 在 chrome://extensions → Kerno → Service Worker 控制台里粘贴运行。
// 只读，不写仓库，不写 IndexedDB，不打印 token。
//
// 要分清三件事，它们对应三种不同的做法：
//   1. errors 里有「Cannot query field」 → 字段不在 schema 里，这一维没有数据源
//   2. 字段在、值是 null / []            → 会员墙，会员用户能拿到，本账号拿不到
//   3. 字段在、有数据                    → 能用

const SLUG = "two-sum";

const SHAPES = [
  ["companyTags", `query q($s: String!) { question(titleSlug: $s) { companyTags { name slug } } }`],
  ["companyTagStats", `query q($s: String!) { question(titleSlug: $s) { companyTagStats } }`],
];

async function call(query) {
  const t0 = performance.now();
  const res = await fetch("https://leetcode.com/graphql", {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query, variables: { s: SLUG } }),
  });
  const ms = Math.round(performance.now() - t0);
  const body = await res.json().catch(() => null);
  return { status: res.status, ms, body };
}

// 先确认登录态 —— 未登录时会员字段一律拿不到，那不说明字段不存在（§11：
// 未登录时接口照样回 200，只有 isSignedIn 能判）。
const who = await call(`query { userStatus { isSignedIn username } }`);
console.log("[probe] userStatus", who.body?.data?.userStatus ?? who);

for (const [name, query] of SHAPES) {
  const r = await call(query);
  console.log(`[probe] ${name}`, {
    status: r.status,
    ms: r.ms,
    errors: r.body?.errors?.map((e) => e.message) ?? null,
    value: r.body?.data?.question ?? null,
  });
}
