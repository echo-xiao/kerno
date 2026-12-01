# 2B-3 范围筛选设计

**日期**：2026-11-30
**上游规格**（本文件的每条约束都要能指回它们，冲突时它们赢）：

- `docs/2026-11-16-leet-jounry-architecture-spec.md` —— §5.1 练习模式、§7 复习范围与今日队列、
  §7.1 每日额度与重建、§8.1 规则快照与可重建性、§8.2 Markdown 题单、§11 LeetCode 采集约束、§13 状态
- `docs/2026-11-17-kerno-data-flow-and-contracts.md` —— §4.3 界面状态归谁翻译、§5.1 依赖方向、
  §5.2 `planToday(scope, mode, limits)`、§6.5 题单的容错、§6.6 schemaVersion 向前兼容
- `docs/2026-11-17-kerno-design-system.md` —— 四档字号、三档高度、行高/字重令牌、颜色只在两处主题赋值
- `docs/design/leet-jounry-ui.html` —— 03 屏（设置）与 `#scope-picker`。**像素级照它来**
- 前序：`2026-11-29-kerno-today-queue-design.md`（2B 总规格）、
  `2026-11-29-kerno-queue-ui-design.md`（2B-2）

---

## 一句话

把 `matchesScope` 那个恒真的函数变成真的：公司 / 标签 / 题单 / 时间四个维度能选、
能筛、能持久化、改了就按 §7.1 重建当天计划；顺带把题单读进来，
于是 2B-2 一行都没解禁的那三行设置（练习内容 / 每天新题 / 主线题单）在这一片解开。

2B-1 把 `Scope` 这个类型和 `matchesScope` 这个函数**先留了位置**（`candidates.ts` 里
现在还写着「2B-3 把真正的筛选填进 matchesScope」）。这一片填它。

## 先量再定：三个维度的数据可用性（2026-11-30 实测 414 道题）

| 维度 | 数据 | 结论 |
|---|---|---|
| 标签 | `meta.techniques` **414/414 有值**，16 个去重标签（数组双指针 66、二叉树 62、贪心 57…） | 现在就能筛 |
| 时间 | `meta.lastAcceptedAt` **414/414 有值** | 现在就能筛 |
| 公司 | `meta.companies` **0/414**，全是 `null` | 没有数据源 —— 见下 |
| 题单 | `kerno-data/lists/` 是**空目录** | 没有文件 —— 见下 |

这张表决定了这一片一半的设计：**两个维度能立刻见效，两个维度得先把数据弄出来**。
不先量就写，结果会是一个点开只有空列表的 picker，而「筛了没匹配」和「这一维根本没数据」
在界面上长得一样。

## 做什么 / 不做什么

| 做 | 不做（留给谁） |
|---|---|
| `matchesScope` 真的筛：同组 OR、不同组与时间 AND、未选 = 不限（§7） | 轮次方式改范围的「下轮生效 / 现在重建本轮」（§5.2，轮次整片未做） |
| 面板内搜索多选页（稿子 `#scope-picker`）：搜索、已选置顶、列表自身滚动、完成才提交 | 回写题单的进度列（§8.2 允许，但那是写路径，独立一片） |
| 已选项**全部渲染**，一行放不下横向滚动，**不折叠 `+N`**（§7） | 「把当前筛选结果存成题单」 |
| 读 `lists/*.md`：§8.2 的解析器 + §6.5 的五条容错 | 公司标签的**全库回填**（414 个请求，见「公司怎么来」） |
| 解禁练习内容 / 每天新题 / 主线题单三行，`+` 新题那一组第一次有真数据 | 分享图、打卡（§12） |
| 改范围 / 改模式 / 改主线题单 → `rebuild` → 新 revision（§7.1） | 跨午夜的 `origin` 项（2B-1、2B-2 都欠着的同一条） |
| 范围快照写进计划版本（§8.1） | |
| 采集到新题时顺手问一次公司标签 | |
| 底部「匹配 N 题」真数字 | |

---

## 四条产品决定（2026-11-30 用户定）

