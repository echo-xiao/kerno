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
  // 只读认标签页要的那几个键（tabKeys）：这条路每次切页、每次跳转都走
  const ctx = await localCtxFor(d, hit.adapter, library, hit.adapter.tabKeys);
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

/**
 * tabs.onUpdated 该不该重算当前卡。有了 `tabs` 权限，每个标签页（后台的也算）的每次跳转、pushState、
 * 改 hash 都会带 url 来；只有当前标签页的变化影响面板，其余的不读库、不写 lastProblem。
 * 只认地址变化：标题、favicon、loading 状态都不影响「在哪张卡上」（和之前一样）。
 * 切到别的标签页由 onActivated 管。
 */
export function shouldRecheck(info: { url?: string }, tab: { active: boolean }): boolean {
  return info.url !== undefined && tab.active;
}
