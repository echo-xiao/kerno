// src/platforms/leetcode/index.ts
import type { PlatformAdapter, SourceRef } from "../types.js";
import { lcCardIdFor } from "./cardId.js";
import { makeLcClient, type LcClient } from "./lcClient.js";

/** LeetCode 适配器。client() 每次给一个新客户端（和原来各处 makeLcClient() 一样）。 */
export const leetcode: PlatformAdapter & { client(): LcClient } = {
  platform: "leetcode",
  displayName: "LeetCode",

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

  client: () => makeLcClient(),
};
