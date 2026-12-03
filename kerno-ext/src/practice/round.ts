import { canonicalJson } from "./policy.js";
import { matchesScope, type Scope } from "./candidates.js";
import type { CardId, CivilDate, UnixSeconds } from "../domain/types.js";
import type { LibraryEntry } from "../store/db.js";

/**
 * 一轮（架构规格 §5.2）。order / scope / startedOn 开轮后**不改**；
 * 变的只有 status、endedOn 和 done（done 是完成事件的投影，§8）。
 */
export interface Round {
  schemaVersion: 1;
  roundId: string;
  /**
   * 第几轮 = 第几遍过这份题（用户看到的数）。只有上一轮**做完**才 +1；
   * 中途停掉 / 切走 / 按新范围重开的，还是同一遍（真机 2026-12-02：来回切了几次
   * 复习方式就成了「第 9 轮 · 0 / 414」）。
   */
  number: number;
  /** 开过几次轮（只管 roundId 不撞车）。旧数据没有这个字段 */
  seq?: number;
  startedOn: CivilDate;
  timezone: string;
  createdAt: UnixSeconds;
  policyVersion: string;
  scope: Scope;
  order: CardId[];
  status: "active" | "finished" | "stopped";
  endedOn: CivilDate | null;
  done: CardId[];
}

export interface StartRoundInput {
  library: readonly LibraryEntry[];
  scope: Scope;
  listMembers: ReadonlySet<CardId> | null;
  /** 进复习的来源（journey.json）；缺省只有 LeetCode */
  reviewPlatforms?: readonly string[];
  number: number;
  /** 缺省 = number（旧调用） */
  seq?: number;
  today: CivilDate;
  timezone: string;
  policyVersion: string;
  createdAt: UnixSeconds;
}

/** 不含随机数、不含时间戳：完成事件引用它，重放时要对得上。 */
export function roundIdFor(seq: number, startedOn: CivilDate): string {
  return `round-${seq}-${startedOn}`;
}

/**
 * 下一轮的编号和序号。一题没做就停掉的不算一遍：编号不变，序号照加（文件名不撞）。
 * 旧数据（没有 seq）里没做完的那些编号是来回切出来的，从 1 算。
 */
export function nextRoundNumbers(last: Round | null): { number: number; seq: number } {
  if (!last) return { number: 1, seq: 1 };
  const seq = (last.seq ?? last.number) + 1;
  // 做完了、或者做过几道再停 / 重开：算新的一遍
  if (last.status === "finished" || last.done.length > 0) return { number: last.number + 1, seq };
  // 一题没做就停了：还是这一遍
  return { number: last.seq === undefined ? 1 : last.number, seq };
}

/**
 * 开一轮：范围内所有做过的题，**最久没做的先**（用户 2026-12-02 定）。
 * 没有 AC 时间的排最前（最可能忘），并列按 cardId 字典序 —— 全序，重启不会排出另一份。
 */
export function startRound(i: StartRoundInput): Round {
  const order = orderFor(i);
  return {
    schemaVersion: 1,
    roundId: roundIdFor(i.seq ?? i.number, i.today),
    number: i.number,
    seq: i.seq ?? i.number,
    startedOn: i.today,
    timezone: i.timezone,
    createdAt: i.createdAt,
    policyVersion: i.policyVersion,
    scope: i.scope,
    order,
    status: "active",
    endedOn: null,
    done: [],
  };
}

function orderFor(i: Pick<StartRoundInput, "library" | "scope" | "listMembers" | "today" | "timezone" | "reviewPlatforms">): CardId[] {
  const ctx = { listMembers: i.listMembers, today: i.today, timezone: i.timezone, reviewPlatforms: i.reviewPlatforms };
  return i.library
    .filter((e) => matchesScope(e, i.scope, ctx))
    .sort(
      (a, b) =>
        (a.updatedAt ?? a.lastCompletedAt ?? -Infinity) - (b.updatedAt ?? b.lastCompletedAt ?? -Infinity) ||
        a.cardId.localeCompare(b.cardId),
    )
    .map((e) => e.cardId);
}

/**
 * 改范围**立刻生效**（用户 2026-12-02 改口，替代「下一轮生效 + 开新一轮」）：
 * 单子按新范围重排，**done 原样留着** —— 做过的题还在新范围里就照样算做过；
 * 范围改回去，之前的进度也回来。范围和单子都没变 → null。
 * 新单子里全做过了 → 这一轮做完（明天从头再来）。
 */
export function reshapeRound(
  round: Round,
  i: Pick<StartRoundInput, "library" | "scope" | "listMembers" | "today" | "timezone" | "reviewPlatforms">,
): Round | null {
  const order = orderFor(i);
  const sameOrder = order.length === round.order.length && order.every((id, k) => id === round.order[k]);
  if (sameOrder && canonicalJson(i.scope) === canonicalJson(round.scope)) return null;
  const done = new Set(round.done);
  const allDone = order.length > 0 && order.every((id) => done.has(id));
  return {
    ...round,
    scope: i.scope,
    order,
    ...(allDone ? { status: "finished" as const, endedOn: i.today } : {}),
  };
}

/** 还没做、题库里还在的，按冻结顺序。读不到的跳过 —— 不记成完成（§5.2 阻塞项）。 */
export function roundPending(round: Round, known: ReadonlySet<CardId>): CardId[] {
  const done = new Set(round.done);
  return round.order.filter((id) => !done.has(id) && known.has(id));
}

export function isRoundPending(round: Round | null, cardId: CardId): boolean {
  return (
    round !== null &&
    round.status === "active" &&
    round.order.includes(cardId) &&
    !round.done.includes(cardId)
  );
}

/**
 * 一次 AC 抵扣本轮。不抵扣就是 null（不在单里 / 已做 / 不是 active）。
 * 剩下的都读不到时也算这一轮结束 —— 读不到的题不能把一轮永远挂着。
 */
export function creditRound(
  round: Round,
  cardId: CardId,
  day: CivilDate,
  known: ReadonlySet<CardId>,
): Round | null {
  if (!isRoundPending(round, cardId)) return null;
  const next: Round = { ...round, done: [...round.done, cardId] };
  if (roundPending(next, known).length === 0) {
    return { ...next, status: "finished", endedOn: day };
  }
  return next;
}

export function roundProgress(
  round: Round,
  known: ReadonlySet<CardId>,
): { number: number; done: number; total: number; missing: number } {
  const done = new Set(round.done);
  return {
    number: round.number,
    // 只数**还在单子里**的：改范围后 done 里会留着范围外的题（改回去时进度要回来）
    done: round.order.filter((id) => done.has(id)).length,
    total: round.order.length,
    missing: round.order.filter((id) => !done.has(id) && !known.has(id)).length,
  };
}
