import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import { makeCardIdOf } from "../domain/cardIdOf.js";
import { DIFFICULTY_ATTR } from "../domain/attrNames.js";
import {
  libraryCardId,
  migrateEvent,
  migrateOp,
  migrateOpenedFrom,
  migratePlan,
  migrateRound,
  migrateSchedules,
} from "./migrateV4.js";
import { upgradeToV5 } from "./migrateV5.js";
import { upgradeKvV7 } from "./migrateV7.js";
import { LC_KV } from "../platforms/leetcode/keys.js";
import type { LibraryEntry } from "../domain/libraryEntry.js";
import type {
  CardId,
  CardMeta,
  CivilDate,
  CompletionEvent,
  OutboxOp,
  SubmissionRecord,
  UnixSeconds,
} from "../domain/types.js";

// LibraryEntry / LcLibraryEntry / lcEntries 住在 domain/libraryEntry.ts：platforms/ 经 SourceHost 也要用这个形状，
// 而 platforms/ 不 import store/（spec 2026-12-03-kerno-adapters-pipeline §4）。这里转出去，老的 import 不用改
export type { LibraryEntry, LcLibraryEntry } from "../domain/libraryEntry.js";
export { lcEntries } from "../domain/libraryEntry.js";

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
  advances: { key: string; value: { cardId: CardId; day: CivilDate } };
  outbox: { key: string; value: OutboxEntry };
  kv: { key: string; value: { key: string; value: unknown } };
  library: { key: string; value: LibraryEntry; indexes: { byPath: string } };
}

export type KernoDb = IDBPDatabase<KernoSchema>;

export function openDb(name = "kerno"): Promise<KernoDb> {
  // 按 oldVersion 增量升级：已经装着的那份扩展里有未同步的 outbox 和全部事件，
  // 无脑重建会把它们抹掉。
  return openDB<KernoSchema>(name, 7, {
    async upgrade(db, oldVersion, _newVersion, tx) {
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
        // 按 null 处理（entryFrom 已经这么收口：不是字符串数组就没有这个属性），而 null 的
        // 语义正是「没问过」—— 所以不需要迁移数据，也**不重建 library store**：
        // 重建会连带抹掉还没同步的 outbox 和事件。
      }
      if (oldVersion < 4) await upgradeToCardIds(db, tx);
      // v5 / v6：library 原地换成 attrs + lc，kv 的 scope / round.scope / 草稿 / 题解缓存 / editing
      // 跟着换（core-generic §4 §5 §7）。全新安装走到这里时表是空的。
      // 为什么有 v6：v5 的步骤是分几次加进来的，中间版本构建进过 Chrome 加载的目录 ——
      // 本机库可能已经是 v5、却只跑过 library 那一步，kv 还是旧的（旧草稿成了孤儿，残留的
      // editing {problemId} 把面板钉在题目页）。所以 v6 把整套步骤再跑一遍；每一步对已经换好的数据
      // 原样不动，从 v4 直接升上来的也只是多走一遍空操作。
      if (oldVersion < 6) await upgradeToV5(tx);
      // v7：LeetCode 的 kv 收到 `lc:` 前缀下（adapters-pipeline §7）。必须最后跑：上面几步读的是旧名
      // `slugMap` / `lcCatalog`，它们是冻结的历史步骤，不跟着改名。
      if (oldVersion < 7) await upgradeKvV7(tx);
    },
  });
}

