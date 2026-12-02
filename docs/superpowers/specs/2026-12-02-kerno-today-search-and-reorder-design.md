# Kerno · 「今天」：搜索加题 + 拖拽排序

日期：2026-12-02 · 状态：用户已定（「可以 做吧」），待实现
下一片：设置里的「回溯历史」（另一份 spec）

---

## 一句话

「今天」顶部一个搜索框，搜 LeetCode 任意一道题，点「+」加进今天的队列；队列里没做完的行可以拖拽换顺序。
两样都只管今天，第二天按规则重新排。

## 已定的决定

| 决定 | 出处 |
|---|---|
| 题目清单**一周从 LeetCode 拉一次**，存在**扩展本机存储**（IndexedDB kv，不进数据仓库），搜索在本机做 | 用户 2026-12-02 |
| 拉清单是**一个请求**（`GET https://leetcode.com/api/problems/all/`，带登录态）；失败后 24 小时内不再试；同一时刻只有一个在飞 | 记忆 never-risk-rate-limits |
| 没有清单（还没拉 / 拉失败）→ 退回搜本机题库 + 题单，搜索框下写一句为什么 | 不让搜索框变成死的 |
| 加进来的题：题库里有 = 复习（`·`），没有 = 新题（`+`）；放在未完成的最前面 | 用户：「临时想来找题目」—— 加了就是现在要做 |
| 加进来的题 AC 就算完成（打 ✓），**不看到期** —— 你自己点了「加入今天」，它就是今天的队列项 | 不然没到期的旧题做完了行上不打勾 |
| 加题不受每日上限限制；之后改设置重建今天时，加进来的题一个不动 | 显式的选择压过规则 |
| 拖拽只排**没做完**的行；排过之后今天按你的顺序显示（不再按逾期 / 新题分组排） | 用户：「拖拽顺序只管今天，第二天重新排」 |
| 加题、排序都是今天计划的新 revision（成员 / 顺序变了 → 新版本快照），跟下一次推送进仓库 | 架构规格 §8 |

## 数据

- `PlanItem.added?: true` —— 这一项是「加入今天」加的。
- `DailyPlan.manualOrder?: true` —— 今天的顺序被人排过（加题也算：新题放到最前）。
- 都是可选的新增字段，`schemaVersion` 不变（旧计划读出来就是「没有」）。
- 本机 kv `lcCatalog`：`{ fetchedAt, items: Array<{ id, slug, title, difficulty, paidOnly }> }`；`lcCatalogFailedAt`。

## 流程

1. **搜**：输入停 150ms → 面板发 `searchProblems { q }` → 后台：清单缺或超过 7 天且 24h 内没失败过 → 拉一次；
   然后在本机匹配（题号精确 > 题号前缀 > 标题 / slug 包含，不分大小写），最多 20 条，
   回 `{ kind: "searchResults", q, results, source: "catalog" | "local", note }`。
   每条带 `inToday`（已经在今天的队列里）和 `solved`（题库里有）。
2. **加**：点「+」→ `addToToday { problemId, slug, title, difficulty }` → 计划多一项（`added`），放在未完成的最前，
   `manualOrder`，新 revision。今天还没有计划时拒绝：「今天的计划还没排出来」。已经在今天里 → 什么都不做。
3. **排**：拖一行放到另一处 → `reorderToday { problemIds }`（没做完的那些，按新顺序）→ 计划按这个顺序、`manualOrder`、新 revision。
4. **做**：采集时题在今天的计划里还没做完 → 记完成（同轮次的 `roundPending` 一样不看到期），计划项打 ✓。
5. **重建**（改设置）：`added` 项一个不动、不占额度；`manualOrder` 留着。
6. **换天**：新计划没有 `added` / `manualOrder`，回到按规则排。

## 界面

- 「今天」第一行是搜索框（`placeholder`：「搜题号或题名，加到今天」）。框里有字时，队列换成结果列表；清空 / Esc 回到队列。
- 结果行长得和队列行一样（题名、难度），右边一个「+」；已在今天的显示「已在今天」不可点；会员题标「会员」。
- 加完：框清空、回到队列，新加的那行在最前。
- 队列行可拖（`draggable`）；拖到哪里显示一条插入线；已完成的行不可拖、也不能当落点。

## 代码放哪

| 层 | 文件 | 做什么 |
|---|---|---|
| 采集 | `capture/lcCatalog.ts`（新） | 解析 `api/problems/all` 的返回；`fetchCatalog(fetch)` |
| 规则 | `practice/searchProblems.ts`（新） | 匹配、排序、截 20 |
| 规则 | `practice/todayEdit.ts`（新） | `addToPlan(plan, item)`、`reorderPlan(plan, ids)` —— 纯函数，出新 revision |
| 规则 | `practice/queueView.ts` | `manualOrder` 时按计划顺序（已完成照旧在最后）；新题标题可来自清单 |
| 规则 | `practice/rebuild.ts` | `added` 项保留、不占额度 |
| 规则 | `practice/classify.ts` | `roundPending` 改名 `queued`：轮次待做或今天计划待做都算 |
| 后台 | `background/catalog.ts`（新） | `ensureCatalog`（周期 + 失败闸 + 单飞）、`searchFor` |
| 后台 | `background/today.ts`（新） | `addToToday`、`reorderToday`：读计划 → 纯函数 → 排 outbox → 写回 |
| 后台 | `router.ts`、`index.ts` | 三条新消息 |
| 面板 | `panel/view.ts`、`panel/dom.ts`、`panel/main.ts` | 搜索框、结果列表、拖拽 |
| 样式 | `public/panel.css` | 搜索框、结果行的「+」、插入线 —— 全用 token |
| 设计稿 | `docs/design/leet-jounry-ui.html` | 「今天」屏加搜索框和一个结果态 |

## 网络

新增一条读：题目清单，**每 7 天最多 1 次**，失败后 24 小时不再试，单飞。搜索、加题、排序零请求。

## 怎么验

**单测**：清单解析（缺字段的行跳过）；匹配顺序；`addToPlan` / `reorderPlan`（revision、`manualOrder`、已完成不动、重复加不动）；
queueView 的 `manualOrder`；rebuild 保留 `added`；classify `queued`；`ensureCatalog` 的周期 / 失败闸 / 单飞；路由三条；面板搜索框、结果、「+」、拖放。

**真机**：搜「1004」「sliding」能出结果；加一道没做过的 → 最前一行 `+`；加一道没到期的旧题 → 做完打 ✓；拖两行换序；第二天恢复按规则排。

## 不做

- 从队列里移除一道题、跨天保留顺序、键盘拖拽、按标签 / 公司搜全库
