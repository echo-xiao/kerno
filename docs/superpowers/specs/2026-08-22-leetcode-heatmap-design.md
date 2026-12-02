# 首页热力图换成 LeetCode 刷题记录

2026-08-22

## 要解决什么

首页的热力图现在画的是**本地复习打分记录**：格子深浅 = 那天在 app 里打了几次分，数据来自 SwiftData 的 `ReviewLog`。

改成画 **LeetCode 的提交记录**：格子深浅 = 那天在 LeetCode 上提交了几次，和 leetcode.com 个人主页上那张图完全一致。

连带把首页的「连续天」也换成 LeetCode 的连胜。理由是热力图和连胜摆在同一块区域里，一个说刷题一个说复习，两个口径互相打架，读的人得先想一秒才知道哪个是哪个。

**「复习」那个计数不动**，它数的是 app 里的打分次数，LeetCode 那边没有对应的东西，换掉等于这个 app 不再记录自己被用过。

## 已经验证过的事实

用 `echo666` 对 `https://leetcode.com/graphql` 发过真实请求，200 返回：

```graphql
query userProfileCalendar($username: String!, $year: Int) {
  matchedUser(username: $username) {
    userCalendar(year: $year) {
      activeYears
      streak
      totalActiveDays
      submissionCalendar
    }
  }
}
```

- **不需要认证**。不带 cookie、不带 csrf token 一样返回。
- `submissionCalendar` 是个 JSON 字符串（不是对象），解开是 `{"unix秒": 提交次数}`。
- 接口**按年份分片**，`year` 必传才拿得到确定的一年；`activeYears` 告诉你哪些年有数据（这个账号是 2017、2020、2025、2026）。
- 返回当时的实测值：2026 年 48 个活跃日，`streak` 15，8/19 提交 48 次，8/20 提交 78 次。

## 拍过板的决定

### 数据从哪来

**app 启动时直接请求 LeetCode**，不做「打包进 content.json」的兜底。数据路径只有一条。

代价是接受了一个 GitHub 之外的外部依赖。收益是今天刷的题今天就能看到，而打包方案的新鲜度取决于多久跑一次 `sync-all` 并 push。

### 用户名

**硬编码 `echo666` 在 app 里**。这个 app 只有一个用户，做成可配置是替不存在的人解决问题。

### 格子数什么

**提交次数**，和 LeetCode 官网一致。

明知道提交次数会被反复提交同一道题刷高（8/20 那 78 次不代表 78 道题），仍然照搬。理由是「和网页上看到的一样」比「口径更严谨」更重要——两个地方数字对不上是最难解释的 bug。

### 窗口

**保持 90 天**，不改成一年。

首页只有一屏宽，90 天正好铺满不用横向滚动。`HeatmapView` 的注释里专门否过滚动：`scrollable grid invites archaeology instead of practice`。

后果：90 天窗口跨元旦时要请求两个年份再合并，这个逻辑必须写。

### 时区

**照搬接口给的日期，不做时区矫正。**

LeetCode 按 **UTC** 分天，不按本地时区。太平洋时间下午 5 点之后的提交，在 LeetCode 那边已经算第二天。所以最右边那一格可能和本地的「今天」差一天。

不矫正的理由不是偷懒，是**矫正不了**：接口只给按天聚合的结果，拿不到每次提交的具体时刻，按本地时区重新分桶只能靠猜。猜出来的结果既和网页对不上，也不比原样更准。

### 连胜

**直接用接口返回的 `streak`**，不本地重算。

拿 UTC 分桶的数据用本地日历再算一遍，只会算出第三个和谁都不一样的数字。

## 架构

照 `ContentStore` 现成的模式，不发明新概念。新代码放在 `LCReview/Activity/`。

### `ActivityCalendar`

纯数据结构，`Codable`，直接当缓存格式写盘。

- `counts: [Date: Int]` —— 日期到提交次数
- `streak: Int`
- `fetchedAt: Date` —— 这份数据什么时候拿到的，「数据截至 X月X日」那行小字靠它

### `ActivityTransport` / `HTTPActivityTransport`

协议 + 实现。协议按年份取一年的日历；实现真的发 GraphQL 请求。

分开是为了测试：测试里塞假 transport，就能把「拉成功」「拉失败」「跨年合并」「返回垃圾」全测掉而不碰网络。`ContentStore` 就是这么测的。

### `ActivityStore`（actor）

- 算出 90 天窗口跨了哪几个年份
- 逐年请求、合并
- 成功则写缓存
- 失败则回退到缓存
- 对外只暴露一个方法，返回「日历 + 这份是不是旧的」

