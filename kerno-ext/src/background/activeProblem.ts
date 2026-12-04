import type { CardId, Tab } from "../domain/types.js";

// 认 LeetCode 题目页（slugFromUrl）、从 slug 认题号（resolveProblem）搬到了 platforms/leetcode/（tab.ts、cardId.ts）
// （spec 2026-12-03-kerno-adapters-pipeline §8）；这里只留选 tab / 显示哪道题这些通用的。

/**
 * 面板该显示哪个 tab。优先级：手动选择 > 自动切换 > 默认今天。
 *
 * 设计稿说「面板自己会变，tab 只是手动兜底」，所以打开题目页会切到「本题」；
 * 但用户点过的那一下必须算数 —— 点了「设置」就是想待在设置里，
 * 哪怕人还停在题目页上。
 */
/**
 * 手动选过的 tab，**连同它是在哪张卡上选的**。
 *
 * cardId 为 null = 当时不在卡上（子项目 3 之前存的是 LeetCode slug，见 normalizeManual）。
 */
export interface ManualTab {
  tab: Tab;
  cardId: string | null;
}

/**
 * 把存下来的手动选择收口成现在的形状。
 *
 * 2026-12-01 之前 `manualTab` 存的是一个裸字符串（`"settings"`）。不收口的话：
 * `lastManual.tab` 是 `undefined`，而 `lastManual` 本身是真值 —— 于是在题目页上
 * `lastManual.slug === current.slug` 永远为假、永远返回 "problem"（**切不走**），
 * 离开题目页时又会把 `undefined` 当成 tab 返回。真机上报出来的就是这个：
 * 「在 LC 页面切不走，手动点过一次之后就好了」—— 点一次把它改写成了新形状。
 *
 * 旧值当成「不在题目页时做的选择」（slug 为 null），这是它当时的语义。
 */
export function normalizeManual(stored: unknown): ManualTab | null {
  if (typeof stored === "string") return { tab: stored as Tab, cardId: null };
  if (stored && typeof stored === "object" && "tab" in stored) {
    const o = stored as { tab: Tab; cardId?: unknown };
    // 2026-12-03 之前的 {tab, slug}：slug 换不出 cardId（要题库），当成「不在卡上做的选择」。
    // 只差一次：升级后头一回回到那道题上，自动切回「本题」，而不是留在当时手点的那个 tab
    return { tab: o.tab, cardId: typeof o.cardId === "string" ? o.cardId : null };
  }
  return null;
}

/**
 * 现在该显示哪个 tab。
 *
 * 三 tab 那份 spec 写的是「打开题目页自动切『本题』；**关掉**回到上次 tab」——
 * 也就是说手动选择是「不在题目页时的兜底」，不是永久覆盖。
 *
 * 原先第一行就是 `if (lastManual !== null) return lastManual`，于是手动点过任何
 * 一个 tab 之后，打开任何题目页都不再自动切过去 —— 真机上报出来的，而那时
 * 那句自动切换的代码永远执行不到。
 *
 * 现在按**上下文**判：手动选择只在它被做出的那个上下文里有效。在这道题上点了
 * 「设置」就留在设置；换一道题（或者从别处进到题目页）是新上下文，自动切回本题。
 */
export function tabFor(
  /** cardId：当前标签页上「本题」那一屏要显示的卡；hasLast：有没有上次看过的 */
  current: { cardId: string | null; hasLast: boolean },
  lastManual: ManualTab | null,
  editing: { cardId: string } | null,
): Tab {
  // **「我点了编辑」排在最前面。** 它压过自动切换，也压过「不在题目页时的
  // lastManual」—— 那正是真机上坏掉的那个流程：在 GitHub 上改完切回侧栏，
  // currentProblem() 是 null，于是 tabFor 回了「今天」或「设置」，
  // 编辑框和题解卡一起不出现。
  //
  // 这里敢排最前面，靠的是 router 那一条：**setTab 到非 problem 时把 editing
  // 置 null**。于是 editing 和 manualTab 不会同时非空地矛盾，
  // 不需要给两份状态比时间戳。
  if (editing) return "problem";

  // 在题目页：只有「在同一道题上做出的选择」才压得过自动切换
  if (current.cardId !== null) {
    if (lastManual && lastManual.cardId === current.cardId) return lastManual.tab;
    return "problem";
  }
  // 不在题目页：**不主动切走**。
  //
  // 原来这里回「今天」，实际用起来是：在本题读题解 → 切到另一个标签页查点东西 →
  // 面板跳回今天 → 回来还得再点一次。自动切换只负责「进」，不负责「出」：
  // 只要我们还记得最后看过哪道题，就留在本题（它的题解也还显示着，见 state.ts）。
  if (lastManual) return lastManual.tab;
  return current.hasLast ? "problem" : "today";
}

/**
 * 面板上「本题」那一屏显示的是哪张卡（kv `lastProblem` 存的就是它）。
 *
 * 子项目 3 换了形（spec 2026-12-03-kerno-generic-ui §3.1）：按 cardId，不再是 {problemId, slug, title}。
 * 旧行由 readShown 照读。
 */
