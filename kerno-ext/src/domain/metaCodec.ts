import type { CardId, CardMeta, LcIdentity, UnixSeconds } from "./types.js";
import { cardIdFor } from "./paths.js";
import { COMPANY_ATTR, DIFFICULTY_ATTR, TECHNIQUE_ATTR } from "./attrNames.js";

/**
 * meta.json 的文件格式和插件内部的形状分开（spec §13；core-generic §3.1）。
 *
 * - 读：v1 / v2（扁平的 problemId / techniques / companies / firstAcceptedAt…）和
 *   v3（`leetcode` 块 + 一份分层 `tags`）先按原来的逻辑解成旧的扁平形状（`FlatMeta`），
 *   再走 `toCardMeta` 变成 `CardMeta`；v4 直接解成 `CardMeta`。
 * - 写：一律 v4（spec any-content §7）：属性在 `groups`，`tags` 只放正文标签。
 *   LeetCode 卡（有 `lc`）的难度和 AC 时间写回 `leetcode` 块，不进 `groups` / 顶层 ——
 *   这样同一张卡写回后与改造前逐字节一致（core-generic §3.1，有往返测试钉住）。
 */

/** v1–v3 解出来的旧扁平形状：只在本文件里当中间产物（core-generic §3.1 末段） */
interface FlatMeta {
  problemId?: number;
  slug?: string;
  difficulty?: string | null;
  techniques?: string[] | null;
  companies?: unknown;
  firstAcceptedAt?: UnixSeconds | null;
  lastAcceptedAt?: UnixSeconds | null;
  createdAt?: UnixSeconds | null;
  updatedAt?: UnixSeconds | null;
  noteTags?: string[];
  groups?: Record<string, string[]>;
  [extra: string]: unknown;
}

export const TECHNIQUE_PREFIX = "题型/";
export const COMPANY_PREFIX = "公司/";

const strings = (v: unknown): string[] | null =>
  Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : null;

const num = (v: unknown): UnixSeconds | null => (typeof v === "number" ? (v as UnixSeconds) : null);

function uniq(xs: readonly string[]): string[] {
  return [...new Set(xs)];
}

/**
 * 正文写短的、插件归组（spec §13，2026-12-02 用户定）：没带 `/` 的标签，名字和已知的
 * 某个题型 / 公司一样，就归到那一组。known = 叶子名 → 完整路径；归不上的原样返回。
 */
export function groupTag(tag: string, known: ReadonlyMap<string, string>): string {
  if (tag.includes("/")) return tag;
  return known.get(tag) ?? known.get(tag.toLowerCase()) ?? tag;
}

/** 一份 meta 自己能归的组：它自己的题型和公司 */
function ownGroups(attrs: Readonly<Record<string, string[]>>): Map<string, string> {
  const m = new Map<string, string>();
  for (const t of attrs[TECHNIQUE_ATTR] ?? []) m.set(t, TECHNIQUE_PREFIX + t);
  for (const c of attrs[COMPANY_ATTR] ?? []) {
    m.set(c, COMPANY_PREFIX + c);
    m.set(c.toLowerCase(), COMPANY_PREFIX + c);
  }
  return m;
}

/** 正文标签（归组后）∪ 题型/… ∪ 公司/…，去重、保序 */
export function allTags(meta: Pick<CardMeta, "tags" | "attrs">, known?: ReadonlyMap<string, string>): string[] {
  const groups = known ?? ownGroups(meta.attrs);
  return uniq([
    ...meta.tags.map((t) => groupTag(t, groups)),
    ...(meta.attrs[TECHNIQUE_ATTR] ?? []).map((t) => TECHNIQUE_PREFIX + t),
    ...(meta.attrs[COMPANY_ATTR] ?? []).map((c) => COMPANY_PREFIX + c),
  ]);
}

function groupsOf(v: unknown): Record<string, string[]> | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const out: Record<string, string[]> = {};
  for (const [k, xs] of Object.entries(v as Record<string, unknown>)) {
    const ok = strings(xs);
    if (ok) out[k] = ok;
  }
  return out;
}

