import { daysBetween } from "../domain/dates.js";
import type { CardId, CivilDate, CompletionEvent } from "../domain/types.js";
import type { LibraryEntry } from "../store/db.js";
import type { DailyPlan } from "./planToday.js";
import { platformOf } from "./candidates.js";
import { difficultyOf, userAttrs } from "./attrs.js";
import { COMPANY_ATTR, TECHNIQUE_ATTR } from "../domain/attrNames.js";
import { platformLabel, type PlatformNames } from "./platformLabel.js";

export interface QueueItem {
  cardId: CardId;
  /** LeetCode 题号，只为显示（「22.」）；不是 LeetCode 的卡片是 null */
  problemId: number | null;
  slug: string;
  /** 点这一行打开哪里（meta.source.url）。缺省按 slug 拼 LeetCode 题目页 */
  url?: string | null;
  title: string;
  /**
   * 行上显示的标题（spec 2026-12-03-kerno-generic-ui §2：标题由卡给，视图层不拼）。
   * LeetCode「22. 题名」；网页 / 笔记就是 title
   */
  label: string;
  /** 来源平台（platformOf）。不在题库的新题都来自题单，是 LeetCode */
  platform: string;
  difficulty: string | null;
  kind: "review" | "new";
  done: boolean;
  /** 已完成的题的下一次到期日 */
  nextDueAt: CivilDate | null;
  /** 逾期天数；0 = 今天到期；null = 待开始池（§7.4，不是逾期） */
  overdueDays: number | null;
  /** 在今天的计划里吗。false = 自由完成（§6.2） */
  inPlan: boolean;
  /**
   * 属性显示位要的值（spec any-content §7：「今天」每行难度那一格显示哪个属性）。
   * 键是属性名：来源 / 公司 / 题型 / 清单。没有值的属性不出现。旧夹具没有
   */
  attrs?: Record<string, string[]>;
  /**
   * 今天让它变成 ✓ 的那条完成事件（同题多条取最后一条）。撤销入口要它。
   * null = 没有可撤的事件（没完成，或者只是计划里标了 done）。
   */
  eventId: string | null;
}

export interface Progress {
  /** 今天去重完成题数。可以大于 cap —— §7.1 不允许截断 */
  completed: number;
  /** 今天到期且未完成 */
  due: number;
  cap: number;
}

export type QueueState =
  | { kind: "ready"; date: CivilDate; items: QueueItem[]; progress: Progress }
  /** 本地还没有今天的计划。§7：不拿旧计划改个日期冒充今天 */
  | { kind: "notPlanned" }
  /** 题库还没读到。「我还不知道」，不是「今天没事做」 */
  | { kind: "libraryEmpty" };

/**
 * 新题的标题 / 链接 / 难度从哪来。
 *
 * 题库里**没有**这些：新题按定义就是「还没做过、还没入库」的题
 * （rebuild 正是靠「在不在题库」把做过的排除掉）。唯一的来源是题单文件
 * 本身 —— 用户自己写的那几列。所以它是 display-only：身份仍然只认题号
 * （§8.2 题号与行顺序是权威输入）。
 */
export interface NewProblemMeta {
  /** 题单里的题号（显示用） */
  problemId?: number;
  label?: string;
  slug?: string;
  difficulty?: string;
}

export interface QueueInput {
  plan: DailyPlan | null;
  library: readonly LibraryEntry[];
  /** 今天的完成事件（多给几天也没关系，这里会按 activityDay 过滤） */
  events: readonly CompletionEvent[];
  today: CivilDate;
  cap: number;
  /** cardId → 题单里写的那几列。没有就渲染成「只有题号的一行」 */
  newMeta: ReadonlyMap<CardId, NewProblemMeta>;
  /** 轮次方式没有「下次日期」和「逾期」：什么时候再来由轮次决定。缺省阶梯 */
  method?: "interval" | "round";
  /** cardId → 它在哪几份清单里（清单标题）。只为属性显示位 */
  listsOf?: ReadonlyMap<CardId, string[]>;
  /** journey.json 的来源改名（spec §5）。只为属性显示位「来源」 */
  platformNames?: PlatformNames;
}

