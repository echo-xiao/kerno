# Python 退休：职责清单（阶段 5 第 7 步）

依据：`2026-12-02-kerno-any-content-review-design.md` §11、`2026-12-02-kerno-cards-and-onboarding-design.md` §8 / §11。

删之前逐条核对：Python 管线（`lc_review/`、`scripts/sync_daily.sh`、launchd plist、`tests/` 里测它的部分、`pytest.ini`）做过的每件事，现在谁做。

结论用四种：

- **插件**：`kerno-ext/src` 里有对应代码（已 grep 核对，给出文件）。
- **不做（Notion）**：Notion 不再同步。
- **冻结**：只写 `Problems/` 或 `app/content.json`，这两样停在最后一版（content.json 4 版、414 题）。
- **GAP**：没人接。

| # | Python 做的事 | 在哪 | 现在 |
|---|---|---|---|
| 1 | 定时跑（每天 3:00，launchd），只在 `main` 上跑，日志留 14 天 | `scripts/sync_daily.sh`、`scripts/com.echoxiao.leetcode-journey.sync.plist` | **插件**：`chrome.alarms` 心跳（`background/index.ts`），闸在 `background/tickGate.ts`。不再有夜间批处理 |
| 2 | 失败弹 macOS 通知 | `sync_daily.sh` `notify()` | **插件**：面板里的提示 / 状态（`background/notice.ts`、`background/notify.ts`）。不再有系统通知 |
| 3 | 生成物 commit + `pull --rebase` + push 到本仓库 `main` | `sync_daily.sh` | **插件**：写的是数据仓库 `kerno-data`，经 outbox 提交（`sync/outbox.ts`、`sync/commitPlan.ts`、`sync/gitClient.ts`）。本仓库不再有自动提交 |
| 4 | LeetCode 登录过期检测（空用户名 / 0 题就报错退出） | `collect/sync_new.py` `require_session` | **插件**：`capture/lcClient.ts` `userStatus` → `signedOut`，`background/pipeline.ts` 停采集并在面板提示 |
| 5 | 抓新 AC 的题（全量 AC 列表对比本地文件夹） | `collect/sync_new.py`、`sources/leetcode_api.py` | **插件**：按提交列表增量采集（`background/pipeline.ts`、`capture/cursor.ts`），历史回溯 `background/backfill.ts` + `capture/backfill.ts` |
| 6 | 下载每个 AC 版本的代码 → `solution_*.py` | `sync_new.py`、`refresh_problem.py` | **不做（用户定，2026-12-02）**：插件不存代码（`commitPlan.ts` 注释「不存代码」）。旧代码留在 `Problems/`（冻结）|
| 7 | 题面（中文站 / 英文站）→ `problem.md` | `leetcode_api.get_problem_details`、`write_problem_files` | **不做**：卡片不存题面，面板给 LeetCode 链接（旧 spec §8）。旧题面在 `Problems/`（冻结）|
| 8 | 标题、难度 | `problem.md`、`README_CN.md` | **插件（部分）**：回溯路径从题目清单补标题 / 难度（`background/backfill.ts` 用 `capture/lcCatalog.ts`）；实时采集的新题 `seedMeta` 写 `title: slug`、`difficulty: null`（`background/pipeline.ts`）。见 GAP-2 |
| 9 | 题型：LeetCode tag → 12 大类（`classify_question`），以及手标 `yaosu_map.tsv`（303）+ 模型推断 `inferred_tags.tsv`（99） | `leetcode_api.py`、`sources/technique_tags.py`、`data_elements/` | 已有 414 题的题型 2026-11-28 迁进 `kerno-data`。**新题：GAP-1**（`seedMeta` 写 `techniques: null`，插件里没有任何地方再填它）|
| 10 | 公司标签 | —（Python 从来没做） | **插件**：`background/companies.ts` + `capture/lcClient.ts` `companyTags`（按批、失败 24 小时不重问）|
| 11 | 最近 / 第一次 AC 时间 → `Problems/_ac_times.json`、`_first_ac.json` | `collect/ac_times.py`、`refresh_ac_times.py`、`backfill_ac_times.py` | **插件**：`meta.firstAcceptedAt` / `lastAcceptedAt`（`sync/commitPlan.ts` `applyCaptured`，种子在 `pipeline.ts` `seedMeta`）。两个 json 文件冻结 |
| 12 | 解法换了结构就重抓代码、重生成伪代码和要素（AST 比对） | `collect/refresh_changed.py`、`refresh_problem.py`、`build/code_shape.py` | **不做**：不存代码就没有可比的。插件内去重是旧 spec §5 的事，不依赖这里 |
| 13 | Claude 生成「解题思路与伪代码」→ `pseudocode.md` | `leetcode_api.ai_analyze_all_versions` | **不做**：插件不调模型；复盘是用户自己写的 `card.md`。旧文件在 `Problems/`（冻结）|
| 14 | 要素表：18 种题型各自的槽位问题 + Claude 逐题作答 → `answers.json` → `elements.md` | `build/element_essentials.py`、`elements_build.py`、`elements_render.py` | **不做**：插件没有要素这一层。旧 `elements.md` 在 `Problems/`（冻结）；题型问题清单只留在 git 历史里 |
| 15 | Notion 复盘页 → `Problems/*/review.md` | `exports/sync_review_md.py`、`fupan.py`、`notion_pages.py` | **不做（Notion）**。复盘改在面板里写 `card.md`（`panel/editor.ts`，路径 `domain/paths.ts` `recapPath`）；从 Notion 导出搬旧笔记走导入（`content/importRecaps.ts`）|
| 16 | Notion 复习表：新题建行、复盘写回「复盘」列 | `collect/sync_new.py` `register_in_notion`、`exports/sync_fupan.py`、`sources/notion_api.py` | **不做（Notion）** |
| 17 | 打包 `app/content.json` 给 iOS app（GitHub Raw 下载）| `exports/app_export.py` | **冻结**：文件留在原处，app 照旧能下（`app/ios/LCReview/Content/ContentStore.swift` 只读这个 URL）。改读数据仓库另议（旧 spec §11）|
| 18 | Anki 牌组 `anki/elements.tsv` | `exports/anki_export.py` | **不做**：手动命令、不在日常流程里；插件明确不做 Anki 式打分（`practice/reschedule.ts` 注释）。数据源 `Problems/` 冻结 |
| 19 | `.env` 读取（LeetCode cookie、Claude、Notion 密钥） | `config.py` | **插件**：用浏览器自己的 LeetCode 登录态；GitHub 走设备授权（`auth/deviceFlow.ts`）。不再需要 `.env` |
| 20 | 路径常量 | `paths.py` | 随包删除 |

