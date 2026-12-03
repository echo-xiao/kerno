// src/platforms/leetcode/limits.ts

/**
 * LeetCode 采集的两个上限。原来在 src/config.ts 的 CONFIG 里；采集 job 搬进适配器之后（spec
 * 2026-12-03-kerno-adapters-pipeline §6）platforms/ 不能 import config，于是搬到这里，CONFIG 引回去。
 * 单独一个小文件：config 进面板的包，不该顺带拖进采集的代码。
 */

/**
 * 首轮只回看几天。spec 的建议值是 30 天，但那是没量过的估值。实测这个账号约 58 条提交/天：
 * 30 天 ≈ 1700 条，而每条 AC 都要再查一次详情才能拿到题号和代码 —— 首连会卡几十分钟。
 * 先按 3 天跑通闭环；`coverage.incomplete` 会如实记下「更早的历史未采集」，
 * 不会把没采的部分冒充成零。真正该修的是「每条 AC 一次详情查询」，见 docs/acceptance.md。
 */
export const LC_LOOKBACK_DAYS = 3;

/** 一次采集最多翻几页列表（cursor.ts 的 startCapture）。采集 job 的请求上限 CAPTURE_MAX_REQUESTS（jobs.ts）由它算出来 */
export const LC_MAX_PAGES = 120;
