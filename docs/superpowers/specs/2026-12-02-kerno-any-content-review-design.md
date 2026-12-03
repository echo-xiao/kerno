# Kerno 阶段 5：任何内容都能复习 —— 设计

日期：2026-12-02 · 状态：已定，待实现 · 从 `2026-12-02-kerno-cards-and-onboarding-design.md`（下称**旧 spec**）拆出：旧 spec 讲阶段 1 / 3（仓库格式、引导、迁移，已做完），这份只讲阶段 5 · 界面稿：`docs/design/leet-jounry-ui.html`（02「笔记」、03「设置」）

## 1. 目标

LeetCode 题、其他刷题平台（deep-ml）、任意网页、自己写的笔记，都是同一种卡片，都能进「新 / 旧」、按时间复习。LeetCode 只是其中一个**来源**：它多一个完成信号（AC），由一个适配器提供。

做完以后：
- 插件以 `cardId` 为键，不再只认 `lc-` 文件夹。
- 普通内容（note / web）按 §6 的规则复习：保存 card.md = 完成，到期不改自动往前走。
- Python 流水线退休，只剩插件一套。

前提（记忆 never-risk-rate-limits）：**不新增任何不带闸的 LeetCode / GitHub 请求路径**。每一步都要说清它多发了几个请求、为什么不会被限流。

## 2. 步骤和顺序

1. **平台适配器 + cardId 重构（§3、§4）**：把 LeetCode 更新抽成第一个适配器，插件内部从 `problemId` 换成 `cardId` 为键。没做之前非 `lc-` 文件夹一律跳过 —— 这是最大的阻塞。`lc-watch.js` 防抖**不做**（2026-12-02 查过）：一次提交报两声，第一声时判题常常还没出结果（不归档），第二声才采得到 AC；防抖会吞掉第二声。重叠的两轮 `tickGate` 已并成一轮，不重叠时多的一轮只是 `userStatus` + 1 页列表。
2. **meta v4（§7）**：`groups` / `tags` 分开、`scopeRows`；迁移脚本 v3 → v4。
3. **筛选与排期按 cardId**：`candidates.ts` / 今日队列认非 LeetCode 卡片；来源属性由 `kind` / `source.platform` 推出。
4. **完成按来源的信号算（§6）**：有完成信号的平台只认信号（LeetCode = AC），在它们的卡片上改 card.md 只动 `updatedAt`、不算完成；普通内容（note / web）保存 card.md 就算完成一次。第一次完成 = 进复习（新 → 旧），之后到期后再更新 = 复习一次；普通内容到期不改就自动升一级（§6）。进不进复习按来源选择页的勾选，单张例外 `meta.review: false`。不另设「看完了」按钮，也不单独做复习界面。
5. **清单解析通用化**：`lists/*.md` 按链接解析（LeetCode / 已知平台 / 任意网址 / `[[cardId]]`），「做过」按 `source.url` / `cardId` 判。
6. **界面落地**（照设计稿）：设置页的来源 / 属性卡 / 标签卡 / 编辑属性 / 卡内拖动 / 学习计划 / 行名说明 / 同步卡（§9）；「今天」「笔记」··· 里的「属性」单选显示（§6）、「跳过」，「笔记」··· 去掉「复制」。
7. **Python 退休（原阶段 4，2026-12-02 用户定并进来）**：删 `lc_review/` 抓取与 Notion 同步、launchd 任务；iOS app 停在最后一版 `app/content.json`，改读数据仓库另议（旧 spec §11）。

1–3 是硬前提；4–5 让非 LeetCode 内容真正进入新 / 旧；6 是界面；7 收尾。

**进度（2026-12-03）**：1–6 完成（设置页重排、来源选择、难度筛选、行名说明、属性显示位、跳过、去掉复制）；7 已在 `feat/python-retirement` 完成。和设计的出入：
- 「复习哪些来源」存本机 kv（同练习内容），不存 `journey.json`。
- 自动升级从**真正排进今天那一天**起排下一次，不是从 `dueAt`（被每日上限挡过几天时，从 `dueAt` 起排会一出来就又过期）。
- 属性显示位的选择存本机 kv，不存 `journey.json`（两台电脑可能不一样）。
- 编辑属性页、卡内拖动、`scopeRows`：2026-12-03 做完，见 `2026-12-03-kerno-attr-editor-design.md`。
- 题型不回填、新题也不自动填（2026-12-03 用户定）：题型是自己定的中文分类，要就在 设置 › 属性 › 编辑 里手动加。

