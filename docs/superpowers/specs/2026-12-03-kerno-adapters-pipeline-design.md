# Kerno 子项目 2：适配器 + 后台管线 —— 设计

日期：2026-12-03 · 状态：已完成（commit `53463e1..HEAD`，分支 feat/any-content；下文各节开头的「与实现的出入」记了和原设计不同的地方，代码块已换成实现里的接口原文）· 授权：用户授权自定（记忆 generic-refactor-autonomous）· 总体 spec：`2026-12-03-kerno-generic-product-design.md` §5、§6、§7 · 前置：子项目 1（`2026-12-03-kerno-core-generic-design.md`）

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

> **与实现的出入**
> - `search?` 没接上：它是同步纯函数，而 LeetCode 搜索要先 `ensureCatalog`（可能发 1 个请求）。搜索逻辑在 `platforms/leetcode/catalog.ts` 的 `searchCatalog` + `platforms/leetcode/search.ts`，由 `background/search.ts` 薄壳调（界面提示是 i18n 文案，platforms 不能 import i18n）。子项目 3 定 `search` 改 async 还是「先保证清单在、再调纯函数」。
> - `LocalCtx.library` 是 `LocalCard[]`（只列用得到的字段），不是 `LibraryEntry[]`；`LibraryEntry` 本身挪进了 `domain/libraryEntry.ts`。
> - 预算超了停的是**本来源这一轮剩下的所有 job**（调度器 catch 在来源这一层），不只是本 job。标签预算是 `COMPANY_BATCH` = 20，回溯是 `PAGES_PER_TICK × (1 + LC_PAGE_SIZE)` = 105。
> - 「只在 alarm」统一写在 `alarmOnly`（`background/runSources.ts` 的 `jobAllowed` 判），`allowed` 里不再写 `reason === "alarm"`。
> - 标签 job 的 `requests` 报的是经 `host.fetch` 真发出去的请求数（不是 `asked`）：问完 LeetCode 后本机写失败时也不为 0，同一轮不再翻历史（只少不多）。
> - `leetcode.match` 只认 `leetcode.com/problems/<slug>`；别的 leetcode.com 链接（题单、讨论、个人页）落到 `web` 适配器兜底。要不要这样，子项目 3 接 `detectTab` 之前定。

`platforms/types.ts`（原文）：

```ts
/**
 * 平台适配器（spec 2026-12-03-kerno-adapters-pipeline-design §3；总体 spec §5.1）。
 *
 * 接口一次定全；这一轮实现到 platform / displayName / match / cardIdFor / detectTab，
 * 其余可选字段（urgentReasons、jobs、search、permissions）后面的任务再填。
 */
export interface SourceRef {
  /** = meta.source.platform："leetcode" | "deepml" | "note" | "web"（spec §5 表） */
  platform: string;
  /** 平台里的编号。LeetCode 是 slug（链接里只有 slug，题号要查本地题库）；web 是归一化网址 */
  externalId: string;
  url: string;
}

/**
 * 适配器看得到的一张本机卡片。`store/db.ts` 的 `LibraryEntry` 结构上就满足它 ——
 * platforms/ 不 import store/（boundary.test），所以这里只列用得到的几个字段。
 */
export interface LocalCard {
  cardId: CardId;
  source?: { url: string; platform: string };
  lc?: { problemId: number; slug: string };
}

/** 全是本机数据：题库 + kv 读（spec §3）。cardIdFor / search 只能看这些，不发请求 */
export interface LocalCtx {
  library: readonly LocalCard[];
  kv: (key: string) => unknown;
}

export interface JobOutcome {
  requests: number;
  loginState?: string;
}

export interface JobFacts {
  reason: string;
  capture: boolean;
  legacy: boolean;
  enabled: boolean;
  loginState: string | null;
  /** 同一轮里本来源前面 job 的结果（「标签这轮问过就不翻历史」） */
  earlier: Record<string, JobOutcome>;
}

export interface AdapterJob {
  /** "capture" | "tags" | "catalog" | "history" */
  name: string;
  /** 只在定时心跳跑 */
  alarmOnly: boolean;
  /** 一轮最多几个请求；null = job 自己有上限 */
  maxRequests: number | null;
  /** 纯函数：这一轮能不能跑 */
  allowed(f: JobFacts): boolean;
  run(host: SourceHost, f: JobFacts): Promise<JobOutcome>;
}

export interface SearchHit {
  ref: SourceRef;
  title: string;
  cardId: CardId | null;
}

/** 只声明，子项目 3 用 */
export interface ContentScriptSpec {
  matches: string[];
  js: string[];
}

export interface PlatformAdapter {
  /** "leetcode" | "web" | "note" */
  platform: string;
  /** 默认显示名（改名在子项目 3） */
  displayName: string;
  /** 认得这个链接就给出 SourceRef，否则 null。纯函数，不发请求 */
  match(url: string): SourceRef | null;
  /** 这个来源条目在本机对应哪张卡。纯函数，只查本机；没有 → null */
  cardIdFor(ref: SourceRef, ctx: LocalCtx): CardId | null;
  detectTab?(tab: { url: string; title: string }): SourceRef | null;
  /** 这些触发绕过本来源的最小间隔 */
  urgentReasons?: readonly string[];
  jobs?: readonly AdapterJob[];
  search?(q: string, ctx: LocalCtx): SearchHit[];
  permissions?: { hosts: string[]; contentScripts?: ContentScriptSpec[] };
}
```

