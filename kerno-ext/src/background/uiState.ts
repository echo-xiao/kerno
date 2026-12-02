import type { OutboxEntry } from "../store/db.js";
import type { UnixSeconds } from "../domain/types.js";
import type { PreflightProblem } from "../auth/deviceFlow.js";
import type { Overwrote } from "../sync/outbox.js";

export type SyncStatus =
  | { kind: "never" }
  | { kind: "synced"; at: UnixSeconds }
  | { kind: "pending"; count: number }
  | { kind: "failed"; reason: string; action: "retry" | "reauth" }
  /**
   * 写题解撞上「别人改过了」。
   *
   * 它**不是** failed —— failed 给的动作是「重试」，而这件事重试一百次结果一样：
   * 远端那一版还在那儿。它要人做一个决定（看远端的 / 用我的覆盖），
   * 所以单独一种，面板据此给出那两个动作。
   */
  | { kind: "overwroteRemote"; problemId: number };

export type ConnectionStatus =
  | { kind: "connected"; owner: string; repo: string }
  | { kind: "needsAuth" }
  | { kind: "needsConnect" }
  | { kind: "failed"; problem: PreflightProblem; detail: string };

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

export function reasonFor(lastError: string): { reason: string; action: "retry" | "reauth" } {
  if (lastError.includes("notFastForward")) {
    return { reason: "仓库上有别的改动，正在重新合并", action: "retry" };
  }
  if (lastError.startsWith("401")) {
    return { reason: "GitHub 授权失效了", action: "reauth" };
  }
  if (lastError.startsWith("403") && lastError.includes("forbidden")) {
    return { reason: "这个仓库没有写权限", action: "reauth" };
  }
  if (lastError.includes("rateLimited")) {
    return { reason: "请求太频繁，等一会儿自动重试", action: "retry" };
  }
  if (lastError.startsWith("404")) {
    return { reason: "找不到仓库 —— App 没装到这个仓库，或者仓库名不对", action: "reauth" };
  }
  return { reason: "同步没成功，稍后自动重试", action: "retry" };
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
    return { kind: "overwroteRemote", problemId: overwrote.problemId };
  }
  // 失败优先：它需要人做决定，而「还有 3 条待同步」只是在描述排队。
  const failed = live.find((e) => e.lastError);
  if (failed) return { kind: "failed", ...reasonFor(failed.lastError as string) };
  if (live.length > 0) return { kind: "pending", count: live.length };
  if (lastSyncedAt === null) return { kind: "never" };
  return { kind: "synced", at: lastSyncedAt };
}
