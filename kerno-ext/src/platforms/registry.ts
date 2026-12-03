// src/platforms/registry.ts
import { leetcode } from "./leetcode/index.js";
import { note } from "./note/index.js";
import { web } from "./web/index.js";
import type { PlatformAdapter, SourceRef } from "./types.js";

/** 依次问，第一个认的算（spec §3）：web 认任意 http(s)，所以排在 leetcode 后面 */
export const ADAPTERS: readonly PlatformAdapter[] = [leetcode, web, note];

export function matchUrl(url: string | undefined): SourceRef | null {
  if (!url) return null;
  for (const a of ADAPTERS) {
    const ref = a.match(url);
    if (ref) return ref;
    if (a.owns?.(url)) return null; // 归它、但不是一条来源（LeetCode 的列表页）：无卡，不往下问
  }
  return null;
}

/** 当前标签页归哪个适配器、是哪一条（spec 2026-12-03-kerno-generic-ui §3.1）。纯函数，不发请求 */
export function detectTab(tab: { url: string; title: string }): { adapter: PlatformAdapter; ref: SourceRef } | null {
  for (const a of ADAPTERS) {
    const ref = a.detectTab?.(tab) ?? a.match(tab.url);
    if (ref) return { adapter: a, ref };
    if (a.owns?.(tab.url)) return null;
  }
  return null;
}