1. **公司维度留着，数据靠采集时顺手抓** —— 不删这一维，也不假装它有数据。
2. **题单读 + 筛 + 解禁三行** —— 题单文件由用户自己建，扩展这一片只读不写。
3. **时间 = 最近 N 天内 AC 过的题**（筛 `lastAcceptedAt`），语义是「只复习我最近做过的」。
4. **「匹配 N 题」= 范围内的全部入库题数** —— 「这些条件圈出了多大一片题」。
   筛错条件时这个数最能报警（16 个标签里选了两个 → 匹配 128 题）。

---

## 硬约束（逐条来自规格）

### 筛选的组合律（§7）

> 公司、标签、题单为集合；**同组取 OR，不同组与时间条件取 AND**。未选择的维度表示不限。
> **筛选只改变当前计划候选集，不改变范围外题目的到期日期。**

第二句是一条禁令：这一片**不得**因为筛掉了一道题就去动它的 `dueAt`、`stage` 或
`schedule.state`。范围是取景框，不是编辑器。

**空值不是通配符。** 选了标签时 `techniques === null` 的题**不匹配**；选了公司时
`companies === null` 的题**不匹配**；选了时间时 `lastAcceptedAt === null` 的题**不匹配**。
理由：把「这道题没有标签」算成「它满足任何标签」，筛出来的队列里会混进一批
用户明确排除掉的题，而他看不出为什么。宁可少，不可混。

### 已选项不许折叠成计数（§7）

> 已选项**全部渲染**，一行放不下时这一行横向滚动，不折叠成 `+N` 计数 ——
> 被折进计数里的恰好是「我这次筛了什么」，而筛错范围会让一整天的队列都是错的。

### picker 的列表可以自己滚（§7）

> 点"选择"进入面板内的搜索多选页；已选置顶，**列表自身滚动**。点完成才提交；
> 返回或 Esc 放弃草稿；其他维度与时间不变。

这和 §7 对今日队列「不开内部滚动窗口」的禁令**不冲突**：picker 是一个盖住整个
`.pbody` 的 dialog，同一时刻屏幕上只有它一个滚动容器，不会出现双滚动条。
这一条要写在代码注释里 —— 否则下一个人照「面板不许套滚动容器」把它改掉。

### 改范围等于改设置，走重建那条路（§7、§7.1）

> 当天切设置**只重建未完成部分**，完成历史保留。

> 已保留的未完成推荐也占剩余名额：新补入数量不得超过"剩余额度减已保留项数"。
> 例如上限 20、已复习 5 题，**换标签后**最多保留或安排 15 道未完成题，不能再补 20 道。

§7.1 这个例子说的正是换标签。`src/practice/rebuild.ts` 在 2B-1 写好并测过，
2B-2 把「改上限」接上了它，这一片把「改范围 / 改模式 / 改主线题单」也接上同一条路。
**不新写一套重建逻辑。**

一个边界要明说：换了范围之后，**已保留的未完成项可能已经不在新范围内了**。
§7.1 只说「保留或安排」受额度约束，没说保留项必须在新范围内。本片的决定是
**保留项不因范围变化被移出**（只有额度不够时才从队尾移出），理由是 §7 的
「筛选只改变当前计划候选集」—— 候选集是用来**补**人的，不是用来**裁**已经排进去的。
从用户视角：换个标签就把今天已经排好、可能已经点开过的题抽走，是界面在跟他抢。

### 范围快照必须进计划版本（§8.1）

> 每日额度、**范围**、顺序和时区等当时的设置快照保存在对应计划版本中；
> 历史完成事件关联的计划版本不得只剩一个已被覆盖的当前文件。

所以 `PlanVersion.settings` 要长出 `scope` 和 `mainListId`。**`schemaVersion` 保持 1**：
这是纯新增字段，旧快照缺它按「不限 / 没有主线题单」读 —— §6.6 的「仓库版本更旧 →
读得懂，按迁移规则升级」。仓库里已经有 `plan-2026-11-29` 的 1.json 和 2.json，
它们**不许被改写**（§8.1「旧文件不覆盖」）。

### 题单是用户的 Markdown（§8.2、数据流 §6.5）