/**
 * v4：题库和「同日已推进」两张表换键（problemId → cardId），事件、outbox、
 * kv 里的计划 / 轮次 / 下次缓存跟着换（store/migrateV4.ts）。
 *
 * 只读本地、不发请求。全在这一个 versionchange 事务里：要么全换完，要么一条都没换
 * （下次打开再来）。单条换不出来的丢掉，不让整个升级失败。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function upgradeToCardIds(db: IDBPDatabase<KernoSchema>, tx: any): Promise<void> {
  const kvGet = async (key: string): Promise<unknown> => (await tx.objectStore("kv").get(key))?.value ?? null;
  const oldLib: Array<Record<string, unknown>> = await tx.objectStore("library").getAll();
  const oldAdv: Array<Record<string, unknown>> = await tx.objectStore("advances").getAll();
  const catalog = ((await kvGet("lcCatalog")) as { items?: Array<{ id: number; slug: string }> } | null)?.items ?? [];
  const slugMap = ((await kvGet("slugMap")) as Record<string, number> | null) ?? {};

  // 还是 v3 的分字段形状（v5 那一步再换成 attrs + lc）
  const library: Array<Record<string, unknown> & { cardId: CardId; problemId: number | null }> = [];
  for (const e of oldLib) {
    const cardId = libraryCardId(e);
    if (cardId !== null) library.push({ ...e, cardId, problemId: typeof e.problemId === "number" ? e.problemId : null });
  }
  const idOf = makeCardIdOf(library, catalog, slugMap);

  db.deleteObjectStore("library");
  const lib = db.createObjectStore("library", { keyPath: "cardId" });
  lib.createIndex("byPath", "path");
  for (const e of library) await lib.put(e as unknown as LibraryEntry);

  db.deleteObjectStore("advances");
  const adv = db.createObjectStore("advances", { keyPath: "cardId" });
  for (const a of oldAdv) {
    const cardId = typeof a.cardId === "string" ? a.cardId : typeof a.problemId === "number" ? idOf(a.problemId) : null;
    if (cardId !== null && typeof a.day === "string") await adv.put({ cardId, day: a.day });
  }

  const events = tx.objectStore("events");
  for (const e of await events.getAll()) await events.put(migrateEvent(e, idOf));

  const outbox = tx.objectStore("outbox");
  for (const entry of (await outbox.getAll()) as OutboxEntry[]) {
    await outbox.put({ ...entry, ops: entry.ops.map((op) => migrateOp(op, idOf)) });
  }

  const kv = tx.objectStore("kv");
  const kvSet = async (key: string, value: unknown): Promise<void> => void (await kv.put({ key, value }));
  for (const key of ["dailyPlan", "previousDailyPlan"]) {
    const plan = await kvGet(key);
    if (plan) await kvSet(key, migratePlan(plan, idOf));
  }
  const round = await kvGet("round");
  if (round) await kvSet("round", migrateRound(round, idOf));
  const schedules = await kvGet("schedules");
  if (schedules) await kvSet("schedules", migrateSchedules(schedules as Record<string, unknown>, idOf));
  const opened = await kvGet("openedFrom");
  if (opened) await kvSet("openedFrom", migrateOpenedFrom(opened, idOf));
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

/**
 * 题库索引。卡片里缺难度的（老数据，2026-12-03 真机 123 张）用本机那份 LeetCode 清单
 * （kv `lc:catalog`，platforms/leetcode/catalog.ts 拉的）补上 —— 难度筛选的计数、今天的行、
 * 编辑属性页都从这里读，补在这一处就全对上了。只补读出来的这份，不改卡片文件。零请求。
 */
export async function allLibrary(db: KernoDb): Promise<LibraryEntry[]> {
  const all = await db.getAll("library");
  const missing = (e: LibraryEntry): boolean => e.lc !== undefined && !e.attrs[DIFFICULTY_ATTR]?.[0];
  if (!all.some(missing)) return all;
  const known = await catalogDifficulty(db);
  if (known.size === 0) return all;
  return all.map((e) =>
    missing(e) && known.has(e.lc!.problemId) ? { ...e, attrs: { ...e.attrs, [DIFFICULTY_ATTR]: [known.get(e.lc!.problemId)!] } } : e,
  );
}