/** 属性显示位的选项，和设置里属性卡同一份、同一顺序（稿子 #today-attrs） */
export const ATTR_SLOTS = ["来源", "公司", "题型", "难度", "清单"] as const;

/** 属性显示位的值。只取手上已有的数据，空的不放 */
export function attrsOf(
  e: Pick<LibraryEntry, "kind" | "source" | "lc" | "attrs"> | null,
  lists: readonly string[] | undefined,
  isLc: boolean,
  names?: PlatformNames,
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const platform = e ? platformOf(e) : isLc ? "leetcode" : null;
  // 网页卡显示域名（稿子 zhihu.com），所以带上它的地址
  if (platform) out["来源"] = [platformLabel(platform, { url: e?.source?.url, names })];
  const companies = e?.attrs[COMPANY_ATTR] ?? [];
  if (companies.length > 0) out["公司"] = companies;
  const techniques = e?.attrs[TECHNIQUE_ATTR] ?? [];
  if (techniques.length > 0) out["题型"] = techniques;
  for (const [k, vs] of Object.entries(e ? userAttrs(e) : {})) if (vs.length > 0) out[k] = vs;
  if (lists && lists.length > 0) out["清单"] = [...lists];
  return out;
}

/**
 * 行标题。LeetCode 卡带题号；题单里的新题可能只写了题号（没标题）—— 那就只显题号，
 * 「1929. 」后面拖一个点更难看。什么都没有显 cardId，不留空行。
 */
function rowLabel(problemId: number | null, title: string, cardId: CardId): string {
  if (problemId === null) return title || cardId;
  return title ? `${problemId}. ${title}` : String(problemId);
}

/** 组内序号。四组的顺序是硬的：! · + ✓（新题在已完成之前）。 */
function group(i: QueueItem): number {
  if (i.done) return 3;
  if (i.kind === "new") return 2;
  return i.overdueDays !== null && i.overdueDays > 0 ? 0 : 1;
}