| 规则 | 出处 |
|---|---|
| 题号与行顺序是题单成员和顺序的权威输入；允许用户只写题号 | §8.2 |
| 只有「题号」列必需，其余列缺了当没有；额外列原样保留 | §6.5 |
| 同一题号重复行按**首次出现**排序并提示 | §8.2 |
| 读不懂的行标「第 N 行读不懂」，**不整份作废** | §6.5 |
| 文件错误只隔离该题单，保留上次有效版本并显示错误 | §8.2 |
| 题单按**文件路径**稳定识别 | §8.2 |
| **不抓取表格里的任意远程 URL，不执行 Markdown HTML、脚本或命令** | §8.2 |
| 右侧进度列可能过时，读取时以题目元数据与事件为准 | §8.2 |

最后一条的直接后果：解析器**只取题号列**，其余列一个都不信。

### 新题只从主线题单按顺序取（§5.1）

> 从一个主线题单按顺序取尚未做过的题。

`planToday` 已经是这么写的（`mainList` 参数 + `known.has(problemId)` 跳过已入库的题），
2B-1 测过。这一片只是**第一次给它非空的 `mainList`**。

---

## 公司怎么来：先探针，再决定

§11 的做法是这个项目的习惯：**先实机测，再写进规格**（spike 1 查出了 limit 被硬卡 20、
`questionFrontendId` ≠ `questionId` 这些只有实测才知道的事）。公司标签同样办：

**第 0 步（必须先做，拿不到结果不写采集代码）**：照 `harness/measure-meta-read.mjs`
的样子写一个 `harness/probe-company-tags.mjs`，在扩展的 Service Worker 控制台里跑，
只读、不写仓库，用**当前这个非会员账号**对同一个 `titleSlug` 问三种形状：

```
question(titleSlug:) { companyTags { name slug } }
question(titleSlug:) { companyTagStats }
question(titleSlug:) { ... }   ← 整个 question 对象里还有什么和公司有关的字段
```

要记下来的是：字段**在不在** schema 里（不在 → GraphQL 直接报错，和「在但返回 null」
是两件事）、非会员拿到的是 `null` / `[]` / 还是 403、以及一次请求多少毫秒。

**三种结果对应三种做法**（spec 不猜，按实测分支）：

| 探针结果 | 这一片做什么 |
|---|---|
| 字段存在、非会员返回数据 | 采集时抓，公司维度真的能用 |
| 字段存在、非会员返回 `null` 或空 | 采集时照样问（会员用户能拿到），本账号的公司维度**数据驱动禁用**，note 写「LeetCode 公司标签需要会员」 |
| 字段不在 schema 里 / 请求被拒 | **不写采集代码**。公司行保持禁用，note 写实测到的理由，这一维等别的数据源 |

**三值语义**（无论哪个分支都要有，不能让「没问过」和「问了没有」挤在同一个 `null` 里）：

```
companies: null        没问过，或者问不到（会员墙 / 字段不存在）
companies: []          问过了，LeetCode 说这道题没有公司标签
companies: ["Amazon"]  真数据
```

**抓取时机：只在采集到一道题的新 AC 且该题 `companies === null` 时问它一次。**
不做全库回填 —— 414 道题就是 414 个 LeetCode 请求，而 §11 已经把这类接口定性为
「需要实机验证和维护的外部依赖」。历史 414 道题的 `companies` 维持 `null`，
这件事要写在验收里，不能让人以为公司维度「做完了只是没数据」。

---

## 数据契约

### `Scope`（改 `src/practice/candidates.ts`）

```ts
export type ScopeTime =
  | { kind: "all" }
  /** 最近 N 天内 AC 过。按**当地日历日**算，不用毫秒差（§5.2 的夏令时禁令） */
  | { kind: "recentDays"; days: number };

export interface Scope {
  companies: string[];
  techniques: string[];
  /** listId = 仓库里的文件路径，§8.2「题单按文件路径稳定识别」 */
  lists: string[];
  time: ScopeTime;
}

export const ANY_SCOPE: Scope = { companies: [], techniques: [], lists: [], time: { kind: "all" } };
```

`time` 从 2B-1 的 `"all"` 字面量变成判别联合 —— 这是**破坏性类型改动**，
调用点（`library.ts`、`rebuild.ts` 的测试、`planToday` 的测试夹具）要一起改。
写成联合而不是 `days: number | null`：`{ kind: "recentDays", days: 0 }` 这种
「最近 0 天」的无意义状态在类型层就不该存在。

