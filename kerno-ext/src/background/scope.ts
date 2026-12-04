import { tagsOf, withAncestors } from "../practice/tags.js";
import { DEFAULT_REVIEW_PLATFORMS, platformOf, type Scope, type ScopeContext, type ScopeTarget } from "../practice/candidates.js";
import { countsByValue, matchedCount } from "../practice/scopeCount.js";
import { scopeV5 } from "../store/migrateV5.js";
import { allLibrary, getKv, setKv, type KernoDb, type LibraryEntry } from "../store/db.js";
import { LIBRARY_PROGRESS_KEY } from "./library.js";
import type { StoredList } from "./library.js";
import type { CardId, CivilDate } from "../domain/types.js";
import { listRefResolver, type ListRefOf } from "./cardIds.js";
import type { AttrsView, ScopeListRef, ScopeView } from "../panel/view.js";
import { attrOrder, displayName, isBuiltinAttr, rowKeysV5, seenAttrs, valuesOf, type AttrLayout } from "../practice/attrs.js";
import { COMPANY_ATTR, DIFFICULTIES, DIFFICULTY_ATTR, TECHNIQUE_ATTR } from "../domain/attrNames.js";
import { t } from "../i18n/index.js";
import { platformLabel, platformNamesOf, type PlatformNames } from "../practice/platformLabel.js";

/**
 * 探针实测（`docs/acceptance.md` 的 2B-3 #27）：公司标签**拿得到** ——
 * `companyTags { name slug }` 对 two-sum 回了 69 家，`errors` 为 null。
 * 所以这一维不是没有数据源，而是仓库里还没有数据：只在新 AC 时采一次，
 * 历史 414 道不回填（spec 风险 1）。
 *
 * 禁用理由里**不许**出现「需要会员」—— 探针之前那句是猜的，实测推翻了它。
 */
const NO_COMPANY_DATA = (): string => t("bg.noCompanyData");
/** 回填在跑的时候说进度 —— 那会儿用户关心的是「还要等多久」，不是「为什么没有」。 */
const companyProgress = (pending: number): string => t("bg.companyProgress", { n: pending });
const NO_LISTS = (): string => t("bg.noLists");
const NO_LIBRARY = (): string => t("bg.noLibrary");

/**
 * 筛选跟着卡走（2026-12-03 用户定）：勾着的标签 / 属性值已经没有任何卡在用 → 从筛选里去掉。
 * 不写死任何名字；只在索引完整时做（首轮读到一半不算「没卡在用」）。纯本机，零请求。
 * 返回有没有改。
 */
export async function dropUnusedScopeTags(d: KernoDb): Promise<boolean> {
  if ((await getKv(d, LIBRARY_PROGRESS_KEY)) !== null) return false;
  const library = await allLibrary(d);
  if (library.length === 0) return false;
  const scope = await currentScope(d);
  if (scope.tags.length === 0) return false;
  const owned = new Set(library.flatMap((e) => withAncestors(tagsOf(e))));
  const kept = scope.tags.filter((t) => owned.has(t));
  if (kept.length === scope.tags.length) return false;
  await setKv(d, "scope", { ...scope, tags: kept });
  return true;
}

/**
 * 本机的复习范围（v5）。v5 升级时 kv 已经换过形；理论上读不到别的形状，
 * 万一读到（或读到坏值）也过一遍 scopeV5，不抛。纯本地
 */
export async function currentScope(d: KernoDb): Promise<Scope> {
  return scopeV5(await getKv<unknown>(d, "scope"));
}

/**
 * 两份范围是不是同一个筛选。各组都是「同组取或」的集合，顺序没有意义（选择页按选项顺序发，
 * × 删值按原顺序发，两条路给出的顺序可能不同）；attrs 里空数组 = 不限 = 没这个键。
 * 用来挡「勾了又取消」这种没变的 setScope：不重建，不进 outbox，不推（spec 2026-12-03-kerno-generic-ui §5 fix round 1）。
 */
export function sameScope(a: Scope, b: Scope): boolean {
  const set = (xs: readonly string[]): string => JSON.stringify([...new Set(xs)].sort());
  const attrs = (s: Scope): string =>
    JSON.stringify(
      Object.keys(s.attrs)
        .filter((k) => (s.attrs[k] ?? []).length > 0)
        .sort()
        .map((k) => [k, set(s.attrs[k]!)]),
    );
  const time = (s: Scope): string => (s.time.kind === "all" ? "all" : `d${s.time.days}`);
  return set(a.tags) === set(b.tags) && set(a.lists) === set(b.lists) && attrs(a) === attrs(b) && time(a) === time(b);
}

