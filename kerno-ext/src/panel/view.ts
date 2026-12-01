import type { CivilDate, UnixSeconds } from "../domain/types.js";
import type { CaptureStatus, ConnectionStatus, SyncStatus } from "../background/uiState.js";
import type { QueueItem, QueueState } from "../practice/queueView.js";
import type { ScopeTime } from "../practice/candidates.js";
import type { PracticeMode } from "../practice/planToday.js";

export type Tab = "today" | "problem" | "settings";

export interface ScopeOptionGroup<T> {
  values: T[];
  /** 每个值选下去会筛出多少题。键是值本身（题单是 listId） */
  counts: Record<string, number>;
  /**
   * 非空 = 这一维为什么没得选（「需要会员」/「仓库里还没有题单」）。
   *
   * 面板**不自己编这句话**，也不自己判断空数组的含义：「筛了没匹配」和
   * 「这一维根本没数据」在界面上长得一样，区别只能由后台说出来。
   */
  reason: string | null;
}

export interface ScopeListRef {
  listId: string;
  title: string;
}

/** 复习范围的界面视图。后台一次给全（数据流 §5.1）。 */
export interface ScopeView {
  companies: string[];
  techniques: string[];
  /** 已选题单。显示 title，选中值仍以 listId 为准 */
  lists: ScopeListRef[];
  time: ScopeTime;
  /** 「匹配 N 题」= 范围内的全部入库题数 */
  matched: number;
  options: {
    companies: ScopeOptionGroup<string>;
    techniques: ScopeOptionGroup<string>;
    lists: ScopeOptionGroup<ScopeListRef>;
  };
  mainListId: string | null;
  /** 题单解析错误，每份一条。界面要显示（§8.2「保留上次有效版本并显示错误」） */
  listErrors: Array<{ listId: string; text: string }>;
}

/** 后台一次给全。面板不拼装业务含义，只渲染（数据流 §5.1）。 */
export interface PanelState {
  tab: Tab;
  currentProblem: { problemId: number; slug: string; title: string } | null;
  connection: ConnectionStatus;
  sync: SyncStatus;
  capture: CaptureStatus;
  policy: {
    method: "interval" | "round";
    intervals: number[];
    dailyCap: number;
    timezone: string;
    policyVersion: string;
  };
  appearance: "system" | "light" | "dark";
  /** 练习内容（§5.1）。没有主线题单时只能是 review */
  practiceMode: PracticeMode;
  /** 每天新题目标。没有主线题单时是 0 */
  newGoal: number;
  /** 复习范围。后台算好「匹配 N 题」和各维候选，面板不自己数 */
  scope: ScopeView;
  /** 今天的队列。后台算好，面板不推断（数据流 §4.3） */
  queue: QueueState;
  todayAc: Array<{
    problemId: number;
    slug: string;
    title: string;
    difficulty: string | null;
    completed: boolean;
    dueAt: CivilDate | null;
  }>;
}

export interface RowView {
  id: string;
  flag: "!" | "·" | "+" | "✓";
  cls: string;
  title: string;
  /** 稿子里是 <em class="difficulty easy">Easy</em>，所以这里是结构不是字串 */
  difficulty: { label: string; cls: string } | null;
  /** 「3 天」/「下次 12-02」；今天到期的行没有它 */
  due: string | null;
  href: string;
  alt: boolean;
}

export interface NoteView {
  text: string;
  bad: boolean;
  action: { label: string; type: string } | null;
}

/** 设置页的一行。每行一种控件；做不了的行必须带 note 说明原因。 */
export type SettingRow =
  | { kind: "seg"; title: string; disabled: boolean; note: string | null;
      options: Array<{ value: string; label: string; disabled: boolean }>; current: string; action: string }
  | { kind: "num"; title: string; disabled: boolean; note: string | null;
      value: number; unit: string; action: string }
  | { kind: "select"; title: string; disabled: boolean; note: string | null;
      /** 当前值。**必须**是 options 里某一项的 value —— 否则 <select> 渲染成空白 */
      value: string;
      /** 「显示什么」和「送什么」分开：题单显示标题、送 listId（§8.2 按路径识别） */
      options: Array<{ value: string; label: string }>; action: string }
  | { kind: "pills"; title: string; disabled: boolean; note: string | null;
      /** 这一档梯子上有哪些值 */
      values: number[];
      /** 其中哪几档属于当前规则。2A 写这个控件时它只是展示，所以全按下了 */
      current: number[] }
  | { kind: "tags"; title: string; disabled: boolean; note: string | null; tags: string[];
      label: string; action: string }
  | { kind: "link"; title: string; disabled: boolean; note: string | null; label: string; action: string }
  | { kind: "text"; title: string; disabled: boolean; note: string | null;
      value: string; dot: "ok" | "bad" | null };

