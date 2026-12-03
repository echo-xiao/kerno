import { allTags } from "../domain/metaCodec.js";
import type { LibraryEntry } from "../store/db.js";

/**
 * 分层标签：存平、看分层（spec §13）。
 *
 * 一个标签就是一个字符串，`/` 是名字的一部分。这里只提供三件事：
 * 一道题的全部标签、带上父级（「公司/Meta」→「公司」「公司/Meta」）、
 * 选中的标签是否命中（选父级 = 选整组）。
 */
export function tagsOf(e: Pick<LibraryEntry, "noteTags" | "techniques" | "companies">): string[] {
  return allTags({ noteTags: e.noteTags ?? [], techniques: e.techniques ?? [], companies: e.companies ?? [] });
}

export function withAncestors(tags: readonly string[]): string[] {
  const out = new Set<string>();
  for (const t of tags) {
    const parts = t.split("/");
    for (let i = 1; i <= parts.length; i += 1) out.add(parts.slice(0, i).join("/"));
  }
  return [...out];
}

export function tagMatches(selected: readonly string[], owned: readonly string[]): boolean {
  return owned.some((v) => selected.some((s) => v === s || v.startsWith(`${s}/`)));
}

/** 旧版范围（公司 / LeetCode 题型两组、不带前缀）换算成一组分层标签 */
export function upgradeScopeTags(techniques: readonly string[], companies: readonly string[]): string[] {
  return [...new Set([...techniques.map((t) => `题型/${t}`), ...companies.map((c) => `公司/${c}`)])];
}
