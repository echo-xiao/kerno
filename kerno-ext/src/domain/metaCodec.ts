import type { ProblemMeta, UnixSeconds } from "./types.js";
import { cardIdFor } from "./paths.js";

/**
 * meta.json 的文件格式和插件内部的形状分开（spec §13）。
 *
 * - 读：v1 / v2（扁平的 problemId / techniques / companies / firstAcceptedAt…）和
 *   v3（`leetcode` 块 + 一份分层 `tags`）都读成内部扁平的 `ProblemMeta`。
 * - 写：一律 v4（spec any-content §7）：属性在 `groups`（`题型` / `公司` / 用户建的），
 *   `tags` 只放正文标签。v3 的 `题型/…` `公司/…` 读的时候挪进 groups。
 *   存量已由一次性脚本 migrate-meta-v4 转完（2026-12-03 清理时删除，见 git 历史）。
 *
 * 内部继续扁平，是为了不动 commitPlan / classify / library 里几十处按字段读的代码。
 */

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
function ownGroups(meta: Pick<ProblemMeta, "techniques" | "companies">): Map<string, string> {
  const m = new Map<string, string>();
  for (const t of meta.techniques ?? []) m.set(t, TECHNIQUE_PREFIX + t);
  for (const c of strings(meta.companies) ?? []) {
    m.set(c, COMPANY_PREFIX + c);
    m.set(c.toLowerCase(), COMPANY_PREFIX + c);
  }
  return m;
}

/** 正文标签（归组后）∪ 题型/… ∪ 公司/…，去重、保序 */
export function allTags(
  meta: Pick<ProblemMeta, "noteTags" | "techniques" | "companies">,
  known?: ReadonlyMap<string, string>,
): string[] {
  const groups = known ?? ownGroups(meta);
  return uniq([
    ...(meta.noteTags ?? []).map((t) => groupTag(t, groups)),
    ...(meta.techniques ?? []).map((t) => TECHNIQUE_PREFIX + t),
    ...(strings(meta.companies) ?? []).map((c) => COMPANY_PREFIX + c),
  ]);
}

export const TECHNIQUE_GROUP = "题型";
export const COMPANY_GROUP = "公司";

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

/** 题型 / 公司以外的属性（用户建的） */
function otherGroups(g: Record<string, string[]> | null): Record<string, string[]> | undefined {
  if (!g) return undefined;
  const { [TECHNIQUE_GROUP]: _t, [COMPANY_GROUP]: _c, ...rest } = g;
  return Object.keys(rest).length > 0 ? rest : undefined;
}

export function decodeMeta(raw: string | null | undefined): ProblemMeta | null {
  if (!raw) return null;
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!m || typeof m !== "object") return null;
  const groups = groupsOf(m.groups);
  if (groups) return decodeV4(m, groups);
  const lc = m.leetcode;
  if (lc && typeof lc === "object") {
    const l = lc as Record<string, unknown>;
    const { leetcode: _drop, tags, ...rest } = m;
    const techniques = strings(l.techniques);
    const companies = l.companiesFetched === false ? null : strings(l.companies);
    // 生成的（题型/… 公司/…）剥掉；剩下的是正文标签（可能已归过组）
    const generated = new Set(allTags({ techniques, companies, noteTags: [] }));
    const own = splitPrefixed((strings(tags) ?? []).filter((t) => !generated.has(t)));
    const noteTags = own.tags;
    return {
      ...rest,
      domain: "leetcode",
      problemId: l.problemId as number,
      slug: l.slug as string,
      difficulty: typeof l.difficulty === "string" ? l.difficulty : null,
      techniques: merge(techniques, own.techniques),
      companies: merge(companies, own.companies),
      firstAcceptedAt: num(l.firstAcceptedAt),
      lastAcceptedAt: num(l.lastAcceptedAt),
      createdAt: num(m.createdAt),
      updatedAt: num(m.updatedAt),
      noteTags,
    } as ProblemMeta;
  }
  const meta = m as ProblemMeta;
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

