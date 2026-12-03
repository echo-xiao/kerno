# Kerno 子项目 2：适配器 + 后台管线 —— 设计

日期：2026-12-03 · 状态：用户授权自定（记忆 generic-refactor-autonomous）· 总体 spec：`2026-12-03-kerno-generic-product-design.md` §5、§6、§7 · 前置：子项目 1（`2026-12-03-kerno-core-generic-design.md`）

## 1. 目标

- LeetCode 的能力（采集、历史回溯、标签回填、题库清单、开关、当前页识别、题号搜索）全部住进 `platforms/leetcode/`，核心不再 import 它。
- 心跳改成「闸 → 逐个来源跑它的 job → 核心 → 同步 → 通知」。LeetCode 的闸条件（两件回填不同轮、登出不补）从核心挪进 LeetCode 适配器自己的 job 声明里。
- 注册表里有 `leetcode`、`web`、`note` 三个适配器；`web` / `note` 只有纯函数（认链接、给 cardId）。
- LeetCode 的本机 kv 键收到 `lc:` 前缀下；在途回溯的状态逐字段原样带过去。

**不做（子项目 3）**：界面文案、设置页「来源」区、分享卡、`manifest` 改按需权限、`web` 当前页识别接进侧栏（要 `tabs` / host 权限，和界面一起做）、`setLeetcode` / `setBackfill` / `searchProblems` / `addToToday{problemId}` 这些消息改通用形状。

## 2. 硬约束

- **请求一条都不多**（记忆 never-risk-rate-limits-or-bans）：每种触发、每种状态下，LeetCode / GitHub 的请求序列和现在逐条一样。`tests/platforms/requestLock.test.ts` 的快照不许改（改了 = 行为变了，要单独说明为什么只少不多）。新增的预算只能让请求变少。
- 仓库文件格式不变（meta.json v4、`activity/submissions/*.jsonl`、`reviews/`）。
- 本机迁移零网络、可重复跑（子项目 1 那次的教训：中间构建可能已经升过一半）。
- 每个任务结束 `typecheck` / `test` / 构建（到 `KERNO_OUTDIR` 临时目录，不进 `dist`）全过；子项目做完 controller 统一构建进 `dist`。

## 3. 适配器接口

`platforms/types.ts` 定全（总体 spec §5.1），这一轮实现到的部分：

```ts
interface PlatformAdapter {
  platform: string;              // "leetcode" | "web" | "note"
  displayName: string;           // 默认显示名（改名在子项目 3）
  match(url: string): SourceRef | null;                         // 纯函数
  cardIdFor(ref: SourceRef, ctx: LocalCtx): CardId | null;      // 纯函数，只查本机
  detectTab?(tab: { url: string; title: string }): SourceRef | null;
  urgentReasons?: readonly string[];   // 这些触发绕过本来源的最小间隔（LeetCode：lcSubmissionObserved）
  jobs?: readonly AdapterJob[];
  search?(q: string, ctx: LocalCtx): SearchHit[];
  permissions?: { hosts: string[]; contentScripts?: ContentScriptSpec[] };  // 只声明，子项目 3 用
}

interface LocalCtx { library: readonly LibraryEntry[]; kv: (key: string) => unknown }  // 全是本机数据

interface AdapterJob {
  name: string;                  // "capture" | "tags" | "catalog" | "history"
  alarmOnly: boolean;            // 只在定时心跳跑
  maxRequests: number | null;    // 一轮最多几个请求；null = job 自己有上限（写明在哪）
  allowed(f: JobFacts): boolean; // 纯函数：这一轮能不能跑
  run(host: SourceHost, f: JobFacts): Promise<JobOutcome>;
}
interface JobFacts { reason: string; capture: boolean; legacy: boolean; enabled: boolean;
                     loginState: string | null; earlier: Record<string, JobOutcome> }
interface JobOutcome { requests: number; loginState?: string }
```

- `earlier` 是同一轮里本来源前面 job 的结果 —— 「标签这轮问过就不翻历史」写成 `history.allowed = f => … && (f.earlier.tags?.requests ?? 0) === 0`。
- `maxRequests`：调度器给适配器的 client 包一层计数，超了就抛 `BudgetExceeded`、本 job 停、记一行日志。数值取现在的天然上限（标签 20、题库 1、回溯 5 页 + 每页最多 20 次详情）；采集是 `null`（由 `maxPages` 管）。预算只兜底，正常路径碰不到。

`web`：`match` 认任意 `http(s)` 链接（排在 `leetcode` 后面，注册表按顺序取第一个），`externalId` = 归一化网址（去 `#…`、`utm_*` 等追踪参数、结尾 `/`、域名小写，any-content §5）；`cardIdFor` 在本机题库里按归一化 `source.url` 找已有的卡，没有就 `null`（新卡的 `n-…` id 在建卡时给，子项目 3）。`note`：`match` 永远 `null`，`cardIdFor` 永远 `null`。两者都没有 job。

## 4. SourceHost：适配器碰本机数据的唯一口子