每一步单独写 plan、单独实现、单独提交；测试全过再走下一步。

## 3. 平台适配器

LeetCode 现在的更新（`capture/` 拉 AC → `background/pipeline.ts` 变成完成事件 → 排期、写 meta、攒 commit）就是第一个适配器，只是写死了。抽成接口，后半段所有平台共用。

```ts
interface PlatformAdapter {
  platform: string;                       // "leetcode" | "deepml" | "note" | "web"（= source.platform，§5 表）
  match(url: string): SourceRef | null;   // 链接 → { platform, externalId, url }
  cardIdFor(ref: SourceRef): string;      // → 文件夹名，如 lc-0022-generate-parentheses
  // 有完成信号的平台才实现；没有的（笔记 / 网页）走 §6「到期就自动往前走」
  pollCompletions?(since: UnixSeconds, gate: RequestGate): Promise<Completion[]>;
  // 第一次建卡的 meta 种子（标题、难度、groups）。只用手上已有的数据，不为它另发请求
  seedMeta?(ref: SourceRef): Partial<CardMeta>;
}
interface Completion {
  cardId: string;
  occurredAt: UnixSeconds;
  externalId: string;                     // LeetCode 的 submissionId，去重用
}
```

- **核心统一做**：按 `externalId` 去重 → `creditCompletion` 抵扣计划、算阶梯（键换成 `cardId`）→ 更新 `meta.json`（没卡片就用 `seedMeta` 建）→ 进 outbox，攒一个 commit。
- **闸只在核心**（记忆 never-risk-rate-limits）：`RequestGate` 由核心（`background/tickGate.ts`）传进去，适配器只能借它发请求。每次最多一页、请求间隔、失败退避、和补公司标签同一轮互斥，全部原样保留。
- **依赖方向**：`platforms/*` 只 import `domain/`，不碰 `background/`、`store/` —— 适配器不能自己写库、发 commit、绕闸。
- **笔记的完成信号**：同步时已经拿到 tree，拿 `card.md` 的 blob sha 和 `meta.cardSha`（上次计过的那一版）比，不同就把 `updatedAt` 往前推，同时写 `cardSha` = 新 sha。App、Obsidian、手动 push 改的都算，不为检测多发请求。这就是内置的 note 适配器。
  - 比的是**仓库里的** `meta.cardSha`，不是本地缓存：两台电脑都发现同一次外部修改时，先推上去的那台写了 `cardSha`，后一台重放 outbox 时发现已经一样，就丢掉自己这次推进，不会重复计。Kerno 自己保存 card.md 时，`cardSha` 在同一个 commit 里写好。
  - 外部修改的时间取**这次同步发现它的时间**（不为拿 commit 时间另发请求），是近似值。为了不把「到期前改的」误算成复习：如果**上一次同步**时还没到期（`lastSyncedAt < dueAt`），就分不清改在到期前还是到期后，按到期前算，只推 `updatedAt`、不升级。
  - 推进后的 `updatedAt` / `cardSha`（以及按 §6 算出的 `stage`）写回 `meta.json`，攒进下一个 outbox commit，不单独提交。
- **事件迁移**：`CompletionEvent` 的 `problemId` / `slug` / `submissionId` 换成 `cardId` + `externalId`，旧事件读的时候换算一次。

目录：

```
kerno-ext/src/platforms/
  types.ts        接口
  registry.ts     match(url) 依次试，最后兜底 web；来源选择页、同步卡都读它
  leetcode/       ← 现在的 capture/ 整个挪进来（client / cursor / backfill / catalog）+ index.ts 包成适配器
  deepml/         以后
  note.ts         只有 match / cardIdFor；完成靠 sha
  web.ts          兜底：任意网址
```

