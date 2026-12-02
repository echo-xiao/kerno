# Kerno · 回溯历史提交

日期：2026-12-02 · 状态：用户已定，待实现
上一片：`2026-12-02-kerno-today-search-and-reorder-design.md`

---

## 一句话

首次连接只采最近 3 天（不变）。设置里加一行「回溯历史」：选 30 天 / 90 天 / 全部，后台分批慢慢往回补，
直到补完；进度在设置里看得见。补回来的只归档，不算完成。

## 已定的决定

| 决定 | 出处 |
|---|---|
| 首次只回溯 3 天；之后可以改成 30 天 / 90 天 / **全部** | 用户 2026-12-02：「上限是全部，但是分批次」 |
| **不要遇到 429**：每 5 分钟的心跳最多翻**一页**（20 条），只给其中的 AC 查代码，相邻两次请求隔 1.5 秒 | 用户：「不要遇到 429 这种事情」「时间上可以拉更长一点」；记忆 never-risk-rate-limits |
| 同一轮心跳里公司标签回填问过 LeetCode，这一轮就不补历史 —— 两件事不叠在一起打 | 同上 |
| 只在**定时心跳**里补（不在开面板、发消息时补），节奏稳定 | 同上 |
| 任何一次请求失败（429、网络、形状不对）→ 这一页不算、停下，1 小时后再试；再失败等待翻倍，最多 24 小时；成功一次就复位 | 同上 |
| 补回来的提交**只归档**（提交日志 + AC 代码），不产生完成事件、不推进阶梯 | 架构规格 §6「历史回填不伪造今天完成」，classify 的 backfill 分支本来就这么判 |
| 仓库里还没有的题，AC 补回来时建一份最小 `meta.json`（待开始池，标题 / 难度取本机题目清单） | §7.4 已解旧题进 `waitingForFirstReview` |
| 进度对用户可见：「已补到 2025-03-14 · 新归档 1,234 条 · 正在补」/「已补完」/「暂停到 14:30（LeetCode 回了 429）」 | 用户：「进度对用户可见」 |

## 怎么往回翻

LeetCode 的提交列表只能按 offset 从新往旧翻。

- 起点：本机已知提交的条数往前退一页（`已知条数 − 20`，不小于 0）。之后每翻一页 offset 加上这页的条数，存在本机。
- 新提交会插在列表最前面，把旧的往后挤 —— 所以下一次同一个 offset 看到的是**更新**一点的东西：只会重叠，不会漏。重叠的按提交 ID 跳过（本机已知集合）。
- 结束：这一页是空的（翻到底了）→「已补完」；或这一页里出现早于目标时间的提交 → 只收目标之内的，然后「已补完」。
- 目标改大（30 → 全部）：从存着的 offset 接着翻。改成「只最近 3 天」= 停，进度留着。

## 数据（本机 kv `historyBackfill`）

```ts
interface BackfillState {
  target: "30" | "90" | "all" | null;   // null = 只最近 3 天（不补）
  cutoff: UnixSeconds | null;            // 目标时间；"all" 是 null
  offset: number | null;                 // null = 还没开始
  oldestSeen: UnixSeconds | null;        // 已经补到哪天
  archived: number;                      // 这项功能新归档了几条
  status: "idle" | "running" | "done" | "paused";
  pausedUntil: UnixSeconds | null;
  backoff: number;                       // 下次失败要等的秒数（3600 起，翻倍，上限 86400）
  lastError: string | null;
}
```

写仓库走现有的 `captured` op + `coverage` op（`oldestCoveredAt` 往前推；补到底时 `incomplete: false`），和采集同一条 outbox。

## 代码放哪

| 层 | 文件 | 做什么 |
|---|---|---|
| 规则 | `capture/backfill.ts`（新） | 纯函数：`pageToTake(page, known, cutoff)`、`afterPage` / `afterFailure` 状态推进、`backfillLabel` 进度文案 |
| 后台 | `background/backfill.ts`（新） | `backfillTick(deps)`：一页 → 逐条（AC 查详情、间隔 1.5s）→ outbox；`setBackfillTarget` |
| 后台 | `background/index.ts` | 心跳里在公司回填之后调；`pipeline.ts` 导出 `seedMeta` |
| 后台 | `router.ts`、`state.ts` | 消息 `setBackfill`；状态里带 `backfill` 进度 |
| 面板 | `panel/view.ts` | 「数据」那张卡加两行：「回溯历史」下拉、进度文字 |
| 设计稿 | `docs/design/leet-jounry-ui.html` | 设置屏「数据」卡加这两行 |

## 怎么验

**单测**：`pageToTake`（跳已知、截目标、空页 = 到底）；状态推进（成功复位退避、失败翻倍封顶、目标改大从 offset 接着翻）；
`backfillTick`（一页、只给 AC 查详情、失败不前进 offset、暂停中不发请求、公司回填问过就不跑）；路由；设置两行和文案。

**真机**：选「30 天」→ 5 分钟后进度动了、仓库 `activity/submissions/` 多了旧月份；拔网 → 暂停到一小时后；补完写「已补完」；全程控制台没有 429。

## 不做

- 补回来的旧 AC 推进阶梯 / 记完成；按题筛选回溯；手动「立刻补一页」按钮
