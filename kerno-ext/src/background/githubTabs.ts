import type { RepoRef } from "./repo.js";

/**
 * 推完题解之后，哪几个 GitHub 标签页该刷新。
 *
 * GitHub 的网页不会自己刷新 —— 推上去了，开着的那一页还是旧的
 * （2026-12-02 真机：「是需要刷新诶，不能够自动更新吗？」）。
 *
 * 只认**这个仓库、这个分支、正好是这个文件的 blob 查看页**。
 * **编辑页（/edit/）绝不刷新**：那里可能有人在 GitHub 上没提交的改动，
 * 刷新会把它冲掉。钉在某个 commit 上的 blob 页也不动 —— 那一页本来就该是旧的。
 *
 * 这只是让标签页重新加载，不调 GitHub API、不占配额。
 */
export function tabsToReload(
  tabs: ReadonlyArray<{ id?: number; url?: string }>,
  repo: RepoRef,
  pushedPaths: readonly string[],
): number[] {
  const want = new Set(pushedPaths);
  const prefix = `/${repo.owner}/${repo.repo}/blob/${repo.branch}/`;
  const out: number[] = [];
  for (const t of tabs) {
    if (t.id === undefined || !t.url) continue;
    let u: URL;
    try {
      u = new URL(t.url);
    } catch {
      continue;
    }
    if (u.hostname !== "github.com") continue;
    let path: string;
    try {
      path = decodeURIComponent(u.pathname);
    } catch {
      continue;
    }
    if (!path.startsWith(prefix)) continue;
    if (want.has(path.slice(prefix.length))) out.push(t.id);
  }
  return out;
}
