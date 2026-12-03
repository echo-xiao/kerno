# 编辑属性页 + 属性卡按 `scopeRows` 排（阶段 5 第 6 步剩下的部分）

日期：2026-12-03。

**状态：已完成**（分支 `feat/platform-adapter`：49b3069 批量读、347a6b1 截断、e4d7a56 → 当前 HEAD）。和本文的出入：
- 「每次推送的请求数」实测 9 个（300 张卡一批）：顺手把 commit → 树 sha 记住，推送少问一次。
- `cardRows` 的键：`review`（time / cap / method / ladder）、`fresh`（plan / newCap）；属性卡拖动直接写 `scopeRows`。
- 拖回原位 / 勾选没变不记草稿；用户属性改名只在筛选里用到它时才重排今天（重排会多一个计划 commit）。
- 「今天」「笔记」··· › 属性 的选项跟属性卡走（含用户属性、隐藏的不出）；用户属性不能叫 来源 / 难度 / 清单。
- 本机推了 journey.json 之后，下次同步会因 sha 变了再读一次自己写的那份（1 个请求），没做特判。
上游：`2026-12-02-kerno-any-content-review-design.md` §7、§8，设计稿 `docs/design/leet-jounry-ui.html` 03 屏（`#attr-editor`，脚本里 `/* 编辑属性（2026-12-02） */` 那段）。

## 0. 前提（已做）

- **提交前批量读 meta**（49b3069）：`gitClient.readPaths` 读两份以上走 GraphQL，一批 100 份一个请求；批量给 null 的（二进制 / 太大）再按 blob 单读；GraphQL 撞限流转成 `GitError rateLimited`，outbox 照旧停手。改 300 张卡的 meta，读这一步 = 3 个请求（以前 300 个）。

## 1. 要做什么

1. **属性卡的行由 `scopeRows` 决定**：顺序、显示哪些。用户建的属性（meta v4 `groups` 里题型 / 公司以外的键）各占一行，和公司 / 题型同一套筛选。它们**不再混进标签卡**（现在 `课程/…` 会出现在标签卡里，和 §7「标签只来自正文」相违）。
2. **编辑属性页**（属性卡底部「属性 编辑 ›」进来，同一面板换页）：
   - 列表：每行 勾选框（显示在属性卡）+ 名字 + 值（带 × 的绿框，横向滚动）+「选择 ›」。来源 / 难度 / 清单的值不带 ×。最后一行「＋ 新属性」。
   - 详情（点「选择 ›」）：名称（可改的属性是输入框）；「值」一组，每个值一行「名字 …… N 条笔记 ›」，点开列出笔记，每条 ×，最后「＋ 添加笔记」（本地搜索题库）；末尾「＋ 新值」。
   - 来源 / 难度 / 清单：只列，不能改（没有 ×、没有 ＋、名字不是输入框）。
3. **卡内拖动排序**：设置页每张卡里的行可以同卡内拖动（⋮⋮ 悬停出现）。属性卡拖完 = 改 `scopeRows` 顺序；其他卡的顺序存 `cardRows`。

## 2. 数据

### journey.json（两台电脑一致）

```jsonc
"scopeRows": ["@platform", "公司", "题型", "@difficulty", "@lists", "课程"],   // 顺序 = 属性卡顺序
"scopeHidden": ["课程"],                                                      // 不勾 = 不在属性卡显示，值不动
"attrNames": { "公司": "雇主" },                                              // 只给公司 / 题型：改显示名
"cardRows": { "review": ["time", "cap", "method", "ladder"], "fresh": ["plan", "cap"] }
```

- `@platform` / `@difficulty` / `@lists` 是只读属性的占位名；其余是 `groups` 的键。
- 没写 `scopeRows` → 缺省 `["@platform","公司","题型","@difficulty","@lists"]` 再接上题库里出现过的其余属性（按名字）。题库里出现、`scopeRows` 里没有的属性追加在末尾（另一台电脑新建的、或手写进 meta 的），不会丢。
- 新属性只建不加值时，它只存在于 `scopeRows`（meta 里没有空键）。
- 这几项写 journey.json 要一个 commit：**停手 3 秒再推**（拖动、连点勾选不连发），见 §4。
- **两台电脑一致要补两处**（现在都不对）：
  - 远端 `journey.json` 只在连接时读过一次。改成同步题库时顺带看它：树里它的 blob sha 和本机记的（kv `journeySha`）不同才读，树本来就在读（零请求），没变就不读；变了才多 1 个 GraphQL 请求（和 `syncLists` 同一个写法）；读到后合并进本机 kv `journey`。
  - 「改设置」（`connect` op）现在拿本机整份 journey 合并进远端 —— 本机那份旧的 `scopeRows` 会盖掉另一台刚写的。改成 op 里只带连接 / 规则那几个键；本机 kv 照旧整份保留。
