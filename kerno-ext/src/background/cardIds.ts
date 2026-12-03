import { makeCardIdOf, makeListRefResolver, type CardIdOf, type ListRef } from "../domain/cardIdOf.js";
import type { CardId } from "../domain/types.js";
import { allLibrary, getKv, type KernoDb } from "../store/db.js";
import { storedCatalog } from "./catalog.js";

export type { CardIdOf } from "../domain/cardIdOf.js";

/** 题号 → cardId 的换算器，数据全取本地（题库、题目清单、slugMap）。零请求 */
export async function cardIdResolver(d: KernoDb): Promise<CardIdOf> {
  return makeCardIdOf(
    await allLibrary(d),
    await storedCatalog(d),
    (await getKv<Record<string, number>>(d, "slugMap")) ?? {},
  );
}

export type ListRefOf = (ref: ListRef) => CardId | null;

/** 清单一行 → cardId（题号 / slug / [[cardId]] / 网址），数据全取本地。零请求 */
export async function listRefResolver(d: KernoDb): Promise<ListRefOf> {
  return makeListRefResolver(
    await allLibrary(d),
    await storedCatalog(d),
    (await getKv<Record<string, number>>(d, "slugMap")) ?? {},
  );
}
