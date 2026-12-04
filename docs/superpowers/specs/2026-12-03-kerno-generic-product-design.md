# Kerno 通用产品 —— 总体设计

> 2026-12-03 子项目 4：设计稿改名 `docs/design/leet-jounry-ui.html` → `kerno-ui.html`（英文稿 `leet-jounry-ui.en.html` → `kerno-ui.en.html`）。12-03 之前的历史文档里仍写旧名，指的是同一份稿子。

日期：2026-12-03 · 状态：总体方向已定；按 §10 拆成子项目，各自 spec → plan → 实现 · 上一阶段：`2026-12-02-kerno-any-content-review-design.md`（任何内容都能复习）· 界面稿：`docs/design/kerno-ui.html`

这份是总记录：为什么做、现在什么样、要变成什么样、怎么一步步走。子项目的 spec 只写自己那一段的细节，方向上的事以这份为准。

## 1. 目标

Kerno 是「任何内容都能复习」的产品。LeetCode 只是其中一个**来源适配器**：它比别的来源多一个完成信号（AC），还会自动填几项属性（题名、难度、公司、题型）。核心代码、数据模型、后台管线、界面文案都不认识 LeetCode。

做完以后：
- 关掉 LeetCode，或者从来不用 LeetCode，产品照样完整：今天列表、笔记、属性、清单、复习都在。
- 再接一个平台只要写一个适配器，不改核心。
- 代码仓库、本地目录、设计稿都叫 kerno。

## 2. 用户的决定（2026-12-03）

| 决定 | 原话 |
|---|---|
| 整个产品通用化，LeetCode 只是一个适配器 | 「把整个产品做一个通用产品吧，lc只是其中一个adpater的功能」 |
| 后台也改，不只是表面 | 「后台的管线，流程，代码架构，也改一下」 |
| 范围 = 代码 + 界面 + 改名 | 选项「代码 + 界面 + 改名」 |
| 新名字 kerno | 选项「kerno」 |
| 先清理 | 「先要清理现有代码」 |
| 做法 = 逐步替换（§4 的 A） | 「A」 |
| 先写总体 spec 留记录，再拆 | 「先写成一个总体的spec吧，然后再拆？起码留一个记录啥的？」 |
| 在途的历史回溯不能断 | 「我现在还有东西没有迁移完怎么办？已迁移 607 / 628 道 · 正在补」 |

上一阶段已定、这里沿用的：自己的笔记 = 来源选「笔记」；难度是普通属性，哪张卡都能改；网页内容只存链接 + 自己写的；题名英文、题型用 LeetCode 标签（记忆 content-as-written-i18n-ui-only）。

## 3. 现状（2026-12-03 盘点）

### 3.1 已经通用的

- 卡片以 `cardId` 为键：题库（`library`）、同日推进（`advances`）、计划、轮次、事件、`removeFromToday` / `reorderToday` / `setSkip` / `setNextDue` 这些消息。
- 引导只要 GitHub：`connectOnce` 不发任何 LeetCode 请求；`tickBody` 只要 GitHub token + policy。
- LeetCode 有开关（`leetcodeSwitch.ts`），关掉后不打 LeetCode。
- 适配器接口和注册表已经有了（`platforms/types.ts`、`platforms/registry.ts`），只是接口里只有 `match(url)`。

### 3.2 还绑着 LeetCode 的

**A. LeetCode 能力，散在 `background/`，该收进适配器**

| 文件 | 干什么 |
|---|---|
| `background/pipeline.ts` | 采集：翻提交列表 → `slugMap` / 题库查题号 → 分类 → 记完成 → 种 meta |
| `background/backfill.ts` | 历史回溯（kv `historyBackfill`，一次心跳最多 5 页） |
| `background/companies.ts` | 逐题问标签回填公司 / 题型 / 难度（kv `lcTopicsDone` 等） |
| `background/catalog.ts` | 题库清单（kv `lcCatalog`、`lcSolvedCount`，7 天复用）+ 搜索 |
| `background/activeProblem.ts` | 当前标签页是哪道题（只认 `leetcode`） |
| `background/leetcodeSwitch.ts` | LeetCode 开关 + 上次采集时间 |
| `background/tickRules.ts`、`tickGate.ts` | 两件 LeetCode 回填什么时候能做；采集最小间隔（因 429 而设），`URGENT` 里有 `lcSubmissionObserved` |
| `background/index.ts` 心跳 | 直接调 `leetcode.client()`、`runCapture`、`backfillLcTags`、`ensureCatalog`、`backfillRun` |
| `public/content/lc-watch.js`、`manifest.json` | 常驻 `leetcode.com` host 权限和 content script |
| `background/router.ts` | `lcSubmissionObserved` 只信 `leetcode.com` |

