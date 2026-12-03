// src/platforms/leetcode/index.ts
import type { PlatformAdapter, SourceRef } from "../types.js";
import { lcCardIdFor } from "./cardId.js";
import { LC_JOBS } from "./jobs.js";
import { LC_PREFIX } from "./keys.js";
import { lcEnabled } from "./switch.js";

/** LeetCode 适配器。心跳里的四件活见 jobs.ts（spec 2026-12-03-kerno-adapters-pipeline §6） */
export const leetcode: PlatformAdapter = {
  platform: "leetcode",
  displayName: "LeetCode",
  kvPrefix: LC_PREFIX,
  enabled: lcEnabled,

  match(url: string): SourceRef | null {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return null;
    }
    if (parsed.hostname !== "leetcode.com") return null;
    const parts = parsed.pathname.split("/").filter(Boolean);
    if (parts[0] !== "problems" || !parts[1]) return null;
    return { platform: "leetcode", externalId: parts[1], url };
  },

  cardIdFor: lcCardIdFor,

  detectTab(tab) {
    return leetcode.match(tab.url);
  },

  // 刚交过题：人在等它被记下来，不受 60 秒间隔限制（retry / connect 是通用的，在 tickGate 里）
  urgentReasons: ["lcSubmissionObserved"],

  jobs: LC_JOBS,
};
