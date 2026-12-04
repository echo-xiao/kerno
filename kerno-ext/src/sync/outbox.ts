import { redact } from "../auth/deviceFlow.js";
import {
  claimOutbox,
  dueOutbox,
  getKv,
  patchOutbox,
  setKv,
  type KernoDb,
  type OpStatus,
  type OutboxEntry,
} from "../store/db.js";
import { cardIdsOfOps, planCommit, requiredPaths } from "./commitPlan.js";
import { GitError, type GitClient, type GitErrorKind } from "./gitClient.js";
import { cardMetaPath, cardRecapPath, isLegacyLayout, opCardId } from "../domain/paths.js";
import type { CivilDate, OutboxOp, UnixSeconds } from "../domain/types.js";

export const MAX_FAST_FORWARD_RETRIES = 3;

export function nextBackoff(attempts: number): number {
  return Math.min(30 * 2 ** Math.max(attempts - 1, 0), 900);
}

export function statusForError(kind: GitErrorKind): OpStatus {
  switch (kind) {
    case "auth":
    case "forbidden":
    case "notFound":
      // 都要人去处理：重新授权、给权限、或者把 App 装到那个仓库上。
      return "authRequired";
    default:
      return "retryWait";
  }
}

export interface FlushDeps {
  db: KernoDb;
  git: GitClient;
  now: () => UnixSeconds;
  timezone: string;
  today: CivilDate;
}

/**
 * 最近一次「覆盖了远端那一版」。面板据此说一句话，**不给按钮** ——
 * 不让人在「用我的还是用远端的」之间选，是 2026-12-01 定的。
 */
export const OVERWROTE_KEY = "lastOverwrite";

export interface Overwrote {
  /** 哪张卡。界面要用它说「这道题」 */
  cardId: string;
  at: number;
}

/**
 * 仓库还是旧格式（problems/）时记下的旗子：`{ head }` = 在哪个 HEAD 上认出来的。
 * 旗子在 → flush 不推、采集 / 回填不打 LeetCode。HEAD 变了（多半是搬完家推上来了）
 * 由 resumeIfHeadMoved 清掉，再按新树判一次。
 */
export const LEGACY_LAYOUT_KEY = "legacyLayout";
export const LEGACY_LAYOUT_ERROR = "仓库还是旧格式（problems/），先运行搬家脚本";

export async function legacyBlocked(db: KernoDb): Promise<boolean> {
  return (await getKv<{ head: string }>(db, LEGACY_LAYOUT_KEY)) !== null;
}

/**
 * 心跳本来就要问一次 HEAD（不额外发请求）。旗子在、而 HEAD 已经不是认出旧格式时那个了
 * → 清旗子，把被旧格式挡住的条目退回待推；下一次 flush 按新树再判。返回有没有放开。
 */
export async function resumeIfHeadMoved(db: KernoDb, head: string): Promise<boolean> {
  const flag = await getKv<{ head: string }>(db, LEGACY_LAYOUT_KEY);
  if (!flag || flag.head === head) return false;
  await setKv(db, LEGACY_LAYOUT_KEY, null);
  for (const e of await db.getAll("outbox")) {
    if (e.status !== "authRequired" || e.lastError !== LEGACY_LAYOUT_ERROR) continue;
    await patchOutbox(db, e.opId, { status: "pending", lastError: null, nextAttemptAt: null });
  }
  console.log("[kerno] HEAD 变了，重新看仓库是不是还是旧格式");
  return true;
}

/**
 * 建卡撞号停下的条目（commitPlan.idCollisions）。不进重试、重新授权也不放开 ——
 * 远端那张一直在，再推只会再被拒一次（白发请求）。正文由调用方留进草稿（draft.keepRefusedText）。
 */
export const ID_TAKEN_ERROR = "409 idTaken: 这个 cardId 远端已经是另一张卡";

/**
 * 撞号隔离的卡（kv，cardId 数组）。不只是被拒的那一条：同一张卡后来排的保存、跳过、改属性、
 * 笔记改动也全都扣着不推（flush），题库同步也不拿远端那张的 meta 盖本机这条（library.syncLibrary）——
 * 那个 cardId 在远端是别人的卡，往里写什么都是写进别人的卡。由 resolveIdTaken 放出来。
 */
export const ID_TAKEN_KEY = "idTakenCards";

export async function idTakenCards(db: KernoDb): Promise<Set<string>> {
  return new Set((await getKv<string[]>(db, ID_TAKEN_KEY)) ?? []);
}