- **不搬**昨晚存本机的几样（来源勾选、属性显示位）—— 不在本次范围。

### 改名

- **用户建的属性**：真改名 —— 把所有有这个键的 meta 的 `groups.旧名` 改成 `groups.新名`（新名已存在则合并去重），`scopeRows` / `scopeHidden` 里跟着改。一个 commit。
- **公司 / 题型**：只写 `attrNames`（显示名）。meta 里的键不变 —— 采集补公司、`metaCodec`、iOS 都认这两个键，改键要连带改三处，不值。
- **只读属性**（来源 / 难度 / 清单）：不能改名。
- 新名不能为空、不能和已有属性重名、不能以 `@` 开头、不能含 `/`（筛选按 `属性/值` 拼）。

### 值

- 给一张卡加值 / 去值：改它 meta 的 `groups[属性]`。公司 / 题型同样写进 `groups`（v4 已经这样存）；改过之后 LeetCode 不再自动填（§7「键存在就不碰」）。
- 值的 ×（列表页）= 从所有有这个值的卡里去掉它。
- 「＋ 新值」：输名字 → 立刻进「＋ 添加笔记」。一条笔记都没加就离开，这个值不存在（值只活在 meta 里）。
- 值不能含 `/`，不能为空。

## 3. 写进仓库

新 OutboxOp（`src/domain/types.ts`）：

```ts
| { kind: "attrEdit"; edits: ReadonlyArray<{ cardId: CardId; group: string; add: string[]; remove: string[] }> }
| { kind: "attrRename"; from: string; to: string; cardIds: readonly CardId[] }
| { kind: "journeyKeys"; set: Record<string, unknown> }   // 只合并这几个键进远端 journey.json，别的键不动
```

- `commitPlan`：
  - `attrEdit` / `attrRename` 读涉及卡的 meta（批量），在**远端那份**上加减（不是拿本地整份覆盖）—— 另一台电脑同时加了别的值不会被盖掉。远端没有这份 meta 的跳过（不凭属性造卡）。
  - 结果和远端一样的文件不写（已有逻辑：内容相同不进 commit）。
  - `journeyKeys`：读远端 `journey.json`，只覆盖 `set` 里的键。远端没有 journey.json（没连过）就跳过。
- 一批编辑 = 一个 outbox 条目 = 一个 commit。

## 4. 攒批（请求频率）

- 面板每次改动发一条消息，background **当场改本地**（题库索引 / kv，界面立刻变），同时把改动并进 kv `attrDraft`（同一张卡同一属性的加减互相抵消）。
- `attrDraft` 停手 **3 秒**没新改动，或面板离开编辑页（发 `commitAttrDraft`），才变成**一个** outbox 条目并 `flushNow`。
- Service worker 中途被杀：`attrDraft` 在 kv 里，下一次心跳发现它超过 3 秒就照常提交。
- **一次提交的请求数和卡数基本无关**：getHead、tree（各 1）+ 批量读 ⌈N/100⌉ + 建 tree、建 commit、改 ref（3）。删一个 300 张卡都有的值 ≈ 8 个请求。
- 不新增任何 LeetCode 请求。打开编辑页、搜索「添加笔记」都只读本地题库，**零请求**。

## 5. 界面细节（照稿子）

- 编辑页标题「编辑属性」，返回「‹ 设置」；详情页标题 = 属性名，返回「‹ 编辑属性」。Esc 退一层。
- 勾选框样式同选择页（`.attr-check`），不勾的行名字变淡。
- 详情页底部说明：可改的属性写「改动攒成一个 commit，离开这页或停手 3 秒后提交。」；只读属性不写说明。
- 值按笔记数从多到少。
- 「＋ 添加笔记」：搜索框（标题 / 题号），只列还没有这个值的卡，点一下加上。
- 没连仓库：编辑页能看，改动按钮灰着（写不进去）。

## 6. 不做

- 值改名（稿子没有；需要的话 = 加新值 + 删旧值）。
- 来源勾选 / 属性显示位搬进 journey.json。
- iOS 侧显示 `attrNames`（iOS 先照旧显示 meta 里的键）。

## 7. 验收

- 删一个 300 张卡都有的值：只 1 个 commit；outbox 那次 flush 的请求数 ≤ 10（单测数 fetch）。
- 两台电脑：A 给卡 X 加「课程/书」，B 同时给 X 加「课程/面经」，都推上去后 X 的 `groups.课程` 两个都在。
- 改名用户建的属性后，旧名的筛选范围跟着换成新名（不变空）。
- 隐藏的属性不出现在属性卡，筛选里已选的值随之清掉（不留看不见的筛选条件）。
- `tests/platforms/requestLock.test.ts` 快照不变。