**B. 核心逻辑按 LeetCode 的形状写的，该改成通用**

| 地方 | 现状 |
|---|---|
| `domain/types.ts` | `ProblemMeta`（`problemId` 必填、`slug`、`difficulty`、`companies`、`firstAcceptedAt`、`solutions`）；`SubmissionRecord`；`Journey.domain: "leetcode"`；`Coverage` 带 LeetCode 账号和采集游标 |
| outbox op | `seedCards` / `void` / `recap` / `recapImport` 必带 `problemId`、`slug`；`companies` op 是 LeetCode 标签 |
| `domain/paths.ts`、`cardIdOf.ts` | `cardIdFor(problemId, slug)` → `lc-0022-slug`；`problemDir`、`metaPath(problemId, slug)` |
| `domain/metaCodec.ts` | 读 meta v1–v3 的 LeetCode 旧格式 |
| 编辑器 / 草稿 / 题解缓存 | kv `draft:<problemId>`、`recap:<problemId>`、`editing{problemId}`；消息 `openEditor` / `saveDraft` / `saveRecap` / `discardDraft {problemId}` |
| `store/db.ts` | `submissions` store 纯 LeetCode；`library` 条目带 `problemId` / `slug` / `difficulty` / `companies` / `lastAcceptedAt` |
| 难度 | 写死的枚举、筛选维度 `difficulties`、`DIFFICULTY_ORDER`、只读属性 `@difficulty` |
| 公司 / 题型 | 特判的属性组（`attrs.ts`、`attrDraft.ts`、`metaCodec.ts` 的前缀） |
| `practice/candidates.ts` | `DEFAULT_REVIEW_PLATFORMS = ["leetcode"]`；有 `problemId` 就当 LeetCode |
| `practice/searchProblems.ts` | 按题号精确 / 前缀搜 |
| `practice/classify.ts`、`round.ts`、`planToday.ts` | 按 `accepted`、`lastAcceptedAt`、题号排序 |
| `library/lists.ts`、`library/index.ts` | 清单按题号认；`orphanCards` 只认 `lc-<num>-<slug>` |
| `content/importRecaps.ts` | 导入按文件名 / 第一行的题号认 |

**C. 界面和文案**

- `panel/view.ts`：视图带 `problemId` / `slug` / `difficulty`；标题拼成 `${problemId}. ${title}`；`PROBLEM_URL` 写死 leetcode.com；Easy / Medium / Hard 写死；设置里单独一组 LeetCode（开关、账号、回溯）。
- `panel/share.ts`：分享卡写死「LeetCode」、LeetCode 用户名、难度。
- `i18n`：「题」「搜题」「题号」、`lc.*`、`empty.signedOut`、`bg.bf.pause429`、导入 / 清单的 prompt 以 LeetCode 为例。
- `_locales/*/messages.json`：扩展描述「Turns each LeetCode AC into a finished review」。

**D. 只属于 LeetCode、放着没问题的**：`store/migrateV4.ts`、`background/cnLeftovers.ts`（一次性本机迁移，留到子项目 1 一起收）。

### 3.3 仓库里的杂物

- Python 退休已经合入（`83545f4`），但本地留着 `lc_review/` 的缓存残留和一个没人跑的 pytest。
- 5 个本地分支、4 个远端分支、1 个 worktree 已经过期。
- 少量死代码；跑完的一次性脚本（`migrate-to-cards`、几份测量脚本）。

## 4. 做法：逐步替换

考虑过三种：

| | 做法 | 好处 | 代价 |
|---|---|---|---|
| **A（选定）** | **逐步替换**：先把适配器接口一次定全，再一个模块一个模块把 LeetCode 代码挪进去 | 每一步测试都绿、扩展都能用，随时能停；数据一小步一小步迁 | 中间有一段新旧并存 |
| B | 另起新核心：新写 `core/`，把 LeetCode 移植成适配器，最后一次切 | 结构最干净 | 切换那一步风险大；本地 IndexedDB 和仓库数据要一次迁完 |
| C | 动态插件：适配器自带权限、content script、设置页，运行时注册 | 最灵活 | 只有 LeetCode 一个真平台，过度设计 |

选 A 的理由：数据已经在真用（600 多张卡、在途的回溯），`problemId → cardId` 那次重构也是这么一步步换的，没出事。

每一步的硬要求：
- `npm run typecheck`、`npm test` 全绿，`node scripts/build.mjs` 能构建进 `dist`。
- 扩展在 Chrome 里照常能用：今天、笔记、设置、采集、同步。
- 不让 LeetCode / GitHub 的请求变多（§9）。