**重构顺序（每步单独提交、测试全过再走下一步）**
1. **只搬家，不改行为**：`capture/` → `platforms/leetcode/`，`pipeline.ts` 经 registry 调用，键仍是 `problemId`。先补一条测试锁住请求频率（同样的心跳，重构前后发出的 LeetCode 请求数一样），过了才动代码。
   **已完成（2026-12-02，plan `2026-12-02-kerno-platform-adapter-extract.md`，分支 `feat/platform-adapter`）**：`capture/` → `platforms/leetcode/`；`runCapture` 的 LeetCode 部分拆成 `platforms/leetcode/collect.ts`（`listNewSubmissions`、`resolveItem`）；`PlatformAdapter` 目前只有 `platform` / `match`，`cardIdFor` / `pollCompletions` / `seedMeta` 第 2 段换键时加。`background/backfill.ts`、`companies.ts`、`catalog.ts`、`leetcodeSwitch.ts` 要写本地库，按依赖方向留在 `background/`。请求序列由 `tests/platforms/requestLock.test.ts` 的快照锁着，依赖方向由 `tests/platforms/boundary.test.ts` 守着。
2. **换键**：`problemId` → `cardId`，事件迁移；`library/index.ts` 不再只认 `lc-`。
3. **加 note / web 适配器**：普通内容从这一步起真正进复习。

## 4. 插件身份重构（problemId → cardId）

- 所有以题为键的地方（排期、今日计划、轮次、草稿、outbox op、IndexedDB 的键）改用 `cardId: string`。`problemId` 留作 LeetCode 卡片的字段。
- 改法机械：先改 `domain/types.ts` 里的类型，让 `tsc` 报出每一处。
- 只在三处还需要从题号找卡片：采集（提交只带 slug / 题号）、LeetCode 页面上的「笔记」tab、清单（旧格式 `lists/` 里是题号链接）。用 LeetCode 适配器的 `cardIdFor` 解决（§3）。
- 只追加的旧记录（`reviews/`、`plans/daily/`、`activity/submissions/`）不改写，读的时候按 `problemId` 换算成 `cardId`。
- **已完成（2026-12-02，plan `2026-12-02-kerno-cardid-rekey.md`，commit 1bb251d）**：题库、同日推进、计划项、轮次、事件、outbox op、面板消息以 `cardId` 为键；IndexedDB v4 升级在本地一次换完（不发请求，换不出来的单条丢掉）。和设计的出入：事件只**加**了 `cardId`，`problemId` / `slug` / `submissionId` 留到第 4 步再改可选；编辑器 / 草稿 / 题解缓存仍按题号（「本题」页目前只有 LeetCode）；推到仓库的轮次文件里旧的数字 `done` 在合并时按单子换回 cardId。

## 5. 来源、链接与 Chrome 上的显示

**一切皆卡片，来源不同而已。** LeetCode 题、其他刷题平台（如 deep-ml）、任意网页的心得、Spotify 等内容，都是同一种卡片。

**三样东西分开，各管各的：**

| | 作用 | 例子 | 能改吗 |
|---|---|---|---|
| `cardId` | 身份；链接用它 | `lc-0022-generate-parentheses` | 建好不改 |
| `title` | 给人看 | 22. 括号生成 | 随便改 |
| 标签 | 分类、筛选 | `#lc` `#回溯` `#面试/字节` | 随便加删 |

- 不用标签当身份（`#lc/22.xx题解/解法1` 这种）：标签一改，链接就断；一题一个标签，500 题就是 500 个标签，标签列表失去意义。标签只放多张卡片共用的分类。
- **一道题一张卡片**：题面 + 题解在 `card.md`，解法一 / 解法二是这张卡片里的文件。卡片是复习单位，拆成三张就要复习三次。想单独复习的内容（如回溯模板）写成笔记卡片，链接过去。

**链接**
- 正文里写 `[[<cardId>]]` 跳到另一张卡片；显示时用对方的 `title`。
- 被链接的一方能看到「谁提到了我」（反向链接）。反向链接由插件 / App 读 `card.md` 时算出，不另存文件，不多发请求（`card.md` 已随卡片读取时一并解析；批量场景只解析已拉到本地的）。
- 链接目标不存在：显示成灰色，点了可以「新建这张卡片」。