/** 两份「复习哪些来源」是不是同一组（顺序、重复都不算） */
export function samePlatforms(a: readonly string[], b: readonly string[]): boolean {
  const sa = new Set(a);
  const sb = new Set(b);
  return sa.size === sb.size && [...sa].every((x) => sb.has(x));
}

/**
 * 进复习的来源（设置 › 属性 › 来源，存 journey.json 的 reviewPlatforms；spec any-content §6）。
 * 没写过 → 缺省（只有 LeetCode）。
 */
/** 本机的「复习哪些来源」（属性卡 › 来源）。没设过 = 缺省（只 LeetCode） */
export const REVIEW_PLATFORMS_KEY = "reviewPlatforms";

export async function reviewPlatformsOf(d: KernoDb): Promise<readonly string[] | undefined> {
  const local = await getKv<unknown>(d, REVIEW_PLATFORMS_KEY);
  // 旧的写法在 journey 里（spec 初稿）；本机设置优先
  const v = local ?? (await getKv<{ reviewPlatforms?: unknown }>(d, "journey"))?.reviewPlatforms;
  return Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : undefined;
}

/**
 * 属性卡的 ↻（spec 2026-12-03-kerno-generic-ui §5）：只把属性卡那几维放回「不限」——
 * 来源回到缺省（只 LeetCode；「来源」是勾上才进复习，空着等于什么都不复习）、
 * 公司 / 题型 / 用户建的属性（都是 scope.tags 里「属性/值」那一份）、难度等按属性筛的、清单。
 * 正文 #标签、时间、内容（新 / 旧）不动。返回变没变：没变就不写、不重建。纯本机，零请求。
 */
export async function clearAttrScope(d: KernoDb): Promise<boolean> {
  const scope = await currentScope(d);
  const layout = (await getKv<AttrLayout>(d, "journey")) ?? {};
  const groups = [COMPANY_ATTR, TECHNIQUE_ATTR, ...attrOrder(layout, seenAttrs(await allLibrary(d))).filter((k) => !k.startsWith("@"))];
  const isAttrTag = (tag: string): boolean => groups.some((g) => tag === g || tag.startsWith(`${g}/`));
  const tags = scope.tags.filter((tag) => !isAttrTag(tag));
  const platforms = await reviewPlatformsOf(d);
  const platformsSame =
    platforms === undefined ||
    (platforms.length === DEFAULT_REVIEW_PLATFORMS.length && platforms.every((p) => DEFAULT_REVIEW_PLATFORMS.includes(p)));
  const scopeSame = tags.length === scope.tags.length && Object.keys(scope.attrs).length === 0 && scope.lists.length === 0;
  if (scopeSame && platformsSame) return false;
  if (!scopeSame) await setKv(d, "scope", { ...scope, tags, attrs: {}, lists: [] });
  if (!platformsSame) await setKv(d, REVIEW_PLATFORMS_KEY, [...DEFAULT_REVIEW_PLATFORMS]);
  return true;
}

export async function storedLists(d: KernoDb): Promise<StoredList[]> {
  return (await getKv<StoredList[]>(d, "lists")) ?? [];
}

/**
 * 选中题单的成员并集。
 *
 * `null` 和空集合**不是一回事**：null = 没选题单 = 不限；空集合 = 选了一份空题单
 * = 谁都不匹配。把前者写成后者，一打开面板队列就是空的。
 */
export async function listMembersFor(
  d: KernoDb,
  scope: Scope,
  refOf?: ListRefOf,
): Promise<ReadonlySet<CardId> | null> {
  if (scope.lists.length === 0) return null;
  const idOf = refOf ?? (await listRefResolver(d));
  const out = new Set<CardId>();
  for (const l of await storedLists(d)) {
    if (!scope.lists.includes(l.listId)) continue;
    for (const id of listCardIds(l, idOf)) out.add(id);
  }
  return out;
}

/** 一份题单里的 cardId，按题单顺序。换算不出来的行跳过（见 cardIds.ts） */
export function listCardIds(list: StoredList, refOf: ListRefOf): CardId[] {
  const out: CardId[] = [];
  for (const i of list.items) {
    const id = refOf(i);
    if (id !== null && !out.includes(id)) out.push(id);
  }
  return out;
}

export async function mainListIdOf(d: KernoDb): Promise<string | null> {
  // 空串是界面上那个「不选」项的值，语义就是「没有主线题单」。
  // 不收口的话 mainListItems 会拿空串去 find，得到 undefined，
  // 表现为「选了不选，新题还在」。
  const id = await getKv<string>(d, "mainListId");
  return id ? id : null;
}

