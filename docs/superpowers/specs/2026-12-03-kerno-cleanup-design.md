# Kerno 子项目 0：清理 —— 设计

日期：2026-12-03 · 状态：已完成（2026-12-03） · 总体 spec：`2026-12-03-kerno-generic-product-design.md`

## 1. 目标

动结构之前先把仓库清干净：没人用的、跑完了的、残留的都处理掉。做完以后 `feat/any-content` 上：
- 只剩在用的代码；`tsc` 打开 `noUnusedLocals` / `noUnusedParameters` 也能过。
- 过期分支和 worktree 没了。
- spec 里写的「已完成」和代码对得上。

**不做**：不改行为、不改数据格式、不动 IndexedDB / kv、不改文案。凡是要动数据的清理（旧 meta 兼容分支、一次性本机迁移）都留给子项目 1，和那边的迁移一起做。

## 2. 清理项

### 2.1 Python 退休的残留

Python 退休其实已经在当前分支上了：`83545f4`（和 `feat/python-retirement` 上的 `49e4707` 内容相同，`git merge-tree` 合出来和 HEAD 一样）。剩下的只是没被跟踪的残留和一个没人跑的测试：

- `lc_review/`：只剩 `__pycache__/` 和 `.DS_Store`（不被 git 跟踪），整个目录删掉。
- `tests/`：`test_three_layers.py`（被跟踪）是 pytest 测试，pytest 已随 Python 退休删掉，没有调用者了 —— 删；`tests/__pycache__/` 一起删。
- launchd 任务本机已经没有加载（`launchctl list` 查过），不用另做卸载。
- `app/`（iOS 和 `content.json`）、`Problems/` 留着（记忆 keep-problems-dir；iOS 改读数据仓库另议）。

### 2.2 分支和 worktree

都已经完整合进当前分支（`HEAD..分支` 为 0）：

| 分支 | 位置 | 处理 |
|---|---|---|
| `feat/platform-adapter`、`feat/cards-onboarding`、`feat/notes-layer` | 本地 | 删 |
| `feat/python-retirement` | 本地 + `.claude/worktrees/agent-a20f8b80a980e51bc` | 内容已在 `83545f4`，删 worktree 和分支 |
| `worktree-agent-a20f8b80a980e51bc` | 本地 | 删 |
| `origin/feat/cards-onboarding`、`origin/feat/notes-layer`、`origin/feat/app-content-pipeline`、`origin/rename/kerno` | 远端 | 删远端分支是对外操作，**动手前单独问一次** |

`origin/rename/kerno` 是 11-17 那次改名尝试，落后 671 个 commit，和子项目 4 无关。

### 2.3 死代码

用 `tsc --noUnusedLocals --noUnusedParameters` 加一个「导出了但别处没用」的扫描找出来的（knip 要现下载，被权限拦了）：

- 没用的 import：`src/sync/commitPlan.ts` 的 `recapPath`、`problemDir`、`solutionName`、`SolutionEntry`；测试里的 `installUrl`、`importPrompt`、`collect.test.ts:50` 的 `id`。
- 哪里都没用：`i18n/index.ts` 的 `getLang`，`practice/attrs.ts` 的 `READONLY_ATTRS`、`isReadonlyAttr`。
- 只有测试在用、产品代码不用：`background/library.ts` 的 `titleFromCard`，`panel/dom.ts` 的 `resetUiState`，`practice/attrs.ts` 的 `isHidden`，`panel/feedback.ts` 的 `FEEDBACK_TEMPLATE`。逐个看：确实是死功能就连测试一起删；是测试用的挂钩就留着。`_resetCatalogInflight` 是测试挂钩，留。
- 另外一百多个导出只在本文件里用，属于导出多了，**不改**。去掉 `export` 不减少代码，只会让 diff 变大。

最后在 `tsconfig.json` 打开 `noUnusedLocals` 和 `noUnusedParameters`，以后不再积累。

### 2.4 跑完的一次性脚本

| 文件 | 处理 | 依据 |
|---|---|---|
| `scripts/migrate-to-cards.mjs` + `tests/scripts/migrateToCards.test.ts` | **留**（执行时改） | 自己的数据仓库已经是 `cards/`，但产品还在用它：遇到 `problems/` 旧格式仓库时，`note.legacy` 文案和 `sync/outbox.ts` 叫人跑这个脚本。删它就得改文案，超出本次范围；子项目 3 改文案时再定 |
| `scripts/migrate-meta-v4.mjs` / `.ts` | 先查后删 | 本地克隆的 `kerno-data` 停在 v3，不能当证据。查法：`git -C ~/Desktop/code/kerno-data pull`（一次 GitHub 请求），看任一 `meta.json` 是否为 v4。是 v4 才删；同时 `metaCodec.ts` 对它的引用改掉 |
| `harness/measure-ladder-scroll.mjs`、`harness/measure-meta-read.mjs`、`harness/measure-meta-read.console.js` | 删 | 一次性测量，结论已写进 spec / plan |
| `harness/migrate-mark.mjs` | 留 | 数据里还有 `==`（例如 `lc-0254`），没法确认迁移做完 |
| `harness/compare-deck.mjs`、`preview.ts`、`run-capture.mjs`、`probe-company-tags.mjs`、`measure-editor-height.mjs` | 留 | 还在用；`probe-company-tags` 和 `run-capture` 会发 LeetCode 请求，子项目 2 搬适配器时一起看 |

### 2.5 本机一次性迁移：不动

`background/cnLeftovers.ts`（撤 leetcode.cn 后的 kv 清理，今天刚加）和 `store/migrateV4.ts`（IndexedDB 换 `cardId`）每台装过的机器各跑一次。确认不了每台都跑过，删了就可能留下脏数据。留给子项目 1：那边本来就要做一次 IndexedDB / kv 迁移，到时候并进去一起收。

### 2.6 文档对齐

- `2026-12-02-kerno-any-content-review-design.md` 的进度写「7 已在 `feat/python-retirement` 完成」，改成「已合入 `feat/any-content`（`83545f4`）」。
- 被删的脚本还在旧 plan / spec 里被提到：旧文档是历史记录，**不改**。

## 3. 验证

每一步做完都跑：
- `npm run typecheck`（加了 `noUnused*` 之后也要过）
- `npm test` 全绿
- `node scripts/build.mjs` 能构建进 `dist`（记忆 build-straight-into-dist）

全部做完后，在 Chrome 里重新加载扩展，看一眼今天 / 笔记 / 设置三页能正常打开。

## 4. 请求

整个清理只多一次 GitHub 请求：2.4 那次 `git pull`。不碰 LeetCode。