- `earlier` 是同一轮里本来源前面 job 的结果 —— 「标签这轮问过就不翻历史」写成 `history.allowed = f => … && (f.earlier.tags?.requests ?? 0) === 0`。
- `maxRequests`：调度器（`background/runSources.ts`）给 job 的 `host.fetch` 包一层计数，到第 N+1 个请求**发出去之前**抛 `BudgetExceeded`，本来源这一轮停、记一行日志、不重试。数值取现在的天然上限（标签 20、题库 1、回溯 5 页 × (1 + 每页最多 20 次详情)）；采集是 `null`（由 `LC_MAX_PAGES` 管）。预算只兜底，正常路径碰不到。job 里吞错的地方（标签一题、回溯一页、清单）让 `BudgetExceeded` 穿过去，不当成「没问到」记失败时间。

`web`：`match` 认任意 `http(s)` 链接（排在 `leetcode` 后面，注册表按顺序取第一个），`externalId` = 归一化网址（去 `#…`、`utm_*` 等追踪参数、结尾 `/`、域名小写，any-content §5）；`cardIdFor` 在本机题库里按归一化 `source.url` 找已有的卡，没有就 `null`（新卡的 `n-…` id 在建卡时给，子项目 3）。`note`：`match` 永远 `null`，`cardIdFor` 永远 `null`。两者都没有 job。

## 4. SourceHost：适配器碰本机数据的唯一口子

> **与实现的出入**
> - 加了 `fetch`：来源的请求（LeetCode GraphQL、REST 题目清单）都走它，调度器在这一层按 `maxRequests` 计数；`BudgetExceeded` 也定义在 `host.ts`。
> - `readMeta(cardId, from?)`：`from` 是记录里的题号 / slug，只给日志和测试看，读哪个文件以 cardId 为准。
> - `intake` 返回 `IntakeResult`（不是 void）；`putLibrary` 吃一批（标签回填一批卡一起落盘）；`knownIds()` 是 `Set<string>`（提交 ID 本来就是字符串）；`kv.get<T>` / `coreKv.get<T>` 返回 `T | null`。
> - writerId 惰性取（`background/sourceHost.ts` 的 `HostOpts.writerId` 可以是函数）：到 `intake` 真要排队时才取，只跑难度清单的一轮不让 writerId 第一次落盘提前。
> - 键的写法：`platforms/leetcode/keys.ts` 有两份。`LC_KEY`（不带前缀）给 `host.kv` 用（host 自动加 `lc:`）；`LC_KV`（完整的 `lc:…`，由 `LC_KEY` 拼出）给 background 里直接 `getKv` / `setKv` 的地方、`LocalCtx.kv` 和 `store/db.ts` 的 `allLibrary` 用。
> - 边界白名单精确到 import 对：`store/db.ts → platforms/leetcode/keys.js`（`allLibrary` 运行时读 `LC_KV.catalog`），`store/migrateV5.ts`、`store/migrateV7.ts` 任意；「核心」列表里加了 `store/`。`src/config.ts` 从 `platforms/leetcode/limits.ts` 引回 `lookbackDays` / `maxPages`（不在边界测试的核心目录里）。
> - `LibraryEntry` / `LcLibraryEntry` / `lcEntries` 挪进 `domain/libraryEntry.ts`（`store/db.ts` 转出），`Tab` 挪进 `domain/types.ts`：platforms 的签名要用它们，又不能 import store/ / panel/。