**来源与自动标题**
- `meta.json` 加 `source: { url, platform }`。`platform` 就是适配器名（§3），全文统一用下表的键：

  | `source.platform` | 是什么 | 插件新建时的 `cardId` | 卡片上的来源标签 | 来源选择页的一项 |
  |---|---|---|---|---|
  | `leetcode` | LeetCode | `lc-<四位>-<slug>` | LeetCode | LeetCode |
  | `deepml` | deep-ml | `deepml-<四位>-<slug>` | deep-ml | deep-ml |
  | `web` | 不认识的网页 | `n-<YYYYMMDD>-<HHmm>-<标题>` | 域名（如 arxiv.org） | 网页（所有域名合成一项） |
  | `note` | 没有网址的纯笔记 | `n-<YYYYMMDD>-<HHmm>-<标题>` | 不显示 | 笔记 |

  旧 meta 没有 `source` 时：`kind: leetcode` → `leetcode`，其余 → `note`。`kind` 只为兼容保留，来源一律看 `source.platform`。
- **网址查重先归一化**：认识的平台由适配器 `match` 得出编号，按 `cardId` 比（`/problems/x/description/`、leetcode.cn / .com 都算同一题）；`web` 去掉 `#…`、`utm_*` 等追踪参数、结尾 `/`，域名小写后再比。
- 认识的平台：插件在该平台页面上直接从页面得到题号和标题，生成 `cardId`（`<平台>-<编号>-<slug>`）、`title`（如「22. 括号生成」）和平台标签（`#lc`、`#deepml`）。**只读当前页面，不为生成标题发请求。**
- 不认识的网页：`cardId` 走笔记规则（`n-<YYYYMMDD>-<HHmm>-<标题>`），`title` 取网页标题，`source.url` 存原网址，不自动加标签。
- 同一网址再次写卡片：打开已有那张，不新建（按归一化后的 `source.url` 查，见上）。

**Chrome 上怎么显示（2026-12-02 用户定）**
- 「本题」tab 改名 **「笔记」**：显示当前网页对应的那张卡片。不分「题解 / 笔记」，内容就是内容。原来「题解」标签的位置显示**来源**：LeetCode / deep-ml…；其他网页显示域名（如 arxiv.org）；没有网页的纯笔记不显示。**来源只读、不可点**：由链接决定，手改了适配器就对不上这张卡；给自己写的笔记补上链接时，来源跟着链接自动变（2026-12-02 用户定）。
- 顶上是标题。**一条规则：默认填这个网页的标题，可以改。** LeetCode 页就是「题号. 题名」，其他网页就是网页标题；没有网页的纯笔记自己写。改了只改 `meta.title`，`cardId` 不变，链接不断。
- **点卡片 = 跳到它的链接**：标题、今天列表、`[[链接]]`、「被提到」里点任何一张卡片，有 `source.url` 的打开那个网页（侧边栏随之显示这张笔记）；没有链接的纯笔记在侧边栏里打开。
- **设置页「来源」行**（属性卡第一行，2026-12-02 从「内容」那张卡挪进来；同日界面上「平台」改叫**来源**——笔记、网页不算「平台」，但都说得上从哪来。代码里的 `platform` 字段、`PlatformAdapter` 不改名）：今天列表从哪些来源出题，**多选**（LeetCode / deep-ml / 笔记…），勾上 = 加入复习（§6）。选项按仓库里实际有的来源生成；**常显示**（2026-12-03 用户改：自建的内容总会有，原定「只有一个来源时整行不显示」作废）。存进 `journey.json`，两台电脑一致。
- **来源可以改名**：只改显示名，内部的平台键（上表的 `leetcode`、`deepml`、`web`、`note`）不变，所以 `cardId`、筛选、旧数据都不受影响。存在 `journey.json` 的 `platformNames: { "<平台键>": "显示名" }`，两台电脑一致。改了以后，卡片上的来源标签和设置页「来源」行一起变。入口：设置页「来源」行点开，每个来源一行，点名字就能改；清空即恢复默认名。
  - **改成同一个名字 = 显示上合并**：设置页「来源」行里同名的只出一个选项，选它就是同时选这几个来源；卡片标签也显示同一个名字。数据不动，改回不同名字就分开。不另做「合并来源」功能。
- 这一页还没有卡片：一句「这页还没有笔记」+「写一条」。
- 界面稿：`docs/design/leet-jounry-ui.html` 的 `#card-note`。