### `matchesScope` 要多一个参数

题单成员**不在** `LibraryEntry` 里 —— 它在 `lists/*.md` 里，而题单文件的变化
和 `meta.json` 的 blob SHA 无关。所以不能把 list 成员冗余进索引（那会让
「改了题单但没改 meta」读不出来）。改成把选中题单解析成一个成员集合再传进去：

```ts
export interface ScopeContext {
  /** 选中题单的成员并集（同组 OR）。null = 没选题单 = 不限 */
  listMembers: ReadonlySet<number> | null;
  /** 今天，用来算「最近 N 天」的当地日历日差 */
  today: CivilDate;
  timezone: string;
}

export function matchesScope(entry: LibraryEntry, scope: Scope, ctx: ScopeContext): boolean;
```

四段判断，每段「未选 = 不限」：

| 维度 | 匹配条件 |
|---|---|
| 公司 | `scope.companies` 为空，或 `entry.companies` 与它有交集 |
| 标签 | `scope.techniques` 为空，或 `entry.techniques` 与它有交集 |
| 题单 | `ctx.listMembers === null`，或 `listMembers.has(entry.problemId)` |
| 时间 | `time.kind === "all"`，或 `daysBetween(activityDay(entry.lastAcceptedAt, tz), today) <= days` |

四段取 AND。`entry.companies` 需要 `LibraryEntry` 新增一个字段（见下）。

时间那一行用现成的 `activityDay` + `daysBetween`（2B-2 加的），**不写**
`now - days * 86400`。§5.2 明确禁止用固定 24 小时毫秒数代替当地日历日。

### `LibraryEntry` 新增 `companies`

```ts
export interface LibraryEntry {
  // …现有字段…
  techniques: string[] | null;
  /** 三值语义见「公司怎么来」。unknown → string[] | null 要在 entryFrom 里收口 */
  companies: string[] | null;
}
```

`ProblemMeta.companies` 现在的类型是 `unknown`（迁移时谁都不知道它该长什么样）。
`entryFrom` 负责把它收成 `string[] | null`：不是字符串数组的一律当 `null`，
**不抛异常**（§8.2「文件错误只隔离该题单」的同一精神：一道题的脏字段不该让整个索引读不出来）。

IndexedDB 的 `library` store 要从 version 2 升到 3，`upgrade` 里**不重建 store** ——
`companies` 对老记录读出来是 `undefined`，按 `null` 处理即可。重建会把
还没同步的 outbox 一起抹掉（`db.ts` 里已有这条注释，继续守）。

### 题单：`src/library/lists.ts`（新建，纯函数）

```ts
export interface ListItem {
  problemId: number;
  /** Markdown 里的行号，报错和「重复行」提示要用 */
  line: number;
}

export interface ListError {
  line: number;
  /** "读不懂" | "重复题号" */
  kind: "unparsable" | "duplicate";
}

export interface ParsedList {
  /** 文件路径，§8.2 的稳定标识 */
  listId: string;
  /** 一级标题；没有标题就用文件名（不编一个「未命名题单」） */
  title: string;
  /** 按行顺序；重复题号只留首次出现（§8.2） */
  items: ListItem[];
  errors: ListError[];
}

/** 解析一份题单。**永不抛异常**：读不懂的行进 errors，整份仍然可用（§6.5） */
export function parseList(listId: string, markdown: string): ParsedList;
```

解析规则，逐条对 §8.2 / §6.5：

1. 只认 Markdown 表格行（`| … |`）。表头行与分隔行（`| --- |`）跳过，不计入 errors。
2. 第一列是题号。`123`、`123.`、`[123](url)` 都取 123 —— 但 **URL 本身丢掉，不访问**（§8.2）。
3. 第一列解析不出正整数 → 该行进 `errors`（`unparsable`），**继续读下一行**。
4. 题号重复 → 首次出现留在 `items`，后续行进 `errors`（`duplicate`）。
5. 其余列**一个都不读**（进度列可能过时，§8.2）。表格外的正文一律不碰。
6. 标题取第一个 `# ` 行。

