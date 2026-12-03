// src/platforms/leetcode/keys.ts

/**
 * LeetCode 在本机 kv 里的全部键（spec 2026-12-03-kerno-adapters-pipeline §7）。
 *
 * 都收在 `lc:` 前缀下：以后别的来源各用各的前缀，键名不会撞，也一眼看得出是谁的。
 * 名字只在这里写一次 —— background/ 从这里 import（background → platforms 可以），
 * platforms/ 自己也用这一份，不再各抄一个副本。
 * 旧名（`slugMap`、`lcCatalog`……）只出现在 store/ 的迁移里：IndexedDB v7 把它们搬过来。
 */
export const LC_KV = {
  /** LeetCode 开关（设置页） */
  enabled: "lc:enabled",
  /** 上次跑 LeetCode 采集的时间（采集间隔闸） */
  lastRunAt: "lc:lastRunAt",
  /** 上一轮看到的登录状态："ok" | "signedOut" | … */
  loginState: "lc:loginState",
  /** 首轮采集跑过了（之后不再只回看 3 天） */
  firstRunDone: "lc:firstRunDone",
  /** 首轮采集进度 */
  firstCapture: "lc:firstCapture",
  coverage: "lc:coverage",
  /** slug → 题号（采集见过的题） */
  slugMap: "lc:slugMap",
  /** 历史回溯的进度（platforms/leetcode/backfill.ts 的 BackfillState） */
  historyBackfill: "lc:historyBackfill",
  /** 题目清单（题号 / slug / 难度） */
  catalog: "lc:catalog",
  catalogFailedAt: "lc:catalogFailedAt",
  solvedCount: "lc:solvedCount",
  /** 标签回填问过的卡 */
  topicsDone: "lc:topicsDone",
  topicsFailCount: "lc:topicsFailCount",
  companyFailedAt: "lc:companyFailedAt",
} as const;