export interface SettingsView {
  first: "connection" | "rules";
  cards: Array<{ rows: SettingRow[] }>;
  /** picker 要用它：候选项、计数、已选。原样带过来，面板不加工 */
  scope: ScopeView;
  /** 稿子底部那条绿 bar：「匹配 N 题 · 今天到期 K 题 · 已完成 M / 上限 L」 */
  summary: string;
  connectionNote: string | null;
  appearance: PanelState["appearance"];
}

export interface PanelView {
  tab: Tab;
  rows: RowView[];
  empty: string | null;
  notes: NoteView[];
  settings: SettingsView | null;
}

const PROBLEM_URL = (slug: string): string => `https://leetcode.com/problems/${slug}/`;

/** 连接失败的三种形状，逐条说清楚 —— GitHub 自己分不出前两种。 */
function connectionNote(c: ConnectionStatus): string | null {
  if (c.kind !== "failed") return null;
  switch (c.problem) {
    case "repoUnreachable":
      return "找不到仓库：App 没装到这个仓库，或者仓库名不对（GitHub 对两种都回 404）";
    case "emptyRepo":
      return "仓库是空的：一个 commit 都没有的仓库没有 HEAD，先在 GitHub 上建个 README";
    case "signedCommitsRequired":
      return "分支开了强制签名，而扩展写出的 commit 未签名，推不上去";
  }
}

/** 稿子里的三档写法：Easy / Med. / Hard。未知就写未知，不编一个 Medium。 */
const DIFFICULTY: Record<string, { label: string; cls: string }> = {
  Easy: { label: "Easy", cls: "easy" },
  Medium: { label: "Med.", cls: "medium" },
  Hard: { label: "Hard", cls: "hard" },
};

function difficultyOf(d: string | null): { label: string; cls: string } {
  return (d === null ? undefined : DIFFICULTY[d]) ?? { label: "未知", cls: "unknown" };
}

function queueRows(items: readonly QueueItem[]): RowView[] {
  return items.map((i, idx) => {
    const flag: RowView["flag"] = i.done
      ? "✓"
      : i.kind === "new"
        ? "+"
        : i.overdueDays !== null && i.overdueDays > 0
          ? "!"
          : "·";
    const cls = i.done ? "done" : i.kind === "new" ? "fresh" : flag === "!" ? "late" : "";
    return {
      id: String(i.problemId),
      flag,
      cls,
      title: `${i.problemId}. ${i.title}`,
      difficulty: difficultyOf(i.difficulty),
      // 到期当天不写日期 —— 「今天」已经由旗标说了，再写一遍是噪音。
      due:
        i.done && i.nextDueAt
          ? `下次 ${i.nextDueAt.slice(5)}`
          : flag === "!"
            ? `${i.overdueDays} 天`
            : null,
      href: PROBLEM_URL(i.slug),
      // 斑马纹按最终顺序连续打，跨组不重新计数。
      alt: idx % 2 === 1,
    };
  });
}

function rowsFor(state: PanelState): RowView[] {
  // 「今天」是队列；「本题」是这道题今天的提交记录。两件事，两个来源。
  if (state.tab === "today") {
    return state.queue.kind === "ready" ? queueRows(state.queue.items) : [];
  }

  const source = state.currentProblem
    ? state.todayAc.filter((a) => a.problemId === state.currentProblem!.problemId)
    : state.todayAc;
  // 顺序固定：未完成在前，已完成沉底（设计稿 01 屏）。
  const ordered = [...source].sort((a, b) => Number(a.completed) - Number(b.completed));

  return ordered.map((a, i) => ({
    id: String(a.problemId),
    flag: a.completed ? ("✓" as const) : ("·" as const),
    cls: a.completed ? "done" : "",
    title: `${a.problemId}. ${a.title}`,
    difficulty: difficultyOf(a.difficulty),
    // 没有日期就不写日期 —— 只归档没产生完成的题，没有「下次」可言。
    due: a.completed && a.dueAt ? `下次 ${a.dueAt.slice(5)}` : null,
    href: PROBLEM_URL(a.slug),
    alt: i % 2 === 1,
  }));
}