/** v4：属性在 groups，tags 只是正文标签。LeetCode 的身份字段仍在 leetcode 块 */
function decodeV4(m: Record<string, unknown>, groups: Record<string, string[]>): ProblemMeta {
  const { leetcode: lc, tags, groups: _g, ...rest } = m;
  const l = lc && typeof lc === "object" ? (lc as Record<string, unknown>) : null;
  const extra = otherGroups(groups);
  return {
    ...rest,
    ...(l
      ? {
          domain: "leetcode",
          problemId: l.problemId as number,
          slug: l.slug as string,
          difficulty: typeof l.difficulty === "string" ? l.difficulty : null,
          firstAcceptedAt: num(l.firstAcceptedAt),
          lastAcceptedAt: num(l.lastAcceptedAt),
        }
      : {}),
    // 键不存在 = 还没填（LeetCode 只在这时填一次）；[] = 用户清空了，别再填
    techniques: groups[TECHNIQUE_GROUP] ?? null,
    companies: groups[COMPANY_GROUP] ?? null,
    ...(extra ? { groups: extra } : {}),
    createdAt: num(m.createdAt),
    updatedAt: num(m.updatedAt),
    noteTags: strings(tags) ?? [],
  } as ProblemMeta;
}

/** 内部形状 → v4 的 groups：题型 / 公司（填过才有键）+ 用户建的 */
function groupsFor(meta: ProblemMeta): Record<string, string[]> {
  const out: Record<string, string[]> = { ...(otherGroups(groupsOf(meta.groups)) ?? {}) };
  if (meta.techniques) out[TECHNIQUE_GROUP] = meta.techniques;
  const companies = strings(meta.companies);
  if (companies) out[COMPANY_GROUP] = companies;
  return out;
}

/** 退役的顶层键：写 v3 时不再出现 */
const RETIRED = [
  "domain", "techniques", "companies", "problemId", "slug", "difficulty",
  "firstAcceptedAt", "lastAcceptedAt", "solutions", "promptOrigin", "migratedFrom",
  "noteTags", "tags", "createdAt", "updatedAt", "leetcode", "groups",
] as const;

/** 内部形状 → v4 对象（交给 jsonFile 排键、加换行） */
export function encodeMeta(meta: ProblemMeta): Record<string, unknown> {
  const extra: Record<string, unknown> = { ...meta };
  for (const k of RETIRED) delete extra[k];
  // 笔记 / 网页卡片（spec any-content §5）：没有题号，就没有 leetcode 块，kind / cardId 原样。
  // 不这样的话，插件写回一次就把一张笔记改成了「题号 undefined 的 LeetCode 题」。
  if (typeof meta.problemId !== "number") {
    return {
      ...extra,
      schemaVersion: 4,
      kind: meta.kind ?? "note",
      title: meta.title,
      createdAt: meta.createdAt ?? null,
      updatedAt: meta.updatedAt ?? null,
      tags: uniq(meta.noteTags ?? []),
      groups: groupsFor(meta),
      schedule: meta.schedule,
    };
  }
  return {
    ...extra,
    schemaVersion: 4,
    cardId: meta.cardId ?? cardIdFor(meta.problemId, meta.slug),
    kind: meta.kind ?? "leetcode",
    title: meta.title,
    createdAt: meta.createdAt ?? meta.firstAcceptedAt ?? null,
    updatedAt: meta.updatedAt ?? meta.lastAcceptedAt ?? null,
    tags: uniq(meta.noteTags ?? []),
    groups: groupsFor(meta),
    schedule: meta.schedule,
    leetcode: {
      problemId: meta.problemId,
      slug: meta.slug,
      difficulty: meta.difficulty,
      firstAcceptedAt: meta.firstAcceptedAt,
      lastAcceptedAt: meta.lastAcceptedAt,
    },
  };
}
