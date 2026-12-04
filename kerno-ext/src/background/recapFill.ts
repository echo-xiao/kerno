import type { LibraryEntry } from "../domain/libraryEntry.js";
import type { CardId, UnixSeconds } from "../domain/types.js";
import { getKv, type KernoDb } from "../store/db.js";
import { recapKey, type ProblemContent } from "./content.js";

/**
 * 没读过的卡：本机没缓存过它的 card.md（readAt 0），题库却记着远端有一份（meta.cardSha，网页 / 笔记卡）。
 * 走到这里的路：今天列表点了笔记行（showCard）、切到一个存过的网页、另一台建的卡同步进来。
 *
 * 这时不能说「还没写」（远端有），更不能让人从空白开始编辑 —— 保存就是拿空基准盖掉远端那份（spec §10）。
 * 所以笔记页画「正在读」、编辑禁掉，后台读**一次**把缓存补上。LeetCode 卡题库里不记 cardSha，照旧
 * （它们靠原来那几条刷新：打开面板、心跳、HEAD 变了）。
 */
export function awaitingRemote(content: ProblemContent, entry: Pick<LibraryEntry, "cardSha"> | null | undefined): boolean {
  return content.readAt === 0 && content.recap === null && typeof entry?.cardSha === "string" && entry.cardSha !== "";
}

/**
 * 闸的窗口（秒）。一张卡窗口内最多试一次；任何一次没读到（断网、限流、401）之后，窗口内这条路一个请求都不发。
 * 10 分钟：心跳是 5 分钟、而心跳本来就会刷面板上那张卡（原来的那条路），这条只是让人不用干等那一下；
 * 读到了缓存就满了，之后永远不再走这里 —— 所以平时它的请求数 = 「第一次看到的没缓存的卡」的张数。
 */
export const FILL_WINDOW = 10 * 60;

/**
 * 闸记在 kv（不在 worker 内存）：MV3 的 worker 闲 30 秒就被杀，内存里的「试过了」跟着没了，
 * 来回切页 + worker 重启就能绕过窗口。kv 只在真要发请求的那一刻写一次 —— 平时（有缓存 / 不是这种卡）一次都不读。
 */
const KEY = "recapFill";
interface FillGate {
  /** cardId → 上次试的时刻。只留窗口内的 */
  tried: Record<CardId, UnixSeconds>;
  /** 上次没读到：到这一刻之前这条路一个请求都不发 */
  pausedUntil: UnixSeconds | null;
}

export interface FillDeps {
  db: KernoDb;
  now: () => UnixSeconds;
  /** navigator.onLine：明知断网就不发 */
  online: () => boolean;
  /**
   * 读这张卡的 card.md 进缓存：就是原来 refreshShownRecap 那条（content.refreshRecap + 同一个 GitHub 客户端），
   * ref 钉在 syncedHead —— 题库就是按它读的、cardSha 也是它树里的那份，不另问一次 HEAD。
   * 恰好 1 个请求：不读图（index.ts 不给 readBinary）。远端 404 时不写缓存、回 `{ missing: true }`（见 attempt）
   */
  read: (cardId: CardId, ref: string) => Promise<{ missing?: boolean } | void>;
}

/** 单飞：同一张卡同时来几下（每次重画都会踢），只发一个请求 */
const inflight = new Map<CardId, Promise<boolean>>();

/** 返回 true = 这一下之后缓存有了（读到了；远端没有也算 —— refreshRecap 记成「没写」） */
export function fillRecapOnce(deps: FillDeps, cardId: CardId): Promise<boolean> {
  const running = inflight.get(cardId);
  if (running) return running;
  const p = attempt(deps, cardId).finally(() => inflight.delete(cardId));
  inflight.set(cardId, p);
  return p;
}

async function attempt(deps: FillDeps, cardId: CardId): Promise<boolean> {
  const d = deps.db;
  if ((await getKv<ProblemContent>(d, recapKey(cardId))) !== null) return false;
  const entry = (await d.get("library", cardId)) as LibraryEntry | undefined;
  if (!awaitingRemote({ cardId, recap: null, recapSha: null, readAt: 0 }, entry)) return false;
  // 断网、没授权（含授权失效：tokens 已清）、还没读过题库：发了也是白发
  if (!deps.online()) return false;
  if (!(await getKv<unknown>(d, "tokens"))) return false;
  const ref = await getKv<string>(d, "syncedHead");
  if (!ref) return false;

  // 查闸 + 记「试过」在**同一个** kv 事务里（fix round 2）：分开读写的话，并发的另一下（别的卡）在中间
  // 记的「试过」或「停」会被这一下的旧值盖掉 —— 停被抹掉就是 GitHub 不通时接着发
  const now = deps.now();
  const go = await updateGate(d, (gate) => {
    if (gate.pausedUntil !== null && now < gate.pausedUntil) return null;
    const last = gate.tried[cardId];
    if (last !== undefined && now - last < FILL_WINDOW) return null;
    // 先记再发：发到一半 worker 被杀，下一次照样算试过
    const tried = Object.fromEntries(Object.entries(gate.tried).filter(([, at]) => now - at < FILL_WINDOW));
    return { tried: { ...tried, [cardId]: now }, pausedUntil: gate.pausedUntil };
  });
  if (!go) return false;

  let missing = false;
  try {
    missing = (await deps.read(cardId, ref))?.missing === true;
  } catch {
    // refreshRecap 自己吞错；这里兜一下别的
  }
  const filled = (await getKv<ProblemContent>(d, recapKey(cardId))) !== null;
  // 远端回了 404：GitHub 是通的，只是 syncedHead 那一版里还没有这张卡（同步途中，题库先按新 HEAD 写了）。
  // 不算读到（缓存没写，照旧「正在读」），也不停整条路 —— 这张卡等它自己的窗口再试
  if (!filled && !missing) {
    const until = deps.now() + FILL_WINDOW;
    await updateGate(d, (g) => ({ ...g, pausedUntil: Math.max(g.pausedUntil ?? 0, until) }));
  }
  return filled;
}

/** 闸的读改写：一个 readwrite 事务。fn 回 null = 不改（也不写） */
async function updateGate(d: KernoDb, fn: (gate: FillGate) => FillGate | null): Promise<FillGate | null> {
  const tx = d.transaction("kv", "readwrite");
  const gate = ((await tx.store.get(KEY))?.value as FillGate | undefined) ?? { tried: {}, pausedUntil: null };
  const next = fn(gate);
  if (next) await tx.store.put({ key: KEY, value: next });
  await tx.done;
  return next;
}