依赖方向（`tests/platforms/boundary.test.ts`）：
- `platforms/*` 只 import `platforms/`、`domain/`、`practice/`（纯函数）。不 import `store/`、`sync/`、`background/`、`panel/`、`config`、`i18n`。
- `domain/`、`practice/`、`library/`、`sync/`、`content/`、`panel/`、`store/` 不 import `platforms/leetcode/`（白名单见上）。
- `background/` 通过 `platforms/registry` 拿适配器；子项目 3 之前 LeetCode 专属的消息处理还能直接 import `platforms/leetcode/`。

适配器要读写本机数据都走 `SourceHost`（`background/sourceHost.ts` 实现、注入）。`platforms/host.ts`（原文）：

```ts
/**
 * 适配器碰本机数据的唯一口子（spec 2026-12-03-kerno-adapters-pipeline §4）。background 实现
 * （background/sourceHost.ts）、注入；platforms/ 不 import store/ —— 写库、排队、发 commit 都在这一层后面。
 *
 * 只开适配器现在真用到的口子。和 spec §4 的差别（任务 4 报告里逐条记了）：
 * - `intake` 返回 IntakeResult（排了哪条、几条完成、几条待分类）：采集的 RunResult 要报这几个数。
 * - `putLibrary` 吃一批：标签回填一批卡一起落盘（半份索引比没有更糟，见 store/db.ts）。
 * - `submissions.knownIds()` 是 `Set<string>`：提交 ID 本来就是字符串（submissions store 的键）。
 */
export interface SourceHost {
  now(): UnixSeconds;
  sleep(ms: number): Promise<void>;
  /** 本来源自己的 kv。键**不带**前缀，自动加 `"<前缀>:"`（LeetCode 是 `lc:`，键名见 leetcode/keys.ts 的 LC_KEY） */
  kv: {
    get<T>(key: string): Promise<T | null>;
    put(key: string, value: unknown): Promise<void>;
  };
  /** 只读：核心的 kv（原名，不加前缀）。LeetCode 搜索读 `dailyPlan`、`lists` */
  coreKv: {
    get<T>(key: string): Promise<T | null>;
  };
  /** 本机题库索引（store/db.ts 的 allLibrary：缺难度的老卡按本机题目清单补上） */
  library(): Promise<LibraryEntry[]>;
  /** 一批一起落盘 */
  putLibrary(entries: LibraryEntry[]): Promise<void>;
  /**
   * 仓库里这张卡现在的 meta（GitHub，一次 getHead + 一次读文件）。采集在取数循环里一条一条读，
   * 和 LeetCode 请求交错的顺序不变（requestLock 锁着）。`from` 是来源记录里的题号 / slug，只给日志和测试看；
   * 读哪个文件以 cardId 为准（slug 改过名时两者不一致）
   */
  readMeta(cardId: CardId, from?: { problemId: number; slug: string }): Promise<CardMeta | null>;
  /**
   * 交给核心收件（spec §5，background/intake.ts）：分类、抵扣、阶梯、种 meta，一次 commit；
   * `kvAfter` 的键不带前缀，host 加，和 commit 同一个事务。opId / writerId / createdAt 由 host 给。
   * 采集、历史回溯（archiveOnly）、标签回填（只有 op）都走这一个口子
   */
  intake(batch: IntakeBatch): Promise<IntakeResult>;
  /** LeetCode 自用的 submissions store */
  submissions: { knownIds(): Promise<Set<string>> };
  /**
   * 来源发网络请求走这里（LeetCode 的 GraphQL 和题目清单都是）。心跳的调度器（background/runSources.ts）
   * 给每个 job 的 host 换上一层按 `maxRequests` 计数的 fetch：超了就在发出去**之前**抛 BudgetExceeded
   * （spec §3：预算只兜底，正常路径碰不到）
   */
  fetch: typeof fetch;
}

/**
 * job 的请求超了声明的 `maxRequests`（spec §3）。抛在第 N+1 个请求发出去之前；调度器记一行日志、
 * 停掉本来源这一轮剩下的 job，**不重试**。job 里吞错的地方（标签一题问失败、回溯一页没取到）要让它穿过去，
 * 不能把它当成「这题 / 这页没问到」记下来、过一阵再问。
 */
export class BudgetExceeded extends Error {
  constructor(
    readonly job: string,
    readonly max: number,
  ) {
    super(`${job} 超了请求预算（一轮最多 ${max} 个）`);
    this.name = "BudgetExceeded";
  }
}
```

