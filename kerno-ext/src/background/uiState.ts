import type { OutboxEntry } from "../store/db.js";
import type { UnixSeconds } from "../domain/types.js";
import type { PreflightProblem } from "../auth/deviceFlow.js";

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
  | { kind: "recapConflict"; problemId: number };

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
): SyncStatus {
  const live = entries.filter((e) => e.status !== "synced");
  // 冲突排在最前：它需要人做决定，而「失败」至少还能重试、「待同步」只是在排队。
  const conflicted = live.find((e) => e.status === "conflict");
  if (conflicted) {
    const op = conflicted.ops.find((o) => o.kind === "recap");
    if (op && op.kind === "recap") return { kind: "recapConflict", problemId: op.problemId };
  }
  // 失败优先：它需要人做决定，而「还有 3 条待同步」只是在描述排队。
  const failed = live.find((e) => e.lastError);
  if (failed) return { kind: "failed", ...reasonFor(failed.lastError as string) };
  if (live.length > 0) return { kind: "pending", count: live.length };
  if (lastSyncedAt === null) return { kind: "never" };
  return { kind: "synced", at: lastSyncedAt };
}
