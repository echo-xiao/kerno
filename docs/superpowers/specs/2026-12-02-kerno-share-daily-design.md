# 分享图 · 第一片：每日清单卡与 PNG 导出

**日期**：2026-12-02
**上游**：
- 架构规格 `docs/2026-11-16-leet-jounry-architecture-spec.md` §12（统计与两种分享图）、§13（日夜主题）
- `docs/superpowers/specs/2026-12-01-kerno-chrome-tail-design.md` 第四节（分享图要定的那件事）
- 设计稿 `docs/design/leet-jounry-ui.html`：CHROME 节 01 屏（「今天」标题栏）、分享节 02 卡

**代码**：`kerno-ext`

---

## 一句话

「今天」tab 标题栏右边加一个 `···`，里面一项「分享」：弹出今天的提交清单卡预览，
可以保存成 PNG 或复制图片。出 PNG 的那条管线这一片建好，下一片的单题题解卡直接复用。

## 分两片

| 片 | 入口 | 卡 | 新增的读 |
|---|---|---|---|
| **本片** | 「今天」的 `···` →「分享」 | 每日清单卡 | **无** —— 全是本地 IndexedDB |
| 下一片 | 「本题」的 `···` →「分享」（现在是灰的） | 单题题解卡 | `prompt.md`、`solution_*`（要过请求闸） |

先做清单卡，是因为它不碰网络：导出管线（PNG、保存、复制、深浅色）能在没有
限流风险的前提下先跑通、先上真机。

## 已定的决定

| 决定 | 理由 |
|---|---|
| 「今天」和「本题」的分享**各管各的**，都放在各自 tab 标题栏的 `···` 里，菜单项都只叫「分享」 —— 在哪个 tab 就分享哪个 | 用户 2026-12-02 定。设计稿原来「今天」是一个直接的打卡按钮，统一成 `···` 是为了两个分享在同一个位置找；设计稿已同步改 |
| 卡头署名用 **LeetCode 用户名** | 本地已有（kv `coverage.account`，每次采集都写），零新请求、零新设置项 |
| PNG 走 **SVG `foreignObject` → canvas**（chrome-tail 第四节的方案 C，取代原建议 A） | 用浏览器自己的排版：预览和导出是同一次渲染，§12 的「同一组 token」自动成立；零依赖。前提已满足：字体全是系统字体，题解里的图已是 base64 |
| 提交时间写**绝对时刻** `21:43`，不写「2 小时前」 | 图片是静态的，相对时间过一会儿就错了。设计稿已同步改 |
| 保存走 `<a download>` + blob URL | 不加 `downloads` 权限 |

## 卡里有什么（§12）

> **2026-12-02 第二片改了这张卡**：题目行改用「今天」队列行（旗标、题名、右边难度），去掉提交时间 / 结果 / 次数三列和表头，卡宽改成面板宽 330。见 `2026-12-02-kerno-share-recap-design.md`。下面「四列」的描述是第一片的历史。

数据全部来自本地 IndexedDB 的 `submissions` 和题库（`library`），**不发任何网络请求**。

- **范围**：`activityDay(submittedAt, policy.timezone) === 今天` 的提交，**含未 AC 的**；
  `problemId === null`（待分类）的不进卡 —— 没有题号就没有标题可写
- **一题一行**，按该题当天最后一次提交时间倒序
- **四列**
  - 最近提交：该题当天最后一次提交的当地时刻 `HH:mm`
  - 题目与难度：`<题号>. <标题>` + 难度。标题、难度取题库；题库里没有的退回 slug、难度写「未知」
    （和面板现有的 `difficultyOf` 同一个口径）
  - 最近结果：该题当天**最后一次**提交的结果。AC 写 `Accepted` 并带 ✓；否则原样写
    LeetCode 的 `status`（`Wrong Answer`、`Time Limit Exceeded`……）
  - 提交次数：该题当天的提交条数，列名照设计稿
- **卡头**：LeetCode 用户名 + `YYYY.MM.DD · 今天的练习` + Kerno 标。用户名缺失（从没采集过）时只留日期
- **卡尾**：「今天完成 N 道题」，N = 当天**至少 AC 一次**的去重题数（§12）；右边按难度分：
  `Easy a · Medium b · Hard c`，只数这 N 道
- **样式**：设计稿 `.share-daily`，交替行底色，按当前外观（浅 / 深）

一个注意点：「完成 N 道」数的是 AC，不是复习完成事件。§12 明说「完成练习、获得 AC、
提交次数是不同事实」，这张卡讲的是「今天做了哪些题」，所以按 AC 数。

## 交互

