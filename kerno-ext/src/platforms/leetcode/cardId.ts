// src/platforms/leetcode/cardId.ts
import { makeCardIdOf } from "../../domain/cardIdOf.js";
import { cardIdFor } from "../../domain/paths.js";
import type { CardId } from "../../domain/types.js";
import type { LocalCard, LocalCtx, SourceRef } from "../types.js";

/**
 * LeetCode 题号 / slug → cardId，**只有这一条规则**（spec 2026-12-03 §5）：
 * 本机题库里有同题号的卡 → 用那个真实的文件夹名（哪怕 LeetCode 改过 slug）；
 * 没有 → `cardIdFor(problemId, slug)`。
 *
 * 散在各处各算各的会出事：slug 改名之后，事件记在老文件夹、commit 却按新 slug 再种一张卡。
 * 给一次题库、在循环里反复用（建一次索引），零请求。
 */
export function lcCardIdOf(library: readonly LocalCard[]): (problemId: number, slug: string) => CardId {
  const known = makeCardIdOf(
    library.flatMap((e) => (e.lc ? [{ cardId: e.cardId, problemId: e.lc.problemId }] : [])),
    [],
    {},
  );
  return (problemId, slug) => known(problemId, slug) ?? cardIdFor(problemId, slug);
}

/**
 * 本机题目清单的 kv 键，**是 background/catalog.ts 里 CATALOG_KEY 的副本**：
 * platforms/ 不许反向依赖 background/（spec §3 依赖方向），只能抄一份。
 * 两处必须同值 —— Task 3 把 LeetCode 的 kv 改成 `lc:` 前缀时**两处一起改**。
 * 这里只取题号和 slug。
 */
const CATALOG_KV = "lcCatalog";

/**
 * 适配器的 `cardIdFor`：链接里只有 slug，先在本机找题号（题库 → slugMap → 题目清单），
 * 再走上面那条规则。本机哪儿都查不到题号 → null（不发请求去问）。
 */
export function lcCardIdFor(ref: SourceRef, ctx: LocalCtx): CardId | null {
  const slug = ref.externalId;
  const problemId =
    ctx.library.find((e) => e.lc?.slug === slug)?.lc?.problemId ??
    (ctx.kv("slugMap") as Record<string, number> | undefined)?.[slug] ??
    (ctx.kv(CATALOG_KV) as { items?: Array<{ id: number; slug: string }> } | undefined)?.items?.find((c) => c.slug === slug)?.id;
  return problemId === undefined ? null : lcCardIdOf(ctx.library)(problemId, slug);
}