依赖方向（`tests/platforms/boundary.test.ts` 改成）：
- `platforms/*` 只 import `platforms/`、`domain/`、`practice/`（纯函数）。不 import `store/`、`sync/`、`background/`、`panel/`。
- `domain/`、`practice/`、`library/`、`sync/`、`content/`、`panel/` 不 import `platforms/leetcode/`（`store/db.ts`、`store/migrateV5.ts` 这两处冻结的迁移步骤读旧 kv 名，列白名单）。
- `background/` 通过 `platforms/registry` 拿适配器；子项目 3 之前 LeetCode 专属的消息处理还能直接 import `platforms/leetcode/`。

适配器要读写本机数据都走 `SourceHost`（background 实现、注入）：

```ts
interface SourceHost {
  now(): UnixSeconds; sleep(ms: number): Promise<void>;
  kv: { get(key): Promise<unknown>; put(key, value): Promise<void> };   // 自动加 "<platform>:" 前缀
  coreKv: { get(key): Promise<unknown> };                               // 只读：schedules、dailyPlan、round…
  library(): Promise<LibraryEntry[]>;
  putLibrary(e: LibraryEntry): Promise<void>;
  readMeta(cardId: CardId): Promise<CardMeta | null>;                   // 现在 index.ts 的 readMeta（GitHub）
  intake(batch: IntakeBatch): Promise<void>;                            // §5
  submissions: { knownIds(): Promise<Set<number>> };                   // LeetCode 自用 store
}
```

## 5. 采集拆成「来源取数」+「核心收件」

现在 `runCapture`（`background/pipeline.ts`）一手包：翻提交 → 查题号 → 分类 → 抵扣计划 / 算阶梯 → 种 meta → 一次 `commitCapture`。拆成：

- **LeetCode `capture` job**（`platforms/leetcode/capture.ts`）：`userStatus` → 翻列表 → 解析条目（`collect.ts` 已有）→ 产出 `IntakeBatch`。
- **核心收件**（`background/intake.ts`，通用）：拿 `IntakeBatch` 做分类、抵扣计划、阶梯、种 meta、写 events / advances / outbox，一次 `commitCapture`。

```ts
interface IntakeBatch {
  platform: string;
  completions: Array<{ cardId: CardId; externalId: string; at: UnixSeconds; accepted: boolean;
                       seed?: Partial<CardMeta>; record?: unknown }>;   // record：来源自己的原始记录，原样进 captured op
  ops?: OutboxOp[];            // coverage、companies 等来源自己的 op，同一个 commit
  kvAfter?: Record<string, unknown>;  // 成功后写的来源 kv（slugMap、coverage…），和 commit 同一个事务
}
```

`captured` op 和 `activity/submissions/<月>.jsonl` 格式不变：LeetCode 的 `SubmissionRecord` 放在 `record` 里原样带过去。`captured` op 加上 `cardId`（收件时已经算好），`commitPlan` 的 `requiredPaths` / `planCommit` 对它也走 `opCardId(op)`，不再自己 `cardIdFor(record.problemId, record.slug)`；旧队列里没 `cardId` 的照旧按题号算。

**cardId 只有一条规则**（子项目 1 总审查 Important #2）：LeetCode 的「题号 / slug → cardId」一律走适配器的 `cardIdFor`（本机题库文件夹优先，没有才 `cardIdFor(problemId, slug)`）。现在散在 `commitPlan.ts`、`index.ts` 的 `readMeta`、`classify.ts`、`queue.ts`、`state.ts`、`catalog.ts` 的直接 `cardIdFor` 全换掉。否则 LeetCode 改了 slug 之后，事件记在老文件夹、commit 却按新 slug 再种一张卡。`classify.ts` 现在吃 `SubmissionRecord`：改成吃通用的 completion（`accepted`、`at`、`cardId`），LeetCode 专属的判断（`unresolvedProblemId`）留在 capture job 里。

历史回溯（`backfillRun`）同样产出 `IntakeBatch`，走同一个收件。

`submissions` store 名字不改，归 LeetCode：只有 capture / history job 经 `SourceHost.submissions` 读，写由收件按 `record` 落。`state.ts` 的 `todayAc` 改成从今天的 completion 事件算（事件早就带 `cardId`），不再读 `submissions`。

## 6. 心跳

```
tick(reason)
  → gate：单飞；每个来源自己的最小间隔（LeetCode 60 秒），本来源 urgentReasons + 通用的 retry / connect 绕过
  → 前置（不变）：token / policy、projectOncePerDay、属性草稿、题解刷新、legacy、getHead、题库同步、dropUnusedScopeTags
  → for 每个启用的来源（注册表顺序）:
        for 每个 job（声明顺序）:
            allowed(facts) ? run : 跳过；结果记进 earlier
            抛错 → 本来源这一轮剩下的 job 都跳过，记 loginState / 日志；核心照常往下走
  → 核心：ensureRound、ensureTodayPlan
  → flushNow → notifyPanel
```

