// src/background/search.ts
import { searchCatalog, type SearchResult } from "../platforms/leetcode/catalog.js";
import type { ParsedCatalog } from "../platforms/leetcode/lcCatalog.js";
import type { KernoDb } from "../store/db.js";
import type { UnixSeconds } from "../domain/types.js";
import { t } from "../i18n/index.js";
import { lcHost } from "./sourceHost.js";

/**
 * 「今天」搜索框的回应（`searchProblems` 消息）。搜本身在 platforms/leetcode/catalog.ts；
 * 这里只配界面那句提示 —— 文案是 i18n 的，platforms/ 不 import 它（spec 2026-12-03-kerno-adapters-pipeline §4）。
 * 消息形状和搬家前逐字一样（子项目 3 才改通用形状）。
 */
export interface SearchResults {
  kind: "searchResults";
  q: string;
  results: SearchResult[];
  source: "catalog" | "local";
  note: string | null;
}

export async function searchFor(
  db: KernoDb,
  q: string,
  now: () => UnixSeconds,
  fetchImpl?: () => Promise<ParsedCatalog>,
  offline = false,
): Promise<SearchResults> {
  const { results, source } = await searchCatalog(lcHost(db, { now }), q, fetchImpl, offline);
  return {
    kind: "searchResults",
    q,
    results,
    source,
    // 清单没拉到、退回本机搜的才提示；空查询不提示（搬家前：catalog || q 空 ? null : 提示）
    note: source === "catalog" || q.trim() === "" ? null : t("bg.catalogMissing"),
  };
}
