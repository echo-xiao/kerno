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

---

# 2A 面板骨架与设置（2026-11-29）

扩展 commit：`bf61c42`

## 视觉对照（已做，方法是量不是看）

把真实的 `view.ts` + `dom.ts` + `panel.css` 用固定数据渲染进无头 Chrome，
和设计稿的 03 屏**并排读计算样式**比对。

| 项 | 稿子 | 实现 | |
|---|---|---|---|
| 面板宽 | 330 | 330 | ✅ |
| 标题栏高 | 36 | 36 | ✅ |
| 列表行高 | 40 | 40 | ✅（修前是 51 —— 漏了 `box-sizing`） |
| 行内控件高 | 24 | 24 | ✅ |
| 字阶 | 20/16/13/11 四档 | 同 | ✅ 测试钉住 |
| 行标题 | -apple-system 13px 400 `--ink` | 同 | ✅ |
| 卡片 | `#FFF`，圆角 8 | 同 | ✅ |
| 选中药丸 | -apple-system 11px 600 | 同 | ✅（修前是 Arial 13px 400 —— 控件没继承字体） |
| 行间分隔线 | **没有**（`border: transparent`） | 没有 | ✅（修前我自己加了灰线） |

**设计系统合规**（`docs/2026-11-17-kerno-design-system.md`）：§3.1 字阶、§3.4 行高三档、
§3.5 字重四档与导航预留宽度、§3.6 字距、§5 圆角、§6 三档高度全部按文档实现，
并由 `tests/panel/tokens.test.ts` 做文本审计（禁止字面量字号/行高/字重/颜色）。

## 还没验的（要在真扩展里做）

- [ ] **自动切 tab**：打开题目页是否切到「本题」；点过「设置」后是否留在设置。
      这条依赖 `chrome.tabs.query` 能拿到 URL —— **没在真浏览器里确认过**，
      拿不到就要退回「只认手动 tab」，并把这条写成未实现，不能让文案假装它能用。
- [ ] **改规则**：改间隔 → 预览 → 应用 → 仓库里出现新的 `policies/<version>.json`
      与一条 `PolicyActivated`；已有题目的 `dueAt` 不变（`git diff` 不含 `meta.json`）。
- [ ] **失败可见**：断网 / 撤销授权 / 把 App 从仓库卸掉，三种都给人话原因 + 重试，
      且界面上不出现状态码。
- [ ] **明暗两套**：跟随系统切换。

## 本片明确没做的（不是遗漏）

练习内容、每天新题、主线题单、轮次进度、公司/标签/题单/时间/重置筛选 —— 这九行
**画出来了但禁用**，每行带原因（悬停可见）。它们要等 2B 的队列与调度器。
底部汇总条写的是「今日队列还没做出来」，不是稿子里那句「匹配 3 题 · 今天到期 2 题」——
那两个数要调度器才算得出来，现在印出来就是编的。

---

## 未测的

- **真实并发**（另一个写端同时推进同一题）：本片未测，不声称已测
- **离线叠加**、**跨日归属**、**规则重建**：依赖 `plans/`，等下一片
- **首次回溯天数**：spec 的建议值 30 天在真账号上不可行 —— 约 58 条提交/天，30 天 ≈ 1700 条，
  而**每条 AC 都要再查一次详情**（题号 + 代码），首连要几十分钟。2026-11-29 先调到 3 天把闭环跑通。
  真正该修的是那个 N+1：详情查询应当只对「接入后的 AC」发生，接入前的回填不需要代码；
  题号则应当有一张能预热的 slug → 题号映射，而不是逐条查。这条没做之前，回溯天数调不回去
- **采集触发的覆盖面**：目前是心跳（5 分钟）、面板打开、content script 发现提交、网络恢复、
  扩展启动。content script 那条**在真实 AC 上没有被单独确认过** —— 这次的完成是打开面板时采到的

---

# 第二片 2B-1：今日队列与调度器（2026-11-29）

真仓库：`echo-xiao/kerno-data`。全部证据都是 push 后从远端读回来的，不是本地状态。

## 排计划

`aa13aab` —— `plans/daily/2026-11-29.json`（19 项）+ `plans/versions/plan-2026-11-29/1.json`。

额度算得对：上限 20 − 今天已完成 1 题 = 19，且今天已完成的那道（643）**没有**被排进去
（§7：今天完成过的题不再排，它已经占掉额度了）。

## 完成 → 抵扣 → 一个 commit

`4830e91`（AC 第 22 题「括号生成」）。一个 commit 里同时有：

| §7 要求 | 文件 | 内容 |
|---|---|---|
| 完成日志 | `reviews/2026-11.jsonl` | `evt-791c21b4…`、`source: "queue"` |
| 题目调度 | `problems/0022-…/meta.json` | `stage 1`、`dueAt 2026-12-02` |
| 每日计划 | `plans/daily/2026-11-29.json` | `done 1 / pending 18` |

双向引用对得上：事件的 `creditedPlanItems = ["plan-2026-11-29:review:22"]`、
`originPlanId = "plan-2026-11-29"`；计划项的 `creditedBy` = 那条事件的 `eventId`。

**抵扣不产生新 revision**：`revision` 仍是 1，`plans/versions/` 一个文件没被碰 ——
抵扣不改设置、不改题目顺序，没有新快照要写（`PlanPayload.version` 为 null 的那条路）。

## 同日同题重交（§6.2 完成去重）

`6fdc492` —— 643 当天第二次 AC（12:51 已完成过一次，15:32 再交一次）。

两次提交都归档（`2206055764`、`2206093818`），但完成事件只有第一次那一条，
`schedule` 一个字段没动（`stage 1`、`dueAt 2026-12-02`、`lastCompletedAt` 还是第一次那个时刻）。
代码照样两份都存。

## 这一片抓到的真问题

`683c5f7`（AC 1462）**没有**抵扣：`creditedPlanItems` 是 `[]`，计划项还是 `pending`,
日计划根本没进那个 commit。原因是 Task 10 只接了 `syncLibrary` + `ensureTodayPlan`，
`creditCompletion` 压根没进 `pipeline.ts` —— 本地 328 个测试全绿，但
`grep creditCompletion dist/background.js` 是 0。修在 `e311894`。

**这是这一片第二次出现同类问题**（第一次是 `syncLibrary` 被 import 而从未调用），
两次都只能靠 grep 产物包发现。**接线类任务的收尾必须包括 grep `dist/`**。

因此 1462 那一项今天不会再被抵扣（提交已归档，不会再产生完成事件），要等明天重排。

## 还没验的

- [ ] **改每日上限 → 新 revision**：`rebuild` 的代码和测试都在，但面板上那一行
      **在 2A 里是禁用的**（等 2B-2），没有入口能触发它。不声称已验。
- [ ] **跨午夜抵扣**（§7.2 的 origin 项）：`credit.ts` 支持两项同标，但采集这条路上
      传的是 `origin: null` —— 「从哪天的计划点进来的」要队列界面记，等 2B-2。
- [ ] **队列界面本身**：今天 tab 现在还是 2A 的占位文案，没渲染这 19 项。
