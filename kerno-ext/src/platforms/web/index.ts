// src/platforms/web/index.ts
import { normalizeUrl } from "../../domain/cardIdOf.js";
import type { PlatformAdapter, SourceRef } from "../types.js";

/**
 * 网页适配器（spec 2026-12-03 §3）：认任意 http(s) 链接，排在 leetcode 后面兜底。
 * externalId = 归一化网址（domain/cardIdOf 的 normalizeUrl，不另写一份）。没有 job。
 */
export const web: PlatformAdapter = {
  platform: "web",
  displayName: "Web",
  kvPrefix: "web:",

  match(url: string): SourceRef | null {
    let parsed: URL;
    try {
      parsed = new URL(url.trim());
    } catch {
      return null;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return { platform: "web", externalId: normalizeUrl(url), url };
  },

  /** 本机题库里 source.url 归一化相同的卡；没有 → null（新卡的 id 在建卡时给，子项目 3） */
  cardIdFor(ref, ctx) {
    const target = normalizeUrl(ref.url || ref.externalId);
    return ctx.library.find((e) => e.source?.url && normalizeUrl(e.source.url) === target)?.cardId ?? null;
  },

  detectTab(tab) {
    return web.match(tab.url);
  },
};
