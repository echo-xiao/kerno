import type { CivilDate, UnixSeconds } from "../domain/types.js";
import type { CaptureStatus, ConnectionStatus, SyncStatus } from "../background/uiState.js";

export type Tab = "today" | "problem" | "settings";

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
  meta: string;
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
      value: string; options: string[]; action: string }
  | { kind: "pills"; title: string; disabled: boolean; note: string | null; values: number[] }
  | { kind: "tags"; title: string; disabled: boolean; note: string | null; tags: string[]; label: string }
  | { kind: "link"; title: string; disabled: boolean; note: string | null; label: string; action: string }
  | { kind: "text"; title: string; disabled: boolean; note: string | null;
      value: string; dot: "ok" | "bad" | null };

export interface SettingsView {
  first: "connection" | "rules";
  cards: Array<{ rows: SettingRow[] }>;
  /** 稿子底部那条绿 bar。队列没做出来之前不报「匹配 N 题」那种假数字。 */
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

function rowsFor(state: PanelState): RowView[] {
  const source =
    state.tab === "problem" && state.currentProblem
      ? state.todayAc.filter((a) => a.problemId === state.currentProblem!.problemId)
      : state.todayAc;

  // 顺序固定：未完成在前，已完成沉底（设计稿 01 屏）。
  const ordered = [...source].sort((a, b) => Number(a.completed) - Number(b.completed));

  return ordered.map((a, i) => {
    const bits = [a.difficulty ?? "未知"];
    // 没有日期就不写日期 —— 只归档没产生完成的题，没有「下次」可言。
    if (a.completed && a.dueAt) bits.push(`下次 ${a.dueAt.slice(5)}`);
    return {
      id: String(a.problemId),
      flag: a.completed ? "✓" : "·",
      cls: a.completed ? "done" : "",
      title: `${a.problemId}. ${a.title}`,
      meta: bits.join(" · "),
      href: PROBLEM_URL(a.slug),
      // 斑马纹在排序之后按下标打，跨「未完成 / 已完成」连续计数。
      alt: i % 2 === 1,
    };
  });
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
  return "今天的复习队列还没做出来（要等计划与每日额度那一片）。这里先显示今天采到的 AC。";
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

  return notes;
}

const NEEDS_QUEUE = "要等今日队列那一片做出来";
const NEEDS_SCOPE = "复习范围要等队列能用了才有意义";

function settingsFor(state: PanelState): SettingsView {
  const connected = state.connection.kind === "connected";

  // 稿子里 03 屏是四张卡十六行。做不了的行照样画，但禁用并写明原因 ——
  // 藏起来会让设置页看着只有一半，留着能点又点不动则更糟。
  const rules: SettingRow[] = [
    { kind: "seg", title: "练习内容", disabled: true, note: NEEDS_QUEUE, current: "review",
      action: "setPracticeMode",
      options: [
        { value: "review", label: "复习", disabled: true },
        { value: "new", label: "新题", disabled: true },
        { value: "learn", label: "复习+新题", disabled: true },
      ] },
    { kind: "num", title: "每天新题", disabled: true, note: NEEDS_QUEUE, value: 0, unit: "道",
      action: "setNewGoal" },
    { kind: "select", title: "主线题单", disabled: true, note: "题单要等仓库里的 lists/ 有内容",
      value: "还没有题单", options: [], action: "setMainList" },
    { kind: "seg", title: "复习方式", disabled: false, note: `轮次复习${NEEDS_QUEUE}`,
      current: state.policy.method, action: "setMethod",
      options: [
        { value: "interval", label: "阶梯复习", disabled: false },
        { value: "round", label: "轮次复习", disabled: true },
      ] },
    { kind: "num", title: "每日复习上限", disabled: false, note: null,
      value: state.policy.dailyCap, unit: "道", action: "setDailyCap" },
    { kind: "pills", title: "间隔阶梯", disabled: false, note: null, values: state.policy.intervals },
    { kind: "text", title: "轮次进度", disabled: true, note: `轮次${NEEDS_QUEUE}`, value: "—", dot: null },
  ];

  const scope: SettingRow[] = [
    { kind: "tags", title: "公司", disabled: true, note: NEEDS_SCOPE, tags: [], label: "选择 ›" },
    { kind: "tags", title: "标签", disabled: true, note: NEEDS_SCOPE, tags: [], label: "选择 ›" },
    { kind: "tags", title: "题单", disabled: true, note: NEEDS_SCOPE, tags: [], label: "选择 ›" },
    { kind: "select", title: "时间", disabled: true, note: NEEDS_SCOPE, value: "不限", options: [], action: "setScopeTime" },
    { kind: "link", title: "重置筛选", disabled: true, note: NEEDS_SCOPE, label: "清空", action: "clearScope" },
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
    // 稿子这里是「匹配 3 题 · 今天到期 2 题」。那两个数要队列才算得出来，
    // 现在报出来就是编的 —— 所以说实话。
    summary: `今日队列还没做出来（${NEEDS_QUEUE}）`,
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
