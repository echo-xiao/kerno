// src/platforms/host.ts
import type { LibraryEntry } from "../domain/libraryEntry.js";
import type { OutboxOp, SubmissionRecord, UnixSeconds } from "../domain/types.js";

/**
 * 适配器碰本机数据的唯一口子（spec 2026-12-03-kerno-adapters-pipeline §4）。background 实现
 * （background/sourceHost.ts）、注入；platforms/ 不 import store/ —— 写库、排队、发 commit 都在这一层后面。
 *
 * 只开适配器现在真用到的口子。和 spec §4 的差别（任务 4 报告里逐条记了）：
 * - `readMeta`、`intake` 还没有：采集（background/pipeline.ts）任务 5 才搬，到时候再加。
 * - `queueOps` 是 `intake` 之前的过渡：回溯、标签回填把已经算好的 op 排成一条 outbox（一个 commit）。
 * - `putLibrary` 吃一批：标签回填一批卡一起落盘（半份索引比没有更糟，见 store/db.ts）。
 * - `submissions.knownIds()` 是 `Set<string>`：提交 ID 本来就是字符串（submissions store 的键）。
 */
export interface SourceHost {
  now(): UnixSeconds;
  sleep(ms: number): Promise<void>;
  /** 本来源自己的 kv。键**不带**前缀，自动加 `"<前缀>:"`（LeetCode 是 `lc:`，键名见 leetcode/keys.ts 的 LC_KEY） */
  kv: {
    get<T>(key: string): Promise<T | null>;
    put(key: string, value: unknown): Promise<void>;
  };
  /** 只读：核心的 kv（原名，不加前缀）。LeetCode 搜索读 `dailyPlan`、`lists` */
  coreKv: {
    get<T>(key: string): Promise<T | null>;
  };
  /** 本机题库索引（store/db.ts 的 allLibrary：缺难度的老卡按本机题目清单补上） */
  library(): Promise<LibraryEntry[]>;
  /** 一批一起落盘 */
  putLibrary(entries: LibraryEntry[]): Promise<void>;
  /** 这些提交记录 + op 排成**一条** outbox（一个 commit），同一个事务。opId / writerId / createdAt 由 host 给 */
  queueOps(batch: { records: SubmissionRecord[]; ops: OutboxOp[] }): Promise<void>;
  /** LeetCode 自用的 submissions store */
  submissions: { knownIds(): Promise<Set<string>> };
}