### 题单怎么进本地：复用 SHA 增量

`src/library/index.ts` 已有 `metaPathsOf` + `staleMetas`（一次 tree 975ms 拿全部 SHA，
只重读变了的）。题单用同一条路：

```ts
const LIST = /^lists\/[^/]+\.md$/;
export function listPathsOf(entries: readonly TreeEntry[]): TreeEntry[];
```

解析结果存 kv `lists`（`ParsedList[]`，带各自的 blobSha），**不新建 object store** ——
题单是几个文件，不是几百条记录。某份题单这次读不回来 → **保留上次有效版本**
并记一条错误（§8.2），不把它当空题单。

### `PlanVersion.settings` 新增两个字段

```ts
settings: {
  mode: PracticeMode;
  reviewLimit: number;
  newGoal: number;
  /** §8.1：当时的范围快照 */
  scope: Scope;
  /** 当时的主线题单（文件路径）。没有就是 null */
  mainListId: string | null;
};
```

### `PanelState` 新增 `scope`

后台算好给面板，面板不拼业务含义（数据流 §4.3、§5.1）：

```ts
export interface ScopeView {
  companies: string[];
  techniques: string[];
  /** 题单显示**标题**，不显示文件路径 —— 但选中值仍以 listId 为准 */
  lists: Array<{ listId: string; title: string }>;
  time: ScopeTime;
  /** 「匹配 N 题」= 范围内的全部入库题数（第 4 条决定） */
  matched: number;
  /** picker 的候选项。空数组和「还没读到题库」是两件事，由 reason 分开说 */
  options: {
    companies: { values: string[]; reason: string | null };
    techniques: { values: string[]; reason: string | null };
    lists: { values: Array<{ listId: string; title: string }>; reason: string | null };
  };
  /** 可用的主线题单与当前选中 */
  mainListId: string | null;
  /** 题单解析错误，每份一条。界面要显示（§8.2「保留上次有效版本并显示错误」） */
  listErrors: Array<{ listId: string; text: string }>;
}
```

`options.*.reason` 非空 = 这一维为什么没得选（「LeetCode 公司标签需要会员」/
「仓库里 `lists/` 还没有题单」）。**面板不自己编这句话**，也不自己判断空数组的含义。

### 新消息

| 消息 | 做什么 |
|---|---|
| `setScope` `{ dimension: "companies" \| "techniques" \| "lists"; values: string[] }` | 整组替换（picker 点「完成」时一次提交）→ `rebuild` → 新 revision |
| `setScopeTime` `{ value: "all" \| "7" \| "30" }` | 同上 |
| `clearScope` | 四维全清 → `rebuild` |
| `setPracticeMode` `{ value: "review" \| "new" \| "learn" }` | 2B-2 明确没加（没有入口能发出它），这一片加 |
| `setNewGoal` `{ value: number }` | 同上 |
| `setMainList` `{ value: string }` | listId；换主线 → `rebuild` |

六条都落到同一条路：**改设置 → 写 kv → `rebuild` 当天计划 → 新 revision 排进 outbox**。
`setDailyCap` 在 2B-2 已经是这条路，这一片是把它抽成一个共用的
`applySettingChange(patch)`，而不是复制六遍。

> **2B-2 欠的账在这里还**：`state()` 该从 `index.ts` 搬出来单独成模块，那样
> `setDailyCap` 这类路由能直接测（现在 `index.ts` 模块级就调
> `chrome.runtime.onInstalled`，import 它直接崩）。这一片要加六条同类路由，
> 不搬就是六条都测不了 —— 所以搬它是这一片的一部分，不是顺手重构。

---

## 设置页这一片改哪几行

稿子 03 屏四张卡十六行。2B-2 之后还有九行禁着，这一片动其中八行：

