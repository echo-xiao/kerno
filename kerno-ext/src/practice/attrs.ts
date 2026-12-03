/**
 * 属性卡 / 编辑属性页的行（spec 2026-12-03-kerno-attr-editor §2）。纯函数。
 *
 * 键：`@platform` / `@lists` 是只读属性的占位名；其余是 `LibraryEntry.attrs` 的键（难度 = `"难度"`，
 * core-generic §7；旧的 `"@difficulty"` 读的时候当成 `"难度"`）。
 */
import type { LibraryEntry } from "../store/db.js";

import { COMPANY_ATTR, DIFFICULTIES, DIFFICULTY_ATTR, TECHNIQUE_ATTR } from "../domain/attrNames.js";

// 名字只定义在 domain/attrNames.ts（core-generic §3）；这里转出去，老的 import 不用改
export { COMPANY_ATTR, TECHNIQUE_ATTR };
export { difficultyEditOk } from "../domain/attrNames.js";
export const DEFAULT_SCOPE_ROWS: readonly string[] = ["@platform", COMPANY_ATTR, TECHNIQUE_ATTR, DIFFICULTY_ATTR, "@lists"];

/** 旧版难度行的占位名（journey.json 的 scopeRows / scopeHidden 里可能还有） */
const LEGACY_DIFFICULTY_ROW = "@difficulty";

/** 行键换成 v5：`"@difficulty"` → `"难度"`，去重保序。读 scopeRows / scopeHidden、写回之前都过一遍 */
export function rowKeysV5(keys: readonly string[]): string[] {
  const out: string[] = [];
  for (const k of keys) {
    const key = k === LEGACY_DIFFICULTY_ROW ? DIFFICULTY_ATTR : k;
    if (!out.includes(key)) out.push(key);
  }
  return out;
}

export interface AttrLayout {
  scopeRows?: string[];
  scopeHidden?: string[];
  /** 只给公司 / 题型：显示名（meta 里的键不变） */
  attrNames?: Record<string, string>;
}

const FIXED_NAME: Record<string, string> = { "@platform": "来源", "@lists": "清单" };
/** 只读属性的显示名 + 难度：用户属性不能叫这几个（显示位按名字存，会撞） */
const RESERVED = [...Object.values(FIXED_NAME), DIFFICULTY_ATTR];

export const isBuiltinAttr = (key: string): boolean => key === COMPANY_ATTR || key === TECHNIQUE_ATTR;

/**
 * 编辑属性页里只列不改的：`@…` 占位（来源 / 清单）。难度是普通属性，可改值（只能 Easy / Medium / Hard，
 * 见 difficultyValueOk），但和公司 / 题型一样是内建名，属性本身不能改名（core-generic §7）
 */
export const isReadonlyAttr = (key: string): boolean => key.startsWith("@");

/** 难度的值只能是 Easy / Medium / Hard（存储值，界面再本地化） */
export const difficultyValueOk = (v: string): boolean => (DIFFICULTIES as readonly string[]).includes(v);

/** 顺序 = scopeRows（没写用缺省），再追加题库里出现、scopeRows 没有的（按名字）——另一台新建的不丢 */
export function attrOrder(layout: AttrLayout, seen: readonly string[]): string[] {
  const out: string[] = [];
  for (const k of rowKeysV5(layout.scopeRows ?? DEFAULT_SCOPE_ROWS)) if (!out.includes(k)) out.push(k);
  const rest = [...new Set(seen)].filter((k) => !out.includes(k)).sort((a, b) => a.localeCompare(b));
  return [...out, ...rest];
}

export function displayName(layout: AttrLayout, key: string): string {
  if (FIXED_NAME[key]) return FIXED_NAME[key]!;
  if (isBuiltinAttr(key)) return layout.attrNames?.[key]?.trim() || key;
  return key;
}

export type AttrErrorCode = "nameEmpty" | "nameAt" | "nameSlash" | "nameTaken" | "valueEmpty" | "valueSlash";

const ERROR_ZH: Record<AttrErrorCode, string> = {
  nameEmpty: "名字不能为空",
  nameAt: "名字不能以 @ 开头",
  nameSlash: "名字里不能有 /",
  nameTaken: "已经有这个属性了",
  valueEmpty: "值不能为空",
  valueSlash: "值里不能有 /",
};

