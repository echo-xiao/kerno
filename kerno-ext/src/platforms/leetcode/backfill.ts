import { activityDay, localTime } from "../../domain/dates.js";
import type { UnixSeconds } from "../../domain/types.js";
import type { RawSubmission } from "./cursor.js";

/**
 * 回溯提交（spec 2026-12-02 history-backfill）的纯规则。
 *
 * 节奏和闸在 background/backfill.ts：一次心跳最多一页、失败退避。
 * 这里只回答「这一页收哪些」「之后状态变成什么」「进度怎么说」。
 */
export type BackfillTarget = "30" | "90" | "all";

export interface BackfillState {
  /** null = 只最近 3 天（不补） */
  target: BackfillTarget | null;
  /** 目标时间：早于它的不收。"all" 是 null */
  cutoff: UnixSeconds | null;
  /** 下一页从哪个 offset 取。null = 还没开始（第一页由已知条数定） */
  offset: number | null;
  oldestSeen: UnixSeconds | null;
  archived: number;
  status: "idle" | "running" | "done" | "paused";
  pausedUntil: UnixSeconds | null;
  /** 下次失败要等几秒：1 小时起，翻倍，封顶 24 小时 */
  backoff: number;
  lastError: string | null;
}

const HOUR = 3600;
const DAY = 86_400;

export const IDLE: BackfillState = {
  target: null, cutoff: null, offset: null, oldestSeen: null, archived: 0,
  status: "idle", pausedUntil: null, backoff: HOUR, lastError: null,
};

/** 这一页收哪些：跳过已知；早于目标时间的不收并算到底；空页 = 翻到底了。 */
export function pageToTake(
  page: readonly RawSubmission[],
  known: ReadonlySet<string>,
  cutoff: UnixSeconds | null,
): { take: RawSubmission[]; reachedEnd: boolean } {
  if (page.length === 0) return { take: [], reachedEnd: true };
  const take: RawSubmission[] = [];
  let reachedEnd = false;
  for (const s of page) {
    if (cutoff !== null && Number(s.timestamp) < cutoff) {
      reachedEnd = true;
      continue;
    }
    if (!known.has(s.id)) take.push(s);
  }
  return { take, reachedEnd };
}

/**
 * 改目标。关掉 = idle（进度留着，改回来接着翻）；改大 = 从存着的 offset 接着翻。
 * 暂停中改目标**不解除暂停** —— 改一下设置不该绕过退避。
 */
export function retarget(s: BackfillState, target: BackfillTarget | null, now: UnixSeconds): BackfillState {
  if (target === null) return { ...s, target: null, status: "idle" };
  const cutoff = target === "all" ? null : now - Number(target) * DAY;
  const paused = s.status === "paused" && s.pausedUntil !== null && s.pausedUntil > now;
  return { ...s, target, cutoff, status: paused ? "paused" : "running" };
}

export function afterPage(
  s: BackfillState,
  page: { pageLength: number; archived: number; oldest: UnixSeconds | null; reachedEnd: boolean },
): BackfillState {
  return {
    ...s,
    offset: (s.offset ?? 0) + page.pageLength,
    archived: s.archived + page.archived,
    oldestSeen:
      page.oldest === null ? s.oldestSeen : s.oldestSeen === null ? page.oldest : Math.min(s.oldestSeen, page.oldest),
    status: page.reachedEnd ? "done" : "running",
    pausedUntil: null,
    backoff: HOUR,
    lastError: null,
  };
}

/** 失败：这一页不算（offset 不动），停 backoff 秒，下次翻倍。 */
export function afterFailure(s: BackfillState, error: string, now: UnixSeconds): BackfillState {
  return {
    ...s,
    status: "paused",
    pausedUntil: now + s.backoff,
    backoff: Math.min(s.backoff * 2, DAY),
    lastError: error.slice(0, 200),
  };
}

/** 暂停到点了就回到 running（目标还在、还没补完）。 */
export function resumeIfDue(s: BackfillState, now: UnixSeconds): BackfillState {
  if (s.status !== "paused" || s.pausedUntil === null || s.pausedUntil > now) return s;
  return { ...s, status: s.target === null ? "idle" : "running", pausedUntil: null };
}

const n = (x: number): string => x.toLocaleString("en-US");

/** 设置页「回溯」下面那句进度。 */
export function backfillLabel(s: BackfillState, now: UnixSeconds, tz: string): string {
  const reached = s.oldestSeen === null ? null : activityDay(s.oldestSeen, tz);
  const progress = [reached && `已补到 ${reached}`, s.archived > 0 && `新归档 ${n(s.archived)} 条`].filter(Boolean) as string[];
  if (s.status === "done") {
    return ["已补完", reached && `补到 ${reached}`, s.archived > 0 && `新归档 ${n(s.archived)} 条`].filter(Boolean).join(" · ");
  }
  if (s.status === "paused" && s.pausedUntil !== null && s.pausedUntil > now) {
    const why = s.lastError?.includes("429") ? "LeetCode 说太频繁了" : "上一次没取到";
    return [...progress, `暂停到 ${localTime(s.pausedUntil, tz)}（${why}）`].join(" · ");
  }
  if (s.target === null) return progress.length ? [...progress, "已停"].join(" · ") : "只采了最近 3 天";
  return progress.length ? [...progress, "正在补"].join(" · ") : "等第一页 · 每 5 分钟补一页，第一页最多等 5 分钟";
}
