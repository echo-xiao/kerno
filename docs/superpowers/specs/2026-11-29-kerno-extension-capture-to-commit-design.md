# Kerno 扩展 · 第一片：从 AC 到一个 commit

**日期**：2026-11-29
**上游**：架构规格 `docs/2026-11-16-leet-jounry-architecture-spec.md`（§6 / §8 / §9 / §10 / §11）、
数据流与契约 `docs/2026-11-17-kerno-data-flow-and-contracts.md`（§1.2 链路 B、§5.2、§6.2）、
spike 1 `docs/superpowers/plans/2026-11-28-spike-leetcode-capture.md`、
spike 2 `docs/superpowers/plans/2026-11-28-spike-github-auth.md`
**代码位置**：新仓库 `kerno-ext`（与 `kerno-data` 平级）；spec 与 plan 留在本仓库 `docs/superpowers/`

---

## 一句话

在 LeetCode 做题 AC 之后，扩展把这次提交归档、判定它算不算一次复习完成、
把事件和投影在一个本地事务里落盘，然后用**一个 commit** 推进用户的私有
`kerno-data` 仓库。自由练习路径，没有今日队列。

## 为什么这一片是第一片

两个 spike 各自验证了一半：spike 1 证明能从浏览器登录态拿到自己的终态提交，
spike 2 证明能用 GitHub App Device Flow 写进私有仓库。**两半之间那根线还不存在**，
而「AC 后自动记完成」是整个产品的前提，`journey.json` 里 `activeWriterId`、
`captureEpochStartedAt`、`currentPolicyVersion` 三个字段至今是 `null`，就在等这根线。

这一片跑通之后，§15 验收表里三行立刻变得可测：**完成去重**、**队列耐久**、**Git 并发**。
在它跑通之前，那三行没有被测对象。

### 为什么必须带一份默认策略

比「只归档不分类」多的唯一一样东西是**连接时写入一份默认间隔策略**。

只归档会造出一批永远无法合法分类的数据：§6.1 明确禁止「拿今天的状态判断过去是否到期」，
所以等策略晚几周才来，这批已归档的接入后提交只有两条路——烂在 `待分类`，
或者被用今天的参数违规追认。两条都不可接受。连接时就写
`policies/<policyVersion>.json`，分类从第一条提交起就有依据可引用。

## 与上游文档的冲突（本片的取舍）

`docs/superpowers/specs/2026-11-16-chrome-extension-github-as-source-design.md`
与 11-28 更新过的架构规格在四处互相矛盾。**本片一律以架构规格为准**——它更新在后，
且 `kerno-data` 的实际内容已经按它落地了（414 份 `meta.json` 的 `schedule.method` 是
`null`、`state` 是 `waitingForFirstReview`，没有任何 FSRS 字段）。

| | 旧扩展设计（11-16） | 架构规格（11-28） | 本片采用 |
|---|---|---|---|
| 评分 | AC 后 Again/Hard/Good/Easy | §5.2「两种方式都不采集必填记忆评分」 | 不评分 |
| 调度 | FSRS（`ts-fsrs`） | 自动间隔 1/3/7/14/30/60 + 轮次 | 自动间隔，无 FSRS |
| `prompt.md` | 自己复述，不存题面 | §14 取 LeetCode 题面去 HTML | 本片不写 `prompt.md` |
| 复习日志 | `reviews/*.jsonl` 存评分 | `reviews/*.jsonl` 存完成事件 + 投影 | 完成事件 |

旧扩展设计在这四点上视为**已被取代**，不在本片实现，也不在本片删除它——
删不删是另一次决定。

## 切片边界

### 切进来

1. **MV3 骨架**：service worker 当后台协调器；Side Panel 只显示连接态、今日归档与完成条数、
   待同步条数、失败原因与一个重试按钮。
2. **GitHub App Device Flow + 刷新**。§11 实测 user-to-server token 8 小时过期并随发
   181 天的 refresh token，所以刷新属于首版，不是优化。