## 5. 目标架构

```
src/
  core/          卡片、属性、复习排期、今天列表、清单、搜索 —— 只认 cardId，不认识任何平台
  sync/          outbox、git（基本不变）
  store/         IndexedDB：通用的 store + 每个适配器自己命名空间下的 kv
  platforms/
    types.ts     适配器接口（§5.1）
    registry.ts  注册表：leetcode · web · note
    leetcode/    采集 AC、历史回溯、题库、标签回填、当前页识别、lc-watch 内容脚本
    web/         内置：认任意网址；没有完成信号
    note/        内置：自己的笔记；没有完成信号
  background/    只做调度：心跳 → 闸 → 逐个启用的来源跑一轮 → 写 outbox → 排今天
  panel/         界面，按 CardView 渲染；来源相关的显示问适配器
```

依赖方向：`panel` → `core`；`background` → `core` + `platforms` + `sync`；`platforms/*` → `core` 的类型 + 共用的闸；`core` 不依赖 `platforms` 和 `background`。

### 5.1 适配器接口

```ts
interface PlatformAdapter {
  platform: string;                         // "leetcode" | "web" | "note"
  displayName: string;                      // 默认显示名（用户可在设置里改，journey.json 的 platformNames）

  // 认链接、给 cardId —— 纯函数，不发请求
  match(url: string): SourceRef | null;
  cardIdFor(ref: SourceRef, ctx: LocalCtx): CardId | null;

  // 当前标签页 → 这一页的来源（侧栏「笔记」显示哪张卡）
  detectTab?(tab: { url: string; title: string }): SourceRef | null;

  // 完成信号：没有就走「保存 = 完成、到期不改自动升级」
  completion?: CompletionSource;

  // 后台活：每件活声明自己一轮最多发几个请求，统一由闸排（§6）
  jobs?: AdapterJob[];                      // 例：LeetCode 的 capture / backfill / tags / catalog

  // 属性：这个来源会自动填哪些（LeetCode：题名、难度、公司、题型）
  enrich?: AttrEnricher;

  // 搜索可加入今天的条目（LeetCode：本机题库清单；web / note：不提供）
  search?(q: string, ctx: LocalCtx): SearchHit[];

  // 需要的权限和内容脚本：启用这个来源时才申请（§7）
  permissions?: { hosts: string[]; contentScripts?: ContentScriptSpec[] };

  // 设置页「来源」区里这个来源自己的那几行（账号、回溯…）
  settings?: SettingRowSpec[];
}
```

LeetCode 实现全部；`web` / `note` 只有 `match`、`cardIdFor`、`detectTab`。

## 6. 后台管线

现在：一个大 `tickBody` 依次做 LeetCode 采集、标签回填、题库、回溯、轮次、计划、推 outbox，LeetCode 的闸条件（`tickRules`）写在核心里。

改成：

```
触发（定时心跳 / 面板 / 内容脚本 / 重试）
  → tickGate：单飞 + 按来源的最小间隔（URGENT 由适配器声明，如 LeetCode 的「刚交题」）
  → 逐个启用的来源：
        按优先级跑它的 jobs（完成信号 > 题库 > 标签 > 回溯）
        每件 job 报自己这一轮发了几个请求；一个来源一轮的请求预算用完就停
        失败 → 这个来源按退避暂停，不影响别的来源和核心
  → 核心：自动升级（普通内容）→ 轮次 → 排今天的计划
  → sync：推 outbox
  → 通知面板（只通知，不再触发 tick —— 防 12-02 那种自激环）
```

要点：
- 「两件 LeetCode 活不在同一轮打」「登出了不补」这些规则从 `tickRules.ts` 挪进 LeetCode 适配器自己的 job 调度里。核心只认通用的「预算 + 退避」。
- 只在定时心跳里做的后台活（回溯、标签），由 job 声明 `alarmOnly`。
- 采集结果统一成核心认的「完成事件 + 卡片种子」，不再把 `SubmissionRecord` 传进核心。LeetCode 的提交记录留在适配器自己的存储里。

## 7. 数据模型与迁移