1. 「今天」标题栏右边 `···`，菜单一项「分享」。今天没有可进卡的提交时，这一项**禁用**
   并带原因「今天还没有提交」—— 和「本题」菜单里禁用项的写法一致
2. 点它 → 面板里盖一层**预览**：卡本身 + 下面一排「保存图片 / 复制图片 / 关闭」
   - 预览可以滚动；导出的是**完整**的卡，不受预览高度影响
   - Esc 和「关闭」都关掉；预览开着时后台推来的新状态照常重画卡（今天又交了一题，卡跟着多一行）
3. **保存图片**：生成 PNG → 下载为 `kerno-YYYY-MM-DD.png`
4. **复制图片**：`navigator.clipboard.write([new ClipboardItem({"image/png": blob})])`。
   `ClipboardItem` 不存在时这个按钮**不显示**（§12「能力不足时只留保存图片」）。
   写失败（比如面板失焦）时按钮旁边说一句「没复制成，用保存吧」，不弹窗
5. 生成中按钮显示「生成中…」并禁用，防连点

## 怎么出 PNG：`panel/export/png.ts`

一个函数，只做一件事，和卡的内容无关：

```ts
export async function nodeToPng(node: HTMLElement, opts: { css: string; theme: "light" | "dark"; width?: number; scale?: number }): Promise<Blob>
```

1. 克隆节点；放进离屏的 700 宽容器，量出完整高度（不是预览容器的可视高度）
2. 拼一个 SVG：`<foreignObject>` 里放克隆，前面一个 `<style>` 放 `panel.css` 的全文；
   根元素带上当前的 `data-theme`，深浅色才和面板一致
3. SVG 序列化成 data URL → `Image` → 画到 `scale` 倍（2×）的 canvas → `canvas.toBlob("image/png")`
4. 导出前等克隆里所有 `<img>` 的 `decode()` 完成 —— 这一片的卡里没有图，但下一片
   的题解卡有，§12 要求「导出前要等它们加载完」，这条现在就写进管线

`panel.css` 的全文怎么拿：`fetch(chrome.runtime.getURL("panel.css"))`，读扩展自己的包内文件，
**不是网络请求**，不碰 D7（面板不发网络请求）的约束。

## 代码放哪

| 层 | 文件 | 做什么 |
|---|---|---|
| 后台 | `background/state.ts` | 新增 `daily`（`DailyList`）：从本地库算好行和汇总，放进 `PanelState` |
| 纯逻辑 | `practice/dailyList.ts`（新） | 聚合规则：一题一行、最后结果、当日次数、去重 AC 数、按难度分。纯函数，后台调用 |
| 面板视图 | `panel/view.ts` | `···` 菜单项与禁用原因；把 `daily`（`DailyList`）转成卡要显示的文字 |
| 面板 DOM | `panel/shareDaily.ts`（新） | 卡的 DOM、预览层、三个按钮。不往已经 1300 行的 `dom.ts` 里塞；`dom.ts` 只加 `···` 的接线 |
| 导出 | `panel/export/png.ts`（新） | 上面那个函数 |
| 样式 | `public/panel.css` | 从设计稿搬 `.share-daily`、`.share-actions` 那几段 |

## 怎么验

**单测**
1. `dailyList`：同一题多次提交并成一行；最后结果取最后一次；当日次数；先 WA 后 AC 算完成、
   先 AC 后 WA 也算完成但「最近结果」写 WA；跨午夜的提交按 `policy.timezone` 归日；
   待分类（`problemId === null`）不进卡；题库里没有的题退回 slug
2. `view`：今天没有提交时菜单项禁用且带原因；有提交时可点
3. `shareDaily`（jsdom）：行数、交替底色的 class、卡尾数字、`ClipboardItem` 不存在时没有复制按钮
4. `png.ts`（jsdom）：生成的 SVG 里有 `foreignObject`、`<style>`、`data-theme`，尺寸取的是完整高度。
   canvas 在 jsdom 里跑不了，出图本身只能真机验

**真机**
1. 浅色、深色各导一张，颜色和面板一致
2. 20 行以上的长清单：预览要滚，导出的 PNG 完整、没有裁切
3. 复制图片后能直接粘进微信 / 备忘录
4. 下载目录里多一个 `kerno-YYYY-MM-DD.png`，2× 清晰
5. 预览开着时在 LeetCode 再交一题，卡多一行

## 不做

- 单题题解卡（下一片）
- 选日期（只分享今天）
- 任何平台入口、深链、「复制文案」（§12「不做平台入口」）
- 「X 天阶段成绩图」（§12 已作废）
