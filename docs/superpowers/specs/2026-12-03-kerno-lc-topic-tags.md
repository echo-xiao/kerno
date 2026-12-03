# Kerno：题型 = LeetCode 的 topicTags（2026-12-03）

## 决定

用户定（2026-12-03）：「直接用 lc 的标签」。题型（meta v4 `groups.题型`）从此就是 LeetCode 自己的
topicTags，英文原名（"Array"、"Hash Table"、"Two Pointers"…），不翻译。存量卡的旧中文题型
**整个替换**（用户同意替换旧值）。难度顺带以 LeetCode 为准。

## 请求：零额外

原来问公司的那一个 GraphQL 请求多要两个字段：

```
question(titleSlug: $s) { companyTags { name } topicTags { name } difficulty }
```

`LcClient.companyTags` 换成 `questionTags(slug) → { companies, topics, difficulty }`，仍是一题一个请求。

- **新卡（采集）**：本来就要问公司的那一次顺带拿题型和难度，零额外请求。问过的卡记进本地 kv `lcTopicsDone`。
- **回溯（history backfill）建的卡**：不逐题问 LeetCode（和以前一样），题型留空，交给下面的回填。
- **存量卡回填**：复用原来的公司回填（`backfillLcTags`，原 `backfillCompanies`）。

## 回填的闸

| 闸 | 值 |
|---|---|
| 什么时候跑 | 只在**定时心跳**（`reason === "alarm"`）、过了采集间隔闸、LeetCode 开着、没登出 |
| 每次心跳 | ≤ 40 个 LeetCode 请求（`COMPANY_BATCH`），串行 |
| GitHub | 一批 = 一条 outbox = 一个 commit（读这一批的 meta，写一次） |
| 只问一次 | 本地 kv `lcTopicsDone`（cardId 列表）。**不看** techniques 空不空 —— 本来就没有题型的题会被永远重问 |
| 问失败 | 24 小时内不再问（kv `companyFailedAt`）；失败满 3 次（kv `lcTopicsFailCount`）记成问过，不再问（会员题 / 下架题） |
| 和回溯 | 这一轮标签回填问过 LeetCode，就不做回溯 |

605 张卡：⌈605/40⌉ = 16 次心跳填完，共 605 个 LeetCode 请求、≤ 16 个 commit；之后零请求。
`lcTopicsDone` 只在本机：换一台电脑会各问一遍（同样的闸）。

## 写进 meta 的规则（commitPlan 第二遍）

- 题型：update 里有 `techniques` 就整个替换（LeetCode 没有题型 → 写 `[]`）。没有这个键的旧队列条目不碰题型。
- 公司：LeetCode 回 `[]` 而卡上已有公司时不抹掉；卡上是 null 时照旧写 `[]`。
- 难度：LeetCode 给了（Easy / Medium / Hard）就用它（缺了补上，不一样以 LeetCode 为准）；给 null 不动。

## 过渡期

回填那 16 次心跳里新旧值混着：标签都是字符串，筛选 / 属性编辑照常。已经选中的旧中文题型筛选值在
那张卡被替换后不再命中，需要用户在范围里重新选英文题型。

## 测试

`tests/background/companies.test.ts`「请求预算」：每次心跳 ≤ 40 请求、≤ 1 条 outbox；605 张 16 次填完、每张只问一次；
失败 3 次后不再问；问过标签的心跳不做回溯。`tests/platforms/requestLock.test.ts` 的快照经用户同意手改
（方法名 companyTags → questionTags；补公司那一例多了 p3）。
