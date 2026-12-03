// src/platforms/leetcode/cardId.ts
import { makeCardIdOf } from "../../domain/cardIdOf.js";
import { cardIdFor } from "../../domain/paths.js";
import type { CardId } from "../../domain/types.js";
import type { LocalCard, LocalCtx, SourceRef } from "../types.js";
import { LC_KEY } from "./keys.js";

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
 * 适配器的 `cardIdFor`：链接里只有 slug，先在本机找题号（题库 → slugMap → 题目清单），
 * 再走上面那条规则。本机哪儿都查不到题号 → null（不发请求去问）。
 */
export function lcCardIdFor(ref: SourceRef, ctx: LocalCtx): CardId | null {
  const slug = ref.externalId;
  const problemId =
    ctx.library.find((e) => e.lc?.slug === slug)?.lc?.problemId ??
    (ctx.kv(LC_KEY.slugMap) as Record<string, number> | undefined)?.[slug] ??
    (ctx.kv(LC_KEY.catalog) as { items?: Array<{ id: number; slug: string }> } | undefined)?.items?.find((c) => c.slug === slug)?.id;
  return problemId === undefined ? null : lcCardIdOf(ctx.library)(problemId, slug);
}

/**
 * 从 slug 认出这是哪道题。
 *
 * **先问题库索引，再退回 slugMap。** 顺序反了就是真机上那个现象：打开 33 显示
 * 「还没写题解」，而仓库里那份 card.md 有 2103 字节 —— 因为 slugMap 是**采集**
 * 建的，只有被采到过提交的题才在里面；取不到时题号是 0，于是去读
 * `cards/lc-0000-…/card.md`，树里当然没有。而题库索引里 414 道全都有。
 *
 * 两边都没有时题号给 0：它既没入库也没被采到过（比如一道全新的题）。
 * 标题优先用题库里的 —— 那是 meta.json 里的中文名，比从页面标题切出来的准。
 */
export function resolveProblem(
  slug: string,
  library: ReadonlyArray<{ problemId: number; slug: string; title: string }>,
  slugMap: Record<string, number>,
  pageTitle?: string,
): { problemId: number; slug: string; title: string } {
  const entry = library.find((e) => e.slug === slug);
  if (entry) return { problemId: entry.problemId, slug, title: entry.title };
  return { problemId: slugMap[slug] ?? 0, slug, title: pageTitle ?? slug };
}
