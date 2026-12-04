/**
 * 编辑属性的草稿（spec 2026-12-03-kerno-attr-editor §4）。
 *
 * 面板每点一下：**当场改本地**（题库索引 / kv，界面立刻变），同时并进 kv `attrDraft`。
 * 停手 3 秒、或离开编辑页，草稿才变成**一个** outbox 条目（= 一个 commit）。
 * Service worker 中途被杀：草稿在 kv 里，下次心跳看它过了 3 秒就照常提交。
 *
 * 这里一个请求都不发。
 */
import type { AttrEdit, CardId, UnixSeconds } from "../domain/types.js";
import { allLibrary, commitCapture, getKv, putLibrary, setKv, type KernoDb, type LibraryEntry } from "../store/db.js";
import { DIFFICULTY_ATTR } from "../domain/attrNames.js";
import { COMPANY_ATTR, TECHNIQUE_ATTR, attrOrder, difficultyEditOk, difficultyValueOk, reorderSubset, isBuiltinAttr, isReadonlyAttr, nameErrorCode, rowKeysV5, seenAttrs, userAttrs, valueErrorCode, valuesOf, type AttrErrorCode } from "../practice/attrs.js";
import { currentScope } from "./scope.js";
import { DEFAULT_REVIEW_PLATFORMS, platformOf } from "../practice/candidates.js";
import { t } from "../i18n/index.js";
import { platformLabel, platformNamesOf, type PlatformNames } from "../practice/platformLabel.js";

export const ATTR_DRAFT_KEY = "attrDraft";
export const ATTR_IDLE_SECONDS = 3;

export interface AttrDraft {
  edits: AttrEdit[];
  renames: Array<{ from: string; to: string; cardIds: CardId[] }>;
  journey: Record<string, unknown> | null;
  touchedAt: UnixSeconds;
}

const EMPTY: AttrDraft = { edits: [], renames: [], journey: null, touchedAt: 0 };

export async function attrDraft(d: KernoDb): Promise<AttrDraft> {
  return (await getKv<AttrDraft>(d, ATTR_DRAFT_KEY)) ?? EMPTY;
}

/** 同一张卡同一属性的加减并成一条；先加后减（或反过来）互相抵消 */
export function mergeEdit(draft: AttrDraft, e: AttrEdit): AttrDraft {
  const i = draft.edits.findIndex((x) => x.cardId === e.cardId && x.group === e.group);
  const cur = i >= 0 ? draft.edits[i]! : { cardId: e.cardId, group: e.group, add: [], remove: [] };
  let add = [...cur.add];
  let remove = [...cur.remove];
  for (const v of e.add) {
    if (remove.includes(v)) remove = remove.filter((x) => x !== v);
    else if (!add.includes(v)) add.push(v);
  }
  for (const v of e.remove) {
    if (add.includes(v)) add = add.filter((x) => x !== v);
    else if (!remove.includes(v)) remove.push(v);
  }
  const edits = draft.edits.filter((_, j) => j !== i);
  if (add.length > 0 || remove.length > 0) edits.splice(i >= 0 ? i : edits.length, 0, { cardId: e.cardId, group: e.group, add, remove });
  return { ...draft, edits };
}

function withValues(e: LibraryEntry, group: string, next: string[]): LibraryEntry {
  if (group === COMPANY_ATTR || group === TECHNIQUE_ATTR) return { ...e, attrs: { ...e.attrs, [group]: next } };
  // 用户属性清空了就不留这个键（和 meta 里 groups 的写法一致）
  const { [group]: _old, ...rest } = e.attrs;
  return { ...e, attrs: next.length > 0 ? { ...rest, [group]: next } : rest };
}