async function quarantine(db: KernoDb, cardIds: readonly string[]): Promise<void> {
  const cur = await idTakenCards(db);
  for (const id of cardIds) cur.add(id);
  await setKv(db, ID_TAKEN_KEY, [...cur]);
}

/**
 * 一条里摘掉某张卡的那部分（resolveIdTaken 放弃这张卡时用）：只写它的 op 整个去掉，
 * 一批里有它的（种子、导入、改属性、属性改名、公司标签）只摘它那几项，别的卡照推。
 */
export function withoutCard(ops: readonly OutboxOp[], cardId: string): OutboxOp[] {
  const out: OutboxOp[] = [];
  for (const op of ops) {
    if (op.kind === "seedCards") {
      const cards = op.cards.filter((c) => opCardId(c) !== cardId);
      if (cards.length > 0) out.push({ ...op, cards });
    } else if (op.kind === "recapImport") {
      const items = op.items.filter((i) => opCardId(i) !== cardId);
      if (items.length > 0) out.push({ ...op, items });
    } else if (op.kind === "attrEdit") {
      const edits = op.edits.filter((e) => e.cardId !== cardId);
      if (edits.length > 0) out.push({ ...op, edits });
    } else if (op.kind === "attrRename") {
      const cardIds = op.cardIds.filter((id) => id !== cardId);
      if (cardIds.length > 0) out.push({ ...op, cardIds });
    } else if (op.kind === "companies") {
      const updates = op.updates.filter((u) => opCardId(u) !== cardId);
      if (updates.length > 0) out.push({ ...op, updates });
    } else if (!cardIdsOfOps([op]).has(cardId)) out.push(op);
  }
  return out;
}

/** 这一条碰到隔离中的卡 → 整条扣着（见 flush 里的说明） */
export function touchesIdTaken(entry: OutboxEntry, taken: ReadonlySet<string>): boolean {
  if (taken.size === 0) return false;
  for (const id of cardIdsOfOps(entry.ops)) if (taken.has(id)) return true;
  return false;
}

/** 撞号拒掉的那条里用户写的东西：调用方留进草稿，一个字不丢 */
export interface RefusedCard {
  cardId: string;
  text: string;
  /** 远端那张卡此刻的 card.md（草稿的基准：之后真要存进这个 cardId，就是一次看得见的覆盖） */
  baseText: string | null;
  images: Array<{ path: string; base64: string }>;
}

/** 推上去的新卡 meta.json（建卡 / 导入的种子）：调用方据此回填本地题库的 blobSha，下次同步不用重读它 */
export interface PushedMeta {
  cardId: string;
  path: string;
  /** 推上去的那份字节（tree 里内联的 content，原样） */
  content: string;
}