/** 题号 → 难度。清单一周才变一次，按 fetchedAt 记一份，不每次都反序列化 3500 条 */
let difficultyMemo: { db: KernoDb; checkedAt: number; fetchedAt: number; map: Map<number, string> } | null = null;
async function catalogDifficulty(db: KernoDb): Promise<Map<number, string>> {
  if (difficultyMemo?.db === db && Date.now() - difficultyMemo.checkedAt < 600_000) return difficultyMemo.map;
  const c = await getKv<{ fetchedAt: number; items: Array<{ id: number; difficulty: string | null }> }>(db, LC_KV.catalog);
  if (!c) return new Map();
  if (difficultyMemo?.db !== db || difficultyMemo.fetchedAt !== c.fetchedAt) {
    difficultyMemo = {
      db, checkedAt: Date.now(), fetchedAt: c.fetchedAt,
      map: new Map(c.items.filter((i) => i.difficulty).map((i) => [i.id, i.difficulty!])),
    };
  } else difficultyMemo.checkedAt = Date.now();
  return difficultyMemo.map;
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
    advances: { cardId: CardId; day: CivilDate }[];
    /** seq 由这里分配，调用方不传 —— 它是「第几个排的队」，不是调用方知道的事 */
    entry: Omit<OutboxEntry, "seq">;
    /**
     * 跟着这一条一起落盘的 kv（完整键名）：来源的 slugMap / coverage、核心的 schedules / 计划 / 轮次
     * （spec 2026-12-03-kerno-adapters-pipeline §5 的 kvAfter）。同一个事务 —— 不会出现「commit 排上了、
     * 本机的计划还是 pending」那种半截状态
     */
    kv?: Record<string, unknown>;
    /** 跟着这一条一起落盘的题库条目（建卡 / 导入：本地题库和要推的那条要么都在，要么都不在） */
    library?: LibraryEntry[];
  },
): Promise<void> {
  const seq = ((await getKv<number>(db, "outboxSeq")) ?? 0) + 1;
  await setKv(db, "outboxSeq", seq);
  const entry: OutboxEntry = { ...batch.entry, seq };

  // 一个事务：完成事件、投影和排队要么一起落盘，要么一条都不落。
  const tx = db.transaction(["submissions", "events", "advances", "outbox", "kv", "library"], "readwrite");
  try {
    for (const e of batch.library ?? []) await tx.objectStore("library").put(e);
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
    for (const [key, value] of Object.entries(batch.kv ?? {})) await tx.objectStore("kv").put({ key, value });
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


export async function knownSubmissionIds(db: KernoDb): Promise<Set<string>> {
  return new Set(await db.getAllKeys("submissions"));
}

export async function lastAdvanceDay(db: KernoDb, cardId: CardId): Promise<CivilDate | null> {
  return (await db.get("advances", cardId))?.day ?? null;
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

/**
 * flushOne 领走一条：**同一个事务里**标 sending、记次数、读出库里此刻的 ops。
 * 推的是这份，不是调用方手里 dueOutbox 那份快照 —— amendCreateSeed 可能在两者之间改过种子；
 * 和它在同一张表上串行，二者只有「改在领走之前（推新的）」或「领走在先（它看到 sending 不碰）」两种次序。
 * 条目已经没了（被合并删掉）或已经 synced → null：没有东西要推。
 * 已 synced 的不会是另一个 flush 刚推完的 —— flushNow 是单飞的（index.ts），同一时刻只有一个 flush 在领；
 * 这里只防调用方手里的快照过期（它领之前，这条已经被前面的处理标成 synced）。
 */
export async function claimOutbox(db: KernoDb, opId: string): Promise<OutboxEntry | null> {
  const tx = db.transaction("outbox", "readwrite");
  const cur = await tx.store.get(opId);
  let claimed: OutboxEntry | null = null;
  if (cur && cur.status !== "synced") {
    claimed = { ...cur, status: "sending", attempts: cur.attempts + 1 };
    await tx.store.put(claimed);
  }
  await tx.done;
  return claimed;
}

/**
 * 建卡那条还没推上去时改标题 / 来源（spec 2026-12-03-kerno-generic-ui §3.4）：直接改那条的种子 meta，
 * 不另排一条 cardInfo —— 另排的那条可能在建卡那条重试等待时先推，远端没有 meta 就什么都不写、
 * 标成 synced 丢掉，最后推上去的是旧标题。也少一个 commit。
 *
 * 只动不在 sending 的条目（读状态和改写在同一个事务里，见 claimOutbox）。有一条正在推 → false，
 * 调用方另排 cardInfo（flush 让它等建卡那条，见 outbox.waitsForSeed）。没有这样的条目 → false。
 */
export async function amendCreateSeed(
  db: KernoDb,
  cardId: CardId,
  patch: (meta: CardMeta) => CardMeta,
): Promise<boolean> {
  const tx = db.transaction("outbox", "readwrite");
  const seeds = ((await tx.store.getAll()) as OutboxEntry[]).filter(
    (e) => e.status !== "synced" && e.ops.some((op) => op.kind === "seedCards" && op.cards.some((c) => c.fromCreate && c.cardId === cardId)),
  );
  const ok = seeds.length > 0 && seeds.every((e) => e.status !== "sending");
  if (ok) {
    for (const e of seeds) {
      const ops = e.ops.map((op) =>
        op.kind !== "seedCards" ? op : { ...op, cards: op.cards.map((c) => (c.fromCreate && c.cardId === cardId ? { ...c, meta: patch(c.meta) } : c)) },
      );
      await tx.store.put({ ...e, ops });
    }
  }
  await tx.done;
  return ok;
}

/**
 * 网页 ↔ 笔记来回点、连着改名（spec 2026-12-03-kerno-generic-ui §3.4）：同一张卡还有一条没领走（pending）的
 * cardInfo，就把这次改动并进那条（后来的字段盖前面的），不一下一条。来回点回原样也只剩这一条 ——
 * commitPlan 照远端那份改，没变就不写。
 *
 * 规矩同 amendCreateSeed：读状态和改写在同一个 outbox 事务里，和 claimOutbox 串行 —— 已经 sending 的不碰，
 * 只认整条就是这一个 cardInfo 的（queueCardInfo 排的那种）。没有可并的 → false，调用方照旧另排一条。
 */
export async function amendPendingCardInfo(
  db: KernoDb,
  op: Extract<OutboxOp, { kind: "cardInfo" }>,
): Promise<boolean> {
  const tx = db.transaction("outbox", "readwrite");
  const hits = ((await tx.store.getAll()) as OutboxEntry[])
    .filter((e) => e.status === "pending" && e.ops.length === 1 && e.ops[0]!.kind === "cardInfo" && e.ops[0]!.cardId === op.cardId)
    .sort((a, b) => a.createdAt - b.createdAt || (a.seq ?? 0) - (b.seq ?? 0));
  const last = hits[hits.length - 1];
  if (last) await tx.store.put({ ...last, ops: [{ ...last.ops[0]!, ...op }] });
  await tx.done;
  return last !== undefined;
}

export async function getKv<T>(db: KernoDb, key: string): Promise<T | null> {
  return ((await db.get("kv", key))?.value as T | undefined) ?? null;
}

export async function setKv(db: KernoDb, key: string, value: unknown): Promise<void> {
  await db.put("kv", { key, value });
}