- **meta**：`ProblemMeta` → `CardMeta`：`cardId`、`title`、`source { platform, url, externalId? }`、`attrs`（难度、公司、题型都在这里，和自建属性一样）、`tags`、`createdAt` / `updatedAt`、`review`、`firstCompletedAt` / `lastCompletedAt`。LeetCode 独有的（`problemId`、`slug`、`solutions`）放进 `source` 或适配器自己的块。仓库里是否要 meta v5、怎么兼容 v4，子项目 1 定。
- **IndexedDB**：`submissions` 改成 LeetCode 适配器自己的 store；`library` 条目去掉 LeetCode 字段。
- **kv**：编辑器 / 草稿 / 题解缓存按 `cardId`；LeetCode 的键收到 `lc:` 前缀下。
- **一次迁移收尾**：`migrateV4`、`cnLeftovers`、meta v1–v3 的读取兼容，在子项目 1 的迁移里一起收掉。
- **在途的回溯原样带过去**：`historyBackfill` 的 target / offset / archived / oldestSeen / 退避状态，改键名时逐字段搬，不能从头翻、不能当成已补完。

## 8. 界面

- 文案不再写「题」：今天列表、搜索（「搜卡片」，LeetCode 题号搜索是 LeetCode 适配器的搜索结果）、空状态、导入。
- 设置里 LeetCode 那组变成通用的**来源**区：每个来源一行（开关、显示名），展开是适配器自己的设置行（LeetCode：账号、回溯）。
- 标题不再拼 `题号. 题名`：LeetCode 卡的标题由适配器给。
- 难度和别的属性一样显示、筛选、编辑。
- 分享卡按来源显示，不写死 LeetCode。
- `manifest.json`：`leetcode.com` 改成 `optional_host_permissions`，打开 LeetCode 来源时才申请，内容脚本用 `chrome.scripting.registerContentScripts` 动态注册。已经装好的用户升级时不能丢权限（子项目 3 定怎么平滑过渡）。
- 设计稿先改，代码照稿子做（和以前一样）。

## 9. 约束

- **不撞限流**（记忆 never-risk-rate-limits）：重构不能让请求变多；所有 LeetCode / GitHub 请求过闸；审查专看请求频率。我自己不去请求 LeetCode。
- **Chrome 加载路径不动**：`~/Desktop/code/kerno-ext/dist` 是 Chrome 加载的真目录，改了会换扩展 ID、丢本机数据（记忆 chrome-loads-kerno-from-fixed-path）。改名不碰它。
- **直接构建进 `dist`**（记忆 build-straight-into-dist）。
- **`Problems/` 留着**（记忆 keep-problems-dir）。
- **内容照写**：题名英文、题型用 LeetCode 标签，不用 leetcode.cn；双语只管界面（记忆 content-as-written-i18n-ui-only）。

## 10. 子项目

| # | 子项目 | 内容 | 依赖 | spec |
|---|---|---|---|---|
| 0 | 清理 | 清 Python 退休的残留；删过期分支 / worktree；删死代码和跑完的一次性脚本；打开 `noUnusedLocals` | — | `2026-12-03-kerno-cleanup-design.md` |
| 1 | 核心通用化 | `CardMeta`；编辑器 / 草稿 / 消息 / 存储全按 `cardId`；难度、公司、题型变普通属性；IndexedDB / kv 迁移；收掉旧兼容 | 0 | 已完成 · `2026-12-03-kerno-core-generic-design.md` |
| 2 | 适配器 + 后台管线 | 接口定全（§5.1）；LeetCode 能力全部挪进 `platforms/leetcode/`；心跳按 §6 改；加 `web` / `note` 适配器 | 1 | 已完成 · `2026-12-03-kerno-adapters-pipeline-design.md`（与原设计的出入记在该 spec 各节开头；留给 3：搜索接 `adapter.search`、todayAc / dailyList 改读事件、非题目页的 leetcode.com 链接归谁、核心里残留的 `problemId`） |
| 3 | 界面通用化 | §8：文案、来源区、分享卡、按需权限 | 1、2 | 已完成（8926e50..HEAD）· `2026-12-03-kerno-generic-ui-design.md`（照设计稿做；稿子没画的来源区、按需权限不做，见该 spec §7；与实现的出入见该 spec 末节） |
| 4 | 改名 kerno | 本地目录 `~/Desktop/code/kerno`、GitHub 代码仓库、设计稿 `kerno-ui.html`、README、扩展描述 | 0–3 | 仓库内的部分已完成（设计稿、README、扩展描述、残留旧名）；本地目录、GitHub 仓库另定 |

1、2 是重活；3 跟着 1、2；4 最后做，先改路径会让在途的分支和 worktree 一起乱。每个子项目开工前写自己的 spec，有和这份不一致的地方回来改这份。

## 11. 不做

- 不做动态插件市场（§4 的 C）。
- 不新接别的刷题平台：deep-ml 等以后用适配器接，这一轮只把 LeetCode、web、note 三个做好。
- 不摘网页正文、不调 AI（沿用上一阶段）。
- iOS app 不在这一轮：它停在最后一版 `app/content.json`，改读数据仓库另议。
