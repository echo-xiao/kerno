import { cardIdFor } from "../domain/paths.js";
import type { CardIdOf } from "../domain/cardIdOf.js";
import type { CardId, OutboxOp } from "../domain/types.js";

/**
 * IndexedDB v3 → v4：以题为键 → 以卡片为键（spec any-content §4）。
 *
 * 全是纯函数，给 `openDb` 的升级回调用。规矩：
 * - **不抛**：某一条换不出来就丢那一条（或原样留着），不能让整个升级失败 ——
 *   升级失败 = 插件打不开。
 * - **幂等**：已经是新形状的原样返回（升级中途被杀、重跑也不坏）。
 * - 不发请求：换算只靠调用方读好的本地数据（题库、题目清单、slugMap）。
 */

const CARD_DIR = /^cards\/([^/]+)\/meta\.json$/;

/** 旧题库条目 → 补上 cardId（= 路径里的文件夹名） */
export function libraryCardId(e: { path?: unknown; problemId?: unknown; slug?: unknown; cardId?: unknown }): CardId | null {
  if (typeof e.cardId === "string" && e.cardId) return e.cardId;
  const m = typeof e.path === "string" ? CARD_DIR.exec(e.path) : null;
  if (m) return m[1]!;
  if (typeof e.problemId === "number" && typeof e.slug === "string") return cardIdFor(e.problemId, e.slug);
  return null;
}

function idFrom(x: unknown, idOf: CardIdOf): CardId | null {
  if (typeof x === "string") return x;
  if (typeof x === "number") return idOf(x);
  return null;
}

function mapIds(xs: unknown, idOf: CardIdOf): CardId[] {
  if (!Array.isArray(xs)) return [];
  const out: CardId[] = [];
  for (const x of xs) {
    const id = idFrom(x, idOf);
    if (id !== null && !out.includes(id)) out.push(id);
  }
  return out;
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);

/** 日计划：items[].problemId → cardId（换不出来的那一项丢掉），removed 换成 cardId。itemId 原样（不透明字符串） */
export function migratePlan<T>(plan: T, idOf: CardIdOf): T {
  if (!isObj(plan) || !Array.isArray(plan.items)) return plan;
  const items = plan.items.flatMap((it: unknown) => {
    if (!isObj(it)) return [];
    if (typeof it.cardId === "string") return [it];
    const id = idFrom(it.problemId, idOf);
    if (id === null) return [];
    const { problemId: _p, ...rest } = it;
    return [{ ...rest, cardId: id }];
  });
  const out: Obj = { ...plan, items };
  if (plan.removed !== undefined) out.removed = mapIds(plan.removed, idOf);
  return out as T;
}

/** 轮次：order / done 换成 cardId */
export function migrateRound<T>(round: T, idOf: CardIdOf): T {
  if (!isObj(round) || !Array.isArray(round.order)) return round;
  return { ...round, order: mapIds(round.order, idOf), done: mapIds(round.done, idOf) } as T;
}

/** 本地「下次」缓存：Record<题号, …> → Record<cardId, …> */
export function migrateSchedules<T>(s: Record<string, T> | null, idOf: CardIdOf): Record<string, T> | null {
  if (!isObj(s)) return s;
  const out: Record<string, T> = {};
  for (const [k, v] of Object.entries(s)) {
    const id = /^\d+$/.test(k) ? idOf(Number(k)) : k;
    if (id !== null) out[id] = v as T;
  }
  return out;
}

/** 「从哪天的队列点进去的」：problemId → cardId；换不出来 → null（这条记录只服务一次完成） */
export function migrateOpenedFrom<T>(o: T, idOf: CardIdOf): T | null {
  if (!isObj(o)) return o;
  if (typeof o.cardId === "string") return o;
  const id = idFrom(o.problemId, idOf);
  if (id === null) return null;
  const { problemId: _p, ...rest } = o;
  return { ...rest, cardId: id } as T;
}

/** 事件（完成 / 改期 / 撤销）：补 cardId。旧字段原样留着 */
export function migrateEvent<T>(e: T, idOf: CardIdOf): T {
  if (!isObj(e) || typeof e.cardId === "string") return e;
  if (typeof e.problemId !== "number") return e;
  const slug = typeof e.slug === "string" ? e.slug : undefined;
  const id = idOf(e.problemId, slug) ?? (slug ? cardIdFor(e.problemId, slug) : null);
  return id === null ? e : ({ ...e, cardId: id } as T);
}

function withCardId<T extends Obj>(x: T, idOf: CardIdOf): T {
  if (typeof x.cardId === "string") return x;
  if (typeof x.problemId !== "number" || typeof x.slug !== "string") return x;
  return { ...x, cardId: idOf(x.problemId, x.slug) ?? cardIdFor(x.problemId, x.slug) };
}

/** 还没推上去的 outbox：每种以题为键的 op 补 cardId，计划 / 轮次里的题号换掉 */
export function migrateOp(op: OutboxOp, idOf: CardIdOf): OutboxOp {
  const o = op as unknown as Obj;
  switch (op.kind) {
    case "captured":
      return op.event ? { ...op, event: migrateEvent(op.event, idOf) } : op;
    case "reschedule":
    case "void":
      return { ...withCardId(o, idOf), event: migrateEvent(op.event, idOf) } as unknown as OutboxOp;
    case "recap":
      return withCardId(o, idOf) as unknown as OutboxOp;
    case "seedCards":
      return { ...op, cards: op.cards.map((c) => withCardId(c as unknown as Obj, idOf)) } as unknown as OutboxOp;
    case "recapImport":
      return { ...op, items: op.items.map((c) => withCardId(c as unknown as Obj, idOf)) } as unknown as OutboxOp;
    case "companies":
      return { ...op, updates: op.updates.map((c) => withCardId(c as unknown as Obj, idOf)) } as unknown as OutboxOp;
    case "plan":
      return { ...op, plan: migratePlan(op.plan, idOf) };
    case "round":
      return { ...op, round: migrateRound(op.round, idOf) };
    default:
      return op;
  }
}
