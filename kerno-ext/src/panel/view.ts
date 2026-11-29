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

export interface SettingsView {
  first: "connection" | "rules";
  method: {
    options: Array<{ value: "interval" | "round"; label: string; disabled: boolean }>;
    current: "interval" | "round";
    note: string;
  };
  intervals: number[];
  dailyCap: number;
  timezone: string;
  repo: string | null;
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

function settingsFor(state: PanelState): SettingsView {
  return {
    // 没连上的时候，规则改了也没地方存 —— 先让人连上。
    first: state.connection.kind === "connected" ? "rules" : "connection",
    method: {
      options: [
        { value: "interval", label: "阶梯复习", disabled: false },
        // 轮次是规格 §5.2 的一等公民，藏起来会让设置页看起来只有一半；
        // 但它要等今日队列，所以画出来并禁用。
        { value: "round", label: "轮次复习", disabled: true },
      ],
      current: state.policy.method,
      note: "轮次复习要等今日队列做出来",
    },
    intervals: state.policy.intervals,
    dailyCap: state.policy.dailyCap,
    timezone: state.policy.timezone,
    repo:
      state.connection.kind === "connected"
        ? `${state.connection.owner} / ${state.connection.repo}`
        : null,
    connectionNote: connectionNote(state.connection),
    appearance: state.appearance,
  };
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
