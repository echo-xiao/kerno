// src/platforms/types.ts
/**
 * 平台适配器（spec 2026-12-02-kerno-any-content-review-design §3）。
 *
 * 第 1 段只有认链接这一件事；cardIdFor / pollCompletions / seedMeta 要以 cardId
 * 为键才有意义，第 2 段换键时再加。
 */
export interface SourceRef {
  /** = meta.source.platform："leetcode" | "deepml" | "note" | "web"（spec §5 表） */
  platform: string;
  /** 平台里的编号。LeetCode 是 slug（链接里只有 slug，题号要查本地题库） */
  externalId: string;
  url: string;
}

export interface PlatformAdapter {
  platform: string;
  /** 认得这个链接就给出 SourceRef，否则 null。纯函数，不发请求 */
  match(url: string): SourceRef | null;
}
