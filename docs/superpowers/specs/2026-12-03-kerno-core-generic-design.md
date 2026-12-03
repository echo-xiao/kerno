# Kerno 子项目 1：核心通用化 —— 设计

日期：2026-12-03 · 状态：已完成（2026-12-03，020c9d8..6d60d03；总审查后补：LeetCode 难度只能换不能清）· 总体 spec：`2026-12-03-kerno-generic-product-design.md` §7、§10

## 1. 目标

核心的数据形状不再是「一道 LeetCode 题」，而是「一张卡」：
- 内存里的 meta 从 `ProblemMeta` 换成 `CardMeta`；题库索引 `LibraryEntry` 同样换形。
- 难度、公司、题型和用户建的属性一样，都放在一张 `attrs` 表里。
- LeetCode 的身份字段（题号、slug、AC 时间）收进卡上的一个 `lc` 块，核心只在「需要和 LeetCode 对话」的地方读它。
- 笔记页的编辑器、草稿、题解缓存和相关消息全部按 `cardId`，不再按题号 —— 这是网页卡 / 笔记卡能在侧栏写笔记的前提。
- outbox 的 op 只要求 `cardId`；`problemId` / `slug` 变成可选（旧队列里有，照读）。

**不做（留给子项目 2）**：LeetCode 的采集、回溯、题库、标签挪进适配器；`submissions` store 和 `SubmissionRecord`；心跳重排；kv 改 `lc:` 前缀。子项目 1 不改任何请求路径、不改请求频率。

**不做（留给子项目 3）**：文案、设置页的来源区、manifest 权限。

## 2. 硬约束

- **仓库里的文件格式不变**：meta.json 仍写 v4（`groups` / `tags` / `leetcode` 块）。全部 607 张卡都已是 v4（2026-12-03 拉下来核对过），这一轮不出 v5，不对数据仓库做任何迁移。变的只是插件内存里的形状和编解码。
- 读兼容不收：`decodeMeta` 照样读 v1–v3，`migrateV4.ts`、`cnLeftovers.ts` 留着。理由：这些分支便宜、删了有风险（别的仓库、没跑过迁移的机器），收它们换不来功能。
- 在途的回溯不碰（`historyBackfill` 键、`submissions` store 原样）。
- 每个任务结束 `typecheck` / `test` / `build` 全过，扩展照常能用。

## 3. CardMeta

```ts
/** 插件内存里的一张卡（meta.json v4 解码后）。未知键透传 */
interface CardMeta {
  schemaVersion: number;
  cardId: CardId;
  /** "leetcode" | "web" | "note" | 旧的 "custom" … = 来源平台键（any-content §5 表） */
  kind: string;
  title: string;
  /** 网页 / 别的平台卡的出处；LeetCode 卡可以没有（链接由 lc.slug 算） */
  source?: { url: string; platform: string };
  /**
   * 属性：键 = 属性名（"难度"、"公司"、"题型"、用户建的），值 = 这张卡在它下面的值。
   * 键不存在 = 没填过（LeetCode 只在这时补）；[] = 填过、清空了。
   */
  attrs: Record<string, string[]>;
  /** 正文里的 #标签 */
  tags: string[];
  schedule: Schedule;
  createdAt: UnixSeconds | null;
  updatedAt: UnixSeconds | null;
  /** 第一次 / 最近一次「完成」（LeetCode = AC；笔记 = 保存） */
  firstCompletedAt: UnixSeconds | null;
  lastCompletedAt: UnixSeconds | null;
  cardSha?: string;
  review?: boolean;
  /** LeetCode 卡才有：和 LeetCode 对话要用的身份 */
  lc?: { problemId: number; slug: string };
  [extra: string]: unknown;
}
```

属性名常量放一处（`domain/attrNames.ts`）：`DIFFICULTY = "难度"`、`COMPANY = "公司"`、`TECHNIQUE = "题型"`。

**难度的值**：仓库里 LeetCode 卡一直存 `"Easy" | "Medium" | "Hard"`，这一轮所有卡统一用这三个英文值作为存储值（笔记页挑「中等」存 `"Medium"`），界面照旧本地化显示（子项目 3）。