/** 主线题单里的卡片，**按题单里的顺序**（§5.1：从一个主线题单按顺序取）。 */
export async function mainListItems(d: KernoDb): Promise<CardId[]> {
  const id = await mainListIdOf(d);
  if (!id) return [];
  const list = (await storedLists(d)).find((l) => l.listId === id);
  return list ? listCardIds(list, await listRefResolver(d)) : [];
}

function unionOf(library: readonly LibraryEntry[], key: string): string[] {
  const out = new Set<string>();
  for (const e of library) for (const v of e.attrs[key] ?? []) out.add(v);
  return [...out].sort();
}

function errorTextFor(list: StoredList): string {
  const parts = list.errors.map((e) =>
    e.kind === "duplicate" ? t("bg.listDup", { line: e.line }) : t("bg.listBad", { line: e.line }),
  );
  return t("bg.listErrText", { title: list.title, parts: parts.join(t("bg.listErrSep")) });
}

export async function scopeView(
  d: KernoDb,
  today: CivilDate,
  timezone: string,
): Promise<ScopeView> {
  const library = await allLibrary(d);
  const lists = await storedLists(d);
  const scope = await currentScope(d);
  const cardIdOf = await listRefResolver(d);
  const ctx: ScopeContext = {
    listMembers: await listMembersFor(d, scope, cardIdOf),
    today,
    timezone,
    reviewPlatforms: await reviewPlatformsOf(d),
  };

  const membersOf = (listId: string): ReadonlySet<CardId> | null => {
    const l = lists.find((x) => x.listId === listId);
    return l ? new Set(listCardIds(l, cardIdOf)) : null;
  };

  const companies = unionOf(library, COMPANY_ATTR);
  // 分层标签，带父级：「公司」「公司/Meta」都是可选项（界面一次只展开一层）
  const tags = [...new Set(library.flatMap((e) => withAncestors(tagsOf(e))))].sort();
  const listRefs: ScopeListRef[] = lists.map((l) => ({ listId: l.listId, title: l.title, size: l.items.length }));

  const count = (target: ScopeTarget, values: readonly string[]) =>
    Object.fromEntries(countsByValue(library, scope, ctx, target, values, membersOf));
  const attr = (name: string): ScopeTarget => ({ kind: "attr", attr: name });
  const difficulties = DIFFICULTIES.filter((v) => library.some((e) => e.attrs[DIFFICULTY_ATTR]?.includes(v)));

  const titleOf = (listId: string) => lists.find((l) => l.listId === listId)?.title ?? listId;

  // 回填要跑十来轮（每次心跳 40 道），期间这一行该说「补到哪了」。判据是本地索引：
  // 等于题库总数 = 一条都没问过；小于 = 正在补。索引会先于仓库变绿（回填当场写回），
  // 所以这个数说的**不是**「仓库里有多少」—— 推送成功前两者不一致，而用户关心前者。
  // `== null` 不是手滑：旧索引条目里压根没有这个字段，它和 null 都是「没问过」。
  const unfilled = library.filter((e) => e.attrs[COMPANY_ATTR] == null).length;
  const companyReason =
    companies.length > 0 && unfilled === 0
      ? null
      : unfilled > 0 && unfilled < library.length
        ? companyProgress(unfilled)
        // 全问完了但一家公司都没有，也该继续说「没数据」—— 解禁一个空列表没有意义
        : NO_COMPANY_DATA();

  return {
    byAttr: scope.attrs,
    tags: scope.tags,
    lists: scope.lists.map((listId) => ({ listId, title: titleOf(listId) })),
    time: scope.time,
    matched: matchedCount(library, scope, ctx),
    options: {
      tags: {
        values: tags,
        counts: count({ kind: "tags" }, tags),
        // 标签 414/414 有值，所以空只可能是题库还没读到 —— 两种说法不能混
        reason: tags.length === 0 ? NO_LIBRARY() : null,
      },
      lists: {
        values: listRefs,
        counts: count(
          { kind: "lists" },
          listRefs.map((l) => l.listId),
        ),
        reason: lists.length === 0 ? NO_LISTS() : null,
      },
    },
    // 按属性名出候选和计数（公司那一行只用它的 reason：回填进度 / 没数据）
    attrOptions: {
      [COMPANY_ATTR]: {
        values: companies,
        counts: count(attr(COMPANY_ATTR), companies),
        reason: companyReason,
      },
      [DIFFICULTY_ATTR]: {
        values: difficulties,
        counts: count(attr(DIFFICULTY_ATTR), DIFFICULTIES),
        reason: difficulties.length > 0 ? null : t("bg.noDifficulty"),
      },
    },
    mainListId: await mainListIdOf(d),
    mainListProgress: await mainListProgressOf(d, lists, library, cardIdOf),
    platforms: platformsView(library, ctx.reviewPlatforms, platformNamesOf(await getKv(d, "journey"))),
    attrs: await attrsView(d, library, lists, cardIdOf),
    listErrors: lists
      .filter((l) => l.errors.length > 0)
      .map((l) => ({ listId: l.listId, text: errorTextFor(l) })),
  };
}

