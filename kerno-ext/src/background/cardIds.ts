import { makeCardIdOf, type CardIdOf } from "../domain/cardIdOf.js";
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