| 行 | 2B-2 | 2B-3 | 解禁条件 |
|---|---|---|---|
| 练习内容 | 禁用「缺题单」 | **解禁三档** | 至少一份可读题单 |
| 每天新题 | 禁用「缺题单」 | **解禁** | 同上 |
| 主线题单 | 禁用、空 options | **解禁，options = 题单标题** | 同上 |
| 公司 | 禁用「等范围那一片」 | 按探针结果：有数据则解禁，否则禁用 + 实测理由 | 索引里 `companies` 的并集非空 |
| 标签 | 禁用「等范围那一片」 | **解禁**（16 个标签现成的） | 并集非空 |
| 题单 | 禁用「等范围那一片」 | **解禁** | 至少一份可读题单 |
| 时间 | 禁用、空 options | **解禁**，三档照稿子 | 无条件 |
| 重置筛选 | 禁用 | **解禁** | 无条件 |
| 底部汇总条 | `今天到期 N · 已完成 K / 上限 M` | 前面补上 **`匹配 N 题 · `** | 无条件 |
| 复习方式 / 轮次进度 | 禁用「等轮次那一片」 | **照旧禁用** | 轮次整片未做 |

**禁用改成数据驱动的**，不是写死的常量。2B-2 的 `NEEDS_LIST` / `NEEDS_SCOPE` 两个常量
里，`NEEDS_SCOPE`（「复习范围要等范围筛选那一片」）从这一片起**全部删掉** ——
范围做完了，这句话从今天起是错的。`NEEDS_LIST` 留着，但判据从「永远」变成
「本地题单列表为空」。

空态文案（稿子现成的，照抄）：`#scope-empty` 是「试试减少条件，或清空后查看全部。」
匹配 0 题时显示它。

---

## picker 怎么做（稿子 `#scope-picker`）

```
┌ ‹ 复习范围   选择标签 ────────┐   ← picker-head，返回键在左
│ ⌕ 搜索标签                    │   ← picker-search
│ 已选项置顶 · 支持多选          │   ← picker-hint
│ ─────────────────────────── │
│ ✓ 二叉树            62        │   ← 已选，置顶
│ ✓ 贪心              57        │
│   数组双指针         66        │   ← 这一段自己滚（§7 允许）
│   滑动窗口           49        │
│ …                            │
│ ─────────────────────────── │
│ 清空              完成（2）   │   ← picker-footer
└──────────────────────────────┘
```

| 行为 | 规则 | 出处 |
|---|---|---|
| 进入 | 盖住整个 `.pbody`，`role="dialog" aria-modal="true"` | 稿子 |
| 草稿 | 勾选只改面板内的草稿，**不发消息** | §7「点完成才提交」 |
| 完成 | 发一条 `setScope`，整组替换 | §7 |
| 返回 / Esc | **丢掉草稿**，其他维度与时间不变 | §7 |
| 已选置顶 | 进入时按「已选 → 未选」分段，**搜索时不重排**（打字时行跳动会点错） | §7 + 本片决定 |
| 搜索 | 子串匹配，大小写不敏感；没结果显示稿子那句「没有匹配项，试试其他关键词。」 | 稿子 |
| 清空 | 只清这一维的草稿，不提交 | 本片决定（「清空」在 footer，和「完成」并列） |
| 列表滚动 | 只有 `#picker-options` 滚；head / search / footer 不动 | §7 |
| 键盘 | Tab 能进 picker、Esc 关闭、选项可聚焦可空格勾选 | §7「不能只靠鼠标滚轮」 |

**选项带计数**（「二叉树 62」）—— 这个数是**当前其余维度已筛之后**这一维每个值
还能匹配多少题。理由和「匹配 N 题」同源：选之前就知道会筛出多大一片，
比选完回去看一个总数再退回来改要少一个来回。
计数口径和 `matched` 一致（范围内的全部入库题）。

主页那一行（稿子 `.selected-tags` + 「选择 ›」）：已选项全部渲染成 tag，
一行放不下**横向滚动**，不折叠 `+N`（§7，上面已引）。

---

## 设计系统约束

这一片新增的 CSS 只允许用已有令牌（`2026-11-17-kerno-design-system.md`）：

- 字号只有四档 `--t-display / --t-title / --t-body / --t-meta`（20/16/13/11，名字照
  `public/panel.css` 里的实际 token，不是设计系统文档里的叫法）
- 行高只用 `--lh-tight / --lh-snug / --lh-body`（1.2/1.4/1.7），**不写字面量**
- 字重只用 `--w-regular / --w-medium / --w-semi`（400/500/600），**没有 700**
- 行高度 `--h-row`（40），行内控件 `--h-ctl`（24）
- 颜色**只在两处主题赋值里出现字面量**
- letter-spacing 只给拉丁文本

