import { COMPANY_ATTR, DIFFICULTY_ATTR, TECHNIQUE_ATTR } from "../domain/attrNames.js";
import { makeCardIdOf } from "../domain/cardIdOf.js";
import { UNSCHEDULED, type CardId, type Schedule } from "../domain/types.js";
import { ANY_SCOPE, type Scope, type ScopeTime } from "../practice/candidates.js";
import { upgradeScopeTags } from "../practice/tags.js";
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
    schedule: old.schedule && typeof old.schedule === "object" ? (old.schedule as Schedule) : UNSCHEDULED,
    ...(old.metaSchedule && typeof old.metaSchedule === "object" ? { metaSchedule: old.metaSchedule as Schedule } : {}),
    createdAt: seconds(old.createdAt),
    updatedAt: seconds(old.updatedAt),
    lastCompletedAt: seconds(old.lastAcceptedAt),
    ...("cardSha" in old ? { cardSha: typeof old.cardSha === "string" ? old.cardSha : null } : {}),
    ...(old.skip === true ? { skip: true as const } : {}),
    ...(problemId !== null ? { lc: { problemId, slug: typeof old.slug === "string" ? old.slug : "" } } : {}),
  };
}

/** library 表逐条原地换形（键 cardId 不变，put 覆盖）；换不了的行删掉 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function upgradeLibraryV5(tx: any): Promise<void> {
  const lib = tx.objectStore("library");
  let cursor = await lib.openCursor();
  while (cursor) {
    const next = libraryEntryV5(cursor.value as Record<string, unknown>);
    if (next) await cursor.update(next);
    else await cursor.delete();
    cursor = await cursor.continue();
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function timeOf(v: unknown): ScopeTime {
  if (isRecord(v) && v.kind === "recentDays" && typeof v.days === "number" && Number.isInteger(v.days) && v.days > 0) {
    return { kind: "recentDays", days: v.days };
  }
  return { kind: "all" };
}

/** 只留非空的字符串数组（空数组 = 不限 = 不放这个键） */
function attrsOf(entries: Array<[string, unknown]>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [k, v] of entries) {
    const vs = strings(v);
    if (k && vs && vs.length > 0) out[k] = [...vs];
  }
  return out;
}

/**
 * 本机 kv `scope` → v5（spec core-generic §7）。纯函数，不抛。
 *
 * v3：`companies` → `attrs["公司"]`，`difficulties` → `attrs["难度"]`，`techniques` → `tags`，其余原样。
 * 没有 `v` 的更旧版：先按老的 currentScope 规则把公司 / 题型换成分层标签，再换形。
 * 已经是 v5 的照样过一遍（去掉空数组的属性、坏字段回退成不限）。读不懂的整个回退成 ANY_SCOPE。
 */
export function scopeV5(old: unknown): Scope {
  // 新数组：调用方改结果不能改到 ANY_SCOPE 本身
  if (!isRecord(old)) return { ...ANY_SCOPE, attrs: {}, tags: [], lists: [] };
  const lists = strings(old.lists) ?? [];
  const time = timeOf(old.time);
  if (old.v === 5) {
    return { attrs: isRecord(old.attrs) ? attrsOf(Object.entries(old.attrs)) : {}, tags: [...(strings(old.tags) ?? [])], lists: [...lists], time, v: 5 };
  }
  const techniques = strings(old.techniques) ?? [];
  const companies = strings(old.companies) ?? [];
  const legacy = old.v !== 3;
  return {
    attrs: attrsOf([
      [COMPANY_ATTR, legacy ? [] : companies],
      [DIFFICULTY_ATTR, old.difficulties],
    ]),
    tags: legacy ? upgradeScopeTags(techniques, companies) : [...techniques],
    lists: [...lists],
    time,
    v: 5,
  };
}

/** kv `scope`（有才换）和进行中的轮次里存的那份 scope（不换的话轮次会以为「范围改过了」） */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function upgradeScopeV5(tx: any): Promise<void> {
  const kv = tx.objectStore("kv");
  const scope = await kv.get("scope");
  if (scope) await kv.put({ key: "scope", value: scopeV5(scope.value) });
  const round = await kv.get("round");
  if (round && isRecord(round.value) && "scope" in round.value) {
    await kv.put({ key: "round", value: { ...round.value, scope: scopeV5(round.value.scope) } });
  }
}