**代码挂在题解里，不单独成卡（2026-12-02 用户定）**
- kerno-data 里一切都是卡片（笔记）；不同的卡片只是属性（`kind`、`source.platform`、`review`…）和链接关系不同。
- LeetCode 卡片 = 这道题的题解：`card.md` 是正文，几份代码（AC / 超时，每份代表一种解法）留在卡片文件夹里，记在 `meta.json` 的 `solutions`。**代码不单独做成卡片**（1153 份会淹没今天列表和搜索）。
- 题解里**不自动列代码**（2026-12-02 用户定）。要提到哪份代码，自己插链接（见下）。`solutions[]` 每份仍可记 `method`，给链接候选做说明用。
- 卡片之间的关联**只靠自己写**：编辑时插 `[[链接]]`、加 `#标签`。不做「同方法」这类自动关联（2026-12-02 用户定）。
- **斜杠命令**（2026-12-02）：行首打 `/` 弹出菜单，接着打字筛选，回车执行：`/code` 代码块（可接语言，如 `/code py`）、`/link` 链接框、`/ul` `/ol` 列表、`/hl` 高亮。另外打 ````` 回车也变代码块。工具栏 `</>`：选中多行或在空行上点 → 代码块，选中一段字 → 行内代码。代码块存成 Markdown 围栏，渲染、读回已经支持。
- **插链接**：编辑器工具栏加「链接」按钮（⌘K），填「显示为」（别名）和「链接到」（搜相关卡片：按标题、`#标签`、正文搜，只搜本地已有的卡片、不发请求 / 这道题的代码 / 粘网址）。存成 Markdown：卡片 `[[cardId|别名]]`，这道题的代码 `[别名](solution_2.py)`（卡片内相对路径），网页 `[别名](https://…)`。别名空着就显示卡片标题 / 文件名 / 网址。也可以直接打 `[[`。代码文件改名 / 删除时插件同步改这些链接（旧 spec §5）。
- **保存节奏**：编辑 `card.md` 停手 3 秒或离开页面才提交；同一张卡的多次保存、连同 meta 的 `tags` / `updatedAt`，攒进同一个 outbox commit，不按次发请求。

## 6. 复习规则：按时间，不打分

- 和 LeetCode 卡片同一套排期：`schedule` 的 `lastCompletedAt` + `stage` → `dueAt`，间隔随 `stage` 拉长。
- **完成信号按来源分开**：有完成信号的平台（LeetCode = AC、deep-ml = 提交）**只认这个信号**；在这类卡片上改 `card.md` 只更新 `updatedAt`（排序用），不算复习。只有普通内容（`note` / `web`）以修改作为完成。
- **笔记的「完成时间」= 最后一次修改时间**：**到期后**（`now ≥ dueAt`）改了它（Chrome 或 App 保存 `card.md`）就算完成一次，往上走一级、从修改时间起排下一次。到期前的修改（改错字等）只更新 `updatedAt`，不升级。第一次完成（新 → 旧）不看到期。**不打分**，没有「忘了 / 模糊 / 记得」。
- **到期就自动往前走**（2026-12-02 用户定，只适用于普通内容）：到期那天它照常出现在「今天」；**当天真的排进了「今天」**（没被每日上限挡掉）、且到第二天还没改，就自动升一级，从 `dueAt` 起排下一次，不会越堆越多。被上限挡掉的不升级，顺延到下一天，按到期早的先排。来源没勾上（不进复习）的卡片不跑自动升级，`stage` 原地不动。期间到期后改了 `card.md` 就按上一条以修改时间为准。有完成信号的平台不自动走，照旧等 AC。
- 自动升级不写 `meta.json`：由 `meta.schedule` + `updatedAt` + 已有的 `plans/daily/` 记录（哪天排进过「今天」）在本地推算当前这一级和下一次到期，不发请求、不产生 commit。
  - **两台电脑结果一样的前提**：只认**已推到仓库**的 `plans/daily/<日期>.json`。本地生成、还没推上去的计划不算；同一天两台各生成过，以仓库里那份为准。
  - 下一次因别的原因写这份 meta 时，把推算结果**整份写实**（`stage` 连同 `lastCompletedAt` / `dueAt`），之后从新的 `schedule` 接着推，不会把已经升过的再算一遍。
