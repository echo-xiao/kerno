import { COMPANY_ATTR, DIFFICULTY_ATTR, TECHNIQUE_ATTR } from "../domain/attrNames.js";
import type { Schedule } from "../domain/types.js";
import type { LibraryEntry } from "./db.js";

/**
 * IndexedDB v5（spec 2026-12-03-kerno-core-generic §4）：本机索引换成 attrs + lc 的形状。
 *
 * 纯本地、零网络。`blobSha` 原样留着，之后的增量同步照常比对，不重读仓库。
 * 以后的任务往这个文件加步骤，由 `upgradeToV5` 串起来。
 */

const strings = (v: unknown): string[] | null => (Array.isArray(v) && v.every((x) => typeof x === "string") ? v : null);
const seconds = (v: unknown): number | null => (typeof v === "number" ? v : null);

/**
 * 一条 v4（或更老）的索引条目 → 新形状。纯函数。
 *
 * 旧字段：`problemId` / `slug` → `lc`；`difficulty` / `techniques` / `companies` / `groups` → `attrs`
 * （null = 没填过 = 不放这个键；[] 照放）；`noteTags` → `tags`；`lastAcceptedAt` → `lastCompletedAt`；
 * `platform` + `url` → `source`。没有网址的旧条目，platform 记在 `kind` 里（platformOf 回退到 kind）。
 * 已经是新形状的原样返回；没有 cardId 的返回 null（丢掉，下次同步按 blob SHA 补回来）。
 */
export function libraryEntryV5(old: Record<string, unknown>): LibraryEntry | null {
  if (typeof old.cardId !== "string" || !old.cardId) return null;
  if (old.attrs && typeof old.attrs === "object" && Array.isArray(old.tags)) return old as unknown as LibraryEntry;

  const problemId = typeof old.problemId === "number" ? old.problemId : null;
  const platform = typeof old.platform === "string" && old.platform ? old.platform : null;
  const kind = typeof old.kind === "string" && old.kind ? old.kind : problemId !== null ? "leetcode" : (platform ?? "note");
  const url = typeof old.url === "string" && old.url ? old.url : null;

  const attrs: Record<string, string[]> = {};
  const groups = old.groups && typeof old.groups === "object" ? (old.groups as Record<string, unknown>) : {};
  for (const [k, v] of Object.entries(groups)) {
    const vs = strings(v);
    if (vs) attrs[k] = vs;
  }
  if (typeof old.difficulty === "string" && old.difficulty) attrs[DIFFICULTY_ATTR] = [old.difficulty];
  const techniques = strings(old.techniques);
  if (techniques) attrs[TECHNIQUE_ATTR] = techniques;
  const companies = strings(old.companies);
  if (companies) attrs[COMPANY_ATTR] = companies;

  return {
    cardId: old.cardId,
    kind,
    path: typeof old.path === "string" ? old.path : "",
    blobSha: typeof old.blobSha === "string" ? old.blobSha : "",
    title: typeof old.title === "string" && old.title ? old.title : old.cardId,
    ...(url ? { source: { url, platform: platform ?? kind } } : {}),
    attrs,
    tags: strings(old.noteTags) ?? [],
    schedule: old.schedule as Schedule,
    ...(old.metaSchedule && typeof old.metaSchedule === "object" ? { metaSchedule: old.metaSchedule as Schedule } : {}),
    createdAt: seconds(old.createdAt),
    updatedAt: seconds(old.updatedAt),
    lastCompletedAt: seconds(old.lastAcceptedAt),
    ...("cardSha" in old ? { cardSha: typeof old.cardSha === "string" ? old.cardSha : null } : {}),
    ...(old.skip === true ? { skip: true as const } : {}),
    ...(problemId !== null ? { lc: { problemId, slug: typeof old.slug === "string" ? old.slug : "" } } : {}),
  };
}

/** library 表逐条原地换形（键 cardId 不变，put 覆盖） */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function upgradeLibraryV5(tx: any): Promise<void> {
  const lib = tx.objectStore("library");
  for (const old of (await lib.getAll()) as Array<Record<string, unknown>>) {
    const next = libraryEntryV5(old);
    if (next) await lib.put(next);
  }
}

/** v5 的全部步骤，在 openDb 的那个 versionchange 事务里：要么全换完，要么都没换 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function upgradeToV5(tx: any): Promise<void> {
  await upgradeLibraryV5(tx);
}
