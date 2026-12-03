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
  }
  return null;
}