- **加不加入复习 = 属性卡「来源」选择页里勾没勾**（2026-12-02 用户定，取代原来的 `review` 默认值和 `reviewDefaults`）：所有卡片都记排期；勾上的来源进「旧」，没勾的不进。默认勾 LeetCode，笔记 / 网页不勾。不另设开关。
- **单张例外**：卡片「···」里「跳过」（2026-12-02 由「不复习这张」改名；点了变「恢复复习」）→ `meta.review: false`，一直跳过，不是只跳今天。
- **「今天」和「笔记」的 ··· 里「属性」**（2026-12-02 用户定）：**单选，选那个位置显示哪个属性**，不能改值；改值只在 设置 › 属性 › 编辑。选项就是设置里属性卡那份列表、同一顺序（来源、公司、题型、难度、清单，加用户新增的属性；多个值并排显示，如「Google · Meta」，放不下就截断，悬停看全）。**不含标签**：属性大多固定、来自题目本身；标签是自己在正文里写的，卡片正文里已经有，放进显示位就重复了。「今天」= 每行原来显示难度的那一格（默认难度）；「笔记」= 卡片左上那个标签（默认来源）。选择存 `journey.json`，两台电脑一致。分享只管把今天那张图生成图片。
- 晚勾上的来源（比如半年后勾上「笔记」）会一次到期一大批（没勾时不自动升级，见上）：由「每日上限」挡住，按到期早的先排，挡掉的顺延不升级。
- 想重来：卡片上「重新开始」把 `stage` 归零（以后做，非必须）。

## 7. meta v4：属性和标签分开

取代上面「正文写短的，插件归组」和「筛选」两条。

**原则**：能从题目本身查到的是**属性**（来源、难度、公司、题型…，大多由平台填）；自己的看法是**标签**（`#易错`）。正文里只有标签；属性只在设置里改，正文里不写。卡片上只在「属性显示位」显示用户选的那一个属性（§6），只读。

| | 标签 | 属性 |
|---|---|---|
| 来源 | 正文 `#hashtag`（可分层 `#面试/字节`） | 平台自动填；用户在「设置 › 属性」里补 |
| 改哪 | 编辑正文（打 `#` 补全用过的标签） | 设置 › 属性 |
| 存哪 | 正文；`meta.tags` 是保存时算的缓存 | `meta.json` 的 `groups` |

```jsonc
// meta.json v4
"tags":   ["易错", "面试/字节"],                                 // 只来自正文，插件不往里塞
"groups": { "公司": ["Google", "Meta"], "题型": ["回溯"] },       // 一条笔记可有多个属性、每个多个值
"leetcode": { "problemId": 22, "difficulty": "Medium", ... }
// journey.json
"scopeRows": ["@platform", "公司", "题型", "@difficulty", "@lists"]   // 只管属性卡；标签单独一张卡，时间在「旧」卡
```

- **只读属性**：来源（由 `kind` / `source.platform` 推出）、难度（`leetcode.difficulty`，存原值 Easy/Medium/Hard，界面按语言显示）。不存进 `groups`，不能改值。
- **可改属性**：公司、题型、用户新建的。LeetCode 只在该键**不存在**时填一次；用户改过（哪怕改成 `[]`）就不再碰。
- **设置 › 属性**：新建 / 删除 / 排序 / 改名 / 隐藏属性；点进 `公司 › Meta` 看到它下面的笔记，可「＋ 添加笔记」（搜索）、每条 ×。删除 = 从 `scopeRows` 拿掉，笔记里的值不动。
- **写请求**：新建 / 排序 / 隐藏只写 `journey.json`。给笔记加减值、改名要改多份 `meta.json` —— 攒成**一个 commit**（Git Data API：tree 里带内容 + commit + 改 ref，约 4 个请求，与笔记数无关），离开页面或停手 3 秒提交。
- **复习范围**：从设置复习卡里拿出来单独一个框，行按 `scopeRows` 生成（原顶部「平台」行并进来，现叫「来源」，常显示——2026-12-03 用户定），底部「属性 编辑 ›」。抽屉 tab 用同一份列表，多了横向滚动。同一属性内取或，不同属性 / 标签之间取且。
- **迁移 v3 → v4**：`tags` 里的 `题型/…` `公司/…` 挪进 `groups`；旧范围设置换算一次。插件读旧格式，写一律 v4。
- **跟着改**：FORMAT.md / `firstReadme.ts` 里 `#公司/Meta` 的例子（正文标签不再表示属性）；`metaCodec.ts` 的 TECHNIQUE_PREFIX / COMPANY_PREFIX 与归组逻辑；`panel/view.ts` 写死的公司 / 题型两行。