- LeetCode 四个 job 的顺序和条件**照抄**现在的 `tickBody` / `tickRules`：capture（非 startup、capture 闸、非 legacy、开关开）→ tags（alarm、capture、非 legacy、开、未登出）→ catalog（alarm、capture、开、需要）→ history（alarm、capture、非 legacy、开、tags 这轮 0 请求、登录 ok）。`loginState` 由 capture 的结果更新，后面 job 读到的是更新后的值（和现在重读 kv 一样）。
- 唯一的行为变化：现在采集抛错会让整个 tick 抛出、核心那几步不跑；改成只停 LeetCode，核心照常 —— 请求只少不多（GitHub 的 flush 本来下一轮也要做）。
- `tickRules.ts`、`tickGate.ts` 的 LeetCode 部分搬进 `platforms/leetcode/jobs.ts`；`tickGate.ts` 留通用的单飞 + 按来源间隔。

## 7. kv 改 `lc:` 前缀（IndexedDB v7，本机、零网络、可重复跑）

| 旧键 | 新键 |
|---|---|
| `leetcodeEnabled` | `lc:enabled` |
| `lcLastRunAt` | `lc:lastRunAt` |
| `lastLoginState` | `lc:loginState` |
| `firstRunDone` | `lc:firstRunDone` |
| `firstCapture` | `lc:firstCapture` |
| `coverage` | `lc:coverage` |
| `slugMap` | `lc:slugMap` |
| `historyBackfill` | `lc:historyBackfill` |
| `lcCatalog` | `lc:catalog` |
| `lcCatalogFailedAt` | `lc:catalogFailedAt` |
| `lcSolvedCount` | `lc:solvedCount` |
| `lcTopicsDone` | `lc:topicsDone` |
| `lcTopicsFailCount` | `lc:topicsFailCount` |
| `companyFailedAt` | `lc:companyFailedAt` |

- 值**原样**搬（`historyBackfill` 的 target / offset / archived / oldestSeen / pausedUntil / backoff 一个字段不动 —— 在途回溯接着翻，不从头、不当成补完）。
- 规则：旧键在、新键不在 → 搬过去并删旧键；新键已在 → 只删旧键；旧键不在 → 不动。所以跑几遍结果一样。
- 升级顺序：v6 之前的步骤（它们读旧名 `slugMap` / `lcCatalog`）先跑，v7 搬键最后跑。
- 键名常量集中在 `platforms/leetcode/keys.ts`；代码里不再出现裸字符串旧键名（迁移文件除外）。
- `chrome.storage.local` 的 `lastRun` 没人读：删掉那次写。

## 8. 搬家清单

| 现在 | 去处 |
|---|---|
| `background/pipeline.ts` | LeetCode 部分 → `platforms/leetcode/capture.ts`；通用部分 → `background/intake.ts` |
| `background/backfill.ts` | `platforms/leetcode/history.ts`（状态机 `platforms/leetcode/backfill.ts` 已在） |
| `background/companies.ts` | `platforms/leetcode/tags.ts` |
| `background/catalog.ts` | `platforms/leetcode/catalog.ts`（`searchFor` → 适配器的 `search`） |
| `background/leetcodeSwitch.ts` | `platforms/leetcode/switch.ts` |
| `background/tickRules.ts` | `platforms/leetcode/jobs.ts`（每个 job 的 `allowed`） |
| `background/activeProblem.ts` 的 `slugFromUrl`、`resolveProblem` | `platforms/leetcode/tab.ts`（`detectTab` / `cardIdFor`）；`tabFor`、`normalizeManual`、`shownProblem` 是通用的，留下（`Tab` 类型挪进 `domain/`，不再从 `panel/` import） |
| `background/cardIds.ts` 里按题号 / slug 找卡 | LeetCode 适配器 `cardIdFor`；`cardIds.ts` 只留通用壳 |
| `practice/searchProblems.ts` | `platforms/leetcode/search.ts`（核心不再 import `CatalogItem`） |

## 9. 验证

- 请求锁：`requestLock.test.ts` 快照不变；新增场景：首轮采集、alarm 轮（tags 有活 → 不翻历史；tags 没活 → 翻历史 5 页）、登出、LeetCode 关、采集抛 429 后核心照跑且同轮不再打 LeetCode。
- 预算：给 job 一个超预算的假 client，确认第 N+1 个请求前停。
- v7 迁移：旧键全套 → 新键、值逐字节相等；跑两遍一样；新旧都在只删旧；在途 `historyBackfill` 接着翻（下一轮 `pageToTake` 和迁移前一样）。
- 边界测试按 §4 改，加反方向（核心不 import `platforms/leetcode/`）。
- 全量测试、类型检查、构建。

## 10. 风险

- 收件拆分最容易出偏差（抵扣计划、阶梯、种 meta 的顺序）：先给现在的 `runCapture` 补一套「输入提交 → 输出 outbox op + kv」的黄金测试，拆完逐字节比。
- kv 搬家漏读点：搬完后 grep 旧键名，除迁移文件外为 0。