3. **连接前置检查**三条（都是 spike 2 实测撞上的坑）：引导用户自己建仓（不自动建，
   §11 已否决）；空仓库没有 HEAD，第一步读 ref 就 404；检测
   `require signed commits` 分支保护并明确提示——扩展写出的 commit 未签名。
4. **LC 采集**：`userStatus.isSignedIn` 判三态；offset 按实际返回条数推进；
   `activity/coverage.json` 当唯一终止依据；**首次采集默认回溯 30 天**，
   触顶就在 `coverage.json` 里标 `incomplete` 并在面板明示「更早的历史未采集」，
   不补成零。
5. **四个采集触发**（§1.3，全部归后台协调器）：`chrome.alarms` 心跳、
   Side Panel 打开、网络恢复、**LeetCode 页面检测到新的提交结果**。
   最后一个用一个只做一件事的 content script：发现提交结果出现就给后台发一条消息，
   **不读编辑器 DOM、不解析代码、不插 UI**——代码照样由后台走认证 GraphQL 取。
   §11 允许这种白名单桥，且后台要校验消息来源。
6. **分类**：§6.1 那张表，只走自动间隔方式，同一当地日同题最多推进一次。
7. **一个本地事务**：归档记录 + 完成事件 + `meta.json` 投影 + outbox 操作一起落盘。
8. **一个 commit**：`base_tree` 保留无关文件，`force: false` 更新 ref。

### 切出去（本片明确不做）

轮次方式、每日额度、`plans/`、练习模式（只复习 / 只新题 / 复习+新题）、今日队列、
三层阅读、题解编辑与冲突解决、分享卡、题单、统计模型、撤销（`void`）、
新题 `prompt.md` 的来源（新题的 `promptOrigin` 写 `null`，阅读链渲染空态）。

**`PracticeAttempt` 也切出去**：没有队列入口，所有完成的 `source` 都是 `free`，
`attemptId` / `originPlanId` 为 `null`，`creditedPlanItems[]` 为空数组。
§6.2 允许这样——自由练习不要求存在一个开始时间。

## 三处必须现在钉死的细节

spike 留下的尾巴。不钉死，同一个事实会有两个值。

| | 决定 | 依据 |
|---|---|---|
| **提交时间** | 以 `submissionList` 返回的时间戳为准（字符串秒，转整数）。详情里那个差 1 秒的数字**丢弃** | 列表每条都有，不需要为了时间多查一次详情；§6.1 只说「用 LeetCode 的提交时间」，没说哪个接口，spike 1 N2 要求钉死 |
| **题号** | `questionFrontendId`，且在 `submissionDetails` 查询里**显式要这个字段**（默认的 `question { questionId }` 是内部编号）。按 slug 缓存本地映射，不逐条查详情 | spike 1 实测新题两者差 270–330；仓库目录名用的是前端编号 |
| **终态状态** | 以列表的 `statusDisplay` 字符串为准，自建映射表；详情的 `statusCode` 不作为归档依据 | spike 1 N3：两套表示、无文档；列表那套是采集时必定拿到的 |

## 架构

### 执行环境

```
┌─ Chrome 扩展（kerno-ext）────────────────────────────────┐
│  Side Panel（只渲染、只收命令，不发网络请求 —— D7）        │
│        ↕ 带版本的消息                                     │
│  Service Worker = 后台协调器                              │
│    Capture ──→ Practice ──→ Store ──→ Sync                │
│        ↕ 同一事务                                         │
│  IndexedDB（缓存 / 归档 / 事件 / 投影 / outbox）            │
└───────┬──────────────────────────────┬───────────────────┘
        │ 读 leetcode.com/graphql       │ 读写 api.github.com
        │ （浏览器天然登录态）           │ （Device Flow · Contents 读写）
        ▼                               ▼
   LeetCode                      kerno-data（私有，唯一事实来源）
```

### 模块与职责

