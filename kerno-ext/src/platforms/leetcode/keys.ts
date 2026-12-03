// src/platforms/leetcode/keys.ts

/**
 * LeetCode 在本机 kv 里的全部键（spec 2026-12-03-kerno-adapters-pipeline §7）。
 *
 * 都收在 `lc:` 前缀下：以后别的来源各用各的前缀，键名不会撞，也一眼看得出是谁的。
 * 名字只在这里写一次，两种写法：
 * - `LC_KEY`：不带前缀。platforms/leetcode/ 自己经 `SourceHost.kv` 读写用它 —— host.kv 自动加 `lc:`
 *   （spec §4），这里再带前缀就成了 `lc:lc:…`。
 * - `LC_KV`：带前缀的完整键名，由 LC_KEY 拼出来。background/ 直接用 getKv / setKv 的地方、
 *   `LocalCtx.kv`（原始 kv 读）、store/db.ts 的 allLibrary 用它。
 * 旧名（`slugMap`、`lcCatalog`……）只出现在 store/ 的迁移里：IndexedDB v7 把它们搬过来。
 */
export const LC_PREFIX = "lc:";

export const LC_KEY = {
  /** LeetCode 开关（设置页） */
  enabled: "enabled",
  /** 上次跑 LeetCode 采集的时间（采集间隔闸） */
  lastRunAt: "lastRunAt",
  /** 上一轮看到的登录状态："ok" | "signedOut" | … */
  loginState: "loginState",
  /** 首轮采集跑过了（之后不再只回看 3 天） */
  firstRunDone: "firstRunDone",
  /** 首轮采集进度 */
  firstCapture: "firstCapture",
  coverage: "coverage",
  /** slug → 题号（采集见过的题） */
  slugMap: "slugMap",
  /** 历史回溯的进度（platforms/leetcode/backfill.ts 的 BackfillState） */
  historyBackfill: "historyBackfill",
  /** 题目清单（题号 / slug / 难度） */
  catalog: "catalog",
  catalogFailedAt: "catalogFailedAt",
  solvedCount: "solvedCount",
  /** 标签回填问过的卡 */
  topicsDone: "topicsDone",
  topicsFailCount: "topicsFailCount",
  companyFailedAt: "companyFailedAt",
} as const;

type Prefixed<T extends Record<string, string>> = { readonly [K in keyof T]: `${typeof LC_PREFIX}${T[K]}` };

/** 带 `lc:` 的完整键名：`LC_KV.slugMap === "lc:slugMap"` */
export const LC_KV = Object.fromEntries(
  Object.entries(LC_KEY).map(([k, v]) => [k, `${LC_PREFIX}${v}`]),
) as Prefixed<typeof LC_KEY>;