## 5. 采集拆成「来源取数」+「核心收件」

> **与实现的出入**
> - `IntakeCompletion` 多了 `meta`（来源在取数循环里经 `host.readMeta` 读好：读 meta 是 GitHub 请求，和 LeetCode 请求按条交错，requestLock 锁着顺序）、`eventFields`（LeetCode 的 problemId / slug / submissionId 原样进完成事件，事件格式不变）；`seed` 是整份 `CardMeta`；`record` 是 `SubmissionRecord`。
> - `cardId` 可以是 `null`：来源认不出卡（LeetCode 题号没解析出来）就交 `cardId: null`，收件照样归档、记成待分类（`IntakeResult.unclassified`），classify 不再见到 null。
> - `archiveOnly`：历史回溯只归档（不分类、不产生完成事件、不碰阶梯和计划）；标签回填（只有 companies op）也用它。
> - `intake` 返回 `IntakeResult`；核心 kv（schedules、dailyPlan、previousDailyPlan、openedFrom、round）和来源 kv 同一个事务落盘。
> - `IntakeBatch` 类型放在 `domain/intake.ts`（platforms 要用，不能 import background/）。
> - **todayAc 没改**：`background/state.ts` 的 `todayAc` 和 `practice/dailyList.ts` 仍读 `submissions` store —— 面板要显示「AC 了但没产生完成事件」的行（没到期 notDue、接入前的、题号没解析出来的；`panel/view.ts` 画成「·」），分享清单 `dailyList` 还要包括非 AC 的提交，完成事件给不出来。和分享卡一起搬到子项目 3。
> - 按题号 / slug / 清单行找卡的换算器在 `platforms/leetcode/resolvers.ts`（`lcCardIdResolver` / `lcCardIdOfProblem` / `lcListRefResolver`），没合进 `cardId.ts` 的 `lcCardIdFor`（会循环 import；slug 为空时查清单 / slugMap 的行为也不同）。

现在 `runCapture`（`background/pipeline.ts`）一手包：翻提交 → 查题号 → 分类 → 抵扣计划 / 算阶梯 → 种 meta → 一次 `commitCapture`。拆成：

- **LeetCode `capture` job**（`platforms/leetcode/capture.ts`）：`userStatus` → 翻列表 → 解析条目（`collect.ts`）→ 逐条 `readMeta` → 产出 `IntakeBatch`。
- **核心收件**（`background/intake.ts`，通用）：拿 `IntakeBatch` 做分类、抵扣计划、阶梯、种 meta、写 events / advances / outbox，一次 `commitCapture`。

`domain/intake.ts`（原文）：