契约对齐数据流文档 §5.2 的三条约定：**只有 Practice 能产生完成事件**、
**只有 Sync 碰网络**、Capture 产出的是 `SubmissionRecord`，它不知道什么叫「到期」。

| 模块 | 职责 | 纯函数 | 依赖 |
|---|---|---|---|
| `LcClient` | 三个 GraphQL 调用；返回已登录 / 未登录 / 故障三态 | 否 | `fetch` |
| `GitClient` | 读 ref、tree、blob；写 blob → tree → commit → ref | 否 | `fetch` + token |
| `Auth` | Device Flow、刷新、撤销、三条连接前置检查 | 否 | `GitClient` |
| `capture/cursor` | 分页推进、`coverage` 推进、`submissionId` 去重、回溯边界判定 | **是** | — |
| `practice/classify` | §6.1 分类表 + 同日去重 + 阶段推进 + `dueAt` 计算 | **是** | — |
| `sync/commitPlan` | 一批本地操作 → 一组 `{path, content}` + commit message | **是** | — |
| `Store` | IndexedDB；一个事务写完归档、事件、投影、outbox | 否 | `idb` |
| `Sync` | outbox 状态机（§10.2 那张图）、退避、错误分叉 | 否 | 以上全部 |

三个纯函数模块装着全部难点，而它们不碰网络也不碰存储——这是本片能被测住的全部原因。
`Store` 之外没有第二处写 IndexedDB 的地方；`LcClient` / `GitClient` 之外没有第二处 `fetch`。

### 时序（链路 B）

```
chrome.alarms / 检测到 LC 新提交 / 面板打开
  → LcClient.userStatus()            三态；未登录与故障分开显示
  → LcClient.submissionList(offset)  按实际返回条数推进；coverage 决定何时停
  → 每条：解析 slug → 题号（映射表缺失时查一次详情）
  → AC 的：查详情取代码
  → Practice.classify(record, repoSnapshot, policy)
        → NewProblemSolved | ReviewCompleted | ActivityOnly | Backfill | Unclassified
  ┌────────────── Store：同一个事务 ──────────────┐
  │ 归档记录 + 完成事件 + meta 投影 + coverage + outbox 操作 │
  └──────────────────────────────────────────────┘
  → 面板：「本地已保存 · N 条待同步」（橙）
  → Sync：读 base HEAD/tree → 读要改的 jsonl 与 meta → 一个 commit → ref force:false
  → 确认远端出现 → 移出 outbox → 「已同步到 GitHub · 刚刚」
```

两段文案不合成一个「已保存」。本地落盘和进 GitHub 中间隔着网络、授权、限流和分支冲突。

## 分类规则（本片实现的部分）

只实现自动间隔方式。`captureEpochStartedAt` 在**连接且策略写入成功**后才落定；
它之前发生的提交一律是回填。

| 情况 | 产生 | 投影变化 |
|---|---|---|
| 提交时间早于 `captureEpochStartedAt` | 归档 + 已做状态 + `firstAcceptedAt` / `lastAcceptedAt` | 不产生完成，不造过去的复习 |
| 接入后 AC，仓库里没有这道题 | `NewProblemSolved` | 建目录与 `meta.json`；`stage: 0`、`dueAt = activityDay + 1 天`、`state: "scheduled"`、`promptOrigin: null` |
| 接入后 AC，题在 `waitingForFirstReview` | `ReviewCompleted` | `stage: 1`、`dueAt = activityDay + 3 天`、`state: "scheduled"` |
| 接入后 AC，`dueAt` 的当地日 ≤ 该次 AC 的当地日 | `ReviewCompleted` | 阶段推进一级，`dueAt` 从实际完成的当地日算 |
| 接入后 AC，未到期 | 归档 + 代码版本 | 不推进 |
| 同一当地日该题已推进过一次 | 归档 + 代码版本 | 不再推进（换筛选、重复通知都不绕过） |
| 非 AC 终态（WA / TLE / RE…） | 归档 | 不推进，不产生失败评分 |
| 题号、账号或先前状态无法确认 | 归档 + `Unclassified` | 保持待分类，不臆断 |