export function queueView(input: QueueInput): QueueState {
  if (input.library.length === 0) return { kind: "libraryEmpty" };
  // 日期不对的计划不是今天的计划，一项都不能借用。
  if (!input.plan || input.plan.date !== input.today) return { kind: "notPlanned" };

  const byId = new Map(input.library.map((e) => [e.cardId, e]));
  const todayEvents = input.events.filter((e) => e.activityDay === input.today);
  const completed = new Set(todayEvents.map((e) => e.cardId));
  const lastEvent = new Map<CardId, CompletionEvent>();
  for (const e of todayEvents) {
    const prev = lastEvent.get(e.cardId);
    if (!prev || e.occurredAt >= prev.occurredAt) lastEvent.set(e.cardId, e);
  }
  const eventIdOf = (cardId: CardId, isDone: boolean): string | null =>
    isDone ? (lastEvent.get(cardId)?.eventId ?? null) : null;

  const items: QueueItem[] = [];
  const placed = new Set<CardId>();
  // 计划里的位置。同组内按它排 —— 那是调度器挑出来的顺序（§7.4：待开始池按最近
  // 实际 AC 时间降序），不是任意的。按题号重排会把这条信息扔掉，而今天的真实数据
  // 恰好全来自待开始池、dueAt 都是 null，那样排序就完全退化成题号大小。
  const planIndex = new Map<CardId, number>();

  const push = (cardId: CardId, kind: "review" | "new", inPlan: boolean, isDone: boolean) => {
    if (placed.has(cardId)) return;
    const entry = byId.get(cardId);

    // 新题不在题库里，这是它的定义，不是数据缺失 —— 所以不能套用下面那条
    // 「题库里没有就不渲染」。它的标题/链接/难度来自题单（display-only）。
    if (!entry) {
      if (kind !== "new") return; // 复习项没有题库记录才是真的坏数据
      const meta = input.newMeta.get(cardId) ?? {};
      placed.add(cardId);
      items.push({
        cardId,
        problemId: meta.problemId ?? null,
        slug: meta.slug ?? "",
        title: meta.label ?? "",
        label: rowLabel(meta.problemId ?? null, meta.label ?? "", cardId),
        platform: "leetcode",
        difficulty: meta.difficulty ?? null,
        kind,
        done: isDone,
        // 还没做过的题没有「下次」，也不可能逾期（§7.4）
        nextDueAt: null,
        overdueDays: null,
        inPlan,
        eventId: eventIdOf(cardId, isDone),
        attrs: attrsOf(null, input.listsOf?.get(cardId), meta.problemId !== undefined, input.platformNames),
      });
      return;
    }

    placed.add(cardId);
    // 轮次方式下阶梯日期照样在走（切回去用），不拿它算逾期；
    // 但做完的行照样写「下次 …」，和「笔记」页的药丸是同一个日期（2026-12-02 用户定）
    const ladderDue = entry.schedule.dueAt;
    const dueAt = input.method === "round" ? null : ladderDue;
    // 卡片里缺的（老数据：难度 null、标题是 slug）用本机那份 LeetCode 清单补上，只补显示，零请求
    const title = entry.title && entry.title !== (entry.lc?.slug ?? "") ? entry.title : (input.newMeta.get(cardId)?.label ?? entry.title);
    const problemId = entry.lc?.problemId ?? null;
    items.push({
      cardId,
      problemId,
      slug: entry.lc?.slug ?? "",
      url: entry.source?.url ?? null,
      title,
      label: rowLabel(problemId, title, cardId),
      platform: platformOf(entry),
      difficulty: difficultyOf(entry) ?? input.newMeta.get(cardId)?.difficulty ?? null,
      kind,
      done: isDone,
      nextDueAt: isDone ? ladderDue : null,
      // 待开始池没有 dueAt —— 它今天被排进来，但它不逾期（§7.4）
      overdueDays: dueAt === null ? null : Math.max(0, daysBetween(dueAt, input.today)),
      inPlan,
      eventId: eventIdOf(cardId, isDone),
      attrs: attrsOf(entry, input.listsOf?.get(cardId), entry.lc !== undefined, input.platformNames),
    });
  };

  input.plan.items.forEach((i, idx) => {
    planIndex.set(i.cardId, idx);
    push(i.cardId, i.kind, true, i.status === "done" || completed.has(i.cardId));
  });
  // 自由完成不在计划里，没有位置可继承，排在计划项之后、彼此按题号升序。
  // 按完成时刻排会让队列在一天之内不断重排。
  for (const cardId of [...completed].sort((a, b) => a.localeCompare(b))) {
    push(cardId, "review", false, true);
  }

  // 人手排过（拖拽 / 加入今天）：只保留「已完成在最后」，其余按计划顺序 —— 只管今天。
  const manual = input.plan?.manualOrder === true;
  const ordered = [...items].sort(
    (a, b) =>
      (manual ? Number(a.done) - Number(b.done) : group(a) - group(b)) ||
      // 逾期天数压过计划顺序：逾期最久的必须在最前（§7.4）—— 人手排过就听人的
      (manual ? 0 : (b.overdueDays ?? 0) - (a.overdueDays ?? 0)) ||
      (planIndex.get(a.cardId) ?? Infinity) - (planIndex.get(b.cardId) ?? Infinity) ||
      a.cardId.localeCompare(b.cardId),
  );

  return {
    kind: "ready",
    date: input.today,
    items: ordered,
    progress: {
      completed: completed.size,
      due: ordered.filter((i) => !i.done && i.kind === "review").length,
      cap: input.cap,
    },
  };
}