**两条是 2B-2 用血换来的，这一片 picker 的每一行都踩在上面**：

1. **不画稿子没有的灰线。** 2B-2 两次把 `border-bottom` 画到稿子没有的地方
   （设置行、队列行）。picker 的选项行**先去量稿子**，量到是 `none` 就不画。
   `border-*` 已经在 `harness/compare-deck.mjs` 的比对属性里，审计测试也钉住了 `.q`；
   这一片要把审计扩到 picker 的类名上。
2. **逐属性比样式看不见布局差。** 2B-2 那条「标题栏下面多 16px 空带」是加了
   布局测量才查出来的。picker 是一个新的全高容器，`compare-deck.mjs` 要为它加
   一项布局测量（head / options / footer 三段的高度与间隙），不能只比 computed style。

---

## 模块切法

| 文件 | 职责 | 新建/改 |
|---|---|---|
| `src/library/lists.ts` | `parseList`：Markdown → `ParsedList`，永不抛 | 新建 |
| `src/library/index.ts` | 加 `listPathsOf`，复用 `staleMetas` 的 SHA 增量 | 改 |
| `src/practice/candidates.ts` | `Scope` 改类型、`matchesScope` 真实现、`ScopeContext` | 改 |
| `src/practice/scopeCount.ts` | 纯函数：范围内题数 + 每个候选值的计数 | 新建 |
| `src/background/scope.ts` | 从 IndexedDB / kv 取 scope、题单、索引，拼 `ScopeView`；`applySettingChange` | 新建 |
| `src/background/state.ts` | 从 `index.ts` 搬出来的 `state()`，这样路由能测（2B-2 欠的账） | 新建 |
| `src/background/library.ts` | `ensureTodayPlan` 传真的 `scope` 和 `mainList`（现在是 `ANY_SCOPE` / `[]`） | 改 |
| `src/background/index.ts` | 六条新消息路由 | 改 |
| `src/panel/view.ts` | `ScopeView` → 设置行；八行解禁判据；汇总条加「匹配 N 题」；picker 的视图模型 | 改 |
| `src/panel/dom.ts` | picker 的 DOM、草稿状态、搜索、Esc、横向滚动的已选行 | 改 |
| `src/capture/lcClient.ts` | 公司标签查询（**只在探针确认字段存在后**） | 改 |
| `src/background/pipeline.ts` | 新 AC 且 `companies === null` 时问一次 | 改 |
| `src/store/db.ts` | `LibraryEntry.companies`；DB version 2→3，不重建 store | 改 |
| `src/practice/planToday.ts` / `rebuild.ts` | `PlanVersion.settings` 加 `scope` / `mainListId` | 改 |
| `public/panel.css` | picker 的样式、已选 tag 行的横向滚动 | 改 |
| `harness/probe-company-tags.mjs` | 第 0 步的探针 | 新建 |
| `harness/compare-deck.mjs` | 加 picker 这一屏 + 它的布局测量 | 改 |

`src/practice/credit.ts`、`quota.ts`、`queueView.ts` **不动**。

---

## 验收

### 自动（Vitest）

**筛选**
1. 同组 OR：选两个标签 → 带任一标签的题都进候选
2. 不同组 AND：标签 ∩ 时间 → 两条都满足才进
3. 未选 = 不限：空 `Scope` 的候选集 = 全库（和 `ANY_SCOPE` 等价）
4. 空值不是通配符：`techniques === null` 的题在选了标签时**不匹配**；`companies`、
   `lastAcceptedAt` 同理
5. 时间按当地日历日：时区设成 `America/Los_Angeles`，跨夏令时边界的「最近 7 天」
   不多不少（**不是** `now - 7*86400`）
6. 筛选不改范围外题目的 `dueAt` / `stage` / `state`（§7）

**题单**
7. 只写题号的表格能读出成员和顺序
8. 缺列、多列、列名不同：照样读出题号，额外列不影响
9. 重复题号：首次出现留下，后续进 `errors`，**整份仍可用**
10. 读不懂的行：进 `errors` 带行号，**不整份作废**
11. `[123](https://…)` 取 123，**不发任何网络请求**（用假 fetch 断言零调用）
12. 表格外的正文不进 `items`，解析不改文件
13. 某份题单读不回来 → 保留上次有效版本，不当成空题单

