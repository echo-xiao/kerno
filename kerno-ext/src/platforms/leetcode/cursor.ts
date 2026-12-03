import type { Coverage, UnixSeconds } from "../../domain/types.js";

export interface RawSubmission {
  id: string;
  titleSlug: string;
  lang: string;
  statusDisplay: string;
  /** 列表接口给的是字符串秒 */
  timestamp: string;
}

export type StopReason = "knownId" | "lookbackBoundary" | "pageLimit" | "emptyPage";

export interface CaptureState {
  readonly knownIds: ReadonlySet<string>;
  readonly lookbackFrom: UnixSeconds | null;
  readonly maxPages: number;
  offset: number;
  pages: number;
  collected: RawSubmission[];
  done: boolean;
  stopReason: StopReason | null;
}

export function startCapture(opts: {
  knownIds: ReadonlySet<string>;
  lookbackFrom: UnixSeconds | null;
  maxPages: number;
}): CaptureState {
  return {
    knownIds: opts.knownIds,
    lookbackFrom: opts.lookbackFrom,
    maxPages: opts.maxPages,
    offset: 0,
    pages: 0,
    collected: [],
    done: false,
    stopReason: null,
  };
}

export function advance(state: CaptureState, page: readonly RawSubmission[]): CaptureState {
  if (state.done) return state;

  const next: CaptureState = {
    ...state,
    // 只按实际返回条数推进。按请求的 limit 推进会在服务端静默截断时漏掉差额。
    offset: state.offset + page.length,
    pages: state.pages + 1,
    collected: [...state.collected],
  };

  if (page.length === 0) {
    next.done = true;
    next.stopReason = "emptyPage";
    return next;
  }

  const seen = new Set(state.collected.map((r) => r.id));
  for (const item of page) {
    if (state.knownIds.has(item.id)) {
      next.done = true;
      next.stopReason = "knownId";
      return next;
    }
    if (state.lookbackFrom !== null && Number(item.timestamp) < state.lookbackFrom) {
      next.done = true;
      next.stopReason = "lookbackBoundary";
      return next;
    }
    if (seen.has(item.id)) continue; // 头部插入导致的重复，不是缺口
    seen.add(item.id);
    next.collected.push(item);
  }

  if (next.pages >= state.maxPages) {
    next.done = true;
    next.stopReason = "pageLimit";
  }
  return next;
}

export function buildCoverage(
  prev: Coverage | null,
  state: CaptureState,
  account: string,
  now: UnixSeconds,
): Coverage {
  const times = state.collected.map((r) => Number(r.timestamp));
  const newest = times.length ? Math.max(...times) : null;
  const oldest = times.length ? Math.min(...times) : null;

  const runIncomplete = state.stopReason === "lookbackBoundary" || state.stopReason === "pageLimit";
  const runReason: Coverage["incompleteReason"] =
    state.stopReason === "lookbackBoundary"
      ? "firstCaptureLookbackLimit"
      : state.stopReason === "pageLimit"
        ? "pageLimitReached"
        : null;

  return {
    schemaVersion: 1,
    account,
    newestSubmittedAt: maxOrNull(prev?.newestSubmittedAt ?? null, newest),
    // 窗口的老端只在第一次采集时确定；增量采集只往新的方向长。
    oldestCoveredAt: prev?.oldestCoveredAt ?? oldest,
    lastCaptureAt: now,
    incomplete: (prev?.incomplete ?? false) || runIncomplete,
    incompleteReason: prev?.incompleteReason ?? runReason,
  };
}

function maxOrNull(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}
