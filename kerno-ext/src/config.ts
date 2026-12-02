declare const __GITHUB_CLIENT_ID__: string;
declare const __GITHUB_APP_SLUG__: string;

export const CONFIG = {
  githubClientId: typeof __GITHUB_CLIENT_ID__ === "string" ? __GITHUB_CLIENT_ID__ : "",
  /** App 的 slug（github.com/apps/<slug>），拼安装链接用。和 client id 一样构建时注入 */
  githubAppSlug: typeof __GITHUB_APP_SLUG__ === "string" ? __GITHUB_APP_SLUG__ : "",
  // 仓库不在这里了：2026-12-01 搬进 kv `repo`（background/repo.ts），由人在设置页选。
  // spec 的建议值是 30 天，但那是没量过的估值。实测这个账号约 58 条提交/天：
  // 30 天 ≈ 1700 条，而每条 AC 都要再查一次详情才能拿到题号和代码 —— 首连会卡几十分钟。
  // 先按 3 天跑通闭环；`coverage.incomplete` 会如实记下「更早的历史未采集」，
  // 不会把没采的部分冒充成零。真正该修的是「每条 AC 一次详情查询」，见 docs/acceptance.md。
  lookbackDays: 3,
  maxPages: 120,
  intervals: [1, 3, 7, 14, 30, 60],
  alarmPeriodMinutes: 5,
} as const;