/** 新名能不能用：非空、不重名、不以 @ 开头、不含 /（筛选按「属性/值」拼）。返回稳定错误码 */
export function nameErrorCode(name: string, existing: readonly string[]): AttrErrorCode | null {
  const n = name.trim();
  if (!n) return "nameEmpty";
  if (n.startsWith("@")) return "nameAt";
  if (n.includes("/")) return "nameSlash";
  if (existing.includes(n) || RESERVED.includes(n)) return "nameTaken";
  return null;
}

/** 值能不能用：非空、不含 / */
export function valueErrorCode(value: string): AttrErrorCode | null {
  const v = value.trim();
  if (!v) return "valueEmpty";
  if (v.includes("/")) return "valueSlash";
  return null;
}

export function nameError(name: string, existing: readonly string[]): string | null {
  const c = nameErrorCode(name, existing);
  return c && ERROR_ZH[c];
}

export function valueError(value: string): string | null {
  const c = valueErrorCode(value);
  return c && ERROR_ZH[c];
}

/**
 * 拖动只看得见一部分（隐藏的属性、这次没出的行）：把 `subset` 的新顺序填回它们在 `full` 里
 * 原来占的那些位置，别的不动；`full` 里没有的追加在末尾。
 */
export function reorderSubset(full: readonly string[], subset: readonly string[]): string[] {
  const set = new Set(subset);
  const queue = subset.filter((k) => full.includes(k));
  const out = full.map((k) => (set.has(k) ? queue.shift()! : k));
  return [...out, ...subset.filter((k) => !full.includes(k))];
}

/** 卡内的行按 order 排；order 里没有的保持原来的相对顺序、排在后面；没有 key 的行钉在原位之后 */
export function orderByKeys<T extends { rowKey?: string }>(rows: readonly T[], order: readonly string[] | undefined): T[] {
  if (!order || order.length === 0) return [...rows];
  const rank = (r: T, i: number) => {
    const at = r.rowKey ? order.indexOf(r.rowKey) : -1;
    return at >= 0 ? at : order.length + i;
  };
  return rows.map((r, i) => [r, rank(r, i)] as const).sort((a, b) => a[1] - b[1]).map(([r]) => r);
}

/**
 * 用户建的属性（meta v4 `groups` 的那些）：attrs 去掉 公司 / 题型；LeetCode 卡的 难度 也去掉 ——
 * 它在仓库里写进 leetcode 块，不算用户属性；笔记自己填的 难度 才算（和换形前一样）。
 */
export function userAttrs(e: Pick<LibraryEntry, "attrs" | "lc">): Record<string, string[]> {
  const { [TECHNIQUE_ATTR]: _t, [COMPANY_ATTR]: _c, ...rest } = e.attrs;
  if (e.lc) delete rest[DIFFICULTY_ATTR];
  return rest;
}

/** LeetCode 卡的难度（"Easy" | "Medium" | "Hard"），只给显示用；筛选 / 计数按 attrs.难度（所有卡），见 candidates.ts */
export function difficultyOf(e: Pick<LibraryEntry, "attrs" | "lc">): string | null {
  return e.lc ? (e.attrs[DIFFICULTY_ATTR]?.[0] ?? null) : null;
}

/** 题库里出现过的属性键：用户属性里有值的键 + 有值的公司 / 题型 */
export function seenAttrs(library: readonly Pick<LibraryEntry, "attrs" | "lc">[]): string[] {
  const out = new Set<string>();
  for (const e of library) {
    if ((e.attrs[COMPANY_ATTR]?.length ?? 0) > 0) out.add(COMPANY_ATTR);
    if ((e.attrs[TECHNIQUE_ATTR]?.length ?? 0) > 0) out.add(TECHNIQUE_ATTR);
    for (const [k, vs] of Object.entries(userAttrs(e))) if (vs.length > 0) out.add(k);
  }
  return [...out];
}

/** 一张卡在某个属性上的值（难度是普通属性：LeetCode 卡和笔记都按 attrs.难度） */
export function valuesOf(e: Pick<LibraryEntry, "attrs" | "lc">, key: string): string[] {
  if (key === COMPANY_ATTR || key === TECHNIQUE_ATTR || key === DIFFICULTY_ATTR) return e.attrs[key] ?? [];
  return userAttrs(e)[key] ?? [];
}