/** 空态有优先级：最靠前的是「你还没接上」，最靠后的才是「今天还没动」。 */
function emptyFor(state: PanelState, rowCount: number): string | null {
  if (rowCount > 0) return null;

  if (state.connection.kind !== "connected") {
    return "还没连上数据仓库 —— 去「设置」连一下，采到的记录才有地方去。";
  }
  if (state.capture.kind === "signedOut") {
    return "LeetCode 没有登录。在浏览器里登录之后，AC 会自动被记下来。";
  }
  if (state.capture.kind === "failure") {
    return "读 LeetCode 没成功。不是没做题，是没读到 —— 稍后自动重试。";
  }
  if (state.tab === "problem") {
    return state.currentProblem
      ? "这道题今天还没有提交记录。"
      : "打开一道 LeetCode 题目，这里会跟着切过去。";
  }
  switch (state.queue.kind) {
    case "libraryEmpty":
      // 「我还没读到题库」≠「今天没事做」。两种都显示空列表，但说的不是一件事。
      return "还在读仓库里的题库。读完之后今天的队列就会出现在这里。";
    case "notPlanned":
      // §7：不拿旧计划改个日期冒充今天。
      return "今日计划尚未同步。扩展还没为今天排出队列 —— 可以先去「设置」看调度规则。";
    case "ready":
      return "今天没有到期的题。想练就直接去 LeetCode，做了照样会被记下来。";
  }
}

function notesFor(state: PanelState): NoteView[] {
  const notes: NoteView[] = [];

  switch (state.sync.kind) {
    case "pending":
      // 本地落盘和进 GitHub 是两件事，合成一个「已保存」是在骗人（§1.2 链路 B）。
      notes.push({ text: `本地已保存 · ${state.sync.count} 条待同步`, bad: false, action: null });
      break;
    case "synced":
      notes.push({ text: "已同步到 GitHub · 刚刚", bad: false, action: null });
      break;
    case "failed":
      notes.push({
        text: `同步失败：${state.sync.reason}`,
        bad: true,
        action:
          state.sync.action === "reauth"
            ? { label: "重新授权", type: "startAuth" }
            : { label: "重试", type: "retry" },
      });
      break;
    case "never":
      break;
  }

  if (state.capture.kind === "incomplete") {
    notes.push({ text: `更早的历史未采集（${state.capture.reason}）`, bad: false, action: null });
  }

  // 题单读坏了要说出来（§8.2：保留上次有效版本**并显示错误**）。不标 bad ——
  // 题单还能用，只是有几行没读懂，这不是一个需要立刻处理的故障。
  for (const e of state.scope.listErrors) {
    notes.push({ text: e.text, bad: false, action: null });
  }

  return notes;
}

const NEEDS_ROUND = "轮次复习要等轮次那一片";

/** 稿子 `#scope-empty` 的原文。 */
const SCOPE_EMPTY = "试试减少条件，或清空后查看全部。";

const TIME_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "all", label: "不限" },
  { value: "30", label: "最近 30 天" },
  { value: "7", label: "最近 7 天" },
];

function timeLabel(time: ScopeTime): string {
  return time.kind === "all" ? "不限" : `最近 ${time.days} 天`;
}

/**
 * 稿子这里是「匹配 3 题 · 今天到期 2 题」。2B-2 时「匹配」还算不出来（范围没做），
 * 所以只印后半句；这一片范围做出来了，前半句补上。
 *
 * 匹配 0 题时只说空态：那种情况下「今天到期 0 题」是真的，但它解释不了原因 ——
 * 原因是范围太窄，而解法写在稿子那句话里。
 */
function summaryFor(queue: QueueState, scope: ScopeView): string {
  const matched = `匹配 ${scope.matched} 题`;
  if (queue.kind === "libraryEmpty") return "还在读仓库里的题库";
  if (scope.matched === 0) return `${matched} · ${SCOPE_EMPTY}`;
  switch (queue.kind) {
    case "ready":
      return `${matched} · 今天到期 ${queue.progress.due} 题 · 已完成 ${queue.progress.completed} / 上限 ${queue.progress.cap}`;
    case "notPlanned":
      return `${matched} · 今日计划尚未同步`;
  }
}

