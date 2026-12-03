import { nextRoundNumbers, reshapeRound, startRound, type Round } from "../practice/round.js";
import type { Scope } from "../practice/candidates.js";
import { allLibrary, commitCapture, getKv, setKv, type KernoDb } from "../store/db.js";
import type { CardId, CivilDate, OutboxOp, UnixSeconds } from "../domain/types.js";

export const ROUND_KEY = "round";

export interface RoundDeps {
  db: KernoDb;
  method: "interval" | "round";
  today: CivilDate;
  timezone: string;
  policyVersion: string;
  scope: Scope;
  listMembers: ReadonlySet<CardId> | null;
  /** 进复习的来源（journey.json）；缺省只有 LeetCode */
  reviewPlatforms?: readonly string[];
  now: () => UnixSeconds;
  writerId: string;
  newId: (prefix: string) => string;
}

type WriteDeps = Pick<RoundDeps, "db" | "now" | "writerId" | "newId">;

export async function activeRound(db: KernoDb): Promise<Round | null> {
  const r = await getKv<Round>(db, ROUND_KEY);
  return r && r.status === "active" ? r : null;
}

/** 写本地 + 排 outbox。轮次只有这一条写法，开 / 停 / 重开共用。 */
async function save(deps: WriteDeps, rounds: Round[]): Promise<void> {
  const ops: OutboxOp[] = rounds.map((round) => ({ kind: "round", round }));
  await commitCapture(deps.db, {
    records: [], events: [], advances: [],
    entry: {
      opId: deps.newId("op"), writerId: deps.writerId, ops, status: "pending",
      attempts: 0, nextAttemptAt: null, lastError: null, createdAt: deps.now(),
    },
  });
  await setKv(deps.db, ROUND_KEY, rounds[rounds.length - 1]);
}

async function open(deps: RoundDeps, last: Round | null): Promise<Round> {
  const { number, seq } = nextRoundNumbers(last);
  return startRound({
    library: await allLibrary(deps.db), scope: deps.scope, listMembers: deps.listMembers, reviewPlatforms: deps.reviewPlatforms,
    number, seq, today: deps.today, timezone: deps.timezone,
    policyVersion: deps.policyVersion, createdAt: deps.now(),
  });
}

/**
 * 轮次方式下保证有一轮在跑（spec 流程 1、2）。
 * 一轮结束的**同一天**不开下一轮（§5.2「避免同一天无限循环」）。
 */
export async function ensureRound(deps: RoundDeps): Promise<Round | null> {
  if (deps.method !== "round") return null;
  const last = await getKv<Round>(deps.db, ROUND_KEY);
  if (last?.status === "active") {
    // 旧数据：来回切出来的「第 9 轮」，一题没做 —— 就是第 1 遍。改一次编号，文件名不动
    if (last.seq === undefined && last.number > 1 && last.done.length === 0) {
      const fixed = { ...last, seq: last.number, number: 1 };
      await save(deps, [fixed]);
      return fixed;
    }
    // 范围改了：单子立刻按新范围重排，做过的照样算
    const reshaped = reshapeRound(last, {
      library: await allLibrary(deps.db), scope: deps.scope, listMembers: deps.listMembers, reviewPlatforms: deps.reviewPlatforms,
      today: deps.today, timezone: deps.timezone,
    });
    if (reshaped) {
      await save(deps, [reshaped]);
      return reshaped.status === "active" ? reshaped : null;
    }
    return last;
  }
  if (last?.status === "finished" && last.endedOn !== null && last.endedOn >= deps.today) {
    return null;
  }
  const next = await open(deps, last ?? null);
  await save(deps, [next]);
  return next;
}

/** 「按现在的范围开新一轮」（spec 流程 5）。旧轮 stopped，文件原样留着。 */
export async function restartRound(deps: RoundDeps): Promise<Round> {
  const last = await getKv<Round>(deps.db, ROUND_KEY);
  const next = await open(deps, last ?? null);
  await save(deps, last?.status === "active" ? [{ ...last, status: "stopped", endedOn: deps.today }, next] : [next]);
  return next;
}

/** 切回阶梯（spec 流程 6）。没有 active 的轮就什么都不写。 */
export async function stopRound(deps: WriteDeps & { today?: CivilDate }): Promise<void> {
  const last = await activeRound(deps.db);
  if (!last) return;
  await save(deps, [{ ...last, status: "stopped", endedOn: deps.today ?? last.endedOn }]);
}
