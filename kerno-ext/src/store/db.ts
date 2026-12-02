import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type {
  CivilDate,
  CompletionEvent,
  OutboxOp,
  Schedule,
  SubmissionRecord,
  UnixSeconds,
} from "../domain/types.js";

/**
 * 本地题库索引的一条。`planToday` 读它，不读网络 —— 实测全量读仓库是 78s /
 * 414 个请求，而这张表配合 blob SHA 增量，平时一次 tree（975ms）就够。
 */
export interface LibraryEntry {
  problemId: number;
  path: string;
  /** 缓存键：和仓库 tree 里的 blob SHA 一致就不用重读 */
  blobSha: string;
  slug: string;
  title: string;
  difficulty: string | null;
  techniques: string[] | null;
  /** 三值：null 没问过（或那次问失败了）；[] 问过了，这题没有公司；数组是真数据 */
  companies: string[] | null;
  lastAcceptedAt: UnixSeconds | null;
  schedule: Schedule;
}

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
  /**
   * 同一秒内排队的多条之间的顺序。`createdAt` 是**秒**：在设置页连点四下，
   * 四条会落在同一秒，那时排序退化成 IndexedDB 的 key（uuid）顺序 ——
   * 实测把日计划推回了旧版本（2026-12-01 的 9.json / 10.json 同秒）。
   */
  seq: number;
}

interface KernoSchema extends DBSchema {
  submissions: { key: string; value: SubmissionRecord; indexes: { byTime: UnixSeconds } };
  events: { key: string; value: CompletionEvent; indexes: { byDay: string } };
  advances: { key: number; value: { problemId: number; day: CivilDate } };
  outbox: { key: string; value: OutboxEntry };
  kv: { key: string; value: { key: string; value: unknown } };
  library: { key: number; value: LibraryEntry; indexes: { byPath: string } };
}

export type KernoDb = IDBPDatabase<KernoSchema>;

export function openDb(name = "kerno"): Promise<KernoDb> {
  // 按 oldVersion 增量升级：已经装着的那份扩展里有未同步的 outbox 和全部事件，
  // 无脑重建会把它们抹掉。
  return openDB<KernoSchema>(name, 3, {
    upgrade(db, oldVersion) {
      if (oldVersion < 1) {
        const subs = db.createObjectStore("submissions", { keyPath: "submissionId" });
        subs.createIndex("byTime", "submittedAt");
        const events = db.createObjectStore("events", { keyPath: "eventId" });
        events.createIndex("byDay", "activityDay");
        db.createObjectStore("advances", { keyPath: "problemId" });
        db.createObjectStore("outbox", { keyPath: "opId" });
        db.createObjectStore("kv", { keyPath: "key" });
      }
      if (oldVersion < 2) {
        const lib = db.createObjectStore("library", { keyPath: "problemId" });
        lib.createIndex("byPath", "path");
      }
      if (oldVersion < 3) {
        // LibraryEntry.companies 是**纯新增字段**：老记录读出来是 undefined，
        // 按 null 处理（entryFrom 的 companiesOf 已经这么收口），而 null 的
        // 语义正是「没问过」—— 所以不需要迁移数据，也**不重建 library store**：
        // 重建会连带抹掉还没同步的 outbox 和事件。
      }
    },
  });
}

/** 一批一起落盘：半份索引比没有索引更糟 —— 它看起来像「这就是全部题目」。 */
export async function putLibrary(db: KernoDb, entries: LibraryEntry[]): Promise<void> {
  const tx = db.transaction("library", "readwrite");
  try {
    for (const e of entries) await tx.store.put(e);
    await tx.done;
  } catch (err) {
    tx.done.catch(() => {});
    try {
      tx.abort();
    } catch {
      // 已经 abort 过了
    }
    throw err;
  }
}

export async function allLibrary(db: KernoDb): Promise<LibraryEntry[]> {
  return db.getAll("library");
}

export async function libraryCount(db: KernoDb): Promise<number> {
  return db.count("library");
}

/** path → blobSha，给增量比对用（见 library/index.ts 的 staleMetas）。 */
export async function librarySHAs(db: KernoDb): Promise<Map<string, string>> {
  return new Map((await db.getAll("library")).map((e) => [e.path, e.blobSha]));
}

/**
 * 「只排了一份计划」的条目，可以被同一天后来的那一份取代。
 *
 * 判据故意写严：ops 里只有一个 plan op。带归档、完成事件、coverage 的条目里
 * 不只是计划，折掉它就是丢数据。
 */
function soloPlanIdOf(entry: { ops: readonly OutboxOp[] }): string | null {
  if (entry.ops.length !== 1) return null;
  const [op] = entry.ops;
  return op && op.kind === "plan" ? op.plan.planId : null;
}

