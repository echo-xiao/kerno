import { activityDay, daysBetween, isOnOrBefore } from "../domain/dates.js";
import { tagMatches, tagsOf } from "./tags.js";
import type { CardId, CivilDate } from "../domain/types.js";
import type { LibraryEntry } from "../store/db.js";

/** 时间维度（§7）。判别联合而不是 days: number | null —— 「最近 0 天」不该存在。 */
export type ScopeTime = { kind: "all" } | { kind: "recentDays"; days: number };

/**
 * 复习范围（§7；core-generic §7 的 v5 形状）。同组 OR，不同组与时间 AND，未选 = 不限。
 *
 * 难度 / 公司 / 用户建的属性都是普通属性，按属性名筛；没有特殊维度。
 */
export interface Scope {
  /** 按属性筛：键 = 属性名（"公司"、"难度"、用户建的…），同一属性内取或，不同属性取且 */
  attrs: Record<string, string[]>;
  /** 分层标签（原 techniques）：正文标签 ∪ 题型/… ∪ 公司/… ∪ 用户属性/…，选父级 = 选整组 */
  tags: string[];
  /** listId = 仓库里的文件路径（§8.2「题单按文件路径稳定识别」） */
  lists: string[];
  time: ScopeTime;
  v: 5;
}

/** setScope 改哪一组（整组替换） */
export type ScopeTarget = { kind: "attr"; attr: string } | { kind: "tags" } | { kind: "lists" };

export const ANY_SCOPE: Scope = {
  attrs: {},
  tags: [],
  lists: [],
  time: { kind: "all" },
  v: 5,
};

export interface ScopeContext {
  /**
   * 选中题单的成员并集（同组 OR）。null = 没选题单 = 不限。
   *
   * 题单成员**不在** LibraryEntry 里：它在 lists/*.md 里，而题单文件的变化和
   * meta.json 的 blob SHA 无关。把它冗余进索引，就会出现「改了题单但没改 meta，
   * 于是筛不出来」。所以由调用方先解析成集合再传进来。
   */
  listMembers: ReadonlySet<CardId> | null;
  today: CivilDate;
  timezone: string;
  /**
   * 哪些来源进复习（设置 › 属性 › 来源 勾选，存 journey.json；spec any-content §6）。
   * 缺省 = 只有 LeetCode（笔记 / 网页默认不勾）。
   */
  reviewPlatforms?: readonly string[];
}

export const DEFAULT_REVIEW_PLATFORMS: readonly string[] = ["leetcode"];

/** 卡片的来源：meta.source.platform；没有 source 的 LeetCode 卡是 "leetcode"，其余看 kind */
export function platformOf(e: Pick<LibraryEntry, "source" | "lc" | "kind">): string {
  return e.source?.platform ?? (e.lc ? "leetcode" : e.kind ?? "note");
}

/** 进不进复习：来源勾上了，且这张没被「跳过」（spec §6） */
export function inReview(e: Pick<LibraryEntry, "source" | "lc" | "kind" | "skip">, platforms?: readonly string[]): boolean {
  return e.skip !== true && (platforms ?? DEFAULT_REVIEW_PLATFORMS).includes(platformOf(e));
}

function overlaps(selected: readonly string[], owned: readonly string[] | null | undefined): boolean {
  if (selected.length === 0) return true; // 未选 = 不限
  // null 不是通配符：把「这道题没有标签」算成「满足任何标签」，队列里会混进
  // 用户明确排除掉的题，而他看不出为什么。宁可少，不可混。
  //
  // `== null` 连 undefined 一起收：索引按 blob SHA 增量，某个字段加进
  // LibraryEntry 之前写下的条目里压根**没有这个键**。写成 `=== null` 的那一版
  // 会往下走到 `.some`，对 undefined 调用它直接抛 —— 筛选当场崩，
  // 而不是「少筛出几道」。
  if (owned == null) return false;
  return owned.some((v) => selected.includes(v));
}