### 3.1 编解码（文件格式不变）

| v4 文件 | CardMeta |
|---|---|
| `groups["题型"]`、`groups["公司"]`、其余 `groups[k]` | `attrs[k]`（原样） |
| `groups["难度"]`（非 LeetCode 卡，新） | `attrs["难度"]` |
| `leetcode.difficulty`（LeetCode 卡） | `attrs["难度"] = [difficulty]`（null → 键不存在） |
| `leetcode.problemId` / `slug` | `lc` |
| `leetcode.firstAcceptedAt` / `lastAcceptedAt` | `firstCompletedAt` / `lastCompletedAt` |
| 顶层 `firstCompletedAt` / `lastCompletedAt`（非 LeetCode 卡，新） | 同名 |
| `tags` | `tags` |
| 其余键（`cardId`、`kind`、`title`、`source`、`schedule`、`cardSha`、`review`、未知键） | 原样 |

写回：LeetCode 卡（有 `lc`）的难度写进 `leetcode.difficulty`，**不**写 `groups["难度"]`；AC 时间写进 `leetcode` 块。非 LeetCode 卡难度写 `groups["难度"]`，完成时间写顶层。这样同一张 LeetCode 卡写回后与现在逐字节一致（有往返测试钉住）。

v1–v3 读进来先按现在的逻辑解成旧的扁平形状，再走同一个转换函数变 `CardMeta`。

## 4. LibraryEntry

```ts
interface LibraryEntry {
  cardId: CardId;
  kind: string;
  path: string;
  blobSha: string;
  title: string;
  source?: { url: string; platform: string };
  attrs: Record<string, string[]>;
  tags: string[];
  schedule: Schedule;
  createdAt: UnixSeconds | null;
  updatedAt: UnixSeconds | null;
  lastCompletedAt: UnixSeconds | null;
  cardSha?: string | null;
  skip?: true;
  lc?: { problemId: number; slug: string };
}
```

`lcEntries()` 改成按 `lc` 过滤，返回 `LibraryEntry & { lc: {…} }`。

**本机索引换形**：IndexedDB 升到 v5 时，`library` store 逐条**原地**换成新形状（旧条目的 `problemId` / `slug` → `lc`，`difficulty` / `techniques` / `companies` / `groups` → `attrs`，`noteTags` → `tags`，`lastAcceptedAt` → `lastCompletedAt`），`blobSha` 不变，所以之后的增量同步照常、不重读。纯本地、零网络。

## 5. 编辑器 / 草稿 / 题解缓存按 cardId

| 现在 | 改成 |
|---|---|
| kv `draft:<problemId>` | kv `draft:<cardId>` |
| kv `recap:<problemId>` | kv `recap:<cardId>` |
| kv `editing: { problemId, … }` | `editing: { cardId, … }` |
| `RecapDraft.problemId` / `slug` | `RecapDraft.cardId` |
| 消息 `openEditor {problemId, slug}`、`saveDraft {problemId}`、`saveRecap {problemId}`、`discardDraft {problemId}` | 都只带 `cardId` |
| `overwroteRemote {problemId}`、`pushedRecaps {problemId, slug, text}` | `{cardId}`、`{cardId, text}` |
| `ContentDeps { problemId, slug }`、`loadRecap(problemId, slug)` | `{ cardId }`、`loadRecap(cardId)` |

card.md 的路径一律由 `cardId` 算（`cards/<cardId>/card.md`，已有 `cardRecapPath`）。

**本机 kv 搬家**（IndexedDB v5 升级时一次做完，零网络）：`draft:<数字>`、`recap:<数字>` 按本机能找到的映射（`slugMap` + 题库清单 → `cardIdFor`）换成 `draft:<cardId>` / `recap:<cardId>`；换不出来的草稿丢掉前打一行日志（同 v4 那次的做法）。`editing` 里的 `problemId` 同样换；换不出来就清掉（等于关掉编辑器）。