/** 改本地题库 + 并进草稿。不在本地题库里的卡跳过（不凭属性造卡） */
export async function applyAttrEdits(d: KernoDb, edits: readonly AttrEdit[], now: UnixSeconds): Promise<number> {
  const real = edits.filter((e) => !isReadonlyAttr(e.group) && (e.add.length > 0 || e.remove.length > 0));
  if (real.length === 0) return 0;
  const byId = new Map((await allLibrary(d)).map((e) => [e.cardId, e]));
  const changed = new Map<CardId, LibraryEntry>();
  let draft = await attrDraft(d);
  for (const e of real) {
    const entry = changed.get(e.cardId) ?? byId.get(e.cardId);
    if (!entry) continue;
    const cur = valuesOf(entry, e.group);
    const next = [...cur.filter((v) => !e.remove.includes(v)), ...e.add.filter((v) => !cur.includes(v) && !e.remove.includes(v))];
    changed.set(e.cardId, withValues(entry, e.group, next));
    draft = mergeEdit(draft, e);
  }
  if (changed.size > 0) await putLibrary(d, [...changed.values()]);
  await setKv(d, ATTR_DRAFT_KEY, { ...draft, touchedAt: now });
  return changed.size;
}

/** 列表页值的 ×：所有有这个值的卡去掉它 */
export async function removeAttrValue(d: KernoDb, group: string, value: string, now: UnixSeconds): Promise<number> {
  const edits = (await allLibrary(d))
    .filter((e) => valuesOf(e, group).includes(value))
    .map((e) => ({ cardId: e.cardId, group, add: [], remove: [value] }));
  return applyAttrEdits(d, edits, now);
}

type Layout = { scopeRows?: string[]; scopeHidden?: string[]; attrNames?: Record<string, string>; cardRows?: Record<string, string[]>; platformNames?: Record<string, string> };

/**
 * 属性排列 / 显示 / 显示名：本机 kv journey 合并 + 草稿 journey 合并。
 * 隐藏了一个属性 → 筛选里它的已选值清掉（不留看不见的筛选条件）。返回筛选变没变（变了要重排今天）。
 */
export async function applyLayout(d: KernoDb, layout: Layout, now: UnixSeconds): Promise<boolean> {
  // 写回 journey.json 时一律是 v5 行键（旧的 "@difficulty" → "难度"）
  const set: Layout = {
    ...layout,
    ...(layout.scopeRows ? { scopeRows: rowKeysV5(layout.scopeRows) } : {}),
    ...(layout.scopeHidden ? { scopeHidden: rowKeysV5(layout.scopeHidden) } : {}),
  };
  const journey = (await getKv<Record<string, unknown>>(d, "journey")) ?? {};
  await setKv(d, "journey", { ...journey, ...set });
  const draft = await attrDraft(d);
  await setKv(d, ATTR_DRAFT_KEY, { ...draft, journey: { ...(draft.journey ?? {}), ...set }, touchedAt: now });
  if (!set.scopeHidden) return false;
  return clearHiddenFromScope(d, set.scopeHidden);
}

async function clearHiddenFromScope(d: KernoDb, hidden: readonly string[]): Promise<boolean> {
  const scope = await currentScope(d);
  const keys = hidden.filter((k) => !k.startsWith("@"));
  const prefixes = keys.map((k) => `${k}/`);
  const tags = scope.tags.filter((t) => !prefixes.some((p) => t.startsWith(p) || t === p.slice(0, -1)));
  const attrs = Object.fromEntries(Object.entries(scope.attrs).filter(([k]) => !keys.includes(k)));
  const lists = hidden.includes("@lists") ? [] : scope.lists;
  const changed =
    tags.length !== scope.tags.length ||
    Object.keys(attrs).length !== Object.keys(scope.attrs).length ||
    lists.length !== scope.lists.length;
  if (changed) await setKv(d, "scope", { ...scope, tags, attrs, lists });
  return changed;
}

/**
 * 改名。公司 / 题型：只写显示名 attrNames（meta 的键不变）。
 * 用户建的：本地题库的键改掉、草稿记一笔 rename、排列 / 隐藏 / 已选筛选里的名字跟着换。
 */
