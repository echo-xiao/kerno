import { activityDay } from "../domain/dates.js";
import type { CardId, CivilDate, CompletionEvent, SubmissionRecord, UnixSeconds } from "../domain/types.js";
import { difficultyLevel } from "../domain/attrNames.js";

/**
 * 分享图「今天完成」（spec 2026-12-03-kerno-onboarding-import-daily §2）的数据。
 *
 * 行 = 今天的完成事件（任意来源：LeetCode AC 记的、网页 / 笔记卡保存一次记的）
 *    ∪ 今天在 LeetCode 上 AC、但没进完成事件的题（不在复习范围里的那种）。
 * 按卡去重，一张卡一行，按完成时间倒序。没通过的提交不列。全是本机数据，零请求。
 */
export interface DailyRow {
  cardId: CardId;
  /** LeetCode 卡的题号（行标题写「题号. 题名」）；别的卡 null */
  problemId: number | null;
  /** 题库里的标题；题库里没有的 LeetCode 题退回 slug */
  title: string;
  /** 难度原文（"Easy" / "Medium" / "Hard"，题库 attrs.难度）；没有就是 null —— 行下面改写来源标签 */
  difficulty: string | null;
  /** 来源平台（platformOf）：leetcode / web / note … */
  platform: string;
  /** 网页卡的地址（来源标签写域名）；没有 null */
  url: string | null;
  /** 今天最后一次完成的时刻，排序用 */
  at: UnixSeconds;
}

export interface DailyList {
  date: CivilDate;
  /** LeetCode 用户名（kv `coverage.account`）；从没采集过就是 null */
  account: string | null;
  /** 按完成时间倒序 */
  rows: DailyRow[];
  /** 今天完成了几张卡（= 行数） */
  done: number;
  /** 只数有难度的行 */
  byDifficulty: { easy: number; medium: number; hard: number };
}

/** 一张卡在分享图上要的几样（state 从本地题库取） */
export interface DailyCard {
  title: string;
  difficulty: string | null;
  platform: string;
  url: string | null;
  problemId: number | null;
}

export interface DailyInput {
  records: readonly SubmissionRecord[];
  /** 本机的完成事件（作废的已去掉）；不是 date 那天的会被筛掉 */
  events: readonly CompletionEvent[];
  /** cardId → 题库里的那张卡 */
  cards: ReadonlyMap<CardId, DailyCard>;
  /** LeetCode 提交 → 它的 cardId（和完成事件同一条规则，lcCardIdOf） */
  cardIdOf: (problemId: number, slug: string) => CardId;
  date: CivilDate;
  tz: string;
  account: string | null;
}

export function dailyList(input: DailyInput): DailyList {
  /** cardId → 今天最后一次完成的时刻 + 题库里没有它时用的兜底（题号 / slug） */
  const done = new Map<CardId, { at: UnixSeconds; problemId: number | null; slug: string | null }>();
  const add = (cardId: CardId, at: UnixSeconds, problemId: number | null, slug: string | null): void => {
    const had = done.get(cardId);
    done.set(cardId, {
      at: had ? Math.max(had.at, at) : at,
      problemId: had?.problemId ?? problemId,
      slug: had?.slug ?? slug,
    });
  };
  for (const e of input.events) {
    if (e.activityDay !== input.date) continue;
    add(e.cardId, e.occurredAt, e.problemId ?? null, e.slug ?? null);
  }
  for (const r of input.records) {
    // 待分类的没有题号，认不出是哪张卡；没通过的不算完成
    if (!r.accepted || r.problemId === null) continue;
    if (activityDay(r.submittedAt, input.tz) !== input.date) continue;
    add(input.cardIdOf(r.problemId, r.slug), r.submittedAt, r.problemId, r.slug);
  }

  const byDifficulty = { easy: 0, medium: 0, hard: 0 };
  const rows: DailyRow[] = [];
  for (const [cardId, d] of done) {
    const card = input.cards.get(cardId);
    const difficulty = card?.difficulty ?? null;
    const k = difficultyLevel(difficulty);
    if (k !== null) byDifficulty[k] += 1;
    const problemId = card ? card.problemId : d.problemId;
    rows.push({
      cardId,
      problemId,
      title: card?.title ?? d.slug ?? cardId,
      difficulty,
      platform: card?.platform ?? (problemId !== null ? "leetcode" : "note"),
      url: card?.url ?? null,
      at: d.at,
    });
  }

  rows.sort((a, b) => b.at - a.at || (a.cardId < b.cardId ? -1 : a.cardId > b.cardId ? 1 : 0));
  return { date: input.date, account: input.account, rows, done: rows.length, byDifficulty };
}
