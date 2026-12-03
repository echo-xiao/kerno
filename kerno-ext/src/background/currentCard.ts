import { normalizeUrl } from "../domain/cardIdOf.js";
import type { CardId } from "../domain/types.js";
import { detectTab } from "../platforms/registry.js";
import type { TabCard } from "../platforms/types.js";
import { allLibrary, type KernoDb } from "../store/db.js";
import { localCtxFor } from "./localCtx.js";

/**
 * 当前标签页是哪张卡（spec 2026-12-03-kerno-generic-ui §3.1）：按注册表顺序问各适配器的 detectTab，
 * 认下的那个用它的 cardIdFor（或 tabCard）在本机找卡。**只读本机，零网络** —— 面板每次重画、每次切标签页都走这里。
 *
 * - LeetCode 题页 → 那张 LC 卡（和原来的 currentProblem 一样，见 leetcode.tabCard）
 * - LeetCode 别的页 → null（leetcode.owns 认下，不落给 web）
 * - 别的 http(s) 页 → web：题库里 source.url 归一化相同的卡；没有 → cardId null、isNew
 * - chrome:// 之类 → null
 */
export interface CurrentCard extends TabCard {
  platform: string;
  /** 本机题库里还没有这张卡 */
  isNew: boolean;
}

export async function currentCardOf(
  d: KernoDb,
  tab: { url?: string; title?: string } | undefined,
): Promise<CurrentCard | null> {
  const url = tab?.url;
  if (!url) return null;
  const page = { url, title: tab?.title ?? "" };
  const hit = detectTab(page);
  if (!hit) return null;
  const library = await allLibrary(d);
  const ctx = await localCtxFor(d, hit.adapter, library);
  const entryOf = (cardId: CardId | null) => (cardId === null ? undefined : library.find((e) => e.cardId === cardId));
  let card: TabCard;
  if (hit.adapter.tabCard) {
    card = hit.adapter.tabCard(hit.ref, page, ctx);
  } else {
    const cardId = hit.adapter.cardIdFor(hit.ref, ctx);
    card = { cardId, title: entryOf(cardId)?.title ?? (page.title || url), url: normalizeUrl(hit.ref.url) };
  }
  return { ...card, platform: hit.adapter.platform, isNew: entryOf(card.cardId) === undefined };
}