const OLD_KV_KEY = /^(draft|recap):(\d+)$/;

/**
 * 草稿 / 题解缓存的 kv 键：`draft:<题号>` / `recap:<题号>` → `draft:<cardId>` / `recap:<cardId>`
 * （spec core-generic §5）。纯函数。不是题号键的（含已经换好的）原样；换不出来 → null。
 */
export function kvKeyV5(key: string, toCardId: (problemId: number) => CardId | null): string | null {
  const m = OLD_KV_KEY.exec(key);
  if (!m) return key;
  const cardId = toCardId(Number(m[2]));
  return cardId ? `${m[1]}:${cardId}` : null;
}

/** 值里的 problemId / slug 换成 cardId（草稿 RecapDraft、题解缓存 ProblemContent 同一个做法） */
function withCardId(value: Record<string, unknown>, cardId: CardId): Record<string, unknown> {
  const { problemId: _p, slug: _s, ...rest } = value;
  return { cardId, ...rest };
}

/**
 * kv 里按题号存的草稿、题解缓存和 `editing` 换成按 cardId。**跑在 library 换形之后**：
 * 映射用换好形的 library（`lc.problemId` → cardId），其次题目清单 / slugMap → cardIdFor。
 * 换不出来的丢掉、各打一行日志（同 v4）；不抛 —— 抛了整个升级回滚。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function upgradeKvKeysV5(tx: any): Promise<void> {
  const kv = tx.objectStore("kv");
  const valueOf = async (key: string): Promise<unknown> => (await kv.get(key))?.value ?? null;
  const library = ((await tx.objectStore("library").getAll()) as LibraryEntry[]).map((e) => ({
    cardId: e.cardId,
    problemId: e.lc?.problemId ?? null,
  }));
  const catalog = ((await valueOf("lcCatalog")) as { items?: Array<{ id: number; slug: string }> } | null)?.items ?? [];
  const slugMap = (await valueOf("slugMap")) as Record<string, number> | null;
  const idOf = makeCardIdOf(library, Array.isArray(catalog) ? catalog : [], isRecord(slugMap) ? slugMap : {});

  // 先收齐再改：边走游标边写新键，新键会被同一个游标再走到
  const old: Array<{ key: string; value: unknown }> = [];
  let cursor = await kv.openCursor();
  while (cursor) {
    const row = cursor.value as { key: string; value: unknown };
    // 值里已经有 cardId、没有题号的是换好的：文件夹名恰好全是数字的卡片（`draft:123`），不能当题号再换一次
    const done = isRecord(row.value) && typeof row.value.cardId === "string" && typeof row.value.problemId !== "number";
    if (OLD_KV_KEY.test(row.key) && !done) old.push(row);
    cursor = await cursor.continue();
  }
  for (const { key, value } of old) {
    await kv.delete(key);
    if (!isRecord(value)) continue; // 存的是 null（清过的草稿）：等于没有
    const slug = typeof value.slug === "string" ? value.slug : undefined;
    const next = kvKeyV5(key, (problemId) => idOf(problemId, slug));
    if (next === null) {
      console.log(`[kerno] v5 升级：${key} 换不出 cardId，丢掉`);
      continue;
    }
    await kv.put({ key: next, value: withCardId(value, next.slice(next.indexOf(":") + 1)) });
  }

  const editing = await valueOf("editing");
  if (isRecord(editing) && typeof editing.problemId === "number") {
    const cardId = idOf(editing.problemId);
    if (cardId) {
      await kv.put({ key: "editing", value: { cardId } });
    } else {
      console.log(`[kerno] v5 升级：editing 的题号 ${editing.problemId} 换不出 cardId，关掉编辑器`);
      await kv.delete("editing");
    }
  }
}

/**
 * v5 的全部步骤，在 openDb 的那个 versionchange 事务里：要么全换完，要么都没换。
 * v6 再整套跑一遍（中间版本可能只跑过其中几步，见 db.ts），所以每一步都必须对已经换好的数据原样不动：
 * 新形状的 library 行、`v: 5` 的 scope、按 cardId 的草稿 / 题解缓存键、`editing {cardId}`。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function upgradeToV5(tx: any): Promise<void> {
  await upgradeLibraryV5(tx);
  await upgradeScopeV5(tx);
  // 要用换好形的 library，所以排在 upgradeLibraryV5 之后
  await upgradeKvKeysV5(tx);
}