## 8. 新 / 旧 / 清单通用化

**设置页（设计稿已改，`docs/design/leet-jounry-ui.html` 03 屏）**
- 「内容」三档：新 / 旧 / 新+旧（data-mode 仍是 new / review / learn）。
- 属性卡（新旧共用）：来源、公司、题型、难度、清单 + 重置 + 「属性 编辑 ›」；**标签单独一张卡**，紧跟在属性卡下面。「重置」清空两张卡。**筛选不分开，编辑分开**（2026-12-02 用户定）：属性和标签分两张卡，但一起筛（不同卡之间也取且）；「属性 编辑 ›」只管属性，标签不出现在那里，改标签就改正文。同一属性内取或，不同属性 / 标签之间取且。对「新」只按来源、难度、清单筛（其余要请求 LeetCode 才知道，有限流风险）。
- 旧卡：时间、每日上限、复习方式、间隔阶梯。新卡：学习计划（单选、带进度 `NeetCode 250 · 63/250`）、每日新增。量词一律「条」。
- 每张卡内部的行可以直接拖动排序（同卡内，顺序存 `journey.json`）。
- 编辑属性：每行 勾选框（显示在属性卡）+ 名字 + 值（带 × 的绿框；来源 / 清单不带 ×）+「选择 ›」进详情（改名、值 → 笔记可加可移除）。值的 × = 从所有笔记去掉该值，攒成一个 commit。
- 公司 / 题型只是默认属性，可改名 / 隐藏；`scopeRows` 默认值由平台决定（开 LeetCode 同步才默认勾上公司、题型）。

**清单通用化（`lists/*.md`）**
- 「题单」改叫**清单**，界面上两种用法分开：属性卡里的「清单」= 卡片属于哪些清单（只读属性，筛选用）；新卡里的「学习计划」= 从哪一份按顺序取新内容。两者取交集。
- 每行存一个链接，插件按链接认出是什么：

  ```markdown
  # 秋招冲刺

  | 内容 | 备注 |
  | --- | --- |
  | [22. 括号生成](https://leetcode.com/problems/generate-parentheses/) | |
  | [Attention 实现](https://www.deep-ml.com/problems/53) | |
  | [这篇论文](https://arxiv.org/abs/1706.03762) | 先读第 3 节 |
  | [[react-hooks]] | 已有的笔记 |
  ```
- 「做过」= 本地有卡片的 `source.url` 或 `cardId` 对得上；只查本地，不发请求。第一次完成就进复习。第一次完成**按来源的完成信号算**（§6）：LeetCode = 第一次 AC；note / web = 第一次保存 card.md。**不看 `updatedAt`**：在 LeetCode 卡上写笔记也会推进它，但不算完成。
- 旧格式（第一列是题号链接）就是 URL，原样能读，不迁移。
- 新建清单入口（kerno-feedback/FORMAT.md 和建题单 prompt）要跟着改成上面的格式。

## 9. 设置页：同步卡与行名说明

- **两件事分开**：「复习哪些来源」（属性卡 → 来源 选择 ›，勾选 = 进复习）和「从哪些平台拉完成记录」（GitHub 卡下面的同步卡，现在的 LeetCode 一组）。LeetCode 可以不复习但照样同步 AC。以后接 deep-ml 就在同步卡里多一组；只有实现了 `pollCompletions` 的适配器才出现在这里。
- 「回溯历史」改叫**回溯**。
- **开关**：24×14，钮 10px。关 = 灰底白钮；开 = `--accent-soft` 底 + `--accent-text` 墨绿钮（设计系统 §10 ⑮ 记为例外）。和别的选中态（间隔阶梯、勾选框）同一套浅底。
- **行名说明**：不放图标、不变光标；鼠标停在行名上（或键盘聚焦）才出，在这一行正下方居中，`--t-meta`（11px）灰字（`--ink-3`）、一行、白底无边、`--r2` 圆角。看名字就懂的行不加。现有 8 条：来源、属性、时间、复习方式、间隔阶梯、学习计划、LeetCode、回溯。
- 卡片 `.lists` 不再用 `overflow:hidden` 裁圆角（会把最后一行的说明裁掉），圆角交给首尾两行。
- 插件里还没跟：开关尺寸 / 配色已同步到 `panel.css`；行名说明要给 `SettingRow` 加一个 `tip` 字段，`panel/dom.ts` 渲染成 `data-tip`。