/** v3 正文标签里写成 `题型/回溯` `公司/Meta` 的：挪去属性（§7 迁移规则）。别的原样 */
function splitPrefixed(tags: readonly string[]): { tags: string[]; techniques: string[]; companies: string[] } {
  const out = { tags: [] as string[], techniques: [] as string[], companies: [] as string[] };
  for (const t of tags) {
    if (t.startsWith(TECHNIQUE_PREFIX) && t.length > TECHNIQUE_PREFIX.length) out.techniques.push(t.slice(TECHNIQUE_PREFIX.length));
    else if (t.startsWith(COMPANY_PREFIX) && t.length > COMPANY_PREFIX.length) out.companies.push(t.slice(COMPANY_PREFIX.length));
    else out.tags.push(t);
  }
  return out;
}

const merge = (a: string[] | null, b: string[]): string[] | null => (b.length === 0 ? a : uniq([...(a ?? []), ...b]));

/** 题型 / 公司以外的属性（用户建的）—— 旧扁平形状里它们单放在 `groups` */
function otherGroups(g: Record<string, string[]> | null): Record<string, string[]> | undefined {
  if (!g) return undefined;
  const { [TECHNIQUE_ATTR]: _t, [COMPANY_ATTR]: _c, ...rest } = g;
  return Object.keys(rest).length > 0 ? rest : undefined;
}