function settingsFor(state: PanelState): SettingsView {
  const connected = state.connection.kind === "connected";
  const sc = state.scope;

  // 解禁判据是**数据**，不是写死的常量：有题单才解开新题那三行，有公司数据才
  // 解开公司。2B-2 的 NEEDS_SCOPE（「要等范围筛选那一片」）从这一片起不存在了
  // —— 范围做完了，那句话从今天起是错的。
  const listsReason = sc.options.lists.reason;
  const hasLists = listsReason === null;
  const mainListTitle = sc.options.lists.values.find((l) => l.listId === sc.mainListId)?.title;

  // 稿子里 03 屏是四张卡十六行。做不了的行照样画，但禁用并写明原因 ——
  // 藏起来会让设置页看着只有一半，留着能点又点不动则更糟。
  const rules: SettingRow[] = [
    { kind: "seg", title: "练习内容", disabled: !hasLists, note: listsReason,
      current: state.practiceMode,
      action: "setPracticeMode",
      options: [
        // 「只复习」这一档本身不需要题单，但没有题单时整行都不可动 ——
        // 一行里两档能点一档不能点，比整行灰着更难理解。
        { value: "review", label: "复习", disabled: !hasLists },
        { value: "new", label: "新题", disabled: !hasLists },
        { value: "learn", label: "复习+新题", disabled: !hasLists },
      ] },
    { kind: "num", title: "每天新题", disabled: !hasLists, note: listsReason,
      value: state.newGoal, unit: "道", action: "setNewGoal" },
    { kind: "select", title: "主线题单", disabled: !hasLists, note: listsReason,
      // 没选主线 = 空串，不是一句文案：文案不是一个能被选中的值，
      // 而 <select> 的 value 落不到任何 option 上时会渲染成空白。
      value: sc.mainListId ?? "",
      options: [
        { value: "", label: "不选（今天不排新题）" },
        ...sc.options.lists.values.map((l) => ({ value: l.listId, label: l.title })),
      ],
      action: "setMainList" },
    { kind: "seg", title: "复习方式", disabled: false, note: NEEDS_ROUND,
      current: state.policy.method, action: "setMethod",
      options: [
        { value: "interval", label: "阶梯复习", disabled: false },
        { value: "round", label: "轮次复习", disabled: true },
      ] },
    { kind: "num", title: "每日复习上限", disabled: false, note: null,
      value: state.policy.dailyCap, unit: "道", action: "setDailyCap" },
    // values 和 current 现在是同一份（梯子就是当前规则）。类型把「有哪些档」
    // 和「选中哪几档」分开，是为了下一片做「点一下换一档」时不用再改形状。
    { kind: "pills", title: "间隔阶梯", disabled: false, note: null,
      values: state.policy.intervals, current: state.policy.intervals },
    { kind: "text", title: "轮次进度", disabled: true, note: NEEDS_ROUND, value: "—", dot: null },
  ];

  // 已选项**全部**渲染，一行放不下由 CSS 横向滚动，不折叠成 +N（§7：
  // 被折进计数里的恰好是「我这次筛了什么」）。
  const scope: SettingRow[] = [
    { kind: "tags", title: "公司", disabled: sc.options.companies.reason !== null,
      note: sc.options.companies.reason, tags: sc.companies, label: "选择 ›",
      action: "openPicker:companies" },
    { kind: "tags", title: "标签", disabled: sc.options.techniques.reason !== null,
      note: sc.options.techniques.reason, tags: sc.techniques, label: "选择 ›",
      action: "openPicker:techniques" },
    { kind: "tags", title: "题单", disabled: !hasLists, note: listsReason,
      tags: sc.lists.map((l) => l.title), label: "选择 ›", action: "openPicker:lists" },
    { kind: "select", title: "时间", disabled: false, note: null,
      value: sc.time.kind === "all" ? "all" : String(sc.time.days),
      options: TIME_OPTIONS, action: "setScopeTime" },
    { kind: "link", title: "重置筛选", disabled: false, note: null, label: "清空",
      action: "clearScope" },
  ];

  const prefs: SettingRow[] = [
    { kind: "seg", title: "语言", disabled: false, note: null, current: "system", action: "setLanguage",
      options: [
        { value: "system", label: "跟随系统", disabled: false },
        { value: "zh", label: "中文", disabled: false },
        { value: "en", label: "EN", disabled: false },
      ] },
    { kind: "seg", title: "外观", disabled: false, note: null, current: state.appearance, action: "setAppearance",
      options: [
        { value: "system", label: "跟随系统", disabled: false },
        { value: "light", label: "白天", disabled: false },
        { value: "dark", label: "黑夜", disabled: false },
      ] },
  ];

  const repo: SettingRow[] = [
    { kind: "text", title: "GitHub 仓库", disabled: false, note: null,
      value: connected && state.connection.kind === "connected"
        ? `${state.connection.owner} / ${state.connection.repo}`
        : "还没连上",
      dot: null },
    { kind: "text", title: "同步状态", disabled: false, note: null,
      value: syncLabel(state.sync), dot: state.sync.kind === "failed" ? "bad" : "ok" },
  ];

  return {
    first: connected ? "rules" : "connection",
    cards: [{ rows: rules }, { rows: scope }, { rows: prefs }, { rows: repo }],
    scope: sc,
    summary: summaryFor(state.queue, state.scope),
    connectionNote: connectionNote(state.connection),
    appearance: state.appearance,
  };
}

function syncLabel(sync: PanelState["sync"]): string {
  switch (sync.kind) {
    case "synced": return "已同步";
    case "pending": return `待同步 ${sync.count} 条`;
    case "failed": return sync.reason;
    case "never": return "还没同步过";
  }
}

export function viewFor(state: PanelState): PanelView {
  const rows = state.tab === "settings" ? [] : rowsFor(state);
  return {
    tab: state.tab,
    rows,
    empty: state.tab === "settings" ? null : emptyFor(state, rows.length),
    notes: notesFor(state),
    settings: state.tab === "settings" ? settingsFor(state) : null,
  };
}

export type { UnixSeconds };