/** 返回筛选变没变（已选里有这个属性的值 → 要重排今天） */
export async function applyAttrRename(d: KernoDb, from: string, to: string, now: UnixSeconds): Promise<boolean> {
  const journey = (await getKv<Layout>(d, "journey")) ?? {};
  if (isBuiltinAttr(from)) {
    await applyLayout(d, { attrNames: { ...(journey.attrNames ?? {}), [from]: to } }, now);
    return false;
  }
  const library = await allLibrary(d);
  const cardIds: CardId[] = [];
  const changed: LibraryEntry[] = [];
  for (const e of library) {
    const vs = userAttrs(e)[from];
    if (!vs) continue;
    cardIds.push(e.cardId);
    const { [from]: _old, ...rest } = e.attrs;
    changed.push({ ...e, attrs: { ...rest, [to]: [...new Set([...(rest[to] ?? []), ...vs])] } });
  }
  if (changed.length > 0) await putLibrary(d, changed);
  const draft = await attrDraft(d);
  const edits = draft.edits.map((x) => (x.group === from ? { ...x, group: to } : x));
  await setKv(d, ATTR_DRAFT_KEY, { ...draft, edits, renames: [...draft.renames, { from, to, cardIds }], touchedAt: now });
  const swap = (xs?: string[]) => (xs ? rowKeysV5(xs).map((x) => (x === from ? to : x)) : undefined);
  await applyLayout(d, {
    ...(journey.scopeRows ? { scopeRows: swap(journey.scopeRows) } : {}),
    ...(journey.scopeHidden ? { scopeHidden: swap(journey.scopeHidden) } : {}),
  }, now);
  const scope = await currentScope(d);
  const tags = scope.tags.map((t) => (t === from ? to : t.startsWith(`${from}/`) ? `${to}/${t.slice(from.length + 1)}` : t));
  const renamedAttr = from in scope.attrs;
  if (!renamedAttr && tags.every((t, i) => t === scope.tags[i])) return false;
  const { [from]: picked, ...attrs } = scope.attrs;
  await setKv(d, "scope", { ...scope, tags, attrs: picked ? { ...attrs, [to]: [...new Set([...(attrs[to] ?? []), ...picked])] } : attrs });
  return true;
}

function sameNames(a: PlatformNames, b: PlatformNames): boolean {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
}

/** 草稿 → 一个 outbox 条目（改名 → 加减 → 排列），清草稿。空草稿什么都不做 */
export async function commitAttrDraft(d: KernoDb, writerId: string, now: UnixSeconds): Promise<boolean> {
  const draft = await attrDraft(d);
  const ops = [
    ...draft.renames.map((r) => ({ kind: "attrRename" as const, ...r })),
    ...(draft.edits.length > 0 ? [{ kind: "attrEdit" as const, edits: draft.edits }] : []),
    ...(draft.journey && Object.keys(draft.journey).length > 0 ? [{ kind: "journeyKeys" as const, set: draft.journey }] : []),
  ];
  if (ops.length === 0) {
    await setKv(d, ATTR_DRAFT_KEY, null);
    return false;
  }
  await commitCapture(d, {
    records: [],
    events: [],
    advances: [],
    entry: {
      opId: `op-${crypto.randomUUID()}`,
      writerId,
      ops,
      status: "pending",
      attempts: 0,
      nextAttemptAt: null,
      lastError: null,
      createdAt: now,
    },
  });
  // 入队成功才清：入队失败草稿还在，下次照样提交
  await setKv(d, ATTR_DRAFT_KEY, null);
  return true;
}

/**
 * 草稿是「读 → 改 → 写」，面板连点两下两条消息会交错，后写的盖掉先写的。
 * 所有改草稿的入口排成一队。
 */
let chain: Promise<unknown> = Promise.resolve();
export function serial<T>(f: () => Promise<T>): Promise<T> {
  const run = chain.then(f, f);
  chain = run.catch(() => undefined);
  return run;
}

/** 心跳兜底：草稿停了超过 3 秒还在（worker 被杀过）就提交 */
export async function attrDraftDue(d: KernoDb, now: UnixSeconds): Promise<boolean> {
  const draft = await getKv<AttrDraft>(d, ATTR_DRAFT_KEY);
  return !!draft && now - draft.touchedAt >= ATTR_IDLE_SECONDS;
}