**迁移进来的 414 道题全部是 `waitingForFirstReview`**（`schedule.method: null`、
`stage: null`、`dueAt: null`），所以第一天起对它们的任何 AC 都走第三行：
真实产生 `ReviewCompleted`。`NewProblemSolved` 只会出现在仓库里还没有的题上。
这一片因此从上线第一天就有真实输出，不需要等用户先做够新题。

间隔数组 1/3/7/14/30/60，最后一档以 60 天循环；阶段不因逾期重置。
到期按配置时区的日历日算，不用固定 24 小时毫秒数（夏令时）。

## 写进仓库的东西

一次完成最多碰六个路径，全部进同一个 tree、同一个 commit：

```
activity/submissions/<YYYY-MM>.jsonl     按 submissionId 去重的终态提交元数据
activity/coverage.json                   采集覆盖范围、游标、更新时间、缺失情况
reviews/<YYYY-MM>.jsonl                  完成事件（只追加）
problems/<零填充题号>-<slug>/meta.json    当前调度投影 + solutions[] 追加
problems/<零填充题号>-<slug>/solution_<submissionId>.<ext>
journey.json                             首次连接时写三个字段，之后一般不动
```

`policies/<policyVersion>.json` 只在连接或改参数时写。

**JSONL 的「追加」是逻辑语义**：GitHub 上要先读当月那个 blob，拼上新行，再写新内容。
当月文件不存在就是新建。

**`policyVersion` 用内容寻址**：规范化参数 JSON 的 sha256 前 12 位，形如
`pol-3f8a1c9e42b7`。同样的参数必然得到同样的版本号，不可变由构造保证，
不需要计数器，也不会在多写端之间撞号。

**`meta.json` 的既有字段不动**：`migratedFrom`、`promptOrigin`、`techniques`、
`companies` 原样保留；本片只改 `schedule`、`lastAcceptedAt`、`solutions[]`，
必要时补 `firstAcceptedAt`。`solutions[]` 追加项带
`{file, lang, origin: "captured", submissionId}`；迁移来的那些 `origin: "migrated"`、
`submissionId: null` 的条目不碰。

**代码文件扩展名**按数据流文档 §6.2 的映射表（`python3`→`.py`、`cpp`→`.cpp`、…）；
表里没有的 lang 存 `.txt` 并把原始 lang 串记进 `meta.json`，不猜、不丢。

**用户自己放进去的文件：保留、不读、不删、不显示**（D3）。`base_tree` 已经保证了这点，
但要有一条测试钉住它——这是「别人同时改了无关文件」那条验收的核心。

**commit message** 带两个 trailer：

```
kerno: 归档 3 条提交 · 完成 2 题 · 2026-11-29

Kerno-Op-Id: op-<uuid>
Kerno-Writer: w-<uuid>
```

`Kerno-Op-Id` 不是装饰：§10.2 要求「远端成功而响应丢失」时能确认，而题解编辑那条路径
没有事件 ID 可查。本片统一用操作 ID 的 commit 标记 + 目标 blob SHA 确认，
不假定每个写操作都有一条完成日志。

## 错误处理

错误形状按 spike 2 实测的来，不猜：

| 信号 | 含义 | 处置 |
|---|---|---|
| `401` | token 失效 | 先试 refresh；失败则进 `AuthRequired`，面板要求重新授权 |
| `403` + `Resource not accessible` | 权限不足 | 停止重试，提示 App 装在哪些仓库 |
| `403` / `429` + 限流头 | 限流 | 按服务端信息退避，不无限快速重试 |
| `404`（私有仓库） | 仓库不存在**或 App 没装到它上面** | 两种原因在界面上要分开说——GitHub 不告诉你是哪种 |
| `422` `Update is not a fast forward` | base 过期，有并发写 | 重读 HEAD，在新 base 上重建这批变更，**绝不 force** |
| 响应丢失 | 不知道成没成 | 查 `Kerno-Op-Id` 是否已在远端历史里，再决定是否重试；不补第二条 |
| LC 返回 200 + `isSignedIn: false` | 未登录 | 和网络故障**分开**的状态（故障是无响应 / 非 200 / 有 graphqlErrors） |
| `limit` 静默卡在 20 | 服务端行为 | 游标只按实际返回条数推进；按请求的 limit 推进会静默漏数据 |