/**
 * 这道题在不在当前范围内（§7）。
 *
 * 各段取 AND，每段「未选 = 不限」。**只读不写** —— §7：筛选只改变当前计划候选集，
 * 不改变范围外题目的到期日期。
 */
export function matchesScope(entry: LibraryEntry, scope: Scope, ctx: ScopeContext): boolean {
  if (!inReview(entry, ctx.reviewPlatforms)) return false;
  // 每个属性：卡的 attrs[属性] 要和选中的有交集；卡没有这个属性就不匹配（空值不是通配符）
  for (const [attr, selected] of Object.entries(scope.attrs)) {
    if (!overlaps(selected, entry.attrs[attr])) return false;
  }
  // 「标签」一维 = 分层标签（spec §13）：正文标签 ∪ 题型/… ∪ 公司/…，选父级 = 选整组
  if (scope.tags.length > 0 && !tagMatches(scope.tags, tagsOf(entry))) return false;
  if (ctx.listMembers !== null && !ctx.listMembers.has(entry.cardId)) return false;
  if (scope.time.kind === "recentDays") {
    // 「最近 N 天做过」数的是 AC：笔记的保存不算（和换形前一样，子项目 3 再议）
    const last = entry.lc ? entry.lastCompletedAt : null;
    if (last === null) return false;
    const day = activityDay(last, ctx.timezone);
    // 当地日历日差，不是毫秒差（§5.2：避免夏令时跨日错误）
    if (daysBetween(day, ctx.today) > scope.time.days) return false;
  }
  return true;
}

/**
 * 已到期的题，逾期最久的在前（§7）。
 *
 * 并列时按 cardId 字典序（lc-0001-… 的字典序就是题号序）—— 排序必须是**全序**。留下并列，`Array.sort` 的结果就可能
 * 随输入顺序变化，而 §7 要求「前后台重启不重复抽题」：顺序不稳，重启就会抽出
 * 另一份队列。
 */
export function dueFirst(library: readonly LibraryEntry[], today: CivilDate): LibraryEntry[] {
  return library
    .filter((e) => {
      const due = e.schedule.dueAt;
      // scheduled 但没有 dueAt 是坏投影（第一片的 classify 把它判为待分类）。
      // 这里不猜一个日期，直接不进候选。
      return due !== null && isOnOrBefore(due, today);
    })
    .sort((a, b) => {
      const d = (a.schedule.dueAt as string).localeCompare(b.schedule.dueAt as string);
      return d !== 0 ? d : a.cardId.localeCompare(b.cardId);
    });
}

/**
 * 待开始池（§7.4）：做过但从没被排过的题。
 *
 * 按最近实际 AC 时间降序、cardId 字典序。从没 AC 过的排最后 —— 它们最不像「刚学过、
 * 该趁热复习」的那一类。
 */
export function waitingPool(library: readonly LibraryEntry[]): LibraryEntry[] {
  return library
    .filter((e) => e.schedule.state === "waitingForFirstReview")
    .sort((a, b) => {
      // 按最后修改（spec §13：AC 或保存笔记）；旧索引条目没有 updatedAt 就用最后 AC
      const at = a.updatedAt ?? a.lastCompletedAt ?? -1;
      const bt = b.updatedAt ?? b.lastCompletedAt ?? -1;
      return bt !== at ? bt - at : a.cardId.localeCompare(b.cardId);
    });
}

/** 复习候选：到期题在前，待开始池补在后。两段不混排（§7、§7.4）。 */
export function reviewCandidates(
  library: readonly LibraryEntry[],
  today: CivilDate,
  scope: Scope,
  ctx: ScopeContext,
): LibraryEntry[] {
  const inScope = library.filter((e) => matchesScope(e, scope, ctx));
  return [...dueFirst(inScope, today), ...waitingPool(inScope)];
}