export async function flushOne(
  deps: FlushDeps,
  snapshot: OutboxEntry,
  refused: RefusedCard[] = [],
  pushedMetas: PushedMeta[] = [],
): Promise<OpStatus | "gone"> {
  const { db, git, now } = deps;
  // 推库里此刻那份（领走和读 ops 同一个事务，见 db.claimOutbox）：改名可能刚改过建卡那条的种子
  const entry = await claimOutbox(db, snapshot.opId);
  // 已经被合并删掉、或已经 synced：什么都没推。不报 synced —— 那会让调用方记一次「同步过」
  if (!entry) return "gone";

  for (let attempt = 1; attempt <= MAX_FAST_FORWARD_RETRIES; attempt++) {
    try {
      const baseSha = await git.getHead();
      // 树和 readPaths 用的是同一份缓存（按 commit），先取树不多发请求 —— readPaths 本来就要它。
      const tree = (await git.treeEntries(baseSha)).map((e) => e.path);
      // 还没搬家的仓库：不写（会在 problems/ 旁边另起一套 cards/、丢掉间隔）。
      // 要人处理，不进重试；记旗子，flush 据此停下。
      if (isLegacyLayout(tree)) {
        await patchOutbox(db, entry.opId, { status: "authRequired", lastError: LEGACY_LAYOUT_ERROR, nextAttemptAt: null });
        await setKv(db, LEGACY_LAYOUT_KEY, { head: baseSha });
        console.log("[kerno] 仓库还是旧格式（problems/），不推；先运行 scripts/migrate-to-cards.mjs");
        return "authRequired";
      }
      const existing = await git.readPaths(baseSha, requiredPaths(entry.ops, deps.timezone));
      // 导入题解要知道哪些 card.md 已经在树里。
      const remotePaths = entry.ops.some((o) => o.kind === "recapImport") ? new Set(tree) : undefined;
      const plan = planCommit({
        ops: entry.ops,
        existing,
        remotePaths,
        writerId: entry.writerId,
        opId: entry.opId,
        timezone: deps.timezone,
        today: deps.today,
      });

      if (plan.idCollisions.length > 0) {
        for (const cardId of plan.idCollisions) {
          const op = entry.ops.find((o) => o.kind === "recap" && opCardId(o) === cardId);
          if (op?.kind !== "recap") continue;
          refused.push({ cardId, text: op.text, baseText: existing[cardRecapPath(cardId)] ?? null, images: op.images });
        }
        await patchOutbox(db, entry.opId, { status: "authRequired", lastError: ID_TAKEN_ERROR, nextAttemptAt: null });
        await quarantine(db, plan.idCollisions);
        console.log(`[kerno] 建卡撞号，不推：${plan.idCollisions.join(", ")}`);
        return "authRequired";
      }

      // 远端那一版和我的基准对不上：**照样推**，只记一笔让面板说一句
      // （2026-12-01 改口，见 planCommit 里那段注释）。被覆盖的那一版在
      // git 历史里还在 —— 它是「可以找回来的旧版本」，不是「丢了的内容」。
      if (plan.overwritten.length > 0) {
        const op = entry.ops.find((o) => o.kind === "recap");
        const cardId = op?.kind === "recap" ? opCardId(op) : null;
        if (cardId !== null) {
          await setKv(db, OVERWROTE_KEY, { cardId, at: deps.now() });
        }
      }

      // 远端已经有这批内容：没有文件要写，也就没有 commit 要推。
      if (plan.files.length === 0) {
        await patchOutbox(db, entry.opId, { status: "synced", lastError: null });
        return "synced";
      }

      const commitSha = await git.createCommit({ baseSha, files: plan.files, message: plan.message });
      await git.updateRef(commitSha);
      await patchOutbox(db, entry.opId, { status: "synced", lastError: null, nextAttemptAt: null });
      for (const op of entry.ops) {
        if (op.kind !== "seedCards") continue;
        for (const c of op.cards) {
          if (!c.fromCreate) continue;
          const path = cardMetaPath(c.cardId);
          const f = plan.files.find((x) => x.path === path && x.encoding === undefined);
          if (f) pushedMetas.push({ cardId: c.cardId, path, content: f.content });
        }
      }
      return "synced";
    } catch (err) {
      const gitErr = err instanceof GitError ? err : new GitError("other", 0, String(err));

      // base 过期：重读 HEAD、在新 base 上重建这批变更。绝不 force。
      if (gitErr.kind === "notFastForward" && attempt < MAX_FAST_FORWARD_RETRIES) continue;

      // 可能是「远端成功而响应丢失」：先按稳定的 op id 查，再决定要不要重试。
      if (gitErr.kind === "network" || gitErr.kind === "other") {
        const already = await git.findCommitByOpId(entry.opId).catch(() => null);
        if (already) {
          await patchOutbox(db, entry.opId, { status: "synced", lastError: null });
          return "synced";
        }
      }

      const status = statusForError(gitErr.kind);
      await patchOutbox(db, entry.opId, {
        status,
        lastError: redact(`${gitErr.status} ${gitErr.kind}: ${gitErr.message}`),
        nextAttemptAt: status === "retryWait" ? now() + nextBackoff(entry.attempts) : null,
      });
      return status;
    }
  }

  await patchOutbox(db, entry.opId, {
    status: "retryWait",
    lastError: "422 notFastForward: 连续被拒，等下一轮重试",
    nextAttemptAt: now() + nextBackoff(entry.attempts),
  });
  return "retryWait";
}