function parse(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const m = JSON.parse(raw) as unknown;
    return m && typeof m === "object" && !Array.isArray(m) ? (m as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * 读 meta.json。cardId 要能从文件里定下来（有 `cardId`，或有题号可算）；定不下来的给 null ——
 * 知道路径的调用方改用 `decodeMetaAt`（core-generic §3：CardMeta.cardId 必填，不许 ""）。
 */
export function decodeMeta(raw: string | null | undefined): CardMeta | null {
  return decode(raw, null);
}

/** 读进来时没有 cardId 的旧 meta 由调用方传路径里的 cardId 补 */
export function decodeMetaAt(raw: string | null | undefined, cardId: CardId): CardMeta | null {
  return decode(raw, cardId);
}

function decode(raw: string | null | undefined, fallbackId: CardId | null): CardMeta | null {
  const m = parse(raw);
  if (!m) return null;
  const groups = groupsOf(m.groups);
  if (groups) return decodeV4(m, groups, fallbackId);
  return toCardMeta(decodeFlat(m), fallbackId);
}

/** v1–v3 → 旧扁平形状。逻辑与改造前的 decodeMeta 一样，没动 */
function decodeFlat(m: Record<string, unknown>): FlatMeta {
  const lc = m.leetcode;
  if (lc && typeof lc === "object") {
    const l = lc as Record<string, unknown>;
    const { leetcode: _drop, tags, ...rest } = m;
    const techniques = strings(l.techniques);
    const companies = l.companiesFetched === false ? null : strings(l.companies);
    // 生成的（题型/… 公司/…）剥掉；剩下的是正文标签（可能已归过组）
    const generated = new Set(allTags({ tags: [], attrs: builtinAttrs(techniques, companies) }));
    const own = splitPrefixed((strings(tags) ?? []).filter((t) => !generated.has(t)));
    return {
      ...rest,
      problemId: l.problemId as number,
      slug: l.slug as string,
      difficulty: typeof l.difficulty === "string" ? l.difficulty : null,
      techniques: merge(techniques, own.techniques),
      companies: merge(companies, own.companies),
      firstAcceptedAt: num(l.firstAcceptedAt),
      lastAcceptedAt: num(l.lastAcceptedAt),
      createdAt: num(m.createdAt),
      updatedAt: num(m.updatedAt),
      noteTags: own.tags,
    };
  }
  const meta = m as FlatMeta;
  const isLc = typeof meta.problemId === "number";
  // v1/v2 的 LeetCode meta：techniques / companies 本来就在顶层。笔记的 v3：标签里的前缀挪去属性
  const own = splitPrefixed(strings(meta.noteTags) ?? strings(meta.tags) ?? []);
  return {
    ...meta,
    ...(isLc
      ? {}
      : { techniques: merge(strings(meta.techniques), own.techniques), companies: merge(strings(meta.companies), own.companies) }),
    createdAt: num(meta.createdAt) ?? num(meta.firstAcceptedAt),
    updatedAt: num(meta.updatedAt) ?? num(meta.lastAcceptedAt),
    noteTags: isLc ? (strings(meta.noteTags) ?? strings(meta.tags) ?? []) : own.tags,
  };
}

/**
 * outbox 里排着的种子 meta（`CapturedOp.metaSeed`、`seedCards` 的 `meta`）：升级前排进去的
 * 是旧的扁平形状（problemId / techniques / noteTags…），读的时候换成 CardMeta ——
 * 同 `cardOf` 给旧 op 补 cardId 的做法（core-generic §6「读的时候补」）。已是 CardMeta 的原样返回。
 */
export function cardMetaFromStored(x: CardMeta): CardMeta | null {
  const r = x as unknown as Record<string, unknown>;
  if (r.attrs && typeof r.attrs === "object" && typeof r.cardId === "string" && r.cardId !== "") return x;
  return toCardMeta(decodeFlat(r), null);
}

/** 题型 / 公司：null = 键不存在（没填过），[] 留着（清空过） */
function builtinAttrs(techniques: string[] | null, companies: string[] | null): Record<string, string[]> {
  return { ...(techniques ? { [TECHNIQUE_ATTR]: techniques } : {}), ...(companies ? { [COMPANY_ATTR]: companies } : {}) };
}

function cardIdOf(v: unknown, lc: LcIdentity | undefined, fallbackId: CardId | null): CardId | null {
  if (typeof v === "string" && v !== "") return v;
  if (lc) return cardIdFor(lc.problemId, lc.slug);
  return fallbackId;
}

/** 旧扁平形状 → CardMeta（core-generic §3.1 的表） */
function toCardMeta(flat: FlatMeta, fallbackId: CardId | null): CardMeta | null {
  const {
    domain: _domain, problemId, slug, difficulty, techniques, companies, firstAcceptedAt, lastAcceptedAt,
    noteTags, groups, tags: _tags, leetcode: _leetcode, attrs: _attrs, lc: _lc,
    firstCompletedAt, lastCompletedAt, createdAt, updatedAt, ...rest
  } = flat;
  const lc: LcIdentity | undefined = typeof problemId === "number" ? { problemId, slug: slug as string } : undefined;
  const cardId = cardIdOf(rest.cardId, lc, fallbackId);
  if (cardId === null) return null;
  const attrs: Record<string, string[]> = {
    ...(otherGroups(groupsOf(groups)) ?? {}),
    ...builtinAttrs(strings(techniques), strings(companies)),
  };
  if (lc && typeof difficulty === "string") attrs[DIFFICULTY_ATTR] = [difficulty];
  return {
    ...rest,
    schemaVersion: rest.schemaVersion as number,
    cardId,
    kind: typeof rest.kind === "string" ? rest.kind : lc ? "leetcode" : "note",
    title: rest.title as string,
    attrs,
    tags: noteTags ?? [],
    schedule: rest.schedule as CardMeta["schedule"],
    createdAt: num(createdAt),
    updatedAt: num(updatedAt),
    // LeetCode = AC 时间；旧的笔记没有完成时间（改造前写回时也不留 firstAcceptedAt）
    firstCompletedAt: lc ? num(firstAcceptedAt) : num(firstCompletedAt),
    lastCompletedAt: lc ? num(lastAcceptedAt) : num(lastCompletedAt),
    ...(lc ? { lc } : {}),
  };
}

/** v4：属性在 groups，tags 只是正文标签。LeetCode 的身份、难度、AC 时间在 leetcode 块 */
function decodeV4(m: Record<string, unknown>, groups: Record<string, string[]>, fallbackId: CardId | null): CardMeta | null {
  const {
    leetcode, tags, groups: _g, attrs: _a, lc: _l,
    firstCompletedAt, lastCompletedAt, createdAt, updatedAt, ...rest
  } = m;
  const l = leetcode && typeof leetcode === "object" ? (leetcode as Record<string, unknown>) : null;
  const lc: LcIdentity | undefined = l && typeof l.problemId === "number" ? { problemId: l.problemId, slug: l.slug as string } : undefined;
  const cardId = cardIdOf(rest.cardId, lc, fallbackId);
  if (cardId === null) return null;
  // 键不存在 = 还没填（LeetCode 只在这时填一次）；[] = 用户清空了，别再填
  const attrs: Record<string, string[]> = { ...groups };
  if (lc) {
    // LeetCode 卡的难度只认 leetcode 块（写回也只写那里，§3.1）
    delete attrs[DIFFICULTY_ATTR];
    if (typeof l!.difficulty === "string") attrs[DIFFICULTY_ATTR] = [l!.difficulty];
  }
  return {
    ...rest,
    schemaVersion: rest.schemaVersion as number,
    cardId,
    kind: typeof rest.kind === "string" ? rest.kind : lc ? "leetcode" : "note",
    title: rest.title as string,
    attrs,
    tags: strings(tags) ?? [],
    schedule: rest.schedule as CardMeta["schedule"],
    createdAt: num(createdAt),
    updatedAt: num(updatedAt),
    firstCompletedAt: lc ? num(l!.firstAcceptedAt) : num(firstCompletedAt),
    lastCompletedAt: lc ? num(l!.lastAcceptedAt) : num(lastCompletedAt),
    ...(lc ? { lc } : {}),
  };
}

/**
 * 不以原样写出的顶层键：v1–v3 退役的，加上 CardMeta 的内存名（attrs / lc / 完成时间）——
 * 后者按卡的种类换回文件里的位置（core-generic §3.1）。
 */
const RETIRED = [
  "domain", "techniques", "companies", "problemId", "slug", "difficulty",
  "firstAcceptedAt", "lastAcceptedAt", "solutions", "promptOrigin", "migratedFrom",
  "noteTags", "tags", "createdAt", "updatedAt", "leetcode", "groups",
  "attrs", "lc", "firstCompletedAt", "lastCompletedAt",
] as const;

/** CardMeta → v4 对象（交给 jsonFile 排键、加换行） */
export function encodeMeta(meta: CardMeta): Record<string, unknown> {
  const extra: Record<string, unknown> = { ...meta };
  for (const k of RETIRED) delete extra[k];
  // 笔记 / 网页卡片（spec any-content §5）：没有 lc，就没有 leetcode 块，kind / cardId 原样；
  // 难度留在 groups，完成时间写顶层（core-generic §3.1）
  if (!meta.lc) {
    return {
      ...extra,
      schemaVersion: 4,
      kind: meta.kind,
      title: meta.title,
      createdAt: meta.createdAt ?? null,
      updatedAt: meta.updatedAt ?? null,
      tags: uniq(meta.tags),
      groups: { ...meta.attrs },
      schedule: meta.schedule,
      ...(meta.firstCompletedAt != null ? { firstCompletedAt: meta.firstCompletedAt } : {}),
      ...(meta.lastCompletedAt != null ? { lastCompletedAt: meta.lastCompletedAt } : {}),
    };
  }
  // LeetCode 卡：难度不写 groups，写 leetcode.difficulty；AC 时间写 leetcode 块
  const { [DIFFICULTY_ATTR]: difficulty, ...groups } = meta.attrs;
  return {
    ...extra,
    schemaVersion: 4,
    cardId: meta.cardId,
    kind: meta.kind,
    title: meta.title,
    createdAt: meta.createdAt ?? meta.firstCompletedAt ?? null,
    updatedAt: meta.updatedAt ?? meta.lastCompletedAt ?? null,
    tags: uniq(meta.tags),
    groups,
    schedule: meta.schedule,
    leetcode: {
      problemId: meta.lc.problemId,
      slug: meta.lc.slug,
      difficulty: difficulty?.[0] ?? null,
      firstAcceptedAt: meta.firstCompletedAt,
      lastAcceptedAt: meta.lastCompletedAt,
    },
  };
}
