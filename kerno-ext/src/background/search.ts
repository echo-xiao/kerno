// src/background/search.ts
import type { CardId } from "../domain/types.js";
import type { DailyPlan } from "../practice/planToday.js";
import { platformOf } from "../practice/candidates.js";
import { difficultyOf } from "../practice/attrs.js";
import { platformLabel, platformNamesOf, type PlatformNames } from "../practice/platformLabel.js";
import { cardLabel, searchCards } from "../practice/searchCards.js";
import { ADAPTERS } from "../platforms/registry.js";
import type { LocalCtx, SearchHit } from "../platforms/types.js";
import { allLibrary, getKv, type KernoDb, type LibraryEntry } from "../store/db.js";
import { t } from "../i18n/index.js";
import { localCtxFor } from "./localCtx.js";

/**
 * 「今天」搜索框的回应（`searchProblems` 消息，spec 2026-12-03-kerno-generic-ui §4）：
 * 先本机所有卡（practice/searchCards），再按注册表顺序接各来源自己的清单（适配器的 `search`，
 * LeetCode 是本机题目清单；没有就退回题单），按 cardId 去重。
 *
 * **这里只读本机，零请求**：每停一下打字就来一次（记忆 never-risk-rate-limits）。读的是题库一次、
 * 今天的计划、journey（来源改名），加上各适配器 searchKeys 那几个键 —— 不读整个前缀。
 * 清单缺了 / 过期了的刷新不在这里：index.ts 的 searchProblems 按 ensureCatalog 的闸在后面踢一下，不等它。
 */
export const SEARCH_LIMIT = 20;

export interface SearchRow {
  cardId: CardId;
  /** 行上的标题：本机卡是卡的标题（LeetCode 卡带题号）；清单里没卡的题是 `{题号}. {题名}` */
  title: string;
  /** 本机卡的来源（platformLabel：网页卡是域名、改过名用改名）；清单里没卡的题 null */
  source: string | null;
  difficulty: string | null;
  paidOnly: boolean;
  /** 本机有这张卡 → 加进来算复习；否则算新题 */
  solved: boolean;
  inToday: boolean;
  /** 点开去哪；null = 笔记卡，没有网页，在笔记页显示（和今天的行一样，spec §2） */
  href: string | null;
}

export interface SearchResults {
  kind: "searchResults";
  q: string;
  results: SearchRow[];
  /** 有来源的清单不在本机（还没拉过）时的一句说明；其余 null */
  note: string | null;
}

function cardRow(e: LibraryEntry, inToday: ReadonlySet<CardId>, names: PlatformNames): SearchRow {
  const platform = platformOf(e);
  const url = e.source?.url ?? (e.lc ? `https://leetcode.com/problems/${e.lc.slug}/` : null);
  return {
    cardId: e.cardId,
    title: cardLabel(e),
    source: platformLabel(platform, { url: e.source?.url, names }),
    difficulty: difficultyOf(e),
    paidOnly: false,
    solved: true,
    inToday: inToday.has(e.cardId),
    href: url,
  };
}

function hitRow(h: SearchHit & { cardId: CardId }, inToday: ReadonlySet<CardId>): SearchRow {
  return {
    cardId: h.cardId,
    title: h.title,
    source: null,
    difficulty: h.difficulty,
    paidOnly: h.paidOnly,
    solved: false,
    inToday: inToday.has(h.cardId),
    href: h.ref.url || null,
  };
}

export async function searchFor(d: KernoDb, q: string): Promise<SearchResults> {
  const query = q.trim();
  if (query === "") return { kind: "searchResults", q, results: [], note: null };
  const [library, plan, journey] = await Promise.all([allLibrary(d), getKv<DailyPlan>(d, "dailyPlan"), getKv(d, "journey")]);
  const names = platformNamesOf(journey);
  const inToday = new Set((plan?.items ?? []).map((i) => i.cardId));
  const byId = new Map(library.map((e) => [e.cardId, e]));

  const results = searchCards(library, query, SEARCH_LIMIT).map((e) => cardRow(e, inToday, names));
  const seen = new Set(results.map((r) => r.cardId));
  let note: string | null = null;
  // 题单（kv lists）：来源清单不在本机时适配器退回去搜它。本机一次 kv 读，各来源共用
  let listsRead: Promise<NonNullable<LocalCtx["lists"]>> | null = null;
  const lists = () => (listsRead ??= getKv<NonNullable<LocalCtx["lists"]>>(d, "lists").then((l) => l ?? []));
  for (const a of ADAPTERS) {
    if (!a.search || results.length >= SEARCH_LIMIT) continue;
    const { hits, stored } = await a.search(query, { ...(await localCtxFor(d, a, library, a.searchKeys)), lists: await lists() });
    if (!stored) note = t("bg.catalogMissing");
    for (const h of hits) {
      if (results.length >= SEARCH_LIMIT) break;
      if (h.cardId === null || seen.has(h.cardId)) continue;
      seen.add(h.cardId);
      // 清单里搜到、本机其实有卡（标题里没这个词，比如敲的是题号）→ 画成那张卡
      const e = byId.get(h.cardId);
      results.push(e ? cardRow(e, inToday, names) : hitRow({ ...h, cardId: h.cardId }, inToday));
    }
  }
  return { kind: "searchResults", q, results, note };
}
