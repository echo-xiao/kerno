// src/platforms/registry.ts
import { leetcode } from "./leetcode/index.js";
import type { PlatformAdapter, SourceRef } from "./types.js";

/** 依次问。第 3 段在最后加 web 兜底。 */
export const ADAPTERS: readonly PlatformAdapter[] = [leetcode];

export function matchUrl(url: string | undefined): SourceRef | null {
  if (!url) return null;
  for (const a of ADAPTERS) {
    const ref = a.match(url);
    if (ref) return ref;
  }
  return null;
}
