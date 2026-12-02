# Kerno · 分享第二片：单题题解卡 + 每日卡瘦身

日期：2026-12-02 · 状态：用户已定（对话里逐条拍板），待实现
上一片：`2026-12-02-kerno-share-daily-design.md`（每日卡 + PNG 管线）
设计稿：`docs/design/leet-jounry-ui.html` 的「分享」节（01 单题、02 每日），已按本文改好

---

## 一句话

「本题」的 `···` →「分享」点亮：卡就是屏幕上那张题解卡本身。顺手把每日卡瘦成
「难度 + 题名 + 汇总」，两张卡都按设计系统对齐字号、行高、字重、间距。

## 已定的决定

| 决定 | 理由 / 出处 |
|---|---|
| 单题卡**只有题解**：「题解」标签、文档标题（`# … · 复盘`）、完整正文和图。不带题意、代码、链接，没有勾选条 | 用户 2026-12-02：「只要这个题解就好了」。取代架构规格 §12 原来的「三层、题意必选」 |
| 去掉 1天 / 3天 / 7天，正文不收不裁 | 那是复习控件，不是内容；§6.3「分享卡不收」 |
| 卡底一行：LeetCode 用户名 + 难度 + Kerno 标 | 用户：「方便写难度就难度吧，lc 的用户名」 |
| **零新请求**：题解用面板已经读好的 `RecapState`（含 base64 图），难度取本地题库，用户名取 `coverage.account` | 记忆「never-risk-rate-limits」；用户「点击分享才读」—— 读都不用读 |
| 预览里**点卡片进题目页**（`window.open`，和队列行 `<a target=_blank>` 同一条路；后台 `openUrl` 只放行 github.com，不走它） | 用户 2026-12-02。PNG 是图，点不了；只管预览。卡不用 `<a>` 包：题解正文里本来就可能有链接，`<a>` 套 `<a>` 不合法 |
| 每日卡题目行**就是「今天」队列行 `.q`**：旗标（✓ 最后一次 AC、· 没过）、题名、右边难度，斑马纹 `.alt`；删「最近提交 / 最近结果 / 提交次数」三列和表头 | 用户 2026-12-02：先要「只放题目、难度」，最后定「跟插件一样」 |
| 每日卡卡头文字不变：`用户名  YYYY.MM.DD · 今天的练习` | 用户先改成「复习」又改回「练习」 |
| 两张卡宽 = **面板宽 330**（`EXPORT_WIDTH` 700 → 330，CSS `width: var(--panel-w)`） | 用户：「为啥感觉卡片更宽」—— 390 比面板里那张宽 60，换行对不上。330 时卡和面板里那张逐字同一处换行 |
| 字号、行高、字重、间距、圆角按设计系统 | 用户：「统一字体大小、磅重、间距」。明细见下 |
| `.chip` 字重 500 → 600（全局） | 设计系统 §3.3：中文只用 400 / 600。插件里所有标签都会变 |

## 两张卡长什么样（数值即实现值）

共同：面板字阶（`--t-*` 20/16/13/11），`line-height` 默认 `--lh-snug`（1.4），
圆角 `--r4`（面板 CSS 补上这个 token），背景 `--card`，`font-family: var(--sans)`，宽 `--panel-w`（330）。

**单题卡 `.share-recap`**
- 内距 `--s4 --s4 0`；里面就是 `.recap`（同一套 `.recap-head` / `.chip` / 标题 / `.recap-body` 样式）
- 正文行高 `--lh-body`（1.7）—— 和「本题」那屏一样，因为是同一条 CSS
- `.share-foot`：上下 `--s4`；左边 `<b>用户名</b>` + 难度（`--t-meta`，400），右边 `.share-mark`
- 用户名缺（从没采集过）→ 只留难度；难度缺（题库里没有）→ 不显示，不算错

**每日卡 `.share-daily`**
- 卡头 / 卡尾内距 `--s4`
- 每行就是 `.q`：旗标栏 14px、题名 `--t-body` 600、右边 `.qsub` 难度 `--t-meta`；行高 `--h-row`，斑马纹 `.alt`
- 和队列行只差三处：长题名换行不省略；不是链接（`cursor: default`）；✓ 用 `--accent-text`
- 卡尾「今天完成 N 道」只数 AC

## 交互

1. 「本题」`···` 的「分享」：`recap.blocks !== null` 时可点；否则禁用，原因用 `emptyText`
   （「这道题还没写题解。」/「题解读不回来 …」）
2. 点了 → 同一个预览层（保存图片 / 复制图片 / 关闭），文件名 `kerno-<题号>-<slug>.png`
3. 预览开着时后台推新状态（比如题解刚在编辑器里保存）→ 卡原地重画
4. 切 tab、换题 → 预览关掉，回来不自己冒出来
5. 预览里点卡片（或聚焦后回车）→ `window.open` 打开 `https://leetcode.com/problems/<slug>/`

## 代码放哪

| 层 | 文件 | 做什么 |
|---|---|---|
| 后台 | `background/state.ts` | `RecapState` 加 `difficulty`（`entry` 已经读出来了，零新读） |
| 视图 | `panel/view.ts` | `ShareDailyView` 行只剩 `id / title / difficulty`；新 `ShareRecapView`、`shareRecapFor`；`shareRecap` 菜单项按 `blocks` 解禁 |
| 卡 DOM | `panel/shareDaily.ts` → 改名 `panel/share.ts` | `dailyCard` 瘦身；新 `recapShareCard`；`sharePreview` / `updateSharePreview` 收一个已建好的卡，不再认死 `.share-daily` |
| 接线 | `panel/dom.ts` | `ui.shareOpen: "daily" \| "recap" \| null`；`recapHandlers` 加 `shareRecap` |
| 导出 | `panel/export/png.ts` | `EXPORT_WIDTH` 330（= `--panel-w`） |
| 样式 | `public/panel.css` | 每日卡按上表改；加 `.share-recap`；`.chip` 600 |

`renderBlocks` 复用：单题卡的标题和正文与 `recapCard` 走同一个函数，不另写排版。

## 怎么验

**单测**
1. `view`：`shareRecap` 有题解可点、没题解 / 读失败禁用且带原因；`shareRecapFor` 的用户名、难度、文件名、URL；每日行四字段（id / title / difficulty / accepted）
2. `share`（jsdom）：每日卡的行是 `.q`（旗标、题名、难度），没有表格；
   单题卡有 chip、标题、正文、页脚；没有 `.nextup`；点卡调 `open(url)`
3. `state`：`recap.difficulty` 取题库
4. `tokens`：两张卡 `width: var(--panel-w)`；`.chip` 600

**真机**
1. 「本题」分享 → 预览 → 保存，PNG 里正文完整、图在、浅深色一致
2. 预览里点卡片 → 新标签页打开题目
3. 每日卡：行和「今天」队列一模一样，长标题换行
4. 面板里「题解」标签变 600，没别的地方被挤歪

## 不做

- 英文设计稿（用户：先不改英文）
- 任何平台入口、深链（§12「不做平台入口」）：Reddit / X / 微信 / 小红书 / Discord 都走「复制图片 → 粘贴」或「保存图片 → 上传」
- 设计稿里的示例用户名 `echo-lc` 不换（仓库公开）