## 10. 把已有的笔记搬进来：模板 + 导入

> **2026-12-03 用户定：插件不做。** 搬笔记是用户自己的事：用设置页「复制 prompt」交给自己的 AI 转成卡片格式，再用现有的导入。下面留作格式说明。

- **目标**：用户在别处的笔记（Notion、flomo、Obsidian、备忘录…）都能变成卡片，放进自己的 GitHub 数据仓库。
- **模板就是卡片格式本身**：一张卡片 = 一个 `.md`。第一行 `# 标题`；正文里 `#标签`；要当题复习就用一行 `---` 分开题面和答案；第一行带题号（`# 347. …`）的自动认成 LeetCode 卡片（同 §5 / 本轮的「导入题解」），slug 从本地题库缓存按题号查，不发请求；查不到就先跳过、列在导入结果里，等下次同步题库后再导。导入后 `# 标题` 一行写进 `meta.title`，从正文去掉。`meta.json` 由插件生成，用户不用写。
- **给常见来源各一份「怎么导出 → 直接导入」说明**，能直接吃的格式不让用户手改：
  - Notion：导出 Markdown（一页一个 `.md`，标题即文件名）。
  - flomo：导出的 HTML，一条 memo 一张卡片，`#标签` 原样保留，时间作创建时间。
  - Obsidian / 普通 Markdown 文件夹：一个文件一张卡片，`[[链接]]` 按标题对上已导入的卡片。
- **导入规则沿用「导入题解」**：一次导入 = 一个 commit（文本内联进 tree，不按文件发请求）；已有的不覆盖；导入的笔记默认不复习（§6）；创建时间取原笔记时间，没有就用导入时间。
- 先做 Notion / 普通 Markdown（本轮的导入题解已经是它的 LeetCode 特例），flomo 其次。
- **另给一段 prompt**，格式不规整的笔记由用户拿去自己的 AI（ChatGPT / Claude…）转换，转出来的文件直接导入。Kerno 本身仍不调用 AI（D2 不变），用户不用给 key。prompt 放在设置页「导入」旁「复制 prompt」，也写进 README：

```text
把下面的笔记整理成 Kerno 卡片。规则：
1. 每张卡片单独输出为一个 Markdown 文件，文件之间用一行 ===== 分隔。
2. 第一行是「# 标题」。如果是 LeetCode 题，标题写成「# 题号. 题名」，例如「# 347. 前 K 个高频元素」。
3. 如果这张卡片是要复习的「题」，在题面和答案之间放一行单独的 ---；纯笔记不要加 ---。
4. 标签写在正文里，形如 #堆 #面试/字节，用 / 分层；不要为每道题造一个专属标签。
5. 不要改写我的原文和代码，只做拆分、加标题、加标签。代码块保持原样。
6. 原笔记有日期的，在正文最后一行写「创建于 YYYY-MM-DD」。

笔记：
<在这里粘贴>
```
- 导入时认 `=====` 分隔，一个粘贴 / 文件可以出多张卡片；「创建于」一行用作创建时间并从正文去掉。

以后单独设计：新建卡片输入框、`#` 补全、标签浏览、从 flomo 导入。

## 11. Python 退休

- 删 `lc_review/` 的抓取、Notion 同步、`scripts/` 里调它们的脚本和 launchd 定时任务（`sync_daily.sh` 等）。
- `app/content.json` 停在最后一版；iOS app 改读数据仓库另议（旧 spec §11）。
- `Problems/` 不再更新（旧 spec §8）。
- 删之前先确认插件已覆盖它的全部职责：抓 AC（插件采集）、公司 / 题型（插件补）、复盘（card.md）。Notion 不再同步。