/** 面板发来的一次属性改动（router 校验过形状） */
export type AttrChange =
  | { op: "edit"; cardId: CardId; group: string; add: string[]; remove: string[] }
  | { op: "removeValue"; group: string; value: string }
  | { op: "rename"; from: string; to: string }
  | { op: "layout"; scopeRows?: string[]; scopeHidden?: string[]; cardRows?: Record<string, string[]> }
  | { op: "new"; name: string }
  /** 设置 › 来源选择页就地改名（spec 2026-12-03-kerno-generic-ui §5）：只改显示名，空 = 恢复默认 */
  | { op: "platformName"; platform: string; name: string };

const errText = (c: AttrErrorCode): string => t(`bg.attr${c[0]!.toUpperCase()}${c.slice(1)}` as "bg.attrNameEmpty");

export type AttrResult = { ok: true; scopeChanged: boolean } | { ok: false; reason: string };

/** 一次改动落到本地 + 草稿。校验名字 / 值；只读属性（@…）不能改值、不能改名；难度能改值（只能 Easy / Medium / Hard，单值），不能改名 */
export async function applyAttrChange(d: KernoDb, c: AttrChange, now: UnixSeconds): Promise<AttrResult> {
  const journey = (await getKv<Layout>(d, "journey")) ?? {};
  const library = await allLibrary(d);
  const existing = attrOrder(journey, seenAttrs(library));
  switch (c.op) {
    case "edit": {
      if (isReadonlyAttr(c.group)) return { ok: false, reason: t("bg.attrNoEditValue") };
      const bad = c.add.map(valueErrorCode).find((x) => x !== null);
      if (bad) return { ok: false, reason: errText(bad) };
      const add = c.add.map((v) => v.trim());
      let remove = c.remove;
      if (c.group === DIFFICULTY_ATTR) {
        // 难度单值：只能加一个、只能是三个存储值之一；加了就换掉这张卡原来的
        if (add.length > 1 || !add.every(difficultyValueOk)) return { ok: false, reason: t("bg.attrDifficultyValue") };
        const card = library.find((e) => e.cardId === c.cardId);
        if (card && !difficultyEditOk(card.lc !== undefined, add)) return { ok: false, reason: t("bg.attrDifficultyNoClear") };
        if (add.length === 1 && card) remove = [...new Set([...remove, ...valuesOf(card, DIFFICULTY_ATTR).filter((v) => v !== add[0])])];
      }
      await applyAttrEdits(d, [{ cardId: c.cardId, group: c.group, add, remove }], now);
      return { ok: true, scopeChanged: false };
    }
    case "removeValue": {
      if (isReadonlyAttr(c.group)) return { ok: false, reason: t("bg.attrNoEditValue") };
      // 难度只能一张张换（difficultyEditOk）：一键去掉某个难度会一下改几百张 LeetCode 卡
      if (c.group === DIFFICULTY_ATTR) return { ok: false, reason: t("bg.attrDifficultyNoClear") };
      await removeAttrValue(d, c.group, c.value, now);
      // 筛选里选着这个值的话，留着它就是一个筛不出任何东西的条件
      const scope = await currentScope(d);
      const tag = `${c.group}/${c.value}`;
      const picked = scope.attrs[c.group] ?? [];
      if (!scope.tags.includes(tag) && !picked.includes(c.value)) return { ok: true, scopeChanged: false };
      const { [c.group]: _old, ...attrs } = scope.attrs;
      const kept = picked.filter((v) => v !== c.value);
      await setKv(d, "scope", { ...scope, tags: scope.tags.filter((t) => t !== tag), attrs: kept.length > 0 ? { ...attrs, [c.group]: kept } : attrs });
      return { ok: true, scopeChanged: true };
    }
    case "rename": {
      // 难度是内建名（存储键就是「难度」、LeetCode 卡写进 leetcode 块），不能改名
      if (isReadonlyAttr(c.from) || c.from === DIFFICULTY_ATTR) return { ok: false, reason: t("bg.attrNoRename") };
      const to = c.to.trim();
      if (to === c.from) return { ok: true, scopeChanged: false };
      // 公司 / 题型改显示名：不和 meta 键冲突，只查空和斜杠
      const err = isBuiltinAttr(c.from) ? nameErrorCode(to, []) : nameErrorCode(to, existing.filter((k) => k !== c.from));
      if (err) return { ok: false, reason: errText(err) };
      return { ok: true, scopeChanged: await applyAttrRename(d, c.from, to, now) };
    }
    case "layout": {
      const set: Layout = {};
      if (c.scopeRows) set.scopeRows = c.scopeRows;
      if (c.scopeHidden) set.scopeHidden = c.scopeHidden;
      if (c.cardRows) {
        // 拖动只看得见出了的那几行：新顺序填回原来的位置，隐藏的 / 这次没出的不动
        const { attrs, ...cards } = c.cardRows;
        if (attrs) set.scopeRows = reorderSubset(c.scopeRows ?? existing, attrs);
        if (Object.keys(cards).length > 0) {
          const prev = journey.cardRows ?? {};
          set.cardRows = { ...prev, ...Object.fromEntries(Object.entries(cards).map(([k, keys]) => [k, reorderSubset(prev[k] ?? [], keys)])) };
        }
      }
      // 拖了又放回原位、勾了又是原样：什么都不记（不然会推一个和远端一样的 journey，白花几个请求）
      // 比的是 v5 行键：本地 journey 里还是旧的 "@difficulty" 不算「变了」
      const was = (k: keyof Layout) =>
        k === "scopeRows" ? (journey.scopeRows ? rowKeysV5(journey.scopeRows) : existing)
          : k === "scopeHidden" && journey.scopeHidden ? rowKeysV5(journey.scopeHidden) : journey[k];
      const same = (Object.keys(set) as Array<keyof Layout>).every((k) => JSON.stringify(k === "scopeRows" || k === "scopeHidden" ? rowKeysV5(set[k] as string[]) : set[k]) === JSON.stringify(was(k)));
      if (same) return { ok: true, scopeChanged: false };
      return { ok: true, scopeChanged: await applyLayout(d, set, now) };
    }
    case "platformName": {
      // 和 scopeRows 同一条路（本机 journey + 草稿 → 停手 3 秒一个 commit）。没变就不写：
      // 点进去又原样回车、写回默认名而本来就是默认，都不该推一个和远端一样的 journey.json
      const was = platformNamesOf(journey);
      const next: Record<string, string> = { ...was };
      const name = c.name.trim();
      // 空、或写回了默认名（LeetCode / 笔记 / 网页）= 恢复默认：不留这个键
      if (name === "" || name === platformLabel(c.platform)) delete next[c.platform];
      else {
        // 和别的来源现在的名字撞了：选择页、属性卡上就分不出是哪一个（不分大小写）
        const others = new Set([...DEFAULT_REVIEW_PLATFORMS, "note", "web", ...Object.keys(was), ...library.map(platformOf)]);
        others.delete(c.platform);
        const key = name.toLocaleLowerCase();
        if ([...others].some((p) => platformLabel(p, { names: was }).toLocaleLowerCase() === key)) {
          return { ok: false, reason: t("bg.platformNameTaken") };
        }
        next[c.platform] = name;
      }
      if (sameNames(was, next)) return { ok: true, scopeChanged: false };
      await applyLayout(d, { platformNames: next }, now);
      return { ok: true, scopeChanged: false };
    }
    case "new": {
      const name = c.name.trim();
      const err = nameErrorCode(name, existing);
      if (err) return { ok: false, reason: errText(err) };
      // 新属性只进排列（meta 里没有空键），加了值才出现在 meta
      await applyLayout(d, { scopeRows: [...existing, name] }, now);
      return { ok: true, scopeChanged: false };
    }
  }
}
