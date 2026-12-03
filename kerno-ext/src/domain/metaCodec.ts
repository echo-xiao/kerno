import type { ProblemMeta, UnixSeconds } from "./types.js";
import { cardIdFor } from "./paths.js";

/**
 * meta.json 的文件格式和插件内部的形状分开（spec §13）。
 *
 * - 读：v1 / v2（扁平的 problemId / techniques / companies / firstAcceptedAt…）和
 *   v3（`leetcode` 块 + 一份分层 `tags`）都读成内部扁平的 `ProblemMeta`。
 * - 写：一律 v3。插件碰过的 meta 就是 v3；存量由 scripts/migrate-meta-v3.ts 一次转完。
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

export function decodeMeta(raw: string | null | undefined): ProblemMeta | null {
  if (!raw) return null;
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!m || typeof m !== "object") return null;
  const lc = m.leetcode;
  if (lc && typeof lc === "object") {
    const l = lc as Record<string, unknown>;
    const { leetcode: _drop, tags, ...rest } = m;
    const techniques = strings(l.techniques);
    const companies = l.companiesFetched === false ? null : strings(l.companies);
    // 生成的（题型/… 公司/…）剥掉；剩下的是正文标签（可能已归过组）
    const generated = new Set(allTags({ techniques, companies, noteTags: [] }));
    const noteTags = (strings(tags) ?? []).filter((t) => !generated.has(t));
    return {
      ...rest,
      domain: "leetcode",
      problemId: l.problemId as number,
      slug: l.slug as string,
      difficulty: typeof l.difficulty === "string" ? l.difficulty : null,
      techniques,
      companies,
      firstAcceptedAt: num(l.firstAcceptedAt),
      lastAcceptedAt: num(l.lastAcceptedAt),
      createdAt: num(m.createdAt),
      updatedAt: num(m.updatedAt),
      noteTags,
    } as ProblemMeta;
  }
  const meta = m as ProblemMeta;
  return {
    ...meta,
    createdAt: num(meta.createdAt) ?? num(meta.firstAcceptedAt),
    updatedAt: num(meta.updatedAt) ?? num(meta.lastAcceptedAt),
    noteTags: strings(meta.noteTags) ?? strings(meta.tags) ?? [],
  };
}

/** 退役的顶层键：写 v3 时不再出现 */
const RETIRED = [
  "domain", "techniques", "companies", "problemId", "slug", "difficulty",
  "firstAcceptedAt", "lastAcceptedAt", "solutions", "promptOrigin", "migratedFrom",
  "noteTags", "tags", "createdAt", "updatedAt", "leetcode",
] as const;

/** 内部形状 → v3 对象（交给 jsonFile 排键、加换行） */
export function encodeMeta(meta: ProblemMeta): Record<string, unknown> {
  const extra: Record<string, unknown> = { ...meta };
  for (const k of RETIRED) delete extra[k];
  const companies = strings(meta.companies);
  // 笔记 / 网页卡片（spec any-content §5）：没有题号，就没有 leetcode 块，kind / cardId 原样。
  // 不这样的话，插件写回一次就把一张笔记改成了「题号 undefined 的 LeetCode 题」。
  if (typeof meta.problemId !== "number") {
    return {
      ...extra,
      schemaVersion: 3,
      kind: meta.kind ?? "note",
      title: meta.title,
      createdAt: meta.createdAt ?? null,
      updatedAt: meta.updatedAt ?? null,
      tags: allTags(meta),
      schedule: meta.schedule,
    };
  }
  return {
    ...extra,
    schemaVersion: 3,
    cardId: meta.cardId ?? cardIdFor(meta.problemId, meta.slug),
    kind: meta.kind ?? "leetcode",
    title: meta.title,
    createdAt: meta.createdAt ?? meta.firstAcceptedAt ?? null,
    updatedAt: meta.updatedAt ?? meta.lastAcceptedAt ?? null,
    tags: allTags(meta),
    schedule: meta.schedule,
    leetcode: {
      problemId: meta.problemId,
      slug: meta.slug,
      difficulty: meta.difficulty,
      firstAcceptedAt: meta.firstAcceptedAt,
      lastAcceptedAt: meta.lastAcceptedAt,
      techniques: meta.techniques,
      companies,
      companiesFetched: companies !== null,
    },
  };
}