export async function flush(deps: FlushDeps): Promise<{
  synced: number;
  retryWait: number;
  authRequired: number;
  conflict: number;
  /**
   * **这一次真推上去的那几份题解。** 调用方据此清草稿、把内容写回缓存。
   *
   * 为什么要报出来：原先「清草稿」是每次心跳扫一遍整个 outbox 找 synced 条目，
   * 而 synced 条目**从来不清** —— 于是一道题只要存过一次，那条就永远躺在里面：
   * 你一开编辑器建了草稿，下一次心跳就把它删掉。真机上的表现是
   * 「点编辑，框框马上跑了」。扫历史答不了「这一次推了什么」，只有这里知道。
   */
  pushedRecaps: Array<{ cardId: string; text: string }>;
  /** 建卡撞号被拒的那几张：调用方把正文留进草稿（draft.keepRefusedText） */
  refused: RefusedCard[];
  /** 这一次推上去的新卡 meta（PushedMeta） */
  pushedMetas: PushedMeta[];
}> {
  const tally = {
    synced: 0,
    retryWait: 0,
    authRequired: 0,
    conflict: 0,
    pushedRecaps: [] as Array<{ cardId: string; text: string }>,
    refused: [] as RefusedCard[],
    pushedMetas: [] as PushedMeta[],
  };

  // **旧的 conflict 条目自己解开。**
  //
  // 2026-12-01 之前撞过一次冲突的人，outbox 里躺着一条 `status: "conflict"`
  // 的条目。`dueOutbox` 永远不取它（「要人来决定」），而「决定」那条路
  // （resolveConflict + 面板上那两个按钮）在改口那一笔里删掉了 —— 于是它
  // **永久卡住**，面板上一直显示没同步。真机上就是这么报回来的。
  //
  // 这个项目在「旧形状卡死」上栽过一次（manualTab 存成裸字符串，我当时还
  // 说过「旧形状会自动降级，不用你清」—— 那是错的，它不降级，它卡死）。
  // 教训就是这一条：**旧状态要自己降级，不能指望人去清。**
  for (const e of await deps.db.getAll("outbox")) {
    if (e.status !== "conflict") continue;
    await patchOutbox(deps.db, e.opId, { status: "pending", lastError: null, nextAttemptAt: null });
    console.log(`[kerno] 旧的冲突条目退回待推 -> ${e.opId}`);
  }

  // 旧格式仓库：一个请求都不发，等 HEAD 变了（resumeIfHeadMoved）再说。
  if (await legacyBlocked(deps.db)) return tally;

  // 没推上去的条目读一次（waitsForSeed 用）；这一轮推成的从里面摘掉，后面等它的同一轮就能推
  const unsynced = new Map((await deps.db.getAll("outbox")).filter((e) => e.status !== "synced").map((e) => [e.opId, e]));
  let taken = await idTakenCards(deps.db);

  // 单个仓库串行写。两条队列同时推同一个分支只会互相撞成 422。
  for (const entry of await dueOutbox(deps.db, deps.now())) {
    // 撞号隔离中的卡：碰到它的条目整条扣着（不改状态、不算次数、一个请求都不发），直到 resolveIdTaken。
    // 一条里还碰别的卡（一批改属性、属性改名）也整条扣：一条 = 一个 commit，拆开它就要改写条目、
    // 而且「先推一半」会让本机和仓库对不上；放出来时 resolveIdTaken 只摘掉这张卡的那部分，别的照推
    if (touchesIdTaken(entry, taken)) continue;
    // 改名 / 改来源排在建卡那条后面、而建卡那条还没推上去：这一轮不推它（不算次数、不发请求）
    if (waitsForSeed([...unsynced.values()], entry)) continue;
    const status = await flushOne(deps, entry, tally.refused, tally.pushedMetas);
    if (status === "gone") continue;
    if (status === "authRequired" && (await legacyBlocked(deps.db))) {
      tally.authRequired += 1;
      break;
    }
    // 刚撞号：同一轮后面那些碰这张卡的也要扣下
    if (status === "authRequired") taken = await idTakenCards(deps.db);
    if (status === "synced") {
      unsynced.delete(entry.opId);
      tally.synced += 1;
      for (const op of entry.ops) {
        if (op.kind !== "recap") continue;
        const cardId = opCardId(op);
        if (cardId !== null) tally.pushedRecaps.push({ cardId, text: op.text });
      }
    } else if (status === "authRequired") tally.authRequired += 1;
    else if (status === "conflict") tally.conflict += 1;
    else tally.retryWait += 1;
  }
  return tally;
}

/**
 * cardInfo 只在远端那份 meta 上改，远端没有就什么都不写（commitPlan）。而那张卡的 meta 可能还在
 * 一条更早的、没推上去的种子里（建卡撞上 5xx 在等重试；改名时它正在推，amendCreateSeed 没改成）——
 * 这时先推 cardInfo 会被标 synced 丢掉，建卡那条随后推上去的是旧标题。所以让它等：不推、不改状态。
 */
export function waitsForSeed(all: readonly OutboxEntry[], entry: OutboxEntry): boolean {
  const ids = new Set(entry.ops.flatMap((op) => (op.kind === "cardInfo" ? [op.cardId] : [])));
  if (ids.size === 0) return false;
  const before = (e: OutboxEntry): boolean =>
    e.createdAt < entry.createdAt || (e.createdAt === entry.createdAt && (e.seq ?? 0) < (entry.seq ?? 0));
  return all.some(
    (e) =>
      e.opId !== entry.opId &&
      e.status !== "synced" &&
      before(e) &&
      e.ops.some((op) => op.kind === "seedCards" && op.cards.some((c) => ids.has(c.cardId))),
  );
}
