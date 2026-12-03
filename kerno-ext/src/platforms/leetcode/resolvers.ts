// src/platforms/leetcode/resolvers.ts
import { makeCardIdOf, makeListRefResolver, type CardIdOf, type ListRef } from "../../domain/cardIdOf.js";
import { cardIdFor } from "../../domain/paths.js";
import type { LibraryEntry } from "../../domain/libraryEntry.js";
import type { CardId } from "../../domain/types.js";
import type { SourceHost } from "../host.js";
import { storedCatalog } from "./catalog.js";
import { LC_KEY } from "./keys.js";

/**
 * 按 LeetCode 题号 / slug / 清单行找卡的换算器，数据全取本机（题库、题目清单、`lc:slugMap`）。零请求。
 * 从 background/cardIds.ts 搬来（spec 2026-12-03-kerno-adapters-pipeline §8）：要读的是 LeetCode 自己的 kv，
 * 归适配器；background/cardIds.ts 只剩把 db 包成 host 的壳。读的顺序和搬家前一样：题库 → 清单 → slugMap。
 */

/** 换算器（domain/cardIdOf，IndexedDB v4 升级也用）吃的是扁平的题号 / slug / 网址 */
function flat(library: readonly LibraryEntry[]) {
  return library.map((e) => ({ cardId: e.cardId, problemId: e.lc?.problemId ?? null, slug: e.lc?.slug ?? "", url: e.source?.url ?? null }));
}

/** 题号 → cardId 的换算器 */
export async function lcCardIdResolver(host: SourceHost): Promise<CardIdOf> {
  return makeCardIdOf(
    flat(await host.library()),
    await storedCatalog(host),
    (await host.kv.get<Record<string, number>>(LC_KEY.slugMap)) ?? {},
  );
}

/** 一道 LeetCode 题的卡片：题库里有就用真实文件夹名，没有（还没入库的题）按题号 + slug 算 */
export async function lcCardIdOfProblem(host: SourceHost, problemId: number, slug: string): Promise<CardId> {
  return (await lcCardIdResolver(host))(problemId, slug) ?? cardIdFor(problemId, slug);
}

export type ListRefOf = (ref: ListRef) => CardId | null;

/** 清单一行 → cardId（题号 / slug / [[cardId]] / 网址） */
export async function lcListRefResolver(host: SourceHost): Promise<ListRefOf> {
  return makeListRefResolver(
    flat(await host.library()),
    await storedCatalog(host),
    (await host.kv.get<Record<string, number>>(LC_KEY.slugMap)) ?? {},
  );
}