每次被拒的 ref 更新都会在仓库里留下游离 git 对象（blob/tree/commit 三步已经 201 了）。
GitHub 会回收。先查 HEAD 再提交仍然是竞态，所以**接受这点浪费**，
`force: false` 的 ref 更新是唯一可靠的闸。

MV3 的 service worker 会休眠：不依赖全局变量和长时 `setInterval` 维持正确性。
启动、面板打开、网络恢复、`chrome.alarms` 四个时机都触发一次短批次重试，
启动时检查有没有过期的在途任务。

## 测试

| 层 | 怎么测 |
|---|---|
| `capture/cursor` | Vitest。构造「翻页中有新提交插入头部导致重复」「limit 请求 100 实返 20」「coverage 命中已知 ID 终止」「首次回溯触顶标记不完整」 |
| `practice/classify` | Vitest。分类表每一行一个用例；跨午夜（23:55 开始 / 次日 00:05 AC）；同日重复 AC 三次 → 三条归档一次推进；夏令时跨日 |
| `sync/commitPlan` | Vitest。JSONL 追加、首次建月文件、`meta.json` 字段合并不丢 `migratedFrom`、未知 lang 落 `.txt` |
| `Sync` 状态机 | Vitest + 假 `GitClient`。401/403/404/422/429 各自分叉；响应丢失后的确认路径；重试不生成第二个事件 |
| `Store` | Vitest + `fake-indexeddb`。事务中途抛错 → 不留半条；重启后在途任务可恢复 |
| 真接口 | 手动 harness（沿用两个 spike 的形式），打码覆盖响应里**每一个**凭证字段——spike 2 的 refresh token 就是这么漏出去的 |

技术栈：TypeScript + Vite + Vitest + `idb` + `fake-indexeddb`。

## 这一片跑通之后能验收什么

对应架构规格 §15 的三行：

- **完成去重**：同日同题连交三个 AC → 三条归档、一次阶段推进；重复事件到达和后台重启都不多推进
- **队列耐久**：本地完成后立刻关浏览器，再开仍显示已完成待同步并补推；本地已完成与远端已同步可区分
- **Git 并发**：另一端改了无关文件 → 内容保留；base 过期 → 422 → 重建提交，不 force。
  **真实并发（另一写端同时推进同一题）仍未测**，本片把它变成可测，不声称已测

另外三行（离线叠加、跨日归属的一部分、规则重建的一半）会被顺带覆盖，
但它们依赖 `plans/`，完整验收要等下一片。

## 风险与未决

1. **LeetCode 非公开接口**是外部依赖，需要实机维护。采集全部关在 `LcClient` 后面，
   接口变形时改一个文件。
2. **`require signed commits` 是个会某天突然爆的雷**：用户哪天给数据仓库加上分支保护，
   扩展就推不上去。本片在连接时检测并提示，但**不能阻止用户之后再加**；
   同步失败时的错误信息要能指向这个原因。
3. **首次回溯 30 天这个默认值是估的**，不是测出来的：实测 20.5 天 1200 条，
   按 `limit=20` 折合约 88 页请求。实现时在真实账号上量一次首连耗时，
   量完可以调；**改的是数字，不是「必须有边界且触顶要标不完整」这条规则**。
4. **新题的 `prompt.md` 从哪来**没定。本片写 `promptOrigin: null`，阅读链渲染空态。
5. **卸载扩展或清除扩展数据会丢未同步记录**。本片在面板显示待同步数量，
   导出入口（D5）不在本片。