```ts
/**
 * 来源交给核心收件的一批东西（spec 2026-12-03-kerno-adapters-pipeline §5）。
 * 来源只管取数：翻提交、补题号、读 meta；分类、抵扣计划、阶梯、写 events / advances / outbox 都在收件
 * （background/intake.ts），一次 commitCapture。
 *
 * 和 spec §5 的差别（任务 5 报告里逐条记了）：
 * - completion 多一个 `meta`：来源取数时经 `host.readMeta` 读好。读 meta 是 GitHub 请求，和 LeetCode
 *   请求按条交错（requestLock 快照锁着顺序），所以只能由来源在取数循环里读，收件不再读一遍。
 * - completion 的 `cardId` 可以是 null：来源认不出是哪张卡（LeetCode：题号没解析出来）。照样归档，算待分类。
 * - `seed` 是整份 CardMeta（captured op 的 metaSeed 本来就是整份），不是 Partial。
 * - `record` 是 SubmissionRecord，不是 unknown：它原样进 captured op 和 submissions store（都是这个类型）。
 * - `eventFields`：来源要原样写进完成事件的字段（LeetCode 的 problemId / slug / submissionId），事件格式不变。
 * - `archiveOnly`：只归档（历史回溯）—— 不分类、不产生完成事件、不碰阶梯和计划。
 */
export interface IntakeCompletion {
  cardId: CardId | null;
  /** 来源里的凭据（LeetCode = submissionId） */
  externalId: string;
  at: UnixSeconds;
  accepted: boolean;
  /** 仓库里这张卡现在的 meta；null = 还没有这张卡（或者认不出卡、不用读）。只归档的批不看 */
  meta: CardMeta | null;
  /**
   * 仓库里还没有这张卡时新建 meta 用的种子。分类的批：只在这条算完成时用上；
   * 只归档的批：给了就带上（commitPlan 是 existing ?? seed，仓库里已有的优先）
   */
  seed?: CardMeta;
  eventFields?: Pick<CompletionEvent, "problemId" | "slug" | "submissionId">;
  /** 来源自己的原始记录，原样进 captured op 和 submissions store */
  record: SubmissionRecord;
}

export interface IntakeBatch {
  platform: string;
  /** 只归档：不分类、不产生完成事件、不碰阶梯和计划（历史回溯） */
  archiveOnly?: boolean;
  completions: IntakeCompletion[];
  /** 来源自己的 op（coverage、companies…），排在 captured 后面，同一个 commit */
  ops?: OutboxOp[];
  /**
   * 来源 kv（键不带前缀，host 加），和 commit 同一个事务落盘。
   * 这一批什么都不用排（没有 completion、没有 op）时照样写 —— 比如 coverage 只有 lastCaptureAt 变了
   */
  kvAfter?: Record<string, unknown>;
}

export interface IntakeResult {
  /** 排进 outbox 的那一条；什么都没排是 null */
  opId: string | null;
  /** 产生了几条完成事件 */
  completions: number;
  /** 待分类几条（认不出卡、投影坏了） */
  unclassified: number;
}
```

`background/intake.ts`（原文，函数体略）：

```ts
export interface IntakeDeps {
  now: () => UnixSeconds;
  newId: (prefix: string) => string;
  writerId: string;
  /** 分类要的。只归档的批（历史回溯）、只有 op 的批（标签回填）用不到 */
  classify?: {
    policy: Policy;
    captureEpochStartedAt: UnixSeconds | null;
    /** 轮次方式下当前 active 的那一轮；阶梯方式 / 没有轮次是 null */
    round: Round | null;
  };
}

export async function intake(
  d: KernoDb,
  prefix: string,
  deps: IntakeDeps,
  batch: IntakeBatch,
): Promise<IntakeResult> { … }
```

`captured` op 和 `activity/submissions/<月>.jsonl` 格式不变：LeetCode 的 `SubmissionRecord` 放在 `record` 里原样带过去。`captured` op 加上 `cardId`（收件时已经算好），`commitPlan` 的 `requiredPaths` / `planCommit` 对它也走 `opCardId(op)`；旧队列里没 `cardId` 的照旧按题号算。

**cardId 只有一条规则**（子项目 1 总审查 Important #2）：LeetCode 的「题号 / slug → cardId」一律走适配器的 `cardIdFor`（本机题库文件夹优先，没有才 `cardIdFor(problemId, slug)`）。`classify.ts` 吃通用的 completion（`accepted`、`at`、`cardId`），LeetCode 专属的判断留在 capture job 里。

历史回溯（`backfillRun`）同样产出 `IntakeBatch`（`archiveOnly`），走同一个收件。

`submissions` store 名字不改，归 LeetCode：capture / history job 经 `SourceHost.submissions` 读，写由收件按 `record` 落。

## 6. 心跳

