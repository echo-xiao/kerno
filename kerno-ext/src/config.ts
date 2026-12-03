import { LC_LOOKBACK_DAYS, LC_MAX_PAGES } from "./platforms/leetcode/limits.js";

declare const __GITHUB_CLIENT_ID__: string;
declare const __GITHUB_APP_SLUG__: string;

export const CONFIG = {
  githubClientId: typeof __GITHUB_CLIENT_ID__ === "string" ? __GITHUB_CLIENT_ID__ : "",
  /** App 的 slug（github.com/apps/<slug>），拼安装链接用。和 client id 一样构建时注入 */
  githubAppSlug: typeof __GITHUB_APP_SLUG__ === "string" ? __GITHUB_APP_SLUG__ : "",
  // 仓库不在这里了：2026-12-01 搬进 kv `repo`（background/repo.ts），由人在设置页选。
  // 采集的两个数归 LeetCode 适配器（platforms/ 不 import config），这里引过来给界面文案用
  lookbackDays: LC_LOOKBACK_DAYS,
  maxPages: LC_MAX_PAGES,
  intervals: [1, 3, 7, 14, 30, 60],
  alarmPeriodMinutes: 5,
} as const;
