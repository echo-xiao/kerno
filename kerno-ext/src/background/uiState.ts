import type { OutboxEntry } from "../store/db.js";
import type { UnixSeconds } from "../domain/types.js";
import type { AuthError, AuthLost } from "./auth.js";
import type { ConnectProblem, RepoChoice } from "./repos.js";
import type { Overwrote } from "../sync/outbox.js";
import { t } from "../i18n/index.js";

export type SyncStatus =
  | { kind: "never" }
  | { kind: "synced"; at: UnixSeconds }
  | { kind: "pending"; count: number }
  /**
   * action idTaken：建卡撞号（outbox.ID_TAKEN_ERROR）。重试没有用（远端那张一直在），不给「重试」；
   * 出口是 resolveIdTaken（面板的「放弃这张 / 重新建一张」，Task 4 画）。cardId = 撞号的那张
   */
  | { kind: "failed"; reason: string; action: "retry" | "reauth" | "idTaken"; cardId?: string }
  /**
   * 写题解撞上「别人改过了」。
   *
   * 它**不是** failed —— failed 给的动作是「重试」，而这件事重试一百次结果一样：
   * 远端那一版还在那儿。它要人做一个决定（看远端的 / 用我的覆盖），
   * 所以单独一种，面板据此给出那两个动作。
   */
  | { kind: "overwroteRemote"; cardId: string };

/**
 * 连接状态。由后台算（数据流 §4.3：业务不在面板），面板只渲染。
 * 判定顺序见 state.ts 的 connectionOf（spec §三）。
 */
export type ConnectionStatus =
  /** never = 从来没授权过；expired / revoked = 授权丢了（refresh 过期 / 被撤销），仓库不变 */
  | { kind: "needsAuth"; reason: "never" | AuthLost }
  | {
      kind: "authorizing";
      userCode: string;
      verificationUri: string;
      expiresAt: UnixSeconds;
      /**
       * 面板按它起轮询的表。spec 的形状里没有这个字段 —— 但 slow_down 之后
       * 「面板下一轮按新的 interval 起表」要求面板知道它
       */
      interval: number;
      /** 上一次轮询的结果是错误时说一句（码过期、你点了拒绝、别的） */
      error: AuthError | null;
    }
  /**
   * repos: null = 还在列 / 列失败（listError 说是哪个）。
   * watching = 正在等「新建私有仓库」的那个出现（每 5 秒列一次，最长 10 分钟）。
   * suggested = 等的时候新冒出来、但不够格自动选的那一个（公开的 / 不叫 kerno-data）：列表里压着它
   */
  | {
      kind: "needsRepo";
      repos: RepoChoice[] | null;
      listError: string | null;
      watching?: boolean;
      suggested?: { owner: string; repo: string };
    }
  /** 选了仓库，前置检查还没过（正在检查） */
  | { kind: "needsConnect"; owner: string; repo: string }
  | { kind: "failed"; owner: string; repo: string; problem: ConnectProblem; detail: string }
  | { kind: "connected"; owner: string; repo: string };

export type CaptureStatus =
  | { kind: "ok" }
  | { kind: "signedOut" }
  | { kind: "incomplete"; reason: string }
  | { kind: "failure" };

/**
 * 状态码到此为止（数据流 §4.3）。UI 只认状态和一个可选动作 ——
 * 把 422、x-ratelimit-remaining 这些东西送到界面上，等于要求用户懂 GitHub 的 API。
 */
/** 「刚覆盖过」的保鲜期。它是一句话不是一个状态，过期就该消失。 */
const OVERWROTE_FRESH = 120;

export function reasonFor(lastError: string): { reason: string; action: "retry" | "reauth" | "idTaken" } {
  // 旧格式仓库（outbox 的 LEGACY_LAYOUT_ERROR）。「重试」= 跑一轮心跳：搬完家 HEAD 变了就放开
  if (lastError.includes("旧格式")) {
    return { reason: t("bg.sync.legacy"), action: "retry" };
  }
  // 建卡撞号（outbox.ID_TAKEN_ERROR）：没有可重试的，正文已在草稿里；出口是 resolveIdTaken
  if (lastError.includes("idTaken")) {
    return { reason: t("bg.sync.idTaken"), action: "idTaken" };
  }
  if (lastError.includes("notFastForward")) {
    return { reason: t("bg.sync.merge"), action: "retry" };
  }
  if (lastError.startsWith("401")) {
    return { reason: t("bg.sync.auth"), action: "reauth" };
  }
  if (lastError.startsWith("403") && lastError.includes("forbidden")) {
    return { reason: t("bg.sync.noWrite"), action: "reauth" };
  }
  if (lastError.includes("rateLimited")) {
    return { reason: t("bg.sync.rate"), action: "retry" };
  }
  if (lastError.startsWith("404")) {
    return { reason: t("bg.sync.notFound"), action: "reauth" };
  }
  return { reason: t("bg.sync.fail"), action: "retry" };
}

export function syncStatus(
  entries: OutboxEntry[],
  lastSyncedAt: UnixSeconds | null,
  /** 最近一次「覆盖了远端那一版」。null = 没有过 */
  overwrote: Overwrote | null,
  now: UnixSeconds,
): SyncStatus {
  const live = entries.filter((e) => e.status !== "synced");
  // （原先这里有个「冲突」分支，排在最前，因为它需要人做决定。
  //   2026-12-01 改口：题解撞上远端改动时**照样推**，不再问人 ——
  //   被覆盖的那一版在 git 历史里还在。那个分支连同两个按钮一起删了，
  //   `OpStatus` 里的 `conflict` 现在没有任何代码路径会产出。）
  // 刚覆盖过远端那一版：说一句，**不给按钮**（2026-12-01 定的）。
  // 两分钟就过期 —— 它是一句「刚才发生了什么」，不是一个要处理的状态。
  if (overwrote && now - overwrote.at <= OVERWROTE_FRESH) {
    return { kind: "overwroteRemote", cardId: overwrote.cardId };
  }
  // 失败优先：它需要人做决定，而「还有 3 条待同步」只是在描述排队。
  // 撞号排在别的失败后面：它只关一张卡，而重新授权 / 没有写权限关的是整个同步 ——
  // 一张隔离中的卡不能把「去重新授权」挡住（隔离可以一直不处理）
  const failures = live.filter((e) => e.lastError).map((e) => ({ e, r: reasonFor(e.lastError as string) }));
  const failed = failures.find((f) => f.r.action !== "idTaken") ?? failures[0];
  if (failed) {
    if (failed.r.action !== "idTaken") return { kind: "failed", ...failed.r };
    const cardId = failed.e.ops.flatMap((op) => (op.kind === "seedCards" ? op.cards.filter((c) => c.fromCreate) : []))[0]?.cardId;
    return { kind: "failed", ...failed.r, ...(cardId ? { cardId } : {}) };
  }
  if (live.length > 0) return { kind: "pending", count: live.length };
  if (lastSyncedAt === null) return { kind: "never" };
  return { kind: "synced", at: lastSyncedAt };
}
