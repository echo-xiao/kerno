import { makeCardIdOf, makeListRefResolver, type CardIdOf, type ListRef } from "../domain/cardIdOf.js";
import type { CardId } from "../domain/types.js";
import { allLibrary, getKv, type KernoDb, type LibraryEntry } from "../store/db.js";
import { storedCatalog } from "./catalog.js";

export type { CardIdOf } from "../domain/cardIdOf.js";

/** 换算器（domain/cardIdOf，IndexedDB v4 升级也用）吃的是扁平的题号 / slug / 网址 */
function flat(library: readonly LibraryEntry[]) {
  return library.map((e) => ({ cardId: e.cardId, problemId: e.lc?.problemId ?? null, slug: e.lc?.slug ?? "", url: e.source?.url ?? null }));
}

/** 题号 → cardId 的换算器，数据全取本地（题库、题目清单、slugMap）。零请求 */
export async function cardIdResolver(d: KernoDb): Promise<CardIdOf> {
  return makeCardIdOf(
    flat(await allLibrary(d)),
    await storedCatalog(d),
    (await getKv<Record<string, number>>(d, "slugMap")) ?? {},
  );
}

export type ListRefOf = (ref: ListRef) => CardId | null;

/** 清单一行 → cardId（题号 / slug / [[cardId]] / 网址），数据全取本地。零请求 */
export async function listRefResolver(d: KernoDb): Promise<ListRefOf> {
  return makeListRefResolver(
    flat(await allLibrary(d)),
    await storedCatalog(d),
    (await getKv<Record<string, number>>(d, "slugMap")) ?? {},
  );
}
