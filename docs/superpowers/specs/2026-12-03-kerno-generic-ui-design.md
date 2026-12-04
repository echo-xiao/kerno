# Kerno 子项目 3：界面通用化 —— 设计

日期：2026-12-03 · 状态：用户授权自定（记忆 generic-refactor-autonomous）· 总体 spec：`2026-12-03-kerno-generic-product-design.md` §8 · 前置：子项目 1、2

## 1. 依据和范围

界面以设计稿 `docs/design/leet-jounry-ui.html` 为准（用户：「ui 已经定了」）。2026-12-03 对照盘点的结论：设计稿**一部分**已经按任意内容画好，另一部分仍是 LeetCode 的样子。规则：

- **设计稿画了通用样子的 → 照做**：今天列表的网页行 / 笔记行、笔记页（LeetCode 页、任意网页、自己的笔记）、笔记页就地改属性、筛选选择页（立即生效、全选、「N 张」、来源改名）、属性卡的工具按钮、编辑器的链接按钮。
- **设计稿还是 LeetCode 样子的 → 不另做设计**（记忆：不新做界面设计）：搜索入口文案、分享卡、引导页、导入 prompt、设置里的 LeetCode 组。这些照稿子保持，只修掉在非 LeetCode 卡上会**出错**的地方（链接、题号拼接、写死的「LeetCode」标签）。剩下的列进验收清单，等用户改稿再做。

总体 spec §8 里「设置里 LeetCode 组变成通用来源区」「manifest 改 optional_host_permissions」：设计稿没有画，按上面规则这一轮不做，见 §7。

## 2. 今天列表

- 行的标题由卡给：LeetCode 卡 `"{题号}. {题名}"`（适配器给），网页 / 笔记卡就是 `title`。视图层不再自己拼 `${problemId}.`。
- 链接：LeetCode = 题目页；网页 = `source.url`，新标签打开；笔记（没有网址）= 不跳网页，点了在侧栏「笔记」里打开这张卡（新消息 `showCard{cardId}`，§3.4）。修掉现在笔记行指向 `https://leetcode.com/problems//` 的错。
- 难度为空：画成空格子 `difficulty none`、`title="没设难度"`（设计稿 1986），不再显示「未知」。
- 属性槽选「来源」时：网页卡显示**域名**（zhihu.com），笔记卡显示「笔记」，LeetCode 显示「LeetCode」；LeetCode / 笔记有 `platformNames` 改名的用改名。网页卡始终显示域名（any-content §5 表：网页卡「卡片上的来源标签」= 域名），「网页」改名只在选择页、属性卡、编辑属性页这些按来源归类的地方生效。四处重复的 `platformLabel` 收成一处。

## 3. 笔记页

### 3.1 当前标签页是哪张卡

`currentProblem` 改成通用的 `currentCard`：按注册表顺序问每个适配器的 `detectTab`。LeetCode 题页 → LeetCode 卡（不变）；其他 `http(s)` 页 → `web`：按归一化网址在本机题库里找卡，有就是那张，没有就是「这页还没有笔记」。

读别的网页的 URL / 标题要 `tabs` 权限（现在只有 leetcode.com / github.com 的 host 权限才读得到）。manifest 加 `"tabs"`。用户是从目录加载的未打包扩展，重新加载时权限直接生效、不弹确认，也不换扩展 ID。

`PanelState.currentProblem` 换成 `currentCard { cardId | null, platform, title, url, isNew }`；`RecapState` 去掉 `problemId` / `slug`，按 `cardId`。DOM 的 reconcile 键 `recap:<problemId>` / `menu:<problemId>` 换成 `cardId`。

### 3.2 三种页面（设计稿 2010–2242）

- **LeetCode 题页**：和现在一样，只把芯片换成 §3.3 的属性按钮；··· 菜单只剩 分享 / 编辑 / 跳过（属性槽的选择挪到属性行的图钉）。
- **网页、已有卡**：芯片显示域名；标题输入框（默认网页标题，可改，改了只改 `meta.title`）；保存过的链接；正文；**没有**下一档的胶囊。
- **网页、还没卡**：「这页还没有笔记」+「写一条」+ 小字「来源记成这页的链接 · {域名/路径}」。点「写一条」出标题框 + 编辑区 + 保存；保存时建卡（§3.4），来源 = 这页归一化后的链接，`cardId` 按 `n-<YYYYMMDD>-<HHmm>-<标题>`（any-content §5）。只存链接 + 自己写的，不摘正文。
- **自己的笔记**：网页卡在属性里把来源改成「笔记」就成了自己的笔记（`kind: "note"`，`source.url` 保留）。复习规则同网页：保存 = 完成。

### 3.3 就地改属性（设计稿 3447–3591）

芯片是按钮，点开在下面展开属性面板（不是浮层）：
- 每个有值的属性一行，顺序同设置 › 编辑属性；值是带 × 的标签；「＋」展开就地编辑：搜索 / 新建、多选（来源、难度单选）。
- 来源只能切换（LeetCode / {域名}（网页）/ 笔记），没有 ×。LeetCode 卡的来源不能改成别的（它的身份来自题号）。
- 难度单选 Easy / Medium / Hard（显示用本地化名）；LeetCode 卡不能清空（子项目 1 的规则）。
- 每行一个图钉：选芯片上显示哪个属性（替代 ··· 里的单选）。
- 底部「＋ 属性」：列出这张卡还没值的属性 + 「新建属性…」。
- 笔记页不改名；改名、合并、删除只在设置里。