**重建与快照**
14. 换标签 → 新 revision、已完成项保留、保留的未完成项占名额（§7.1 的「上限 20、
    已复习 5 → 最多 15」那个例子，直接当测试用例）
15. 保留的未完成项**不因为出了新范围而被移出**（本片的决定，上面有理由）
16. 新 `PlanVersion.settings` 带 `scope` 和 `mainListId`；旧快照缺这两个字段
    读出来是「不限 / null」，不报错（§6.6）
17. 换主线题单 / 换模式 → 同样产生新 revision
18. `clearScope` 之后候选集 = 全库

**新题**
19. 有主线题单时 `planToday` 排出 `kind: "new"` 的项，顺序照题单
20. 题单里已入库（做过）的题**不**排成新题
21. `newGoal` 约束新题数量，且**不与复习共用额度**（§7.1）

**界面**
22. picker 草稿：勾选不发消息；点完成发一条 `setScope`；Esc 不发
23. 已选项全部渲染，**没有任何 `+N` 折叠逻辑**（搜源码断言）
24. `matched` = 范围内全部入库题数；匹配 0 时出稿子那句空态文案
25. 八行的解禁判据：题单列表空 → 三行仍禁用；非空 → 解禁
26. CSS 文本审计：picker 新增规则里没有字面量行高 / 字重 / 颜色，`.picker-*` 上没有 `border`

### 真浏览器 + 真仓库（手工，结果写进 `kerno-ext/docs/acceptance.md`）

27. **探针先跑**：公司标签三种查询形状的实测结果（含非会员拿到什么、耗时）写进验收
28. 我先往 `kerno-data/lists/` 建一份真题单（**提交前先给用户看**），然后：
    选它当主线 → 今天 tab 第一次出现 `+` 新题那一组（2B-2 验收里「永远是空的」那条，
    这一片销账）
29. 选「二叉树」→ 队列只剩二叉树的题；底部「匹配 62 题」和实际索引对得上
30. 选「最近 7 天」→ 和 `meta.lastAcceptedAt` 手工核对边界那一天
31. 改范围 → 远端出现 `plans/versions/plan-<今天>/<n+1>.json`，**旧的一字未动**（`git log` 为证）
32. headless 对比稿子 03 屏 + picker：computed style 与布局测量都一致
33. 明暗两套都量一遍（不是看一遍）

---

## 风险与未决

1. **公司维度可能这一片做完还是空的。** 探针结果决定它是「能用」还是「禁用 + 实测理由」。
   验收里**不许**写成「公司筛选已完成」—— 没有数据的筛选不叫完成。
   历史 414 道题不回填，这条要在验收里明说。
2. **题单得用户自己写。** 扩展这一片只读不写，所以「有没有题单」不在扩展的控制范围内。
   验收用的那份题单我手写，提交前给用户看 —— 往用户的数据仓库里写文件要先问。
3. **「选项带计数」不在规格里，是本片加的。** §7 只要求「已选置顶，列表自身滚动」。
   加计数的理由写在上面（少一个来回）。如果实测算这组计数在 414 题上太慢
   （每个候选值都要过一遍索引），降级成不带计数，**不要**改成异步算一半渲染一半。
4. **保留项不因范围变化被移出** —— §7.1 没有明文，是本片的解释。写进 spec 是为了
   以后发现它不对时，知道当时为什么这么定（候选集是用来补的，不是用来裁的）。
5. **轮次方式下改范围这一片不做**（§5.2 要「下轮生效 / 现在重建本轮」的明确操作）。
   轮次整片都没做，所以现在不存在「正在进行的一轮」可被偷偷改掉。
   `setScope` 的实现里要**显式**判一次 `method === "round"` 并拒绝，而不是依赖
   「轮次还没做」这个外部事实 —— 轮次那一片做完时，这里会是一个静默的 bug。
6. **跨午夜的 `origin` 项仍然空着** —— 2B-1、2B-2 的同一条，这一片也不做。
