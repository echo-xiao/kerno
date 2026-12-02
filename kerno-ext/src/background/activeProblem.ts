import type { Tab } from "../panel/view.js";

/**
 * 当前标签页是不是一道 LeetCode 题目页。
 * 只认 leetcode.com 的 /problems/<slug>；提交列表、题单页都不算。
 */
export function slugFromUrl(url: string | undefined): string | null {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.hostname !== "leetcode.com") return null;
  const parts = parsed.pathname.split("/").filter(Boolean);
  if (parts[0] !== "problems" || !parts[1]) return null;
  return parts[1];
}

/**
 * 面板该显示哪个 tab。优先级：手动选择 > 自动切换 > 默认今天。
 *
 * 设计稿说「面板自己会变，tab 只是手动兜底」，所以打开题目页会切到「本题」；
 * 但用户点过的那一下必须算数 —— 点了「设置」就是想待在设置里，
 * 哪怕人还停在题目页上。
 */
/**
 * 手动选过的 tab，**连同它是在哪道题上选的**。
 *
 * slug 为 null = 当时不在题目页上。
 */
export interface ManualTab {
  tab: Tab;
  slug: string | null;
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
  if (typeof stored === "string") return { tab: stored as Tab, slug: null };
  if (stored && typeof stored === "object" && "tab" in stored) return stored as ManualTab;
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
  current: { slug: string | null; lastSlug: string | null },
  lastManual: ManualTab | null,
  editing: { problemId: number } | null,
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
  if (current.slug !== null) {
    if (lastManual && lastManual.slug === current.slug) return lastManual.tab;
    return "problem";
  }
  // 不在题目页：**不主动切走**。
  //
  // 原来这里回「今天」，实际用起来是：在本题读题解 → 切到另一个标签页查点东西 →
  // 面板跳回今天 → 回来还得再点一次。自动切换只负责「进」，不负责「出」：
  // 只要我们还记得最后看过哪道题，就留在本题（它的题解也还显示着，见 state.ts）。
  if (lastManual) return lastManual.tab;
  return current.lastSlug !== null ? "problem" : "today";
}

/**
 * 从 slug 认出这是哪道题。
 *
 * **先问题库索引，再退回 slugMap。** 顺序反了就是真机上那个现象：打开 33 显示
 * 「还没写题解」，而仓库里那份 review.md 有 2103 字节 —— 因为 slugMap 是**采集**
 * 建的，只有被采到过提交的题才在里面；取不到时题号是 0，于是去读
 * `problems/0000-…/review.md`，树里当然没有。而题库索引里 414 道全都有。
 *
 * 两边都没有时题号给 0：它既没入库也没被采到过（比如一道全新的题）。
 * 标题优先用题库里的 —— 那是 meta.json 里的中文名，比从页面标题切出来的准。
 */
export function resolveProblem(
  slug: string,
  library: ReadonlyArray<{ problemId: number; slug: string; title: string }>,
  slugMap: Record<string, number>,
  pageTitle?: string,
): { problemId: number; slug: string; title: string } {
  const entry = library.find((e) => e.slug === slug);
  if (entry) return { problemId: entry.problemId, slug, title: entry.title };
  return { problemId: slugMap[slug] ?? 0, slug, title: pageTitle ?? slug };
}

/** 面板上「本题」那一屏显示的是哪道题 */
export interface ShownProblem {
  problemId: number;
  slug: string;
  title: string;
}

/**
 * 面板显示哪道题。**渲染和刷新必须问同一个函数。**
 *
 * 当前标签页在题目页上就是那道题；不在就退回上次看过的那道 ——
 * 「切到别的标签页时『本题』继续显示它，你可能正要去查点东西」（2C-1 定的）。
 *
 * 为什么要抽出来：真机上报过一个 bug —— 人在 GitHub 网页上改了 `review.md`，
 * 面板显示的还是第 33 题（靠 `lastProblem` 记着），但心跳里只给「当前标签页
 * 那道题」刷题解，而当前标签页是 GitHub，于是整段跳过，**永远不刷**。
 * 渲染那边写的是 `problem ?? last`，刷新那边只写了 `problem` —— 两处各算各的，
 * 迟早对不上。现在只有一处。
 */
export function shownProblem(
  current: ShownProblem | null,
  last: ShownProblem | null,
): ShownProblem | null {
  return current ?? last ?? null;
}

/**
 * 「面板该显示什么」的指纹：显示哪道题 + 哪个 tab。
 *
 * 切标签页是最频繁的动作，而其中绝大多数**不改变面板该画的东西** ——
 * 推一声就是一次全量状态。拿这个 key 和上一次比，一样就不推（index.ts）。
 *
 * 只收 problemId 不收 slug：slug 变而题号没变（改名）不影响面板画什么。
 */
export function shownKey(shown: Pick<ShownProblem, "problemId" | "slug"> | null, tab: Tab): string {
  return `${shown?.problemId ?? "none"}|${tab}`;
}
