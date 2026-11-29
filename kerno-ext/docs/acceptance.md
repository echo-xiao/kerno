# 验收记录（架构规格 §15）

日期：2026-11-29
账号 / 仓库：`echo-xiao` / `echo-xiao/kerno-data`（私有）
扩展 commit：`a9cc4eb`

**一句话**：写端的闭环成立 —— 在 LeetCode AC 之后，扩展把提交归档、判成一次复习完成、
推进调度投影，用一个 commit 写进私有仓库。§15 验收表里**三行里只正经验了一行**，
另外两行的状态在下面逐条写明，不含糊过去。

---

## harness 四项核对

**本次没跑 `harness/run-capture.mjs`。** 实跑的是等价的命令行核对（Device Flow + 仓库访问），
以及闭环本身产生的数据。逐项如实记：

| | 期望 | 实际 |
|---|---|---|
| 登录态 | `isSignedIn: true` | **未单独核对**。但采集确实取回了自己的提交，说明登录态路径成立 |
| limit 硬顶 | 请求 100 实返 20 | **本次未核对**。实现里写死按实返条数推进，所以即使它变了也不会漏数 |
| 列表时间戳 | 字符串秒 | ✅ 归档记录里的 `submittedAt` 来自列表，与完成事件的 `occurredAt` 一致（1795985485） |
| 题号 | 新题 `questionId` ≠ `questionFrontendId` | **证据弱**：采到的 643 是老题，两者本来就相同。新题上的差异这次没撞上 |

## 第一次连接

- 期望：`journey.json` 三个字段不再是 null；多出 `policies/<version>.json`；commit 带两个 trailer
- 实际：**`02f91c2`**。`activeWriterId` = `w-079a0a14…`、`captureEpochStartedAt` = 1795984640、
  `currentPolicyVersion` = `pol-d21f07f9c942`；`policies/pol-d21f07f9c942.json` 写出，
  间隔 `[1,3,7,14,30,60]`、时区 `America/Los_Angeles`；trailer 两个都在；
  commit 署名是用户本人（`echo-xiao`）。`journey.json` 的 diff 只有那三行，`migratedFrom` 未动
- 结论：**通过**

## 一道已有题的完整闭环

- 期望：面板两段状态；仓库里归档 + 完成事件 + 投影 + 代码；`meta.json` 其余字段不动
- 实际：**`ea04592`**，题目 `0643-maximum-average-subarray-i`
  - `reviews/2026-11.jsonl` 多一行：`type: ReviewCompleted`、`source: free`、
    `attemptId`/`originPlanId` 为 null、`creditedPlanItems` 为空、带 `policyVersion` 与 `writerId`
  - `occurredAt` 1795985485（LeetCode 提交时间）与 `recordedAt` 1795985489（本地记录时间）分开
  - `activityDay` = `2026-11-29`，按 `America/Los_Angeles` 折日
  - `schedule`：`waitingForFirstReview` → `stage: 1`、`dueAt: "2026-12-02"`、`state: "scheduled"`
  - `solution_2206055764.py` 写出；`solutions[]` 追加 `origin: "captured"`，迁移条目未动
  - `meta.json` 的 diff 里 `migratedFrom` / `promptOrigin` / `techniques` / `difficulty` /
    `firstAcceptedAt` 一字未改
- 结论：**通过**

## 追加幂等（计划外，但真撞上了）

- 情况：修复前积压的一条旧队列被重推（`op-f6829535`，整批 43 条提交）
- 期望：远端已有的行不再追加
- 实际：**`7b45e7a` 只改了 `coverage.json` 一行**；`activity/submissions/2026-11.jsonl`
  44 行、44 个唯一 ID、**零重复**
- 结论：**通过**（不是按步骤做的，但证据是真的）

## 完成去重

- 期望：同日同题连交三个 AC → 三条归档、`reviews` 只多一条、`stage` 只推进一次
- 实际：**真实数据上未验证。** 只有自动测试覆盖
  （`tests/background/pipeline.test.ts` 的「同日同题连交三个 AC」两条）
- 结论：**未验收**

## 队列耐久

- 期望：本地完成后关浏览器/停掉 worker，再打开仍显示待同步并自动补推
- 实际：**部分成立，但不是按步骤验的。** 开发过程中 worker 被 MV3 杀过多次、扩展重载过十几次，
  队列条目全部存活并在后续触发时被重新领取（包括卡在 `sending` 的那条）。
  「本地已完成 vs 远端已同步」两段文案也确实分开显示过
- 结论：**未正式验收**

## Git 并发

- 期望一：另一端改了无关文件 → 内容保留
  - 实际：**未按步骤验。** 但 414 道题的既有文件在 6 次扩展提交后全部原样存在，
    每个 commit 的 diff 都只含本次该改的路径 —— `base_tree` 成立的间接证据
- 期望二：过期 base → 422 → 重读 HEAD 重建 → 推成功，且不 force
  - 实际：**422 真的发生了**，而且是自己打自己：面板打开、扩展重载、心跳三路并发推同一分支。
    错误原文 `Update is not a fast forward` 与 spike 2 实测一致。
    已修成单条在飞（`c646718`）。**但「重建后推成功」这条路径只有单元测试覆盖，
    真实环境里没有干净地验过一次**
- 期望三：真实并发（另一个写端同时推进同一题）
  - 实际：**未测**
- 结论：**未验收**

---

## 已知的脏数据与欠账

1. **`2206055006` 是条假记录。** 它在判题完成前被采集，`statusDisplay` 为空，
   被当成「非 AC 终态」归档了（`status: ""`、`accepted: false`、`problemId: null`）。
   采集侧已修（`6cef119`：判题中的提交不归档、不进已知集合），但这一条留在
   `activity/submissions/2026-11.jsonl` 里没有清。**不偷偷删** —— 等下一片做
   「待分类 / 重采」时一起处理
2. **`Kerno-Writer: undefined`** 出现在两个 commit 里（`003d83f`、`7b45e7a`）：
   那是 `writerId` 字段加到 outbox 条目之前排的队。新排的队不会再有
3. **首次回溯是 3 天不是 30 天**（`fd23a25`）。原因与该怎么修见下一节
4. **空 commit 三个**（`02f91c2` 之后的 `003d83f`、`5707730`）：重推内容未变的批次产生的，
   已修（`c646718`：内容与远端一致的文件不进计划）

## 未测的

- **真实并发**（另一个写端同时推进同一题）：本片未测，不声称已测
- **离线叠加**、**跨日归属**、**规则重建**：依赖 `plans/`，等下一片
- **首次回溯天数**：spec 的建议值 30 天在真账号上不可行 —— 约 58 条提交/天，30 天 ≈ 1700 条，
  而**每条 AC 都要再查一次详情**（题号 + 代码），首连要几十分钟。2026-11-29 先调到 3 天把闭环跑通。
  真正该修的是那个 N+1：详情查询应当只对「接入后的 AC」发生，接入前的回填不需要代码；
  题号则应当有一张能预热的 slug → 题号映射，而不是逐条查。这条没做之前，回溯天数调不回去
- **采集触发的覆盖面**：目前是心跳（5 分钟）、面板打开、content script 发现提交、网络恢复、
  扩展启动。content script 那条**在真实 AC 上没有被单独确认过** —— 这次的完成是打开面板时采到的
