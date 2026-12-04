import { detectNoteEdits, type NoteEdit } from "../practice/noteEdits.js";
import { platformOf } from "../practice/candidates.js";
import { creditCompletion } from "../practice/credit.js";
import { creditRound } from "../practice/round.js";
import type { DailyPlan } from "../practice/planToday.js";
import {
  allLibrary,
  commitCapture,
  getKv,
  lastAdvanceDay,
  putLibrary,
  setKv,
  type KernoDb,
  type LibraryEntry,
} from "../store/db.js";
import type { CivilDate, CompletionEvent, OutboxOp, Policy, UnixSeconds } from "../domain/types.js";
import { ROUND_KEY, activeRound } from "./round.js";
import { reviewPlatformsOf } from "./scope.js";
import { idTakenCards } from "../sync/outbox.js";

/** 上一次看过整棵树（判笔记改动）的时刻（spec any-content §3 的 lastSyncedAt） */
export const NOTE_SYNC_KEY = "noteSyncAt";

export interface NoteEditDeps {
  db: KernoDb;
  tree: ReadonlyArray<{ path: string; sha: string }>;
  now: () => UnixSeconds;
  writerId: string;
  newId: (prefix: string) => string;
}

/**
 * 同步时发现的笔记改动 → 一条 outbox（spec any-content §3、§6）。
 *
 * 只用这次同步已经拿到的树，**不发请求**。计划项、轮次照 LeetCode 完成那样抵扣，
 * 本地题库当场写回 cardSha（不写的话推上去之前每次同步都会再算一遍）。
 */
export async function recordNoteEdits(deps: NoteEditDeps): Promise<{ edits: number; completions: number }> {
  const policy = await getKv<Policy>(deps.db, "policy");
  const lastSyncedAt = await getKv<UnixSeconds>(deps.db, NOTE_SYNC_KEY);
  await setKv(deps.db, NOTE_SYNC_KEY, deps.now());
  if (!policy) return { edits: 0, completions: 0 };

  // 撞号隔离中的卡：树里那份 card.md 是别人的，不是这张卡被改了（不记改动、不算完成）
  const taken = await idTakenCards(deps.db);
  const library = (await allLibrary(deps.db)).filter((e) => !taken.has(e.cardId));
  const advanced = new Map<string, CivilDate | null>();
  for (const e of library) if (platformOf(e) === "note" || platformOf(e) === "web") advanced.set(e.cardId, await lastAdvanceDay(deps.db, e.cardId));
  const edits = detectNoteEdits({
    tree: deps.tree,
    library,
    reviewPlatforms: await reviewPlatformsOf(deps.db),
    lastSyncedAt,
    now: deps.now(),
    policy,
    advancedOn: (id) => advanced.get(id) ?? null,
    writerId: deps.writerId,
    newEventId: () => deps.newId("evt"),
  });
  if (edits.length === 0) return { edits: 0, completions: 0 };
  const completions = await commitNoteEdits(deps, { policy, library, edits });
  console.log(`[kerno] 笔记改动 -> ${edits.length} 张，算完成 ${completions} 次`);
  return { edits: edits.length, completions };
}

/**
 * 几条 noteEdited → 一条 outbox（同步时发现的改动、面板上新建的卡都走这里）。计划项、轮次照 LeetCode
 * 完成那样抵扣；本地题库当场写回 cardSha / schedule。`lead` 排在这些 op 前面、同一条 outbox
 * （createCard 的 seedCards + recap：planCommit 按顺序先造 meta，noteEdited 才找得到它）。
 * 返回算了几次完成。
 */
export async function commitNoteEdits(
  deps: Omit<NoteEditDeps, "tree">,
  input: { policy: Policy; library: readonly LibraryEntry[]; edits: readonly NoteEdit[]; lead?: readonly OutboxOp[] },
): Promise<number> {
  const { policy, library, edits } = input;

  let plan = (await getKv<DailyPlan>(deps.db, "dailyPlan")) ?? null;
  let planChanged = false;
  // 轮次只在轮次方式下抵扣（同 pipeline：planDepsFor 只在 round 方式下给轮次）
  let round = policy.method === "round" ? await activeRound(deps.db) : null;
  let roundChanged = false;
  const inLibrary = new Set(library.map((e) => e.cardId));
  const events: CompletionEvent[] = [];
  const ops: OutboxOp[] = [...(input.lead ?? [])];
  for (const edit of edits) {
    let event = edit.event;
    if (event && plan && plan.date === event.activityDay) {
      const credited = creditCompletion({ today: plan, origin: null }, event);
      if (credited.creditedItemIds.length > 0) {
        event = { ...event, source: "queue", originPlanId: plan.planId, creditedPlanItems: credited.creditedItemIds };
        plan = credited.today;
        planChanged = true;
      }
    }
    if (event && round) {
      const next = creditRound(round, event.cardId, event.activityDay, inLibrary);
      if (next) {
        event = { ...event, roundId: round.roundId };
        round = next;
        roundChanged = true;
      }
    }
    if (event) events.push(event);
    ops.push({ ...edit, event });
  }
  if (planChanged && plan) ops.push({ kind: "plan", plan, version: null });
  if (roundChanged && round) ops.push({ kind: "round", round });

  await commitCapture(deps.db, {
    records: [],
    events,
    advances: events.map((e) => ({ cardId: e.cardId, day: e.activityDay })),
    entry: {
      opId: deps.newId("op"),
      writerId: deps.writerId,
      ops,
      status: "pending",
      attempts: 0,
      nextAttemptAt: null,
      lastError: null,
      createdAt: deps.now(),
    },
  });
  const byId = new Map(library.map((e) => [e.cardId, e]));
  const updated: LibraryEntry[] = edits.flatMap((edit) => {
    const e = byId.get(edit.cardId);
    // 写进 meta 的就是新的基准：metaSchedule 跟着换（不然下一次推算会从旧的那份推回去）
    return e ? [{ ...e, cardSha: edit.cardSha, updatedAt: edit.updatedAt, ...(edit.schedule ? { schedule: edit.schedule, metaSchedule: edit.schedule } : {}) }] : [];
  });
  await putLibrary(deps.db, updated);
  if (planChanged && plan) await setKv(deps.db, "dailyPlan", plan);
  if (roundChanged && round) await setKv(deps.db, ROUND_KEY, round);
  return events.length;
}