## 引用到 Python 的其他地方

| 位置 | 处理 |
|---|---|
| `app/ios/LCReview.xcodeproj` | 没有 Run Script 阶段、不调 Python（grep `shellScript` / `lc_review` 无结果）。`app/content.json` 不动，iOS 构建不受影响 |
| `app/ios/LCReview/Model/Content.swift` 注释提到 `lc_review/app_export.py` | 只改注释：说明导出器已退休、文件冻结 |
| `app/ios/LCReviewTests/Fixtures/generate_baseline.py` | 独立脚本（只依赖 `fsrs`），不碰 `lc_review`，保留 |
| `tests/test_three_layers.py` | 检查设计稿 / 文档措辞和 `Problems/*/pseudocode.md` 还在，不 import `lc_review`，保留 |
| `.gitignore` | 删 `anki/`、`/data/`、`review_state.json`（生成它们的代码都没了）。`.env`、`logs/` 保留：本机还有这两份残留，不忽略会冒成未跟踪文件 |
| `docs/superpowers/specs/` 里旧 spec 提到 `lc_review` | 历史记录，不改 |
| launchd 任务本身（`~/Library/LaunchAgents/…`） | 仓库里不动本机。README 写了手动卸载步骤。**不卸的后果**：3 点照样触发，脚本已不存在，只在 `logs/launchd.err` 里记一行失败，不会再提交 / push |

## GAP

- **GAP-1 新题的题型没人填。** `seedMeta` 写 `techniques: null`，插件里没有回填路径（公司有 `companies.ts`，题型没有）。§11 说「公司 / 题型（插件补）」—— 题型这一半不成立。
  不是删 Python 造成的：Python 只往 `Problems/` 和 `content.json` 写题型，从来没写过 `kerno-data`；留着它也补不上。影响：新题在「题型」筛选里落空。要补得另写一个和 `companies.ts` 一样带闸的回填（`question.topicTags`），或者沿用 Python 的 12 类映射。
- **GAP-2 实时采集的新题标题 / 难度是空的。** 回溯路径从题目清单补了，实时路径 `seedMeta` 是 `title: slug`、`difficulty: null`。同样不是 Python 的回归。

两条都不影响日常使用（采集、排期、复习、复盘都不依赖题型 / 难度字段），所以照常删。

## 删了什么

- `lc_review/`（整个包，含 `data_elements/`：手标题型表、要素答案 —— 已迁进 `kerno-data` 的部分不受影响，其余在 git 历史里）
- `scripts/sync_daily.sh`、`scripts/com.echoxiao.leetcode-journey.sync.plist`
- `tests/` 里测 `lc_review` 的 12 个文件、`tests/conftest.py`、`tests/fixtures/`
- `pytest.ini`（只定义了一个 `network` 标记，给 LeetCode 联网测试用）

不动：`app/`（含 `content.json`）、`Problems/`、`kerno-ext/`、`docs/`、`tests/test_three_layers.py`。
