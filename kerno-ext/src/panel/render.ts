import type { Coverage } from "../domain/types.js";

export interface PanelState {
  connected: boolean;
  /** 手上有没有 token。授权成功但连接失败时，这两件事会分开 */
  hasTokens: boolean;
  signedCommitsKnown: boolean;
  coverage: Coverage | null;
  counts: { archivedToday: number; completedToday: number; pending: number; failed: number };
  /** outbox 里最近一次失败的原因。等重试的队列也算失败过，不能显示成「还没轮到它」 */
  lastError: string | null;
  lastRun: { at: number; reason: string } | null;
}

export function renderText(s: PanelState): {
  title: string;
  lines: string[];
  action: "connect" | "authorize" | "retry" | null;
} {
  if (!s.connected) {
    // 授权和连接是两件事。token 还在手上时，重走一遍 Device Flow 是白费功夫 ——
    // 没连上的原因在仓库那一侧（没装 App、没权限、空仓库），再授权一次也不会变。
    if (s.hasTokens) {
      return {
        title: "已授权，但还没连上数据仓库",
        lines: ["token 还在，直接重试连接即可。失败的话会把原因写在这里。"],
        action: "connect",
      };
    }
    return {
      title: "还没连上你的数据仓库",
      lines: ["需要先授权 GitHub，并把 App 装到数据仓库那一个仓库上。"],
      action: "authorize",
    };
  }

  const lines: string[] = [
    `今天归档 ${s.counts.archivedToday} 条提交 · 完成 ${s.counts.completedToday} 题`,
  ];

  // 本地落盘和进 GitHub 是两件事，中间隔着网络、授权、限流和分支冲突。
  if (s.counts.pending > 0) {
    lines.push(`本地已保存 · ${s.counts.pending} 条待同步`);
  } else if (s.counts.failed === 0) {
    lines.push(s.lastRun ? "已同步到 GitHub" : "暂无待同步");
  }

  if (s.counts.failed > 0) {
    lines.push(`同步失败 ${s.counts.failed} 条 —— 需要你处理授权或仓库权限`);
  }

  // 「排着队没轮到」和「试过、失败了、在等下一次重试」是两回事。
  // 后者有确切原因，藏起来只会让人以为系统还在正常工作。
  if (s.lastError) {
    lines.push(`上次同步失败：${s.lastError}`);
  }

  if (!s.coverage) {
    lines.push("还没采集过 LeetCode 提交");
  } else if (s.coverage.incomplete) {
    lines.push("更早的历史未采集（首次只回溯了 30 天）");
  }

  if (!s.signedCommitsKnown) {
    lines.push("未能确认分支是否强制签名（没有读分支保护的权限）");
  }

  return {
    title: "Kerno",
    lines,
    action: s.counts.failed > 0 || s.lastError ? "retry" : null,
  };
}