/** 学习计划做到哪了：清单里本地已有卡片的条数（做过 = 有卡片，spec any-content §8）。零请求 */
async function mainListProgressOf(
  d: KernoDb,
  lists: readonly StoredList[],
  library: readonly LibraryEntry[],
  refOf: ListRefOf,
): Promise<{ done: number } | undefined> {
  const id = await mainListIdOf(d);
  const list = id ? lists.find((l) => l.listId === id) : undefined;
  if (!list) return undefined;
  const have = new Set(library.map((e) => e.cardId));
  return { done: listCardIds(list, refOf).filter((c) => have.has(c)).length };
}

/** 属性卡的行 + 编辑属性页的数据。只读本地，零请求 */
async function attrsView(
  d: KernoDb,
  library: readonly LibraryEntry[],
  lists: readonly StoredList[],
  refOf: ListRefOf,
): Promise<AttrsView> {
  const layout = (await getKv<AttrLayout>(d, "journey")) ?? {};
  const order = attrOrder(layout, seenAttrs(library));
  const names = platformNamesOf(layout);
  const values: Record<string, Record<string, string[]>> = {};
  const add = (key: string, value: string, cardId: string) => {
    const byValue = (values[key] ??= {});
    (byValue[value] ??= []).push(cardId);
  };
  for (const e of library) {
    // 按「平台」归组（不带地址）：编辑属性页的来源值和选择页一致，网页卡不按域名拆开
    add("@platform", platformLabel(platformOf(e), { names }), e.cardId);
    for (const key of order) if (!key.startsWith("@")) for (const v of valuesOf(e, key)) add(key, v, e.cardId);
  }
  for (const l of lists) for (const id of listCardIds(l, refOf)) add("@lists", l.title, id);
  for (const key of order) values[key] ??= {};
  return {
    order,
    hidden: rowKeysV5(layout.scopeHidden ?? []),
    cardRows: (layout as { cardRows?: Record<string, string[]> }).cardRows ?? {},
    names: Object.fromEntries(order.filter(isBuiltinAttr).map((k) => [k, displayName(layout, k)])),
    values,
    titles: Object.fromEntries(library.map((e) => [e.cardId, e.title || e.lc?.slug || e.cardId])),
  };
}

/** 题库里有的来源（LeetCode 在前，其余按名字）+ 每个来源几张卡 + 勾了哪些 */
function platformsView(
  library: readonly LibraryEntry[],
  reviewPlatforms: readonly string[] | undefined,
  names: PlatformNames,
): NonNullable<ScopeView["platforms"]> {
  const counts: Record<string, number> = {};
  for (const e of library) {
    const p = platformOf(e);
    counts[p] = (counts[p] ?? 0) + 1;
  }
  const values = Object.keys(counts).sort((a, b) => (a === "leetcode" ? -1 : b === "leetcode" ? 1 : a.localeCompare(b)));
  return {
    selected: [...(reviewPlatforms ?? DEFAULT_REVIEW_PLATFORMS)],
    options: { values, counts, reason: null },
    // 面板的选择页 / 属性卡用它显示来源名（platformLabel）；没改过名就不带
    ...(Object.keys(names).length > 0 ? { names: { ...names } } : {}),
  };
}

export interface SettingChangeDeps {
  rebuild: () => Promise<unknown>;
  flush: () => void;
}

/**
 * 改设置的唯一出口：写完 kv 之后，当天的队列要跟着重建并推上去（§7、§7.1）。
 *
 * 七条路由（范围四条 + 模式 + 新题目标 + 主线题单，加上原有的每日上限）共用它，
 * 而不是各复制一遍 —— 复制到第七遍的那天就会有一条忘了 rebuild，表现为
 * 「改了设置要等到明天才生效」。
 */
export async function applySettingChange(deps: SettingChangeDeps): Promise<void> {
  await deps.rebuild();
  deps.flush();
}