缓存写在 Documents 目录下，和 `ContentStore.defaultCacheURL()` 同一套路。

### 改到的现有代码

| 文件 | 改动 |
|---|---|
| `Summary/Summary.swift` | 删 `streak(logs:)`、`heatmap(logs:)`、`dailyCounts(logs:)`；留 `totalReviews(logs:)` |
| `Summary/Summary.swift` | `HeatmapCell` 删掉 `isBeforeStart` 字段 |
| `Model/AppSettings.swift` | `startDay` 变成没人用，删 |
| `AppState.swift` | 多发布热力图数据和「数据截至什么时候」 |
| `Views/HomeView.swift` | 热力图上方加一行小字，只在数据旧或缺失时出现 |
| `Views/HeatmapView.swift` | 不再读 `isBeforeStart`，所有格子都是真数据 |

**为什么删 `isBeforeStart`**：它存在的意义是区分「app 还没装的日子」（画空白）和「装了但没复习的日子」（画最浅色）。换成 LeetCode 数据后，这个账号 2017 年就在刷题，90 天窗口内不可能有「数据还不存在」的日子，这个区分没有意义。`AppSettings.startDay` 当初就是为它存在的，跟着一起删。

**会删掉的测试**：`SummaryTests` 里那批夏令时测试（`testStreakSurvivesSpringForwardTransition`、`testHeatmapCellCountSurvivesSpringForwardTransition`、`testSpringForwardDayIsTwentyThreeHoursInLosAngeles` 等）。不是它们写得不好，是连胜和热力图的日期推算逻辑不在本地了，它们守着的代码不存在了。`totalReviews` 相关的测试留着。

### 删 `startDay` 会动 SwiftData 的 schema

`AppSettings` 是个 `@Model`，删掉 `startDay` 就是改 schema。app 已经装在手机上并且有数据了，所以这不是纸面问题。

项目里没有 `VersionedSchema` / `SchemaMigrationPlan`，schema 每次启动从当前模型类型推断（`LCReviewApp.init` 里有注释写明）。删属性属于 SwiftData 能自己推断的轻量迁移，正常情况下不会出事；万一出事，表现是启动时落到 `DataStoreFailedView`，不会崩，但复习进度得删 app 重装才能恢复。

**实现时必须验证**：改完之后**覆盖安装**到那台已经有数据的手机上（不要先卸载），确认能正常启动、`sessionLength` 的设置还在。只在模拟器全新安装上跑通不算数——全新安装根本不走迁移这条路。

## 失败处理

三种失败，三种表现，措辞必须不一样：

**拉失败但有缓存** —— 画缓存里的图，顶上一行「数据截至 8月20日」。最常见的情况（没信号）。

**拉失败且从来没成功过** —— 只有刚装完 app 又正好没网才会遇到。画空网格，配一行「暂时拿不到 LeetCode 数据」。

这两条的文案**不能一样**。「有数据但旧了」和「根本没数据」写成同一句话，看到的人会以为自己真的三个月没刷题。

**接口返回了但内容看不懂**（字段改名、返回 HTML 错误页）—— 当成失败，走上面两条。不做部分解析，半份日历比没有更误导。

### 拉取时机

每次 app 进入前台拉一次。

不做定时轮询，不做下拉刷新——一天打不开几次，多这个手势是给自己找活干。

请求 10 秒超时。拉的过程中首页照常显示（缓存的图或空网格），不转圈、不挡路。

## 测试

全部用假 transport，不碰真网络：

- 正常返回能解析成正确的格子
- 跨年时请求了两个年份并且合并正确
- 网络失败时回退到缓存，并标记为旧
- 完全没有缓存时不崩，给出空网格，且文案是「拿不到」那一句而不是「数据截至」
- 返回垃圾数据时当失败处理，而不是解析出半份日历

另外做一次**真实接口的冒烟检查**：跑一次、手工确认、不进自动化测试。Task 7 对 content.json 的地址就是这么干的。理由是这个接口不归我们管，放进日常测试等于让别人的服务决定我们的测试红绿。

## 明确接受的风险

这个改动之后，首页的热力图和连胜依赖一个第三方的、没有任何稳定性承诺的接口。LeetCode 哪天改了字段名，热力图会静默退化成「永远显示缓存」，而且不会有任何报错提示。

上面的设计保证它不崩、不说谎（旧数据一定标注为旧），但保证不了它一直有数据。这是选择直连必然要接受的，不是设计缺陷。
