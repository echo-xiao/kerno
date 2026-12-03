import { allTags } from "../domain/metaCodec.js";
import { COMPANY_ATTR, TECHNIQUE_ATTR } from "../domain/attrNames.js";
import type { LibraryEntry } from "../store/db.js";

/**
 * 分层标签：存平、看分层（spec §13）。
 *
 * 一个标签就是一个字符串，`/` 是名字的一部分。这里只提供三件事：
 * 一道题的全部标签、带上父级（「公司/Meta」→「公司」「公司/Meta」）、
 * 选中的标签是否命中（选父级 = 选整组）。
 */
export function tagsOf(e: Pick<LibraryEntry, "noteTags" | "techniques" | "companies" | "groups">): string[] {
  // LibraryEntry 还是分字段的（core-generic §4 下一步才换），这里拼回 attrs 交给 allTags
  const base = allTags({ tags: e.noteTags ?? [], attrs: { [TECHNIQUE_ATTR]: e.techniques ?? [], [COMPANY_ATTR]: e.companies ?? [] } });
  // 用户建的属性（meta v4 groups）按「属性/值」参与筛选，和 题型/… 公司/… 同一套（spec any-content §7）
  const own = Object.entries(e.groups ?? {}).flatMap(([k, vs]) => vs.map((v) => `${k}/${v}`));
  return own.length === 0 ? base : [...new Set([...base, ...own])];
}

export function withAncestors(tags: readonly string[]): string[] {
  const out = new Set<string>();
  for (const t of tags) {
    const parts = t.split("/");
    for (let i = 1; i <= parts.length; i += 1) out.add(parts.slice(0, i).join("/"));
  }
  return [...out];
}

/**
 * 选中的标签是否命中：**同一组里是「或」，不同组之间是「且」**（2026-12-02）。
 * 组 = `/` 前第一段；没有 `/` 的标签各算一组之外的「其他」，彼此也是「或」。
 * 例：选 公司/Google、公司/Meta、题型/回溯 = (Google 或 Meta) 且 回溯 —— 和合并前
 * 公司、题型两维各自筛、再取交集一致。
 */
export function tagMatches(selected: readonly string[], owned: readonly string[]): boolean {
  const groups = new Map<string, string[]>();
  for (const s of selected) {
    const g = s.includes("/") ? s.slice(0, s.indexOf("/")) : withChildren(s, selected) ? s : "";
    groups.set(g, [...(groups.get(g) ?? []), s]);
  }
  const hit = (s: string): boolean => owned.some((v) => v === s || v.startsWith(`${s}/`));
  return [...groups.values()].every((ss) => ss.some(hit));
}

/** 选了组名本身（「公司」= 整组）时，它和组里的标签同组 */
function withChildren(s: string, selected: readonly string[]): boolean {
  return selected.some((x) => x.startsWith(`${s}/`));
}

/** 旧版范围（公司 / LeetCode 题型两组、不带前缀）换算成一组分层标签 */
export function upgradeScopeTags(techniques: readonly string[], companies: readonly string[]): string[] {
  return [...new Set([...techniques.map((t) => `题型/${t}`), ...companies.map((c) => `公司/${c}`)])];
}
