# 验收记录（架构规格 §15）

日期：
账号 / 仓库：
扩展 commit：

## harness 四项核对

在 Service Worker 控制台里跑 `harness/run-capture.mjs`：

| | 期望 | 实际 |
|---|---|---|
| 登录态 | `isSignedIn: true`，用户名对 | |
| limit 硬顶 | 请求 100 实返 **20** | |
| 列表时间戳 | 字符串秒 | |
| 题号 | 新题的 `questionId` ≠ `questionFrontendId` | |

任何一项变了，先改 `src/capture/lcClient.ts` 和它的测试，不要绕过去继续往下做。

## 第一次连接

- 期望：`journey.json` 的 `activeWriterId` / `captureEpochStartedAt` / `currentPolicyVersion`
  不再是 null；多出 `policies/pol-xxxxxxxxxxxx.json`；commit message 里有
  `Kerno-Op-Id:` 和 `Kerno-Writer:`
- 实际：
- 结论：

## 一道已有题的完整闭环

在 LeetCode 重做 414 道里任意一道，AC 之后：

- 期望：面板先「本地已保存 · 1 条待同步」，随后「已同步到 GitHub」；仓库里
  `activity/submissions/<当月>.jsonl` 和 `reviews/<当月>.jsonl` 各多一行、
  `type` 是 `ReviewCompleted`、该题 `schedule` 变成
  `{method:"interval", state:"scheduled", stage:1, dueAt:"<三天后>"}`、
  多一个 `solution_<submissionId>.<ext>`；`git diff` 里 `migratedFrom` /
  `promptOrigin` / `techniques` / `title` 一字未改
- 实际：
- 结论：

## 完成去重

同日同题连交三个 AC。

- 期望：三条都进 `activity/submissions`，`reviews` 只多一条，`stage` 只推进一次
- 实际：
- 结论：

## 队列耐久

本地完成后立刻关浏览器（或在 chrome://extensions 里停掉 Service Worker），再打开。

- 期望：仍显示已完成待同步，并自动补推；本地已完成与远端已同步可区分
- 实际：
- 结论：

## Git 并发

两步：

1. 在 `kerno-data` 手动改一个无关文件（例如新建 `notes.md`）并推上去，然后让扩展同步一次
   - 期望：`notes.md` 还在，内容未变
   - 实际：
2. 制造过期 base：同步开始前手动推一个 commit
   - 期望：422 `not a fast forward` → 重读 HEAD 重建 → 推成功；没有 force push
   - 实际：
- 结论：

## 未测的

- **真实并发**（另一个写端同时推进同一题）：本片未测，不声称已测
- **离线叠加**、**跨日归属**、**规则重建**：依赖 `plans/`，等下一片
- **首次回溯 30 天**这个取值是估的，不是测出来的：实测 20.5 天 1200 条 ≈ 88 页请求。
  在真账号上量一次首连耗时再决定要不要调
