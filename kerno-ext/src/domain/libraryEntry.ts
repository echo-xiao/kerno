// src/domain/libraryEntry.ts
import type { CardId, LcIdentity, Schedule, UnixSeconds } from "./types.js";

/**
 * 本地题库索引的一条（spec 2026-12-03-kerno-core-generic §4）。`planToday` 读它，不读网络 ——
 * 实测全量读仓库是 78s / 414 个请求，而这张表配合 blob SHA 增量，平时一次 tree（975ms）就够。
 *
 * 形状跟着 CardMeta：属性都在 `attrs`（键见 domain/attrNames.ts），LeetCode 身份在 `lc`。
 * v4 之前写下的条目在 IndexedDB v5 升级时原地换过形（store/migrateV5.ts），blobSha 不变。
 */
export interface LibraryEntry {
  /** 键。= path 里 `cards/<cardId>/meta.json` 那一段 */
  cardId: CardId;
  /** = meta.kind："leetcode" | "web" | "note" | … */
  kind: string;
  path: string;
  /** 缓存键：和仓库 tree 里的 blob SHA 一致就不用重读 */
  blobSha: string;
  title: string;
  /** = meta.source（spec any-content §5）。LeetCode 卡 meta 里没写的，entryFrom 按 lc.slug 拼一个（点卡片 = 打开它）；纯笔记没有 */
  source?: { url: string; platform: string };
  /** 键不存在 = 没填过；[] = 填过、没有（公司：问过了，这题没有公司） */
  attrs: Record<string, string[]>;
  /** 正文里的 #标签（spec §13） */
  tags: string[];
  schedule: Schedule;
  /**
   * meta.json 里的那一份 schedule（笔记 / 网页卡片用）。`schedule` 可能是本地推算的自动升级
   * （spec any-content §6），推算总是从这一份开始。没有 = 和 schedule 一样
   */
  metaSchedule?: Schedule;
  createdAt: UnixSeconds | null;
  updatedAt: UnixSeconds | null;
  /** 最近一次「完成」（LeetCode = AC；笔记 = 保存） */
  lastCompletedAt: UnixSeconds | null;
  /** meta.cardSha：上次计过的那一版 card.md（只有笔记 / 网页卡片用） */
  cardSha?: string | null;
  /** meta.review === false：这张一直跳过，不进复习（spec §6「跳过」） */
  skip?: true;
  /** LeetCode 卡才有 */
  lc?: LcIdentity;
}

/** LeetCode 卡片。公司、题解导入、「本题」页只认它们 */
export type LcLibraryEntry = LibraryEntry & { lc: LcIdentity };
export function lcEntries(library: readonly LibraryEntry[]): LcLibraryEntry[] {
  return library.filter((e): e is LcLibraryEntry => e.lc !== undefined);
}
