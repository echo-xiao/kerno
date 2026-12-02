import { activityDay, localTime } from "../domain/dates.js";
import type { CivilDate, SubmissionRecord, UnixSeconds } from "../domain/types.js";

/**
 * 每日清单卡的一行：一道题在这一天的全部提交，并成一行（§12）。
 */
export interface DailyRow {
  problemId: number;
  slug: string;
  /** 题库里的标题；题库没有这道题时退回 slug */
  title: string;
  /** 题库里的难度原文（"Easy" / "Medium" / "Hard"）；没有就是 null */
  difficulty: string | null;
  /** 这道题当天最后一次提交的当地时刻 `HH:mm` */
  time: string;
  /** 同上，排序用 */
  lastAt: UnixSeconds;
  /** 最后一次提交的 statusDisplay，原样 */
  result: string;
  /** 最后一次提交是不是 AC —— ✓ 跟着它走，不是跟着「今天有没有 AC 过」 */
  accepted: boolean;
  /** 当天的提交条数 */
  attempts: number;
}

export interface DailyList {
  date: CivilDate;
  /** LeetCode 用户名（kv `coverage.account`）；从没采集过就是 null */
  account: string | null;
  /** 按最后一次提交时间倒序 */
  rows: DailyRow[];
  /** 当天至少 AC 一次的去重题数（§12）。不是复习完成事件数 —— 两件事 */
  done: number;
  /** 只数 `done` 那几道 */
  byDifficulty: { easy: number; medium: number; hard: number };
}

export interface DailyInput {
  records: readonly SubmissionRecord[];
  titles: ReadonlyMap<number, { title: string; difficulty: string | null }>;
  date: CivilDate;
  tz: string;
  account: string | null;
}

/** 两条提交谁更晚：先比时间，同一秒再比 submissionId（数字越大越晚） */
function later(a: SubmissionRecord, b: SubmissionRecord): SubmissionRecord {
  if (b.submittedAt !== a.submittedAt) return b.submittedAt > a.submittedAt ? b : a;
  return Number(b.submissionId) > Number(a.submissionId) ? b : a;
}

export function dailyList(input: DailyInput): DailyList {
  const byProblem = new Map<number, SubmissionRecord[]>();
  for (const r of input.records) {
    // 待分类的没有题号，也就没有标题可写
    if (r.problemId === null) continue;
    if (activityDay(r.submittedAt, input.tz) !== input.date) continue;
    const list = byProblem.get(r.problemId) ?? [];
    list.push(r);
    byProblem.set(r.problemId, list);
  }

  const rows: DailyRow[] = [];
  let done = 0;
  const byDifficulty = { easy: 0, medium: 0, hard: 0 };

  for (const [problemId, subs] of byProblem) {
    const last = subs.reduce(later);
    const known = input.titles.get(problemId);
    const difficulty = known?.difficulty ?? null;

    if (subs.some((s) => s.accepted)) {
      done += 1;
      const k = difficulty?.toLowerCase();
      if (k === "easy" || k === "medium" || k === "hard") byDifficulty[k] += 1;
    }

    rows.push({
      problemId,
      slug: last.slug,
      title: known?.title ?? last.slug,
      difficulty,
      time: localTime(last.submittedAt, input.tz),
      lastAt: last.submittedAt,
      result: last.status,
      accepted: last.accepted,
      attempts: subs.length,
    });
  }

  rows.sort((a, b) => b.lastAt - a.lastAt || a.problemId - b.problemId);
  return { date: input.date, account: input.account, rows, done, byDifficulty };
}