export interface ShownCard {
  /** 2026-12-03 之前存下的 lastProblem 没有它（cardIds.shownCardId 现算） */
  cardId?: CardId;
  platform: string;
  title: string;
  url: string;
  /** LeetCode 卡才有：分享卡的文件名、旧行现算 cardId 用 */
  lc?: { problemId: number; slug: string };
}

const PROBLEM_URL = (slug: string): string => `https://leetcode.com/problems/${slug}/`;

/** 读 kv 里的 `lastProblem`：新形状原样；旧的 {cardId?, problemId, slug, title} 换成 LeetCode 卡；认不出来 → null */
export function readShown(stored: unknown): ShownCard | null {
  if (!stored || typeof stored !== "object") return null;
  const o = stored as Record<string, unknown>;
  if (typeof o.platform === "string" && typeof o.url === "string" && typeof o.title === "string") return o as unknown as ShownCard;
  if (typeof o.problemId === "number" && typeof o.slug === "string") {
    return {
      ...(typeof o.cardId === "string" ? { cardId: o.cardId } : {}),
      platform: "leetcode",
      title: typeof o.title === "string" ? o.title : o.slug,
      url: PROBLEM_URL(o.slug),
      lc: { problemId: o.problemId, slug: o.slug },
    };
  }
  return null;
}

/**
 * 当前卡进不进「笔记」那一屏：有 cardId 的都进（spec 2026-12-03-kerno-generic-ui §3.2）——
 * LeetCode 题、本机已有卡的网页。还没卡的网页（cardId null）不进：那一屏画「这页还没有笔记」（见 lastUnlessNewPage）。
 */
export function asShown(card: { cardId: CardId | null; platform: string; title: string; url: string; lc?: ShownCard["lc"] } | null): ShownCard | null {
  if (!card || card.cardId === null) return null;
  return { cardId: card.cardId, platform: card.platform, title: card.title, url: card.url, ...(card.lc ? { lc: card.lc } : {}) };
}

/**
 * 「上次看过的那张」还退不退回去。在还没卡的网页上不退：任意网页上笔记页就是这一页的卡
 * （spec §3.2「网页、还没卡」→「这页还没有笔记」+「写一条」），退回上一张就看不见「写一条」了。
 * 别的地方（chrome://、LeetCode 非题目页）照旧退回 —— 那里没有这一页的卡可写。
 * 钉住的卡（shownProblem 的 pinned）不受这条影响：它只在钉它的那一页上有效。
 *
 * **编辑着（editing 有值）就照旧退回**（fix round 1，controller 定）：编辑到一半切去别的网页查资料，
 * 编辑器不收起 —— 草稿虽然在，光标、撤销栈、输入法组合都只活在那个 DOM 里（2C-1「切去查资料时本题继续显示」）。
 * 只读的那一屏照旧给「写一条」。
 */
export function lastUnlessNewPage(
  card: { cardId: CardId | null; platform: string } | null,
  last: ShownCard | null,
  editing: { cardId: string } | null = null,
): ShownCard | null {
  if (editing) return last;
  return card && card.platform === "web" && card.cardId === null ? null : last;
}

/** 还没卡的网页（「写一条」那一屏）：面板指纹要带上它的地址 —— 从一个没卡的网页换到另一个，画的东西变了 */
export function newPageKey(card: { cardId: CardId | null; platform: string; url: string } | null): string | null {
  return card && card.platform === "web" && card.cardId === null ? `new:${card.url}` : null;
}

/**
 * 面板显示哪道题。**渲染和刷新必须问同一个函数。**
 *
 * 当前标签页在题目页上就是那道题；不在就退回上次看过的那道 ——
 * 「切到别的标签页时『本题』继续显示它，你可能正要去查点东西」（2C-1 定的）。
 *
 * 为什么要抽出来：真机上报过一个 bug —— 人在 GitHub 网页上改了 `card.md`，
 * 面板显示的还是第 33 题（靠 `lastProblem` 记着），但心跳里只给「当前标签页
 * 那道题」刷题解，而当前标签页是 GitHub，于是整段跳过，**永远不刷**。
 * 渲染那边写的是 `problem ?? last`，刷新那边只写了 `problem` —— 两处各算各的，
 * 迟早对不上。现在只有一处。
 */
export function shownProblem(current: ShownCard | null, last: ShownCard | null, pinned: ShownCard | null = null): ShownCard | null {
  // 钉住的（今天列表点了笔记行 / 刚建的卡，background/cards.ts showCard）排最前：它只在钉它的那个页面上有效，
  // 离开就作废（cards.pinnedCard），所以压过当前标签页不会把人困住
  return pinned ?? current ?? last ?? null;
}

/**
 * 「面板该显示什么」的指纹：显示哪张卡 + 哪个 tab。
 *
 * 切标签页是最频繁的动作，而其中绝大多数**不改变面板该画的东西** ——
 * 推一声就是一次全量状态。拿这个 key 和上一次比，一样就不推（index.ts）。
 *
 * 按 cardId：LeetCode 题 slug 改名时卡片文件夹不变（lcCardIdOf），面板画的也不变。
 */
export function shownKey(cardId: string | null, tab: Tab): string {
  return `${cardId ?? "none"}|${tab}`;
}
