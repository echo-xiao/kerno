import { LC_KV } from "../platforms/leetcode/keys.js";
import { makeCardIdOf, makeListRefResolver, type CardIdOf, type ListRef } from "../domain/cardIdOf.js";
import { cardIdFor } from "../domain/paths.js";
import type { CardId } from "../domain/types.js";
import { allLibrary, getKv, type KernoDb, type LibraryEntry } from "../store/db.js";
import { storedCatalog } from "../platforms/leetcode/catalog.js";
import { lcHost } from "./sourceHost.js";

export type { CardIdOf } from "../domain/cardIdOf.js";

/** 换算器（domain/cardIdOf，IndexedDB v4 升级也用）吃的是扁平的题号 / slug / 网址 */
function flat(library: readonly LibraryEntry[]) {
  return library.map((e) => ({ cardId: e.cardId, problemId: e.lc?.problemId ?? null, slug: e.lc?.slug ?? "", url: e.source?.url ?? null }));
}

/** 题号 → cardId 的换算器，数据全取本地（题库、题目清单、slugMap）。零请求 */
export async function cardIdResolver(d: KernoDb): Promise<CardIdOf> {
  return makeCardIdOf(
    flat(await allLibrary(d)),
    await storedCatalog(lcHost(d)),
    (await getKv<Record<string, number>>(d, LC_KV.slugMap)) ?? {},
  );
}

/** 一道 LeetCode 题的卡片：题库里有就用真实文件夹名，没有（还没入库的题）按题号 + slug 算。零请求 */
export async function cardIdOfProblem(d: KernoDb, problemId: number, slug: string): Promise<CardId> {
  return (await cardIdResolver(d))(problemId, slug) ?? cardIdFor(problemId, slug);
}

/** 面板显示着的那道题的卡片。2026-12-03 之前存下的 lastProblem 没有 cardId，现算（纯本地） */
export async function shownCardId(
  d: KernoDb,
  shown: { cardId?: CardId; problemId: number; slug: string },
): Promise<CardId> {
  return shown.cardId ?? cardIdOfProblem(d, shown.problemId, shown.slug);
}

export type ListRefOf = (ref: ListRef) => CardId | null;

/** 清单一行 → cardId（题号 / slug / [[cardId]] / 网址），数据全取本地。零请求 */
export async function listRefResolver(d: KernoDb): Promise<ListRefOf> {
  return makeListRefResolver(
    flat(await allLibrary(d)),
    await storedCatalog(lcHost(d)),
    (await getKv<Record<string, number>>(d, LC_KV.slugMap)) ?? {},
  );
}