export async function commitCapture(
  db: KernoDb,
  batch: {
    records: SubmissionRecord[];
    events: CompletionEvent[];
    advances: { problemId: number; day: CivilDate }[];
    /** seq 由这里分配，调用方不传 —— 它是「第几个排的队」，不是调用方知道的事 */
    entry: Omit<OutboxEntry, "seq">;
  },
): Promise<void> {
  const seq = ((await getKv<number>(db, "outboxSeq")) ?? 0) + 1;
  await setKv(db, "outboxSeq", seq);
  const entry: OutboxEntry = { ...batch.entry, seq };

  // 一个事务：完成事件、投影和排队要么一起落盘，要么一条都不落。
  const tx = db.transaction(["submissions", "events", "advances", "outbox"], "readwrite");
  try {
    for (const r of batch.records) await tx.objectStore("submissions").put(r);
    for (const e of batch.events) await tx.objectStore("events").put(e);
    for (const a of batch.advances) await tx.objectStore("advances").put(a);

    // 改设置会立刻重建 + 推送，连点四下就是四条 outbox，四条写同一个日计划文件 ——
    // 彼此必然撞车，而每次冲突重试都会再推一个 commit（实测一天十几条
    // 「归档 0 条 · 完成 0 题」）。后来的那份计划已经包含前面那些的结果，所以取代它们。
    const planId = soloPlanIdOf(entry);
    if (planId !== null) {
      const outbox = tx.objectStore("outbox");
      for (const old of await outbox.getAll()) {
        // sending 的不动：它可能已经推到一半，删了就不知道那次到底成没成。
        if (old.status !== "pending") continue;
        if (soloPlanIdOf(old) !== planId) continue;
        await outbox.delete(old.opId);
      }
    }
    await tx.objectStore("outbox").put(entry);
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

/** 被撤销过的完成事件 ID。事件本身留在 events 里（不删历史），有效与否看这张表。 */
export const VOIDED_KEY = "voidedEvents";

export async function voidedIds(db: KernoDb): Promise<Set<string>> {
  return new Set((await getKv<string[]>(db, VOIDED_KEY)) ?? []);
}

/**
 * 某个当地日的**有效**完成事件 —— 撤销过的不算（§7.1：额度数的是「有效、未撤销的」）。
 *
 * 读当天事件的地方都走这里，不直接 getAllFromIndex：直接读的那一处会让
 * 一次已撤销的完成继续占着额度、继续把行画成 ✓。
 */
export async function validEventsOn(db: KernoDb, day: CivilDate): Promise<CompletionEvent[]> {
  const voided = await voidedIds(db);
  return (await db.getAllFromIndex("events", "byDay", day)).filter((e) => !voided.has(e.eventId));
}

/**
 * 撤销落盘：一个事务。撤销名单、推进记账、本地索引、渲染缓存、排队要么一起落，
 * 要么一条都不落 —— 「本地记成撤过了而 outbox 里没有它」就是一次永远推不上去的撤销。
 */
export async function commitVoid(
  db: KernoDb,
  batch: {
    voidsEventId: string;
    problemId: number;
    /** 剩下的有效完成里最后一次推进的当地日；null = 一次都不剩 */
    advanceDay: CivilDate | null;
    library: LibraryEntry;
    /** 一并写的 kv（计划、渲染缓存）。键 → 新值 */
    kv: Record<string, unknown>;
    entry: Omit<OutboxEntry, "seq">;
  },
): Promise<void> {
  const tx = db.transaction(["advances", "outbox", "kv", "library"], "readwrite");
  try {
    const kv = tx.objectStore("kv");
    const seq = (((await kv.get("outboxSeq"))?.value as number | undefined) ?? 0) + 1;
    await kv.put({ key: "outboxSeq", value: seq });
    const voided = ((await kv.get(VOIDED_KEY))?.value as string[] | undefined) ?? [];
    await kv.put({ key: VOIDED_KEY, value: [...voided, batch.voidsEventId] });
    for (const [key, value] of Object.entries(batch.kv)) await kv.put({ key, value });

    const advances = tx.objectStore("advances");
    if (batch.advanceDay === null) await advances.delete(batch.problemId);
    else await advances.put({ problemId: batch.problemId, day: batch.advanceDay });

    await tx.objectStore("library").put(batch.library);
    await tx.objectStore("outbox").put({ ...batch.entry, seq });
    await tx.done;
  } catch (err) {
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
    // 先 createdAt 后 seq：同一秒内的顺序只有 seq 知道。旧条目没有 seq，按 0 读 ——
    // 它们都早于这次改动，createdAt 已经能把它们排在前面。
    .sort((a, b) => a.createdAt - b.createdAt || (a.seq ?? 0) - (b.seq ?? 0));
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
  const events = await validEventsOn(db, day);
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
