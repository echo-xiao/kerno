import { activityDay, isOnOrBefore } from "../domain/dates.js";
import { cardDir } from "../domain/paths.js";
import type { CivilDate, CompletionEvent, OutboxOp, Policy, UnixSeconds } from "../domain/types.js";
import type { LibraryEntry } from "../store/db.js";
import { inReview, platformOf } from "./candidates.js";
import { scheduleAfter, stageAfter } from "./classify.js";

/**
 * 没有完成信号的来源：改 card.md 就是完成（spec any-content §6）。
 * LeetCode / deep-ml 只认 AC / 提交，在它们的卡片上改 card.md 不算。
 */
export const EDIT_IS_COMPLETION: ReadonlySet<string> = new Set(["note", "web"]);

export interface NoteEditInput {
  /** 这次同步拿到的整棵树（path → blob sha）。已经在手上，不为它多发请求 */
  tree: ReadonlyArray<{ path: string; sha: string }>;
  library: readonly LibraryEntry[];
  reviewPlatforms?: readonly string[];
  /** 上一次同步的时刻；null = 这台电脑第一次同步 */
  lastSyncedAt: UnixSeconds | null;
  now: UnixSeconds;
  policy: Pick<Policy, "intervals" | "timezone" | "policyVersion">;
  /** 这张卡片最近一次推进阶段的当地日（同日只推进一次，同 LeetCode） */
  advancedOn: (cardId: string) => CivilDate | null;
  writerId: string;
  newEventId: () => string;
}

export type NoteEdit = Extract<OutboxOp, { kind: "noteEdited" }>;

/**
 * 同步时发现别处（App、Obsidian、手动 push）改过的笔记卡片。纯函数。
 *
 * - 从没记过 cardSha 的（旧卡片、刚建的）：只记下这一版当基准，不算完成 ——
 *   否则第一次同步会把所有笔记一口气算成「复习过了」。
 * - 改过、而且上次同步时它**已经到期** → 完成一次：升一级、从今天起排下一次。
 *   上次同步时还没到期（或从没同步过）→ 分不清改在到期前还是到期后，按到期前算：
 *   只推 updatedAt，不升级（spec §3）。
 * - 还在待开始池（没排过期）的改了 → 完成（第一次完成不看到期）。
 * - 来源没勾进复习、或者被「跳过」的：只推 updatedAt。
 */
export function detectNoteEdits(i: NoteEditInput): NoteEdit[] {
  const shaOf = new Map(i.tree.map((e) => [e.path, e.sha]));
  const today = activityDay(i.now, i.policy.timezone);
  const lastDay = i.lastSyncedAt === null ? null : activityDay(i.lastSyncedAt, i.policy.timezone);
  const out: NoteEdit[] = [];

  for (const e of i.library) {
    if (!EDIT_IS_COMPLETION.has(platformOf(e))) continue;
    const sha = shaOf.get(`${cardDir(e.cardId)}/card.md`);
    if (!sha || sha === e.cardSha) continue;

    const base = { kind: "noteEdited" as const, cardId: e.cardId, cardSha: sha };
    if (e.cardSha == null) {
      out.push({ ...base, updatedAt: e.updatedAt ?? i.now, schedule: null, event: null });
      continue;
    }

    const s = e.schedule;
    const due =
      s.state === "waitingForFirstReview" ||
      (s.dueAt !== null && lastDay !== null && isOnOrBefore(s.dueAt, lastDay));
    const completes = due && inReview(e, i.reviewPlatforms) && i.advancedOn(e.cardId) !== today;
    if (!completes) {
      // 自动升级推算过的（schedule ≠ meta 里那份）：借这次写 meta 整份写实（spec §6）
      const projected = e.metaSchedule && JSON.stringify(e.metaSchedule) !== JSON.stringify(s) ? s : null;
      out.push({ ...base, updatedAt: i.now, schedule: projected, event: null });
      continue;
    }

    const stage = stageAfter(s, i.policy.intervals);
    const event: CompletionEvent = {
      eventId: i.newEventId(),
      type: "ReviewCompleted",
      occurredAt: i.now,
      recordedAt: i.now,
      cardId: e.cardId,
      externalId: sha,
      source: "free",
      attemptId: null,
      originPlanId: null,
      creditedPlanItems: [],
      policyVersion: i.policy.policyVersion,
      timezone: i.policy.timezone,
      activityDay: today,
      writerId: i.writerId,
    };
    out.push({ ...base, updatedAt: i.now, schedule: scheduleAfter(stage, today, i.now, i.policy), event });
  }
  return out;
}