## 6. outbox op

- `recap`：`cardId` 必填；`problemId` / `slug` 改成可选（旧队列条目里还有）。
- `void`、`recapImport` 的 items、`seedCards` 的 cards、`companies` 的 updates：同上，`cardId` 为准，题号 / slug 可选。
- `companies` op 改名为 `attrsFromSource`（携带 `cardId` + `attrs`）留到子项目 2，这一轮只放宽字段。
- `commitPlan` 里写 meta 一律按 `cardId` 算路径（`cardMetaPath`），不再走 `metaPath(problemId, slug)`。旧条目只有题号时，按 `cardIdFor(problemId, slug)` 补出 cardId（读的时候补，同 `withCardId`）。

## 7. 难度 / 公司 / 题型变普通属性

现在的 `Scope` 有三个特殊维度：`companies`（公司属性）、`difficulties`（难度）、`techniques` —— 最后这个其实是「标签」维（正文标签 ∪ `题型/…` ∪ `公司/…` 的分层匹配），名字是历史遗留。

改成：

```ts
interface Scope {
  /** 按属性筛：键 = 属性名（"公司"、"难度"、用户建的…），同一属性内取或，不同属性取且 */
  attrs: Record<string, string[]>;
  /** 分层标签（原 techniques）：正文标签 ∪ 题型/… ∪ 公司/… */
  tags: string[];
  lists: string[];
  time: ScopeTime;
  v: 5;
}
```

- `matchesScope`：对 `scope.attrs` 里每个非空的属性，卡的 `attrs[属性]` 要有交集；卡没有这个属性就不匹配（空值不是通配符，沿用现在的规则）。
- 消息 `setScope` 改成 `{ kind: "attr"; attr: string; values: string[] } | { kind: "tags"; values } | { kind: "lists"; values }`。
- 本机 kv `scope` 在 v5 升级时换形：`companies` → `attrs["公司"]`，`difficulties` → `attrs["难度"]`，`techniques` → `tags`，其余原样。没有 `v` 的更旧版先按现在的 `currentScope` 规则换算再换形。
- `@difficulty` 只读占位取消：难度就是 `attrs["难度"]`，和公司、题型一样可编辑；值只能是 `Easy` / `Medium` / `Hard`（`nameError` / 编辑校验里加这一条）。属性行顺序（`journey.json` 的 `scopeRows`）里的 `"@difficulty"` 读的时候当成 `"难度"`，写回时写 `"难度"`。
- `@platform`（来源）、`@lists`（清单）仍是只读占位：来源由 `kind` / `source` 推出，清单由 `lists/*.md` 推出。
- 时间维 `recentDays` 按 `lastCompletedAt` 算（原 `lastAcceptedAt`）。
- LeetCode 自动填的规则不变：`attrs` 里没有那个键才填（子项目 2 把这段搬进适配器）。

## 8. 其它

- `Journey.domain` 改成可选 `string`；新连接写 `"cards"`；读到 `"leetcode"` 不报错。
- `practice/` 里按题号排序的地方（`round.ts`、`planToday.ts`）改成按 `cardId` 字典序兜底（`lc-0001-…` 的字典序和题号序一致，LeetCode 卡顺序不变）。
- `orphanCards` 认所有 `cards/<id>/` 文件夹，不只 `lc-<num>-<slug>`。
- 视图层（`panel/view.ts`）这一轮只跟着改字段名（`entry.lc?.problemId`、`attrs["难度"]`），不改显示。

## 9. 验证

- 新增往返测试：仓库里真实的三类 meta（LeetCode 卡、网页卡、旧 v3）解码再编码，和原文逐字节一致（LeetCode / 网页）或等于现在的 v4 输出（v3）。
- IndexedDB v5 升级测试：带着旧形状的 `library` 条目、`draft:22`、`recap:22`、`editing`、旧筛选的 v4 库升上来，条目和键都换好、`blobSha` 不变、别的 store 原样。
- 全量测试、类型检查、构建。
- 请求：零新增。IndexedDB 升级全在本地。
