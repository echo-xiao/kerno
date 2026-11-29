import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type {
  CivilDate,
  CompletionEvent,
  OutboxOp,
  SubmissionRecord,
  UnixSeconds,
} from "../domain/types.js";

export type OpStatus = "pending" | "sending" | "retryWait" | "authRequired" | "conflict" | "synced";

export interface OutboxEntry {
  opId: string;
  /** 哪个安装排的队。批次里没有完成事件时，这是唯一能署名的来源 */
  writerId: string;
  ops: OutboxOp[];
  status: OpStatus;
  attempts: number;
  nextAttemptAt: UnixSeconds | null;
  lastError: string | null;
  createdAt: UnixSeconds;
}

interface KernoSchema extends DBSchema {
  submissions: { key: string; value: SubmissionRecord; indexes: { byTime: UnixSeconds } };
  events: { key: string; value: CompletionEvent; indexes: { byDay: string } };
  advances: { key: number; value: { problemId: number; day: CivilDate } };
  outbox: { key: string; value: OutboxEntry };
  kv: { key: string; value: { key: string; value: unknown } };
}

export type KernoDb = IDBPDatabase<KernoSchema>;

export function openDb(name = "kerno"): Promise<KernoDb> {
  return openDB<KernoSchema>(name, 1, {
    upgrade(db) {
      const subs = db.createObjectStore("submissions", { keyPath: "submissionId" });
      subs.createIndex("byTime", "submittedAt");
      const events = db.createObjectStore("events", { keyPath: "eventId" });
      events.createIndex("byDay", "activityDay");
      db.createObjectStore("advances", { keyPath: "problemId" });
      db.createObjectStore("outbox", { keyPath: "opId" });
      db.createObjectStore("kv", { keyPath: "key" });
    },
  });
}

export async function commitCapture(
  db: KernoDb,
  batch: {
    records: SubmissionRecord[];
    events: CompletionEvent[];
    advances: { problemId: number; day: CivilDate }[];
    entry: OutboxEntry;
  },
): Promise<void> {
  // 一个事务：完成事件、投影和排队要么一起落盘，要么一条都不落。
  const tx = db.transaction(["submissions", "events", "advances", "outbox"], "readwrite");
  try {
    for (const r of batch.records) await tx.objectStore("submissions").put(r);
    for (const e of batch.events) await tx.objectStore("events").put(e);
    for (const a of batch.advances) await tx.objectStore("advances").put(a);
    await tx.objectStore("outbox").put(batch.entry);
    await tx.done;
  } catch (err) {
    // abort 会让 tx.done 以 AbortError 拒绝。失败点在某次 put 时谁都没有 await 过它，
    // 于是那次拒绝会变成 unhandled rejection —— 在这里消化掉，但不改向上抛的原因。
    tx.done.catch(() => {});
    try {
      tx.abort();
    } catch {
      // 已经 abort 过了
    }
    throw err;
  }
}

export async function knownSubmissionIds(db: KernoDb): Promise<Set<string>> {
  return new Set(await db.getAllKeys("submissions"));
}

export async function lastAdvanceDay(db: KernoDb, problemId: number): Promise<CivilDate | null> {
  return (await db.get("advances", problemId))?.day ?? null;
}

/** 可以自动领的：pending、到时间的 retryWait、重启后卡在 sending 的。 */
export async function dueOutbox(db: KernoDb, now: UnixSeconds): Promise<OutboxEntry[]> {
  const all = await db.getAll("outbox");
  return all
    .filter((e) => {
      if (e.status === "pending" || e.status === "sending") return true;
      if (e.status === "retryWait") return (e.nextAttemptAt ?? 0) <= now;
      return false; // authRequired / conflict / synced 要人来决定
    })
    .sort((a, b) => a.createdAt - b.createdAt);
}

export async function patchOutbox(
  db: KernoDb,
  opId: string,
  patch: Partial<OutboxEntry>,
): Promise<void> {
  const tx = db.transaction("outbox", "readwrite");
  const cur = await tx.store.get(opId);
  if (cur) await tx.store.put({ ...cur, ...patch });
  await tx.done;
}

export async function getKv<T>(db: KernoDb, key: string): Promise<T | null> {
  return ((await db.get("kv", key))?.value as T | undefined) ?? null;
}

export async function setKv(db: KernoDb, key: string, value: unknown): Promise<void> {
  await db.put("kv", { key, value });
}

export async function localCounts(
  db: KernoDb,
  day: CivilDate,
): Promise<{ archivedToday: number; completedToday: number; pending: number; failed: number }> {
  const events = await db.getAllFromIndex("events", "byDay", day);
  const outbox = await db.getAll("outbox");
  const records = await db.getAll("submissions");
  return {
    // 这里用 UTC 折日，和事件的 activityDay 口径不同 —— 归档记录本身不带 activityDay
    // （它不是完成事实，§6.1 不要求）。不要在这里引入第二套分日口径去「修」它。
    archivedToday: records.filter(
      (r) => day === new Date(r.submittedAt * 1000).toISOString().slice(0, 10),
    ).length,
    completedToday: events.length,
    pending: outbox.filter(
      (e) => e.status === "pending" || e.status === "sending" || e.status === "retryWait",
    ).length,
    failed: outbox.filter((e) => e.status === "authRequired" || e.status === "conflict").length,
  };
}