### 3.4 新消息 / 后台

| 消息 | 做什么 |
|---|---|
| `createCard { url?, title, text, images }` | 建网页卡（有 url）或笔记卡（没有）：生成 cardId，写 card.md + meta（`kind`、`title`、`source`），进 outbox，算一次完成。同一归一化网址已有卡 → 不建，返回那张的 cardId |
| `setTitle { cardId, title }` | 只改 `meta.title` |
| `setSource { cardId, kind: "web" \| "note" }` | 网页 ↔ 笔记切换；LeetCode 卡拒绝 |
| `showCard { cardId }` | 侧栏切到「笔记」并显示这张卡（今天列表的笔记行用） |

`@platform` 现在是只读占位：`setSource` 是改它的唯一入口（属性编辑器里的「来源」行调这个，不走 `attrChange`）。

都只写本机 + outbox，跟现有 `saveRecap` 一样走一次 commit；不新增任何 LeetCode 请求。

## 4. 搜索和加到今天

- 搜索先搜**本机所有卡**（标题、标签、网址），再把 LeetCode 适配器的题库结果（题号 / 题名，本机清单，不联网）接在后面去重。入口文案照稿子保持「搜题，加到今天」（§1 规则）。
- 结果行：本机卡 → 卡的标题 + 来源；LeetCode 题库里还没卡的题 → `{题号}. {题名}` + 难度，同现在。
- `addToToday { cardId }`；旧形状 `{ problemId, slug }` 照收（LeetCode 题库结果没有卡时用，后台按一条规则算 cardId）。
- 子项目 2 留下的：`adapter.search` 改成异步并接上（后台 `search.ts` 壳去掉）。

## 5. 设置：来源选择页（设计稿 2734–2800）

- 立即生效，没有「完成」；左边勾选框；每行「N 张」；「全选」行（有半选态）。
- 来源这一维：点名字就地改名，存 `journey.json` 的 `platformNames: { <平台键>: 显示名 }`（两台电脑一致；清空 = 恢复默认）。今天列表 / 笔记页芯片 / 分享卡的来源标签都用它（网页卡例外：显示域名，见 §2）。
- 来源、清单两维固定：不能新建、不能删。
- 来源行整行可点，去掉「选择 ›」字样（设计稿 2077、2126–2128 对其他行同理）。
- 属性卡工具：✎（编辑属性）、↻（只清属性卡的五个维度，不动标签、时间、模式），悬停 / 聚焦时出现；替换现在的「重置 / 清空」「属性 / 编辑 ›」两行。

`platformNames` 写 `journey.json`：和现在属性行顺序（`scopeRows`）同一条路径、同一种去抖，改名才写，不改不写。

## 6. 分享卡

设计稿只画了 LeetCode 版（§1 规则：不另做设计）。这一轮只修通用上会出错的：芯片用来源标签（不写死「LeetCode」）；网页卡链接用 `source.url`，笔记卡不带链接；难度没值就不画；单张分享的文件名用 `kerno-<cardId>.png`。今日清单分享仍按 LeetCode 提交（`dailyList` 读 `submissions`）——那张图的样子是 LeetCode 的，等稿子。

## 7. 不做（这一轮）

- 设置里的「来源」区（每个来源一行开关 + 展开适配器设置）：设计稿没画，LeetCode 组照稿子留着。
- `leetcode.com` 改 `optional_host_permissions` + 动态注册内容脚本：设计稿没有授权流程；而且对从目录加载的扩展，改成可选权限后重新加载就**丢了** leetcode.com 权限，采集会停，得用户手动授权 —— 风险大于收益。留着常驻权限。
- 分享卡、引导页、导入 prompt、空状态文案里的「题」：等用户改稿。
- `todayAc` / 今日清单改按完成事件：它要显示「AC 了但没记完成」的行，事件给不出来；等分享卡改稿时一起定。

## 8. 约束

- 请求：零新增 LeetCode 请求；GitHub 只在用户写 / 改卡时多出跟现有 `saveRecap` 同样的一次 commit。请求锁和黄金测试不变。
- 界面以设计稿为准，像素级照稿子的 class / 结构（`tests` 里已有的 DOM 测试照这个写）。
- 构建到临时目录；子项目做完统一构建进 `dist`。

## 9. 验证

- 单元：`currentCard` 三种情况；`createCard` 同网址去重、cardId 格式；`setSource` 拒 LeetCode；`platformNames` 往返；搜索合并去重；今天行的链接 / 难度空格子。
- DOM：笔记页三种状态、属性面板展开、选择页立即生效 / 改名、属性卡工具。
- 设计稿对照：用无头 Chrome 截图设计稿和 `harness/preview` 同一状态，人工比（记忆 verify-design-html-headless）。