> **与实现的出入**
> - 来源抛的错不吞：`runSources` 把各来源的错交回去，`tickBody` 跑完核心、`flushNow`、`notifyPanel` 之后再抛第一个 —— router 照旧回 `{error}`，面板照旧显示失败（界面显示不变）。所以「只停 LeetCode、核心照常」成立，但这一轮最后仍然报错。
> - 超预算 / job 抛错停的是本来源这一轮剩下的所有 job。
> - `tickRules.ts` 删了，条件进 `platforms/leetcode/jobs.ts`；`tickGate.ts` 改成通用的 `makeTickGate(now, sources)`（单飞 + 按来源最小间隔，`retry` / `connect` 通用，`lcSubmissionObserved` 由 `leetcode.urgentReasons` 声明）。
> - 采集的两个上限 `lookbackDays` / `maxPages` 从 `config.ts` 搬到 `platforms/leetcode/limits.ts`（platforms 不能 import config；`CONFIG` 从这里引回去，值不变）。
> - 调度器给每个来源的 host 懒建：一个 job 都不跑就不建（不取 writerId、不读轮次）。

```
tick(reason)
  → gate：单飞；每个来源自己的最小间隔（LeetCode 60 秒），本来源 urgentReasons + 通用的 retry / connect 绕过
  → 前置（不变）：token / policy、projectOncePerDay、属性草稿、题解刷新、legacy、getHead、题库同步、dropUnusedScopeTags
  → for 每个启用的来源（注册表顺序）:
        for 每个 job（声明顺序）:
            allowed(facts) ? run : 跳过；结果记进 earlier
            抛错（含 BudgetExceeded）→ 本来源这一轮剩下的 job 都跳过，记日志；错先留着，核心照常往下走
  → 核心：ensureRound、ensureTodayPlan
  → flushNow → notifyPanel
  → 有来源的错就抛第一个（router 回 {error}，面板照旧显示失败）
```

- LeetCode 四个 job 的顺序和条件**照抄**现在的 `tickBody` / `tickRules`：capture（非 startup、capture 闸、非 legacy、开关开）→ tags（alarm、capture、非 legacy、开、未登出）→ catalog（alarm、capture、开、需要）→ history（alarm、capture、非 legacy、开、tags 这轮 0 请求、登录 ok）。`loginState` 由 capture 的结果更新，后面 job 读到的是更新后的值（和现在重读 kv 一样）。
- 行为变化（都是请求只少不多）：① 采集抛错原来让整个 tick 抛出、核心和 flush 都不跑；现在只停 LeetCode，核心、flush、notify 照常，最后再抛（GitHub 的 flush 本来下一轮也要做）。② 标签 job 按真发出的请求数报 `requests`：问过 LeetCode 后本机写失败，同一轮不再翻历史（原来 `companiesAsked` 停在 0 会放行）。
- `tickRules.ts`、`tickGate.ts` 的 LeetCode 部分搬进 `platforms/leetcode/jobs.ts`；`tickGate.ts` 留通用的单飞 + 按来源间隔。

## 7. kv 改 `lc:` 前缀（IndexedDB v7，本机、零网络、可重复跑）

> **与实现的出入**：键名常量在 `platforms/leetcode/keys.ts` 分两份 —— `LC_KEY`（不带前缀，经 `host.kv`）和 `LC_KV`（完整 `lc:` 名，background 直接 `getKv` / `setKv`）。旧名只出现在 `store/migrateV5.ts`、`store/migrateV7.ts`。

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

> **与实现的出入**
> - `searchFor` 没变成适配器的 `search`（见 §3）：`background/search.ts` 留一个薄壳，`practice/searchProblems.ts` → `platforms/leetcode/search.ts`，清单搜索在 `platforms/leetcode/catalog.ts`。子项目 3 搬。
> - `background/cardIds.ts` 的换算器进了 `platforms/leetcode/resolvers.ts`（见 §5），`cardIds.ts` 只剩把 db 包成 host 的壳。
> - `Tab` 挪进 `domain/types.ts`，`LibraryEntry` 挪进 `domain/libraryEntry.ts`。
> - `background/runSources.ts`（调度器）、`platforms/leetcode/jobs.ts`、`platforms/leetcode/limits.ts`、`platforms/leetcode/resolvers.ts` 是新文件；`detectTab` 已声明但没接进侧栏（子项目 3）。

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
