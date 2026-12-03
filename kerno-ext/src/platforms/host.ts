// src/platforms/host.ts
import type { LibraryEntry } from "../domain/libraryEntry.js";
import type { IntakeBatch, IntakeResult } from "../domain/intake.js";
import type { CardId, CardMeta, UnixSeconds } from "../domain/types.js";

/**
 * 适配器碰本机数据的唯一口子（spec 2026-12-03-kerno-adapters-pipeline §4）。background 实现
 * （background/sourceHost.ts）、注入；platforms/ 不 import store/ —— 写库、排队、发 commit 都在这一层后面。
 *
 * 只开适配器现在真用到的口子。和 spec §4 的差别（任务 4 报告里逐条记了）：
 * - `intake` 返回 IntakeResult（排了哪条、几条完成、几条待分类）：采集的 RunResult 要报这几个数。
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
  /**
   * 仓库里这张卡现在的 meta（GitHub，一次 getHead + 一次读文件）。采集在取数循环里一条一条读，
   * 和 LeetCode 请求交错的顺序不变（requestLock 锁着）。`from` 是来源记录里的题号 / slug，只给日志和测试看；
   * 读哪个文件以 cardId 为准（slug 改过名时两者不一致）
   */
  readMeta(cardId: CardId, from?: { problemId: number; slug: string }): Promise<CardMeta | null>;
  /**
   * 交给核心收件（spec §5，background/intake.ts）：分类、抵扣、阶梯、种 meta，一次 commit；
   * `kvAfter` 的键不带前缀，host 加，和 commit 同一个事务。opId / writerId / createdAt 由 host 给。
   * 采集、历史回溯（archiveOnly）、标签回填（只有 op）都走这一个口子
   */
  intake(batch: IntakeBatch): Promise<IntakeResult>;
  /** LeetCode 自用的 submissions store */
  submissions: { knownIds(): Promise<Set<string>> };
  /**
   * 来源发网络请求走这里（LeetCode 的 GraphQL 和题目清单都是）。心跳的调度器（background/runSources.ts）
   * 给每个 job 的 host 换上一层按 `maxRequests` 计数的 fetch：超了就在发出去**之前**抛 BudgetExceeded
   * （spec §3：预算只兜底，正常路径碰不到）
   */
  fetch: typeof fetch;
}

/**
 * job 的请求超了声明的 `maxRequests`（spec §3）。抛在第 N+1 个请求发出去之前；调度器记一行日志、
 * 停掉本来源这一轮剩下的 job，**不重试**。job 里吞错的地方（标签一题问失败、回溯一页没取到）要让它穿过去，
 * 不能把它当成「这题 / 这页没问到」记下来、过一阵再问。
 */
export class BudgetExceeded extends Error {
  constructor(
    readonly job: string,
    readonly max: number,
  ) {
    super(`${job} 超了请求预算（一轮最多 ${max} 个）`);
    this.name = "BudgetExceeded";
  }
}
