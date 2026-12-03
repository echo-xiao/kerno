# Kerno 通用产品：路线图

日期：2026-12-03 · 状态：路线已定，子项目 0 写 spec 中

## 1. 目标

Kerno 是「任何内容都能复习」的产品。LeetCode 只是其中一个来源适配器：它多一个完成信号（AC）和几项自动填的属性（题名、难度、公司、题型）。核心代码、数据模型、后台管线、界面文案都不认识 LeetCode。

用户 2026-12-03 定：
- 范围 = 代码 + 界面 + 改名（「把整个产品做一个通用产品吧，lc只是其中一个adpater的功能」「后台的管线，流程，代码架构，也改一下」）。
- 新名字 = **kerno**（本地目录、GitHub 代码仓库、设计稿文件名）。Chrome 加载的 `~/Desktop/code/kerno-ext/dist` 不动（记忆 chrome-loads-kerno-from-fixed-path）。
- 「先要清理现有代码」：清理排第一。
- 做法 = **逐步替换**：先把适配器接口一次定全，再一个模块一个模块把 LeetCode 代码挪进去；每一步测试全绿、扩展照常能用。不另起新核心，也不做动态插件。

## 2. 现状（2026-12-03 盘点）

- 运行时 LeetCode 已经是可选的：引导只要 GitHub，`tickBody` 只要 GitHub token + policy；LeetCode 开关默认开。
- 但核心仍按 LeetCode 的形状搭：
  - `ProblemMeta`（`problemId` 必填、`slug`、`difficulty`、`companies`、`firstAcceptedAt`）、`SubmissionRecord`、`Journey.domain: "leetcode"`。
  - 编辑器 / 草稿 / 题解缓存按题号：`draft:<problemId>`、`recap:<problemId>`、消息 `openEditor` / `saveDraft` / `saveRecap` / `discardDraft {problemId}`。
  - 难度是写死的枚举和筛选维度；公司 / 题型是特判的属性组。
  - outbox op `seedCards` / `void` / `recap` / `recapImport` 必带 `problemId`、`slug`。
- LeetCode 能力散在 `background/`：`pipeline.ts`（采集）、`backfill.ts`（历史回溯）、`catalog.ts`（题库）、`companies.ts`（标签回填）、`activeProblem.ts`（当前页）、`leetcodeSwitch.ts`、`tickRules.ts` / `tickGate.ts`（限流闸）。适配器接口 `PlatformAdapter` 只有 `match(url)`。
- `manifest.json` 常驻 `leetcode.com` 的 host 权限和 content script（`lc-watch.js`）。
- 界面：「题」「搜题」「题号」、`PROBLEM_URL`、写死的 Easy/Medium/Hard、分享卡写死 LeetCode、设置里单独一组 LeetCode。

## 3. 目标架构

```
src/
  core/        卡片、属性、复习排期、今天列表、清单 —— 只认 cardId
  sync/        outbox、git
  platforms/
    types.ts   适配器接口：match · cardIdFor · detectTab · poll（完成信号）· enrich（属性）· search · contentScripts
    leetcode/  采集 AC、回溯历史、题库、标签、lc-watch —— 自带请求节奏，走共用限流闸
    web/ note/ 内置：只有 match / cardIdFor；没有完成信号（保存 = 完成）
  background/  只做调度：心跳 → 每个启用的来源跑一轮 → 写 outbox
  panel/       按 CardView 渲染
```

前提不变（记忆 never-risk-rate-limits）：任何新的请求路径都过闸；重构不能让 LeetCode / GitHub 请求变多。

**在途的历史回溯不能断**（2026-12-03 用户：「我现在还有东西没有迁移完怎么办？已迁移 607 / 628 道 · 正在补」）：子项目 1 / 2 搬 `backfill` 和改 kv 键时，必须把本机的回溯状态（`historyBackfill` 的 target / offset / archived / oldestSeen / 退避）原样带过去，不能从头翻、也不能当成已补完。子项目 0 不碰回溯和本机数据。

## 4. 子项目与顺序

每个子项目单独 spec → plan → 实现，做完再开下一个。

| # | 子项目 | 内容 | spec |
|---|---|---|---|
| 0 | 清理 | 合入 Python 退休、删过期分支 / worktree、删死代码和跑完的一次性脚本、打开 `noUnusedLocals` | `2026-12-03-kerno-cleanup-design.md` |
| 1 | 核心通用化 | `ProblemMeta` → `CardMeta`；编辑器 / 草稿 / 消息 / 存储全按 `cardId`；难度、公司、题型变普通属性；IndexedDB 和 kv 迁移；收掉旧 meta 兼容分支 | 待写 |
| 2 | 适配器 + 后台管线 | 接口定全；LeetCode 的采集、回溯、题库、标签、当前页识别、content script 挪进 `platforms/leetcode/`；心跳改成按来源轮询、共用一个闸；加 `web` / `note` 内置适配器 | 待写 |
| 3 | 界面通用化 | 文案去「题」；设置里「来源」区取代 LeetCode 组；分享卡按来源；`manifest` 的 LeetCode 权限改成启用时申请 | 待写 |
| 4 | 改名 kerno | 本地目录、GitHub 代码仓库、设计稿文件名、README、扩展描述 | 待写 |

1、2 是重活，3 跟着 1、2，4 最后做（先改路径会让在途的分支和 worktree 一起乱）。
